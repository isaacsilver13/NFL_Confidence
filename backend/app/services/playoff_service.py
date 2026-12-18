"""Playoff pool standings: one result across the four rounds, with a top three.

Each member uses every confidence value from 1 to 13 once across the 13 playoff games.
Points are the values on correct picks. Ties are broken the way a regular week's are: most
correct picks, then the lowest value on a missed pick, then the closest Super Bowl total
points guess, then the closest total offense guess. A member who misses a round, or whose
picks were voided, is out and can't place. Everyone pays one buy-in for the playoffs, and the
prizes follow the weekly split.
"""

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError
from app.core.playoffs import (
    BUY_IN_WEEK,
    PLAYOFF_GAME_COUNT,
    PLAYOFF_MAX_POINTS,
    PLAYOFF_ROUNDS,
    PLAYOFF_WEEKS,
    SUPER_BOWL_WEEK,
)
from app.models.enums import GameStatus, WeekStatus
from app.models.league import League
from app.repositories import league_member_repository, nfl_week_repository, pick_repository
from app.schemas.leaderboard import PlayoffMemberRead, PlayoffRoundRead, PlayoffStandingsRead
from app.services import member_payment_service, picks_service, scoring_service

_LOST_STATUSES = {GameStatus.FINAL, GameStatus.CANCELLED}


@dataclass
class _Tally:
    points: int = 0
    correct: int = 0
    incorrect: int = 0
    highest_missed: int = 0
    lost_values: int = 0
    values_used: list[int] = field(default_factory=list)


def get_playoff_standings(
    db: Session, *, league: League, now: datetime | None = None
) -> PlayoffStandingsRead:
    now = now or datetime.now(timezone.utc)
    weeks = {
        week.week_number: week
        for week in nfl_week_repository.list_by_season(db, season=league.season)
        if week.week_number in PLAYOFF_ROUNDS
    }
    first_round = weeks.get(BUY_IN_WEEK)
    if first_round is None or not first_round.games:
        raise NotFoundError("The playoffs haven't started yet.")

    locks_at = {
        week.id: min(game.kickoff_time for game in week.games)
        for week in weeks.values()
        if week.games
    }
    rounds = [
        PlayoffRoundRead(
            week_number=week_number,
            label=label,
            game_count=game_count,
            is_imported=week_number in weeks,
            is_locked=week_number in weeks and locks_at.get(weeks[week_number].id, now) <= now,
            is_complete=week_number in weeks and weeks[week_number].status == WeekStatus.COMPLETE,
        )
        for week_number, (label, game_count) in PLAYOFF_ROUNDS.items()
    ]
    entrants = picks_service.playoff_entrant_ids(
        db, week=first_round, locks_at=locks_at[first_round.id]
    )
    entry_count = len(entrants)
    first_cents, second_cents, third_cents = member_payment_service.prize_split_cents(entry_count)
    result = PlayoffStandingsRead(
        season=league.season,
        total_games=PLAYOFF_GAME_COUNT,
        max_points=PLAYOFF_MAX_POINTS,
        entry_count=entry_count,
        pot_cents=entry_count * member_payment_service.MEMBER_FEE_CENTS,
        first_place_cents=first_cents,
        second_place_cents=second_cents,
        third_place_cents=third_cents,
        is_final=bool(rounds) and rounds[-1].is_complete,
        rounds=rounds,
    )
    if locks_at[first_round.id] > now:
        # Cards stay private until the Wild Card round locks.
        return result

    tallies = _tally_picks(db, league=league, locks_at=locks_at, now=now)
    out_reasons = picks_service.playoff_out_reasons(db, season=league.season, now=now)
    super_bowl = weeks.get(SUPER_BOWL_WEEK)
    distances = (
        scoring_service.mnf_distances(db, week_id=super_bowl.id) if super_bowl is not None else {}
    )
    members = {
        member.user_id: member
        for member in league_member_repository.list_by_league(db, league.id)
        if member.user_id in entrants
    }

    def sort_key(user_id: uuid.UUID) -> tuple:
        tally = tallies.get(user_id, _Tally())
        return (
            -tally.points,
            -tally.correct,
            tally.highest_missed,
            distances.get(user_id, scoring_service.NO_GUESS_DISTANCE),
        )

    eligible = sorted(
        (user_id for user_id in members if user_id not in out_reasons),
        key=lambda user_id: (sort_key(user_id), members[user_id].user.display_name),
    )
    prizes = {1: first_cents, 2: second_cents, 3: third_cents}
    standings: list[PlayoffMemberRead] = []
    previous_key: tuple | None = None
    rank = 0
    for position, user_id in enumerate(eligible, start=1):
        if sort_key(user_id) != previous_key:
            rank, previous_key = position, sort_key(user_id)
        standings.append(
            _member_read(
                members[user_id],
                tallies.get(user_id, _Tally()),
                rank=rank,
                payout_cents=prizes.get(rank, 0) if result.is_final else 0,
            )
        )
    for user_id in sorted(
        (user_id for user_id in members if user_id in out_reasons),
        key=lambda user_id: members[user_id].user.display_name,
    ):
        standings.append(
            _member_read(
                members[user_id], tallies.get(user_id, _Tally()), out_reason=out_reasons[user_id]
            )
        )
    result.standings = standings
    return result


def _tally_picks(
    db: Session, *, league: League, locks_at: dict[uuid.UUID, datetime], now: datetime
) -> dict[uuid.UUID, _Tally]:
    """Per-member points and records from playoff picks in rounds that have locked."""
    tallies: dict[uuid.UUID, _Tally] = {}
    for pick in pick_repository.list_active_in_weeks(
        db, season=league.season, week_numbers=PLAYOFF_WEEKS
    ):
        lock = locks_at.get(pick.game.week_id)
        if lock is None or lock > now:
            continue  # an open round's picks stay private
        tally = tallies.setdefault(pick.user_id, _Tally())
        tally.values_used.append(pick.confidence_value)
        game = pick.game
        if pick.points_earned is not None:
            tally.points += pick.points_earned
            if pick.points_earned > 0:
                tally.correct += 1
            else:
                tally.incorrect += 1
                tally.highest_missed = max(tally.highest_missed, pick.confidence_value)
        if game.game_status in _LOST_STATUSES and not pick.points_earned:
            tally.lost_values += pick.confidence_value
    return tallies


def _member_read(
    member,
    tally: _Tally,
    *,
    rank: int | None = None,
    payout_cents: int = 0,
    out_reason: str | None = None,
) -> PlayoffMemberRead:
    return PlayoffMemberRead(
        rank=rank,
        member_id=member.user_id,
        member_name=member.user.display_name,
        total_points=tally.points,
        correct_picks=tally.correct,
        incorrect_picks=tally.incorrect,
        max_points_possible=0 if out_reason else PLAYOFF_MAX_POINTS - tally.lost_values,
        values_used=sorted(tally.values_used),
        is_eligible=out_reason is None,
        out_reason=out_reason,
        payout_cents=payout_cents,
    )
