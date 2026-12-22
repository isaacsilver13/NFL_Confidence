"""Season wrapped: a member's recap of the regular season, built from stored picks.

Everything here is read-only and computed on request from picks, final game scores and
weekly results; nothing new is stored. It covers the regular season only (weeks 1-18,
scored final), because the playoffs are a separate pool.
"""

import uuid
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, TypeVar

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import ForbiddenError, NotFoundError
from app.core.playoffs import LAST_REGULAR_SEASON_WEEK
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.nfl_game import NflGame
from app.models.nfl_week import NflWeek
from app.models.pick import Pick
from app.models.user import User
from app.models.weekly_result import WeeklyResult
from app.repositories import nfl_week_repository
from app.schemas.wrapped import (
    WrappedAwardRead,
    WrappedHighlightRead,
    WrappedPaidWeekRead,
    WrappedPersonaRead,
    WrappedPickRead,
    WrappedProfitRead,
    WrappedRead,
    WrappedStatusRead,
    WrappedTeamRead,
    WrappedUniqueStatRead,
    WrappedWeekRead,
)
from app.services import picks_service
from app.services.member_payment_service import MEMBER_FEE_CENTS, prize_split_cents

# A winning pick counts as "lonely" when at most this share of the game's pickers made it.
LONELY_SHARE = 0.25
# ...and only on games enough members picked for the share to mean something.
LONELY_MIN_GAME_PICKERS = 4
# "Big swings" are each member's highest confidence values in a week.
BIG_SWING_COUNT = 3
# The big-swing award needs a fair sample.
BIG_SWING_AWARD_MIN_PICKS = 15


@dataclass
class _ScoredPick:
    user_id: uuid.UUID
    week_number: int
    game_id: uuid.UUID
    team: str
    opponent: str
    confidence: int
    # None when the game ended in a tie.
    won: bool | None
    margin: int
    kickoff: datetime
    home: bool = False
    # Members who picked this team in this game, and members who picked the game at all.
    pickers: int = 0
    game_pickers: int = 0
    # Members who picked this team in this game with this same confidence value.
    same_value_pickers: int = 0

    @property
    def margin_score(self) -> int:
        if self.won is None:
            return 0
        value = self.margin * self.confidence
        return value if self.won else -value


@dataclass
class _MemberStats:
    user_id: uuid.UUID
    name: str
    weeks: list[WrappedWeekRead] = field(default_factory=list)
    picks: list[_ScoredPick] = field(default_factory=list)
    weekly_wins: int = 0
    top_three_weeks: int = 0
    weeks_above_average: int = 0
    lonely_hits: list[WrappedPickRead] = field(default_factory=list)
    big_swing_hits: int = 0
    big_swing_picks: int = 0
    margin_total: int = 0
    # Every scored point in the season, entered weeks or not, as the standings count them.
    season_points: int = 0
    season_rank: int | None = None
    # Weekly pot money: buy-ins paid and prizes won, in cents, plus each paying week.
    buy_ins_cents: int = 0
    winnings_cents: int = 0
    paid_weeks: list[WrappedPaidWeekRead] = field(default_factory=list)
    teams: dict[str, WrappedTeamRead] = field(default_factory=dict)

    @property
    def weeks_played(self) -> int:
        return len(self.weeks)

    @property
    def played_points(self) -> int:
        return sum(week.points for week in self.weeks)


def _season_is_final(db: Session, season: int) -> bool:
    week = nfl_week_repository.get_by_season_and_week(
        db, season=season, week_number=LAST_REGULAR_SEASON_WEEK
    )
    return week is not None and week.status == WeekStatus.COMPLETE


def get_status(db: Session, *, league: League, member: LeagueMember) -> WrappedStatusRead:
    return WrappedStatusRead(
        season=league.season,
        unlocked=_season_is_final(db, league.season),
        can_preview=member.role == LeagueRole.OWNER,
        unlocks_after_week=LAST_REGULAR_SEASON_WEEK,
    )


def _pay_week(
    week_number: int,
    points: dict[uuid.UUID, int],
    results: dict[tuple[uuid.UUID, uuid.UUID | None], WeeklyResult],
    week_id: uuid.UUID,
    members: dict[uuid.UUID, "_MemberStats"],
) -> None:
    """Pay a week's top three from its pot, as the app's pot display splits it.

    Each entry is one buy-in. Members tied on a place share the prizes of the places
    they cover, split evenly.
    """
    prizes = list(prize_split_cents(len(points)))
    by_rank: dict[int, list[uuid.UUID]] = defaultdict(list)
    for user_id in points:
        rank = results[(week_id, user_id)].weekly_rank
        if rank is not None and rank <= len(prizes):
            by_rank[rank].append(user_id)
    for rank, user_ids in by_rank.items():
        covered = prizes[rank - 1 : rank - 1 + len(user_ids)]
        share = sum(covered) // len(user_ids)
        if share <= 0:
            continue
        for user_id in user_ids:
            members[user_id].winnings_cents += share
            members[user_id].paid_weeks.append(
                WrappedPaidWeekRead(week_number=week_number, place=rank, cents=share)
            )


def _competition_ranks(values: dict[uuid.UUID, int]) -> dict[uuid.UUID, int]:
    """1, 2, 2, 4 style ranks, highest value first."""
    ordered = sorted(values.values(), reverse=True)
    return {user_id: ordered.index(value) + 1 for user_id, value in values.items()}


def _team(stats: _MemberStats, team: str) -> WrappedTeamRead:
    if team not in stats.teams:
        stats.teams[team] = WrappedTeamRead(team=team)
    return stats.teams[team]


def _build_stats(
    db: Session, league: League
) -> tuple[list[NflWeek], dict[uuid.UUID, _MemberStats]]:
    weeks = list(
        db.execute(
            select(NflWeek)
            .where(
                NflWeek.season == league.season,
                NflWeek.status == WeekStatus.COMPLETE,
                NflWeek.week_number <= LAST_REGULAR_SEASON_WEEK,
            )
            .order_by(NflWeek.week_number)
        ).scalars()
    )
    if not weeks:
        raise NotFoundError(f"Season {league.season} has no completed weeks yet.")
    week_numbers = {week.id: week.week_number for week in weeks}

    members = {
        user_id: _MemberStats(user_id=user_id, name=name)
        for user_id, name in db.execute(
            select(LeagueMember.user_id, User.display_name)
            .join(User, User.id == LeagueMember.user_id)
            .where(LeagueMember.league_id == league.id)
        ).all()
    }

    games = {
        game.id: game
        for game in db.execute(
            select(NflGame).where(
                NflGame.week_id.in_(week_numbers),
                NflGame.game_status == GameStatus.FINAL,
            )
        ).scalars()
    }
    picks = db.execute(
        select(Pick).where(
            Pick.game_id.in_(games),
            Pick.user_id.in_(members),
            Pick.voided_at.is_(None),
        )
    ).scalars()
    pickers: dict[tuple[uuid.UUID, str], int] = defaultdict(int)
    game_pickers: dict[uuid.UUID, int] = defaultdict(int)
    same_value: dict[tuple[uuid.UUID, str, int], int] = defaultdict(int)
    for row in picks:
        game = games[row.game_id]
        opponent = game.away_team if row.picked_team == game.home_team else game.home_team
        margin = (
            abs(game.home_score - game.away_score)
            if game.home_score is not None and game.away_score is not None
            else 0
        )
        won = None if game.is_tie else row.picked_team == game.winning_team
        members[row.user_id].picks.append(
            _ScoredPick(
                user_id=row.user_id,
                week_number=week_numbers[game.week_id],
                game_id=game.id,
                team=row.picked_team,
                opponent=opponent,
                confidence=row.confidence_value,
                won=won,
                margin=margin,
                kickoff=game.kickoff_time,
                home=row.picked_team == game.home_team,
            )
        )
        pickers[(game.id, row.picked_team)] += 1
        game_pickers[game.id] += 1
        same_value[(game.id, row.picked_team, row.confidence_value)] += 1

    results = {
        (result.week_id, result.user_id): result
        for result in db.execute(
            select(WeeklyResult).where(
                WeeklyResult.league_id == league.id,
                WeeklyResult.week_id.in_(week_numbers),
            )
        ).scalars()
    }

    margin_by_week: dict[tuple[uuid.UUID, int], int] = defaultdict(int)
    for stats in members.values():
        for pick in stats.picks:
            margin_by_week[(stats.user_id, pick.week_number)] += pick.margin_score

    cumulative_points: dict[uuid.UUID, int] = defaultdict(int)
    cumulative_margin: dict[uuid.UUID, int] = defaultdict(int)
    joined: set[uuid.UUID] = set()
    for week in weeks:
        # A week counts as played only with an official entry, as in the standings.
        entered = picks_service.list_submitted_user_ids(db, week_id=week.id) & members.keys()
        for user_id in members:
            result = results.get((week.id, user_id))
            cumulative_points[user_id] += (result.total_points or 0) if result else 0
            cumulative_margin[user_id] += margin_by_week[(user_id, week.week_number)]
        joined |= entered
        season_ranks = _competition_ranks({uid: cumulative_points[uid] for uid in joined})
        points = {
            uid: results[(week.id, uid)].total_points or 0
            for uid in entered
            if (week.id, uid) in results
        }
        if not points:
            continue
        _pay_week(week.week_number, points, results, week.id, members)
        pool_average = sum(points.values()) / len(points)
        pool_margin = sum(margin_by_week[(uid, week.week_number)] for uid in points) / len(points)
        for user_id, user_points in points.items():
            result = results[(week.id, user_id)]
            stats = members[user_id]
            stats.weeks.append(
                WrappedWeekRead(
                    week_number=week.week_number,
                    points=user_points,
                    weekly_rank=result.weekly_rank,
                    field_size=len(points),
                    season_rank=season_ranks.get(user_id),
                    season_field_size=len(joined),
                    pool_average_points=round(pool_average, 1),
                    margin_score=margin_by_week[(user_id, week.week_number)],
                    cumulative_margin_score=cumulative_margin[user_id],
                    pool_average_margin_score=round(pool_margin, 1),
                )
            )
            stats.buy_ins_cents += MEMBER_FEE_CENTS
            if result.weekly_rank == 1:
                stats.weekly_wins += 1
            if result.weekly_rank is not None and result.weekly_rank <= 3:
                stats.top_three_weeks += 1
            if user_points > pool_average:
                stats.weeks_above_average += 1

    final_ranks = _competition_ranks({uid: cumulative_points[uid] for uid in joined})
    for stats in members.values():
        stats.season_points = cumulative_points[stats.user_id]
        stats.season_rank = final_ranks.get(stats.user_id)
        stats.margin_total = sum(pick.margin_score for pick in stats.picks)
        by_week: dict[int, list[_ScoredPick]] = defaultdict(list)
        for pick in stats.picks:
            if pick.won is not None:
                by_week[pick.week_number].append(pick)
            share = pickers[(pick.game_id, pick.team)]
            total = game_pickers[pick.game_id]
            pick.pickers, pick.game_pickers = share, total
            pick.same_value_pickers = same_value[(pick.game_id, pick.team, pick.confidence)]
            if pick.won and total >= LONELY_MIN_GAME_PICKERS and share / total <= LONELY_SHARE:
                stats.lonely_hits.append(
                    WrappedPickRead(
                        week_number=pick.week_number,
                        team=pick.team,
                        opponent=pick.opponent,
                        confidence=pick.confidence,
                        pickers=share,
                        game_pickers=total,
                    )
                )
            team_for = _team(stats, pick.team)
            team_against = _team(stats, pick.opponent)
            team_for.picked_for += 1
            team_against.picked_against += 1
            if pick.won is True:
                team_for.wins_for += 1
                team_against.wins_against += 1
                team_for.points_earned += pick.confidence
            elif pick.won is False:
                team_for.losses_for += 1
                team_against.losses_against += 1
                team_for.points_lost += pick.confidence
        stats.lonely_hits.sort(
            key=lambda hit: (hit.pickers / hit.game_pickers, -hit.confidence, hit.week_number)
        )
        for week_picks in by_week.values():
            top = sorted(week_picks, key=lambda pick: -pick.confidence)[:BIG_SWING_COUNT]
            stats.big_swing_picks += len(top)
            stats.big_swing_hits += sum(1 for pick in top if pick.won)
    return weeks, members


_T = TypeVar("_T")


def _count(number: int, noun: str) -> str:
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def _best(items: Iterable[_T], key: Callable[[_T], Any]) -> _T | None:
    """The item with the highest key, or None when there are none."""
    ordered = sorted(items, key=key)
    return ordered[-1] if ordered else None


def _worst(items: Iterable[_T], key: Callable[[_T], Any]) -> _T | None:
    ordered = sorted(items, key=key)
    return ordered[0] if ordered else None


def _pick_read(pick: _ScoredPick) -> WrappedPickRead:
    return WrappedPickRead(
        week_number=pick.week_number,
        team=pick.team,
        opponent=pick.opponent,
        confidence=pick.confidence,
    )


def _awards(players: list[_MemberStats]) -> list[WrappedAwardRead]:
    awards: list[WrappedAwardRead] = []

    def add(key: str, title: str, scored: Sequence[tuple[float, _MemberStats, str]]) -> None:
        if not scored:
            return
        # Highest score first; a tie goes to the name first in the alphabet.
        value, winner, label = sorted(scored, key=lambda row: (-row[0], row[1].name))[0]
        awards.append(
            WrappedAwardRead(
                key=key,
                title=title,
                member_id=winner.user_id,
                member_name=winner.name,
                value=label,
            )
        )

    add(
        "margin",
        "Biggest margin score",
        [(s.margin_total, s, f"{s.margin_total:+,}") for s in players],
    )
    add(
        "best_week",
        "Best single week",
        [
            (week.points, s, f"{week.points} pts in Week {week.week_number}")
            for s in players
            for week in s.weeks
        ],
    )
    add(
        "weekly_wins",
        "Most weekly wins",
        [(s.weekly_wins, s, _count(s.weekly_wins, "win")) for s in players if s.weekly_wins],
    )
    add(
        "contrarian",
        "Most lonely wins",
        [
            (len(s.lonely_hits), s, f"{_count(len(s.lonely_hits), 'win')} against the room")
            for s in players
            if s.lonely_hits
        ],
    )
    add(
        "closer",
        "Best big-swing hit rate",
        [
            (
                s.big_swing_hits / s.big_swing_picks,
                s,
                f"{round(100 * s.big_swing_hits / s.big_swing_picks)}% of top-3 picks",
            )
            for s in players
            if s.big_swing_picks >= BIG_SWING_AWARD_MIN_PICKS
        ],
    )
    loyal = []
    for s in players:
        favorite = _best(s.teams.values(), lambda t: (t.picked_for, t.team))
        if favorite and favorite.picked_for:
            loyal.append(
                (
                    favorite.picked_for,
                    s,
                    f"{_count(favorite.picked_for, 'pick')} of {favorite.team}",
                )
            )
    add("loyal", "Most loyal", loyal)
    return awards


@dataclass
class _Metric:
    key: str
    title: str
    # Formats a value for display, the member's and the pool's average alike.
    fmt: Callable[[float], str]
    # The member's value, or None when the sample is too small to count.
    value: Callable[[_MemberStats], float | None]
    detail: str


def _rate(hits: int, total: int, minimum: int) -> float | None:
    return hits / total if total >= minimum else None


def _decided(stats: _MemberStats) -> list[_ScoredPick]:
    return [pick for pick in stats.picks if pick.won is not None]


def _ordering_efficiency(stats: _MemberStats) -> float | None:
    """Points scored over the most the same right picks could have scored, ordered best."""
    by_week: dict[int, list[_ScoredPick]] = defaultdict(list)
    for pick in stats.picks:
        by_week[pick.week_number].append(pick)
    actual = best = 0
    weeks = 0
    for picks in by_week.values():
        hits = sum(1 for pick in picks if pick.won)
        if not hits:
            continue
        weeks += 1
        actual += sum(pick.confidence for pick in picks if pick.won)
        best += sum(sorted((pick.confidence for pick in picks), reverse=True)[:hits])
    return actual / best if weeks >= 3 and best else None


def _tier_rate(stats: _MemberStats, *, top: bool) -> float | None:
    by_week: dict[int, list[_ScoredPick]] = defaultdict(list)
    for pick in _decided(stats):
        by_week[pick.week_number].append(pick)
    hits = total = 0
    for picks in by_week.values():
        tier = sorted(picks, key=lambda pick: pick.confidence, reverse=top)[:BIG_SWING_COUNT]
        total += len(tier)
        hits += sum(1 for pick in tier if pick.won)
    return _rate(hits, total, 15)


def _pct(value: float) -> str:
    return f"{round(value * 100)}%"


def _num(value: float) -> str:
    return f"{value:,.1f}".removesuffix(".0")


HIGHLIGHT_METRICS: list[_Metric] = [
    _Metric(
        "accuracy",
        "Picks right",
        _pct,
        lambda s: _rate(sum(1 for p in _decided(s) if p.won), len(_decided(s)), 30),
        "Share of your decided picks that hit.",
    ),
    _Metric(
        "ordering",
        "Got the most from your right picks",
        _pct,
        _ordering_efficiency,
        "Points you scored out of the most your right picks could have scored "
        "with the biggest numbers on them.",
    ),
    _Metric(
        "top_three",
        "Big picks",
        _pct,
        lambda s: _tier_rate(s, top=True),
        "How often your top 3 confidence picks each week hit.",
    ),
    _Metric(
        "bottom_three",
        "Small picks",
        _pct,
        lambda s: _tier_rate(s, top=False),
        "How often your bottom 3 confidence picks each week hit.",
    ),
    _Metric(
        "upsets",
        "Upset calls",
        lambda v: _count(int(v), "win"),
        lambda s: float(
            sum(
                1
                for p in s.picks
                if p.won
                and p.game_pickers >= LONELY_MIN_GAME_PICKERS
                and p.pickers / p.game_pickers <= 1 / 3
            )
        ),
        "Wins on teams that a third of the pool or fewer picked.",
    ),
    _Metric(
        "minority",
        "Against the room",
        _pct,
        lambda s: _rate(
            sum(1 for p in _decided(s) if p.won and p.pickers / p.game_pickers < 0.5),
            sum(1 for p in _decided(s) if p.pickers / p.game_pickers < 0.5),
            10,
        ),
        "How often your picks against most of the pool hit.",
    ),
    _Metric(
        "close_games",
        "Close games",
        _pct,
        lambda s: _rate(
            sum(1 for p in _decided(s) if p.won and p.margin <= 3),
            sum(1 for p in _decided(s) if p.margin <= 3),
            10,
        ),
        "Your hit rate in games decided by 3 points or less.",
    ),
    _Metric(
        "blowouts",
        "Calling blowouts",
        _pct,
        lambda s: _rate(
            sum(1 for p in _decided(s) if p.won and p.margin >= 14),
            sum(1 for p in _decided(s) if p.margin >= 14),
            10,
        ),
        "Your hit rate in games won by 14 or more.",
    ),
    _Metric(
        "home",
        "Picking home teams",
        _pct,
        lambda s: _rate(
            sum(1 for p in _decided(s) if p.won and p.home),
            sum(1 for p in _decided(s) if p.home),
            20,
        ),
        "Your hit rate when you took the home team.",
    ),
    _Metric(
        "away",
        "Picking road teams",
        _pct,
        lambda s: _rate(
            sum(1 for p in _decided(s) if p.won and not p.home),
            sum(1 for p in _decided(s) if not p.home),
            20,
        ),
        "Your hit rate when you took the road team.",
    ),
    _Metric(
        "weeks_played",
        "Showed up",
        lambda v: _count(int(v), "week"),
        lambda s: float(s.weeks_played),
        "Weeks you entered a full card.",
    ),
    _Metric(
        "average_points",
        "Points per week",
        _num,
        lambda s: s.played_points / s.weeks_played if s.weeks_played >= 3 else None,
        "Your average score in the weeks you played.",
    ),
    _Metric(
        "above_average_weeks",
        "Beat the weekly average",
        _pct,
        lambda s: _rate(s.weeks_above_average, s.weeks_played, 3),
        "Share of your weeks where you outscored the pool's average.",
    ),
    _Metric(
        "margin_per_week",
        "Margin score per week",
        lambda v: f"{round(v):+,}",
        lambda s: s.margin_total / s.weeks_played if s.weeks_played >= 3 else None,
        "Your average weekly margin score: margin times confidence, plus or minus.",
    ),
    _Metric(
        "best_week_gap",
        "Biggest week over the pool",
        lambda v: f"{v:+.0f} pts",
        lambda s: max((w.points - w.pool_average_points for w in s.weeks), default=None),
        "Your best week compared with that week's pool average.",
    ),
]

# At most this many highlights are shown, strongest first.
MAX_HIGHLIGHTS = 6


def _highlights(stats: _MemberStats, players: list[_MemberStats]) -> list[WrappedHighlightRead]:
    """The stats where this member beat the pool's average, strongest first.

    The pool's average is the average member's value, among members with enough of a sample
    for that stat. Stats where the member is at or below that average are left out.
    """
    found: list[tuple[float, WrappedHighlightRead]] = []
    for metric in HIGHLIGHT_METRICS:
        values = {
            other.user_id: value for other in players if (value := metric.value(other)) is not None
        }
        mine = values.get(stats.user_id)
        if mine is None or len(values) < 2:
            continue
        pool = sum(values.values()) / len(values)
        if mine <= pool:
            continue
        rank = 1 + sum(1 for value in values.values() if value > mine)
        tied = sum(1 for value in values.values() if value == mine) > 1
        found.append(
            (
                rank / len(values),
                WrappedHighlightRead(
                    key=metric.key,
                    title=metric.title,
                    value=metric.fmt(mine),
                    pool_value=metric.fmt(pool),
                    rank=rank,
                    field_size=len(values),
                    tied=tied,
                    detail=metric.detail,
                ),
            )
        )
    found.sort(key=lambda item: (item[0], item[1].rank))
    return [highlight for _, highlight in found[:MAX_HIGHLIGHTS]]


def _longest_streak(picks: list[_ScoredPick]) -> int:
    """Most correct picks in a row, in kickoff order; a tie neither extends nor breaks it."""
    best = run = 0
    for pick in sorted(picks, key=lambda p: (p.kickoff, p.confidence)):
        if pick.won is None:
            continue
        run = run + 1 if pick.won else 0
        best = max(best, run)
    return best


def _sole_leader(
    stats: _MemberStats, players: list[_MemberStats], value: Callable[[_MemberStats], int]
) -> int | None:
    """The member's value when it is strictly higher than everyone else's (and above 0)."""
    mine = value(stats)
    if mine <= 0:
        return None
    if any(value(other) >= mine for other in players if other.user_id != stats.user_id):
        return None
    return mine


def _unique_stats(stats: _MemberStats, players: list[_MemberStats]) -> list[WrappedUniqueStatRead]:
    """Things that only this member did in the pool, most striking first.

    Each one is checked against every other member who played: a solo call nobody else
    made, or a number where this member is alone at the top (ties don't count).
    """
    found: list[WrappedUniqueStatRead] = []

    solo = sorted(
        (
            pick
            for pick in stats.picks
            if pick.won and pick.pickers == 1 and pick.game_pickers >= LONELY_MIN_GAME_PICKERS
        ),
        key=lambda pick: (-pick.confidence, pick.week_number),
    )
    if solo:
        pick = solo[0]
        others = len(solo) - 1
        found.append(
            WrappedUniqueStatRead(
                key="solo_call",
                headline=f"Only you took {pick.team}",
                detail=(
                    f"Week {pick.week_number}, over {pick.opponent}. "
                    f"{pick.game_pickers - 1} others went the other way, and {pick.team} won."
                    + (f" You did it {_count(others, 'more time')} too." if others else "")
                ),
            )
        )

    def biggest_pick(member: _MemberStats) -> int:
        return max((pick.margin_score for pick in member.picks), default=0)

    if _sole_leader(stats, players, biggest_pick) is not None:
        pick = max(stats.picks, key=lambda p: p.margin_score)
        found.append(
            WrappedUniqueStatRead(
                key="biggest_pick",
                headline="The biggest single pick in the pool",
                detail=(
                    f"{pick.confidence} points on {pick.team} in Week {pick.week_number}, "
                    f"a {pick.margin}-point win: {pick.margin_score:+,} margin score."
                ),
            )
        )

    streak = _sole_leader(stats, players, lambda member: _longest_streak(member.picks))
    if streak:
        found.append(
            WrappedUniqueStatRead(
                key="streak",
                headline=f"{streak} straight correct picks",
                detail="The longest hot streak anyone in the pool put together.",
            )
        )

    solo_wins = [
        week
        for week in stats.weeks
        if week.weekly_rank == 1
        and not any(
            other_week.week_number == week.week_number and other_week.weekly_rank == 1
            for other in players
            if other.user_id != stats.user_id
            for other_week in other.weeks
        )
    ]
    if solo_wins:
        week = max(solo_wins, key=lambda w: w.points)
        found.append(
            WrappedUniqueStatRead(
                key="weekly_win",
                headline=f"Week {week.week_number} was all yours",
                detail=f"{week.points} points, first of {week.field_size} with nobody tied.",
            )
        )

    def team_lead(
        key: str, headline: str, metric: Callable[[WrappedTeamRead], int], detail: str
    ) -> None:
        best: tuple[int, str] | None = None
        for team in stats.teams.values():

            def team_value(member: _MemberStats, name: str = team.team) -> int:
                return metric(member.teams[name]) if name in member.teams else 0

            led = _sole_leader(stats, players, team_value)
            if led is not None and (best is None or led > best[0]):
                best = (led, team.team)
        if best:
            team = stats.teams[best[1]]
            found.append(
                WrappedUniqueStatRead(
                    key=key,
                    headline=headline.format(team=team.team, n=best[0]),
                    detail=detail.format(
                        team=team.team,
                        n=best[0],
                        record=f"{team.wins_for}-{team.losses_for}",
                        against=f"{team.wins_against}-{team.losses_against}",
                    ),
                )
            )

    team_lead(
        "team_wins",
        "Nobody won more picks on {team}",
        lambda team: team.wins_for,
        "{n} correct picks on {team}, {record} overall.",
    )
    team_lead(
        "team_loyal",
        "No one rode with {team} more",
        lambda team: team.picked_for,
        "You picked {team} {n} times, more than anyone in the pool.",
    )
    team_lead(
        "team_points",
        "Nobody cashed in on {team} more",
        lambda team: team.points_earned,
        "{n} points from {team} picks, {record} overall.",
    )
    team_lead(
        "team_curse",
        "No one lost more to {team}",
        lambda team: team.points_lost,
        "{n} points gone on {team} misses. Maybe next year.",
    )
    team_lead(
        "team_fade",
        "No one faded {team} more",
        lambda team: team.wins_against,
        "{n} correct picks against {team}, {against} overall.",
    )
    if len(found) < 2:
        # Every card has a pick nobody else made with the same value, so this one is always
        # there: the biggest winning pick that only this member made at that confidence.
        signature = sorted(
            (pick for pick in stats.picks if pick.won and pick.same_value_pickers == 1),
            key=lambda pick: (-pick.confidence, -pick.margin, pick.week_number),
        )
        if signature:
            pick = signature[0]
            found.append(
                WrappedUniqueStatRead(
                    key="signature_pick",
                    headline=f"Only you put {pick.confidence} on {pick.team}",
                    detail=(
                        f"Week {pick.week_number}, over {pick.opponent}. Nobody else made that "
                        f"exact call, and it hit for {pick.confidence} points."
                    ),
                )
            )
    return found


def _persona(
    stats: _MemberStats,
    *,
    season_rank: int | None,
    players: list[_MemberStats],
    pool_big_swing_rate: float,
    last_week: int,
) -> WrappedPersonaRead:
    if season_rank == 1:
        return WrappedPersonaRead(
            title="The Front-Runner", reason=f"First in the standings after Week {last_week}."
        )
    lonely_counts = sorted(len(s.lonely_hits) for s in players)
    top_fifth = lonely_counts[int(len(lonely_counts) * 0.8)] if lonely_counts else 0
    if len(stats.lonely_hits) >= max(3, top_fifth):
        return WrappedPersonaRead(
            title="The Contrarian",
            reason=f"{len(stats.lonely_hits)} wins that most of the pool picked against.",
        )
    if stats.weeks_played >= 4 and stats.weeks_above_average == stats.weeks_played:
        return WrappedPersonaRead(
            title="The Metronome", reason="Above the pool average every week you played."
        )
    ranks = [week.season_rank for week in stats.weeks if week.season_rank is not None]
    # The reason names the final place, so only a finish in the top half earns this title.
    top_half = -(-len(players) // 2)
    if ranks and max(ranks) - ranks[-1] >= 3 and ranks[-1] <= top_half:
        return WrappedPersonaRead(
            title="The Steady Climber",
            reason=f"Up from {max(ranks)} to {ranks[-1]} in the standings.",
        )
    if stats.weekly_wins >= 2:
        return WrappedPersonaRead(
            title="The Week Winner", reason=f"{_count(stats.weekly_wins, 'weekly win')}."
        )
    if (
        stats.big_swing_picks >= BIG_SWING_AWARD_MIN_PICKS
        and stats.big_swing_hits / stats.big_swing_picks >= pool_big_swing_rate + 0.05
    ):
        return WrappedPersonaRead(
            title="The Closer", reason="Your biggest picks hit more often than the pool's."
        )
    return WrappedPersonaRead(
        title="The Grinder", reason=f"{stats.weeks_played} weeks of picks in the books."
    )


def get_member_wrapped(db: Session, *, league: League, member: LeagueMember) -> WrappedRead:
    is_final = _season_is_final(db, league.season)
    if not is_final and member.role != LeagueRole.OWNER:
        raise ForbiddenError(
            f"Your season wrapped opens once Week {LAST_REGULAR_SEASON_WEEK} is final."
        )
    weeks, members = _build_stats(db, league)
    stats = members.get(member.user_id)
    if stats is None:
        raise NotFoundError("You are not a member of the active league.")
    return _assemble(league, weeks, members, stats, is_final=is_final)


def build_season_wrapped(db: Session, *, league: League) -> list[WrappedRead]:
    """Every member's recap who played at least one week, for the end-of-season email.

    Only once the regular season is final; before that there is nothing to send.
    """
    if not _season_is_final(db, league.season):
        return []
    weeks, members = _build_stats(db, league)
    return [
        _assemble(league, weeks, members, stats, is_final=True)
        for stats in members.values()
        if stats.weeks_played
    ]


def _assemble(
    league: League,
    weeks: list[NflWeek],
    members: dict[uuid.UUID, _MemberStats],
    stats: _MemberStats,
    *,
    is_final: bool,
) -> WrappedRead:
    players = [s for s in members.values() if s.weeks_played]
    last_week = weeks[-1].week_number

    season_rank = stats.season_rank
    margin_ranks = _competition_ranks({s.user_id: s.margin_total for s in players})

    pool_swing_picks = sum(s.big_swing_picks for s in players)
    pool_big_swing_rate = (
        sum(s.big_swing_hits for s in players) / pool_swing_picks if pool_swing_picks else 0
    )
    pool_points = [week.points for s in players for week in s.weeks]
    decided = [pick for pick in stats.picks if pick.won is not None]
    misses = sorted(
        (pick for pick in decided if not pick.won),
        key=lambda pick: (-pick.confidence, pick.week_number),
    )
    # The pool's record in each team's games, every member's picks for and against it together.
    pool_records: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for player in players:
        for record in player.teams.values():
            pool_records[record.team][0] += record.wins_for + record.wins_against
            pool_records[record.team][1] += record.losses_for + record.losses_against

    def with_pool(team: WrappedTeamRead) -> WrappedTeamRead:
        wins, losses = pool_records[team.team]
        rate = round(wins / (wins + losses), 3) if wins + losses else None
        return team.model_copy(update={"pool_hit_rate": rate})

    teams = sorted(
        (with_pool(team) for team in stats.teams.values()),
        key=lambda t: (-(t.picked_for + t.picked_against), t.team),
    )
    solo_hits = sorted(
        (
            pick
            for pick in decided
            if pick.won and pick.pickers == 1 and pick.game_pickers >= LONELY_MIN_GAME_PICKERS
        ),
        key=lambda pick: (-pick.confidence, pick.week_number),
    )
    picked_teams = [team for team in teams if team.picked_for]
    return WrappedRead(
        season=league.season,
        member_id=stats.user_id,
        member_name=stats.name,
        is_preview=not is_final,
        last_week_number=last_week,
        weeks_played=stats.weeks_played,
        total_points=stats.season_points,
        season_rank=season_rank,
        member_count=len(players),
        correct_picks=sum(1 for pick in decided if pick.won),
        incorrect_picks=sum(1 for pick in decided if not pick.won),
        average_points=(
            round(stats.played_points / stats.weeks_played, 1) if stats.weeks_played else 0
        ),
        pool_average_points=round(sum(pool_points) / len(pool_points), 1) if pool_points else 0,
        weeks_above_pool_average=stats.weeks_above_average,
        weekly_wins=stats.weekly_wins,
        top_three_weeks=stats.top_three_weeks,
        best_week=_best(stats.weeks, lambda w: (w.points, -w.week_number)),
        weeks=stats.weeks,
        lonely_hits=stats.lonely_hits[:3],
        lonely_hit_count=len(stats.lonely_hits),
        solo_hits=[
            WrappedPickRead(
                week_number=pick.week_number,
                team=pick.team,
                opponent=pick.opponent,
                confidence=pick.confidence,
                pickers=pick.pickers,
                game_pickers=pick.game_pickers,
            )
            for pick in solo_hits
        ],
        biggest_misses=[_pick_read(pick) for pick in misses[:3]],
        big_swing_hits=stats.big_swing_hits,
        big_swing_picks=stats.big_swing_picks,
        pool_big_swing_hit_rate=round(pool_big_swing_rate, 3),
        margin_score_total=stats.margin_total,
        margin_score_rank=margin_ranks.get(stats.user_id),
        best_margin_week=_best(stats.weeks, lambda w: w.margin_score),
        worst_margin_week=_worst(stats.weeks, lambda w: w.margin_score),
        most_picked_team=_best(picked_teams, lambda t: (t.picked_for, t.points_earned, t.team)),
        best_team=_best(picked_teams, lambda t: (t.points_earned, t.wins_for, t.team)),
        worst_team=_best(picked_teams, lambda t: (t.points_lost, t.losses_for, t.team)),
        teams=teams,
        persona=_persona(
            stats,
            season_rank=season_rank,
            players=players,
            pool_big_swing_rate=pool_big_swing_rate,
            last_week=last_week,
        ),
        unique_stats=_unique_stats(stats, players),
        highlights=_highlights(stats, players),
        profit=(
            WrappedProfitRead(
                net_cents=stats.winnings_cents - stats.buy_ins_cents,
                winnings_cents=stats.winnings_cents,
                buy_ins_cents=stats.buy_ins_cents,
                paid_weeks=stats.paid_weeks,
            )
            # Shown only to members who came out ahead.
            if stats.winnings_cents > stats.buy_ins_cents
            else None
        ),
        awards=_awards(players),
    )
