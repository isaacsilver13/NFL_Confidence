"""Leaderboard queries and trend aggregation."""

import itertools
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, desc, distinct, exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.core.config import get_settings
from app.core.exceptions import NotFoundError, ValidationError
from app.core.playoffs import LAST_REGULAR_SEASON_WEEK, is_playoff_week
from app.models.enums import GameStatus, WeekStatus
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.nfl_game import NflGame
from app.models.nfl_week import NflWeek
from app.models.pick import Pick
from app.models.weekly_result import WeeklyResult
from app.repositories import (
    league_member_repository,
    league_repository,
    nfl_game_repository,
    pick_repository,
    season_result_repository,
    weekly_result_repository,
)
from app.schemas.leaderboard import (
    GameLabelRead,
    GamePickBreakdownRead,
    GamePickDetailRead,
    GamePicksRead,
    LeaderboardMemberRead,
    MemberGamePickRead,
    OutcomeScenarioRead,
    OutcomeScenariosRead,
    PickBreakdownRead,
    SeasonStandingsRead,
    TeamPickCountRead,
    WeekLabelRead,
    WeeklyLeaderboardRead,
    WeeklyPickBreakdownRead,
    WhatIfGameRead,
    WhatIfMemberRead,
    WhatIfRead,
)
from app.services import picks_service, scoring_service, weeks_service

_PAID_PLACES = 3  # first through third, matching _weekly_payout_cents


def _weekly_payout_cents(*, rank: int, member_count: int) -> int:
    pool_cents = member_count * 1000
    if rank == 1:
        reserved = (200 if member_count >= 2 else 0) + (100 if member_count >= 3 else 0)
        return max(pool_cents - reserved, 0)
    if rank == 2 and member_count >= 2:
        return 200
    if rank == 3 and member_count >= 3:
        return 100
    return 0


def _points_remaining_by_user(db: Session, *, week_id: uuid.UUID) -> dict[uuid.UUID, int]:
    """Sum confidence values on each user's not-yet-final, non-voided picks for a week."""
    unresolved_statuses = {GameStatus.SCHEDULED, GameStatus.LIVE, GameStatus.POSTPONED}
    rows = db.execute(
        select(Pick.user_id, func.sum(Pick.confidence_value))
        .join(NflGame, Pick.game_id == NflGame.id)
        .where(
            NflGame.week_id == week_id,
            NflGame.game_status.in_(unresolved_statuses),
            Pick.voided_at.is_(None),
        )
        .group_by(Pick.user_id)
    ).all()
    return {user_id: int(total) for user_id, total in rows}


def _ranked_members(
    results: list,
    *,
    season: bool = False,
    member_count: int = 0,
    points_remaining_by_user: dict[uuid.UUID, int] | None = None,
    night_game_picks_by_user: dict[uuid.UUID, list[MemberGamePickRead]] | None = None,
    mnf_distance_by_user: dict[uuid.UUID, tuple[int, int]] | None = None,
) -> list[LeaderboardMemberRead]:
    mnf_distance_by_user = mnf_distance_by_user or {}
    points_remaining_by_user = points_remaining_by_user or {}
    night_game_picks_by_user = night_game_picks_by_user or {}
    usable_results = [result for result in results if result.user is not None]
    ordered = sorted(
        usable_results,
        key=lambda result: (
            -(result.total_points or 0),
            (
                -(getattr(result, "weekly_wins", 0) or 0)
                if season
                else -(getattr(result, "correct_picks", 0) or 0)
            ),
            (
                -(getattr(result, "highest_confidence_win", 0) or 0)
                if season
                else (getattr(result, "highest_confidence_loss", 0) or 0)
            ),
            mnf_distance_by_user.get(result.user_id, scoring_service.NO_GUESS_DISTANCE),
            result.user.display_name,
        ),
    )
    members: list[LeaderboardMemberRead] = []
    previous_key: tuple[Any, ...] | None = None
    previous_rank = 0
    for position, result in enumerate(ordered, start=1):
        current_key = (
            result.total_points or 0,
            (
                getattr(result, "weekly_wins", 0) or 0
                if season
                else getattr(result, "correct_picks", 0) or 0
            ),
            (
                getattr(result, "highest_confidence_win", 0) or 0
                if season
                else getattr(result, "highest_confidence_loss", 0) or 0
            ),
            mnf_distance_by_user.get(result.user_id, scoring_service.NO_GUESS_DISTANCE),
        )
        if current_key != previous_key:
            previous_rank = position
            previous_key = current_key
        members.append(
            LeaderboardMemberRead(
                rank=previous_rank,
                member_id=result.user_id,
                member_name=result.user.display_name,
                total_points=result.total_points or 0,
                correct_picks=getattr(result, "correct_picks", 0) or 0,
                incorrect_picks=getattr(result, "incorrect_picks", 0) or 0,
                weekly_wins=getattr(result, "weekly_wins", 0) or 0,
                first_place_finishes=getattr(result, "first_place_finishes", 0) or 0,
                second_place_finishes=getattr(result, "second_place_finishes", 0) or 0,
                third_place_finishes=getattr(result, "third_place_finishes", 0) or 0,
                payout_cents=(
                    _weekly_payout_cents(rank=previous_rank, member_count=member_count)
                    if not season
                    else 0
                ),
                points_remaining=points_remaining_by_user.get(result.user_id, 0),
                max_points_possible=(result.total_points or 0)
                + points_remaining_by_user.get(result.user_id, 0),
                night_game_picks=night_game_picks_by_user.get(result.user_id, []),
            )
        )
    if not season:
        _mark_eliminated(members)
    return members


def _mark_eliminated(members: list[LeaderboardMemberRead]) -> None:
    """Flag members who cannot reach the paid top three, judged on current points alone.

    Sound but conservative: a member is out once three rivals already have strictly more
    points than they can still reach. Equal points are left alive (tie-breakers could
    still decide). get_weekly_leaderboard replaces this with the exact check once enough
    games are final.
    """
    for member in members:
        ahead = sum(
            1
            for other in members
            if other is not member and other.total_points > member.max_points_possible
        )
        member.is_eliminated = ahead >= _PAID_PLACES


def _get_week(db: Session, league: League, week_number: int | None) -> NflWeek:
    if week_number is not None:
        week = db.execute(
            select(NflWeek).where(
                NflWeek.season == league.season,
                NflWeek.week_number == week_number,
            )
        ).scalar_one_or_none()
    else:
        week = (
            db.execute(
                select(NflWeek)
                .join(WeeklyResult)
                .where(
                    NflWeek.season == league.season,
                    WeeklyResult.league_id == league.id,
                )
                .order_by(desc(NflWeek.week_number))
            )
            .scalars()
            .first()
        )
    if week is None:
        label = f"Week {week_number}" if week_number is not None else "A completed week"
        raise NotFoundError(f"{label} has no leaderboard data.")
    return week


_SUNDAY_NIGHT_START_HOUR = 18  # local; the afternoon slate never starts this late
_TERMINAL_STATUSES = {GameStatus.FINAL, GameStatus.CANCELLED}


def _is_night_game(game: NflGame, tz: ZoneInfo) -> bool:
    """Sunday night or Monday night: any Monday kickoff, or a Sunday kickoff at 6pm+ local."""
    local = game.kickoff_time.astimezone(tz)
    return local.weekday() == 0 or (local.weekday() == 6 and local.hour >= _SUNDAY_NIGHT_START_HOUR)


def _night_games_picks(
    db: Session, *, week_id: uuid.UUID, user_ids: set[uuid.UUID]
) -> tuple[list, dict[uuid.UUID, list[MemberGamePickRead]]]:
    """The week's Sunday-night and Monday-night games (in kickoff order) and each member's
    picks for them. Empty until the first of those games kicks off, so nobody sees a
    rival's late-game picks while they can still change their own."""
    tz = ZoneInfo(get_settings().scheduler_timezone)
    games = sorted(nfl_game_repository.get_by_week_id(db, week_id), key=lambda g: g.kickoff_time)
    night_games = [game for game in games if _is_night_game(game, tz)]
    if not night_games or night_games[0].kickoff_time > datetime.now(timezone.utc):
        return [], {}

    night_game_ids = {game.id for game in night_games}
    picks = pick_repository.list_by_week_and_users(db, week_id=week_id, user_ids=user_ids)
    picks_by_user_game = {
        (pick.user_id, pick.game_id): pick
        for pick in picks
        if pick.voided_at is None and pick.game_id in night_game_ids
    }
    picks_by_user: dict[uuid.UUID, list[MemberGamePickRead]] = {}
    for user_id in user_ids:
        picks_by_user[user_id] = [
            MemberGamePickRead(
                game_id=game.id, team=pick.picked_team, confidence=pick.confidence_value
            )
            for game in night_games
            if (pick := picks_by_user_game.get((user_id, game.id))) is not None
        ]
    return night_games, picks_by_user


def _outcome_scenario_games(db: Session, *, week: NflWeek) -> list[NflGame]:
    """Return the SNF and MNF games once they are the only unresolved games left.

    That is the moment the afternoon slate ends, so there is no clock gate. It stays open
    after either finishes so the table keeps showing the remaining outcomes."""
    tz = ZoneInfo(get_settings().scheduler_timezone)
    games = sorted(nfl_game_repository.get_by_week_id(db, week.id), key=lambda g: g.kickoff_time)
    sunday_games = [
        g for g in games if _is_night_game(g, tz) and g.kickoff_time.astimezone(tz).weekday() == 6
    ]
    monday_games = [g for g in games if g.kickoff_time.astimezone(tz).weekday() == 0]
    if len(sunday_games) != 1 or not monday_games:
        return []

    sunday_game, monday_game = sunday_games[0], monday_games[-1]  # MNF doubleheader: the late one
    if any(
        game.game_status not in _TERMINAL_STATUSES
        for game in games
        if game not in (sunday_game, monday_game)
    ):
        return []
    return [sunday_game, monday_game]


def _possible_winners(game: NflGame) -> tuple[str, ...]:
    if game.game_status not in _TERMINAL_STATUSES:
        return (game.away_team, game.home_team)
    return (game.winning_team or "—",)  # final: fixed; cancelled/tie: no winner


def _projected_ranks(
    results: list[WeeklyResult],
    pick_by_user_game: dict[tuple[uuid.UUID, uuid.UUID], Pick],
    outcomes: list[tuple[NflGame, str]],
) -> list[tuple[uuid.UUID, str, int, int]]:
    """Rank every member as (user id, name, rank, points) if each (game, winner) in `outcomes`
    happens, using the live leaderboard tie-breakers. Equal scores share a rank. Final games
    are already scored."""
    projected: list[tuple[uuid.UUID, str, int, int, int]] = []
    for result in results:
        if result.user is None or result.user_id is None:
            continue
        points = result.total_points or 0
        correct = result.correct_picks or 0
        worst_miss = result.highest_confidence_loss or 0
        for game, winner in outcomes:
            if game.game_status in _TERMINAL_STATUSES:
                continue  # already scored into the weekly result
            pick = pick_by_user_game.get((result.user_id, game.id))
            if pick is not None and pick.picked_team == winner:
                points += pick.confidence_value
                correct += 1
            elif pick is not None:
                worst_miss = max(worst_miss, pick.confidence_value)
        projected.append((result.user_id, result.user.display_name, points, correct, worst_miss))

    ordered = sorted(projected, key=lambda row: (-row[2], -row[3], row[4], row[1]))
    ranked: list[tuple[uuid.UUID, str, int, int]] = []
    previous_score: tuple[int, int, int] | None = None
    rank = 0
    for position, (user_id, name, points, correct, worst_miss) in enumerate(ordered, start=1):
        score = (points, correct, worst_miss)
        if score != previous_score:
            rank = position
            previous_score = score
        ranked.append((user_id, name, rank, points))
    return ranked


def _outcome_scenarios(
    *, results: list[WeeklyResult], games: list[NflGame], picks: list[Pick]
) -> list[OutcomeScenarioRead]:
    """Project the four winner combinations with the live leaderboard tie-breakers."""
    pick_by_user_game = {
        (pick.user_id, pick.game_id): pick for pick in picks if pick.voided_at is None
    }
    sunday_game, monday_game = games
    scenarios: list[OutcomeScenarioRead] = []
    for sunday_winner in _possible_winners(sunday_game):
        for monday_winner in _possible_winners(monday_game):
            ranked = _projected_ranks(
                results,
                pick_by_user_game,
                [(sunday_game, sunday_winner), (monday_game, monday_winner)],
            )
            placements: dict[int, list[str]] = {1: [], 2: [], 3: []}
            for _, name, rank, _ in ranked:
                if rank in placements:
                    placements[rank].append(name)
            scenarios.append(
                OutcomeScenarioRead(
                    sunday_winner=sunday_winner,
                    monday_winner=monday_winner,
                    first_place=placements[1],
                    second_place=placements[2],
                    third_place=placements[3],
                )
            )
    return scenarios


def _exact_eliminated_user_ids(
    *, results: list[WeeklyResult], games: list[NflGame], picks: list[Pick]
) -> set[uuid.UUID]:
    """Members who finish outside the paid top three in every outcome of the unresolved games.

    Ties for a paid place count as still alive. Once half the week's games are final the
    unresolved set is small enough to enumerate (2**n outcomes) and, unlike the
    current-points shortcut, it accounts for rivals sharing the same games.
    """
    # ponytail: tie games (nobody scores) are not enumerated; add a third outcome if one
    # ever decides a paid place.
    pick_by_user_game = {
        (pick.user_id, pick.game_id): pick for pick in picks if pick.voided_at is None
    }
    unresolved = [game for game in games if game.game_status not in _TERMINAL_STATUSES]
    everyone = {result.user_id for result in results if result.user_id is not None}
    alive: set[uuid.UUID] = set()
    for winners in itertools.product(*((game.away_team, game.home_team) for game in unresolved)):
        ranked = _projected_ranks(
            results, pick_by_user_game, list(zip(unresolved, winners, strict=True))
        )
        alive.update(user_id for user_id, _, rank, _ in ranked if rank <= _PAID_PLACES)
        if alive >= everyone:
            break
    return everyone - alive


# ponytail: enumerates 2**n outcomes; above this many unfinished games, report nothing instead.
_MAX_IMPACT_GAMES = 12


def _impactful_games(
    *, results: list[WeeklyResult], games: list[NflGame], picks: list[Pick]
) -> list[NflGame] | None:
    """Unfinished games whose winner changes who holds a paid place in some scenario.

    Flipping the game alone, with every other unfinished game held fixed, must change the
    (member, paid place) pairs for the game to count. Ties for a place share it.
    """
    # ponytail: tie games (nobody scores) are not enumerated, as in _exact_eliminated_user_ids.
    unresolved = [game for game in games if game.game_status not in _TERMINAL_STATUSES]
    if not unresolved or len(unresolved) > _MAX_IMPACT_GAMES:
        return None if unresolved else []
    pick_by_user_game = {
        (pick.user_id, pick.game_id): pick for pick in picks if pick.voided_at is None
    }
    podium: dict[tuple[bool, ...], frozenset[tuple[uuid.UUID, int]]] = {}
    for home_wins in itertools.product((False, True), repeat=len(unresolved)):
        winners = [
            g.home_team if home else g.away_team
            for g, home in zip(unresolved, home_wins, strict=False)
        ]
        ranked = _projected_ranks(
            results, pick_by_user_game, list(zip(unresolved, winners, strict=False))
        )
        podium[home_wins] = frozenset(
            (user_id, rank) for user_id, _, rank, _ in ranked if rank <= _PAID_PLACES
        )
    return [
        game
        for index, game in enumerate(unresolved)
        if any(
            podium[outcome]
            != podium[outcome[:index] + (not outcome[index],) + outcome[index + 1 :]]
            for outcome in podium
            if not outcome[index]
        )
    ]


def get_weekly_leaderboard(
    db: Session, *, league: League, week_number: int | None = None
) -> WeeklyLeaderboardRead:
    week = _get_week(db, league, week_number)
    results = weekly_result_repository.list_by_league_and_week(
        db, league_id=league.id, week_id=week.id
    )
    submitted_user_ids = picks_service.list_submitted_user_ids(db, week_id=week.id)
    results = [result for result in results if result.user_id in submitted_user_ids]
    night_games, night_game_picks_by_user = _night_games_picks(
        db,
        week_id=week.id,
        user_ids={result.user_id for result in results if result.user_id is not None},
    )
    standings = _ranked_members(
        results,
        member_count=league_repository.count_members(db, league.id),
        points_remaining_by_user=_points_remaining_by_user(db, week_id=week.id),
        night_game_picks_by_user=night_game_picks_by_user,
        mnf_distance_by_user=scoring_service.mnf_distances(db, week_id=week.id),
    )
    if not standings:
        raise NotFoundError(f"Week {week.week_number} has no leaderboard data.")
    games = nfl_game_repository.get_by_week_id(db, week.id)
    picks = pick_repository.list_by_week_and_users(
        db,
        week_id=week.id,
        user_ids={result.user_id for result in results if result.user_id is not None},
    )
    settled = sum(game.game_status in _TERMINAL_STATUSES for game in games)
    if is_playoff_week(week.week_number):
        # A playoff round is one part of the playoff standings: no round winner or prize.
        for member in standings:
            member.payout_cents = 0
            member.is_eliminated = False
    elif games and settled * 2 >= len(games):
        eliminated = _exact_eliminated_user_ids(results=results, games=games, picks=picks)
        for member in standings:
            member.is_eliminated = member.member_id in eliminated
    kickoffs = [game.kickoff_time for game in games]
    picks_revealed = bool(kickoffs) and min(kickoffs) <= datetime.now(timezone.utc)
    impactful = (
        _impactful_games(results=results, games=games, picks=picks) if picks_revealed else None
    )
    return WeeklyLeaderboardRead(
        week=WeekLabelRead(week_number=week.week_number, season_number=week.season),
        standings=standings,
        night_games=[
            GameLabelRead(game_id=game.id, away_team=game.away_team, home_team=game.home_team)
            for game in night_games
        ],
        picks_revealed=picks_revealed,
        outcome_scenarios_available=bool(_outcome_scenario_games(db, week=week)),
        impactful_games=(
            None
            if impactful is None
            else [
                GameLabelRead(game_id=g.id, away_team=g.away_team, home_team=g.home_team)
                for g in impactful
            ]
        ),
    )


def get_weekly_outcome_scenarios(
    db: Session, *, league: League, week_number: int
) -> OutcomeScenariosRead:
    """Project first through third for the four possible SNF/MNF outcomes."""
    week = _get_week(db, league, week_number)
    if weeks_service.get_current_week(db).id != week.id:
        raise NotFoundError("Outcome scenarios are only available for the current week.")
    games = _outcome_scenario_games(db, week=week)
    if not games:
        raise NotFoundError("Outcome scenarios are not available yet.")

    results = weekly_result_repository.list_by_league_and_week(
        db, league_id=league.id, week_id=week.id
    )
    submitted_user_ids = picks_service.list_submitted_user_ids(db, week_id=week.id)
    results = [result for result in results if result.user_id in submitted_user_ids]
    if not results:
        raise NotFoundError(f"Week {week.week_number} has no leaderboard data.")
    picks = pick_repository.list_by_week_and_users(
        db,
        week_id=week.id,
        user_ids={result.user_id for result in results if result.user_id is not None},
    )
    sunday_game, monday_game = games
    return OutcomeScenariosRead(
        sunday_game=GameLabelRead(
            game_id=sunday_game.id,
            away_team=sunday_game.away_team,
            home_team=sunday_game.home_team,
        ),
        monday_game=GameLabelRead(
            game_id=monday_game.id,
            away_team=monday_game.away_team,
            home_team=monday_game.home_team,
        ),
        scenarios=_outcome_scenarios(results=results, games=games, picks=picks),
    )


def get_what_if(
    db: Session, *, league: League, week_number: int, winners: dict[uuid.UUID, str]
) -> WhatIfRead:
    """Re-rank the week as if each unfinished game in `winners` went that way.

    Read-only: nothing is stored. Games that went final keep their real result, so a stale
    pick for one is ignored rather than rejected.
    """
    week = _get_week(db, league, week_number)
    games = nfl_game_repository.get_by_week_id(db, week.id)
    if not games or min(game.kickoff_time for game in games) > datetime.now(timezone.utc):
        raise NotFoundError("What-if scenarios open once the week's first game kicks off.")
    games_by_id = {game.id: game for game in games}
    for game_id, team in winners.items():
        game = games_by_id.get(game_id)
        if game is None:
            raise ValidationError("That game is not part of this week.")
        if team not in (game.away_team, game.home_team):
            raise ValidationError(f"{team} is not playing in {game.away_team} at {game.home_team}.")

    results = weekly_result_repository.list_by_league_and_week(
        db, league_id=league.id, week_id=week.id
    )
    submitted_user_ids = picks_service.list_submitted_user_ids(db, week_id=week.id)
    results = [result for result in results if result.user_id in submitted_user_ids]
    if not results:
        raise NotFoundError(f"Week {week.week_number} has no leaderboard data.")
    picks = pick_repository.list_by_week_and_users(
        db,
        week_id=week.id,
        user_ids={result.user_id for result in results if result.user_id is not None},
    )
    pick_by_user_game = {
        (pick.user_id, pick.game_id): pick for pick in picks if pick.voided_at is None
    }
    # ponytail: tie games (nobody scores) can't be chosen, as in _exact_eliminated_user_ids.
    unresolved = sorted(
        (game for game in games if game.game_status not in _TERMINAL_STATUSES),
        key=lambda game: game.kickoff_time,
    )
    outcomes = [(game, winners[game.id]) for game in unresolved if game.id in winners]
    baseline = {
        user_id: rank for user_id, _, rank, _ in _projected_ranks(results, pick_by_user_game, [])
    }
    impactful = _impactful_games(results=results, games=games, picks=picks) or []
    return WhatIfRead(
        week=WeekLabelRead(week_number=week.week_number, season_number=week.season),
        games=[
            WhatIfGameRead(
                game_id=game.id,
                away_team=game.away_team,
                home_team=game.home_team,
                status=game.game_status.value,
                is_impactful=game in impactful,
            )
            for game in unresolved
        ],
        standings=[
            WhatIfMemberRead(
                member_id=user_id,
                member_name=name,
                points=points,
                rank=rank,
                baseline_rank=baseline[user_id],
            )
            for user_id, name, rank, points in _projected_ranks(
                results, pick_by_user_game, outcomes
            )
        ],
    )


def get_season_standings(
    db: Session, *, league: League, season: int | None = None
) -> SeasonStandingsRead:
    target_season = season if season is not None else league.season
    results = season_result_repository.list_by_league_and_season(
        db, league_id=league.id, season=target_season
    )
    standings = _ranked_members(results, season=True)
    # SeasonResult stores points and placements, but no pick record. Aggregate
    # the same completed weeks used by season scoring instead of returning 0-0.
    rows = db.execute(
        select(
            WeeklyResult.user_id,
            WeeklyResult.week_id,
            WeeklyResult.correct_picks,
            WeeklyResult.incorrect_picks,
            WeeklyResult.total_points,
        )
        .join(NflWeek, WeeklyResult.week_id == NflWeek.id)
        .where(
            WeeklyResult.league_id == league.id,
            NflWeek.season == target_season,
            NflWeek.status == WeekStatus.COMPLETE,
            NflWeek.week_number <= LAST_REGULAR_SEASON_WEEK,
        )
    ).all()
    # A week counts as played only when the member had an official entry for it: a formal
    # submission or a complete card, the same rule the weekly leaderboard uses. Every member
    # gets a WeeklyResult row whether or not they picked, so the rows alone overcount.
    entered_by_week = {
        week_id: picks_service.list_submitted_user_ids(db, week_id=week_id)
        for week_id in {row.week_id for row in rows}
    }
    records_by_user: dict[uuid.UUID, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
    for row in rows:
        record = records_by_user[row.user_id]
        record[0] += row.correct_picks or 0
        record[1] += row.incorrect_picks or 0
        if row.user_id in entered_by_week[row.week_id]:
            record[2] += 1
            record[3] += row.total_points or 0
    for member in standings:
        (
            member.correct_picks,
            member.incorrect_picks,
            member.weeks_played,
            member.weeks_played_points,
        ) = records_by_user.get(member.member_id, (0, 0, 0, 0))
    if not standings:
        raise NotFoundError(f"Season {target_season} has no standings data.")
    return SeasonStandingsRead(season=target_season, standings=standings)


def _week_revealed() -> ColumnElement[bool]:
    """Week is scored final, or its first game has kicked off (picks are locked/revealed)."""
    started = aliased(NflGame)
    return or_(
        NflWeek.status == WeekStatus.COMPLETE,
        exists().where(
            started.week_id == NflWeek.id,
            started.kickoff_time <= datetime.now(timezone.utc),
        ),
    )


def get_pick_breakdown(db: Session, *, league: League, viewer_id: uuid.UUID) -> PickBreakdownRead:
    membership = league_member_repository.get_by_league_and_user(db, league.id, viewer_id)
    if membership is None:
        raise NotFoundError("You are not a member of the active league.")

    completed_weeks = list(
        db.execute(
            select(NflWeek)
            .where(NflWeek.season == league.season, _week_revealed())
            .order_by(NflWeek.week_number)
        ).scalars()
    )
    game_rows = db.execute(
        select(
            NflWeek.week_number,
            NflGame.id,
            NflGame.away_team,
            NflGame.home_team,
            NflGame.away_record,
            NflGame.home_record,
        )
        .select_from(NflGame)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .where(
            NflWeek.season == league.season,
            _week_revealed(),
        )
        .order_by(NflWeek.week_number, NflGame.kickoff_time)
    ).all()
    team_rows = db.execute(
        select(
            NflWeek.week_number,
            NflGame.id,
            Pick.picked_team,
            func.count(distinct(Pick.user_id)),
        )
        .select_from(Pick)
        .join(NflGame, Pick.game_id == NflGame.id)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .join(LeagueMember, LeagueMember.user_id == Pick.user_id)
        .where(
            LeagueMember.league_id == league.id,
            NflWeek.season == league.season,
            _week_revealed(),
        )
        .group_by(NflWeek.week_number, NflGame.id, Pick.picked_team)
        .order_by(NflWeek.week_number, NflGame.id, Pick.picked_team)
    ).all()
    confidence_rows = db.execute(
        select(NflWeek.week_number, NflGame.id, Pick.confidence_value)
        .select_from(Pick)
        .join(NflGame, Pick.game_id == NflGame.id)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .join(LeagueMember, LeagueMember.user_id == Pick.user_id)
        .where(
            LeagueMember.league_id == league.id,
            NflWeek.season == league.season,
            _week_revealed(),
        )
        .order_by(NflWeek.week_number, NflGame.id, Pick.confidence_value)
    ).all()

    team_counts_by_game: dict[uuid.UUID, dict[str, int]] = defaultdict(dict)
    for _, game_id, team, user_count in team_rows:
        team_counts_by_game[game_id][team] = user_count
    confidences_by_game: dict[uuid.UUID, list[int]] = defaultdict(list)
    for _, game_id, confidence in confidence_rows:
        confidences_by_game[game_id].append(confidence)

    games_by_week: dict[int, list[GamePickBreakdownRead]] = defaultdict(list)
    for week_number, game_id, away_team, home_team, away_record, home_record in game_rows:
        confidences = sorted(confidences_by_game[game_id])
        median_confidence: float | None = None
        if confidences:
            middle = len(confidences) // 2
            if len(confidences) % 2:
                median_confidence = float(confidences[middle])
            else:
                median_confidence = (confidences[middle - 1] + confidences[middle]) / 2
        counts = team_counts_by_game[game_id]
        games_by_week[week_number].append(
            GamePickBreakdownRead(
                game_id=game_id,
                away_team=away_team,
                home_team=home_team,
                away_record=away_record,
                home_record=home_record,
                median_confidence=median_confidence,
                team_counts=[
                    TeamPickCountRead(team=away_team, user_count=counts.get(away_team, 0)),
                    TeamPickCountRead(team=home_team, user_count=counts.get(home_team, 0)),
                ],
            )
        )

    return PickBreakdownRead(
        season=league.season,
        weeks=[
            WeeklyPickBreakdownRead(
                week_number=week.week_number,
                games=games_by_week[week.week_number],
            )
            for week in completed_weeks
        ],
    )


def get_game_picks(
    db: Session, *, league: League, viewer_id: uuid.UUID, game_id: uuid.UUID
) -> GamePicksRead:
    """Every league member's pick for one locked-week game, for the leaderboard's
    per-game "View Picks" modal."""
    membership = league_member_repository.get_by_league_and_user(db, league.id, viewer_id)
    if membership is None:
        raise NotFoundError("You are not a member of the active league.")

    game = db.execute(
        select(NflGame)
        .join(NflWeek, NflGame.week_id == NflWeek.id)
        .where(
            NflGame.id == game_id,
            NflWeek.season == league.season,
            _week_revealed(),
        )
    ).scalar_one_or_none()
    if game is None:
        raise NotFoundError("This game's picks aren't available yet.")

    rows = db.execute(
        select(Pick, LeagueMember)
        .join(LeagueMember, LeagueMember.user_id == Pick.user_id)
        .where(
            Pick.game_id == game.id,
            LeagueMember.league_id == league.id,
            Pick.voided_at.is_(None),
        )
        .order_by(Pick.confidence_value.desc())
    ).all()

    return GamePicksRead(
        game_id=game.id,
        away_team=game.away_team,
        home_team=game.home_team,
        picks=[
            GamePickDetailRead(
                member_name=member.user.display_name,
                team=pick.picked_team,
                confidence=pick.confidence_value,
                is_correct=(pick.points_earned > 0) if pick.points_earned is not None else None,
            )
            for pick, member in rows
        ],
    )
