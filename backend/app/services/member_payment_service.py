"""Commissioner workflows for weekly payment status and unpaid picks."""

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError
from app.core.playoffs import BUY_IN_WEEK, PLAYOFF_WEEKS, is_playoff_week
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.member_weekly_payment import MemberWeeklyPayment
from app.repositories import (
    league_member_repository,
    member_weekly_payment_repository,
    nfl_week_repository,
    pick_repository,
)
from app.services import picks_service, scoring_service, weeks_service

# Per-member league fee, confirmed with the commissioner (2026-09-24). Not
# stored on the league model — this league's dues have never varied, so a
# schema field would be speculative until a second league needs a different
# amount.
MEMBER_FEE_CENTS = 1000
_SECOND_PLACE_CENTS = 2000
_THIRD_PLACE_CENTS = 1000

# Below $60 the standard $20/$10 second/third split can't be subtracted from
# the pot without going negative, so the commissioner specified these payouts
# directly per submitted-member count (2026-09-24). $60+ (6+ submitted members)
# uses the standard formula below, which already continues this same pattern.
_SMALL_POT_SPLITS_CENTS: dict[int, tuple[int, int, int]] = {
    # submitted_member_count: (first, second, third)
    1: (1000, 0, 0),
    2: (2000, 0, 0),
    3: (2000, 1000, 0),
    4: (2000, 1000, 1000),
    5: (3000, 1000, 1000),
}


def prize_split_cents(entry_count: int) -> tuple[int, int, int]:
    """(first, second, third) place prizes for a pot of `entry_count` buy-ins."""
    if entry_count in _SMALL_POT_SPLITS_CENTS:
        return _SMALL_POT_SPLITS_CENTS[entry_count]
    if entry_count <= 0:
        return 0, 0, 0
    pot_cents = entry_count * MEMBER_FEE_CENTS
    return (
        max(pot_cents - _SECOND_PLACE_CENTS - _THIRD_PLACE_CENTS, 0),
        _SECOND_PLACE_CENTS,
        _THIRD_PLACE_CENTS,
    )


def _get_week(db: Session, *, league: League, week_number: int):
    # The playoffs have one buy-in for all four rounds, recorded on the Wild Card week.
    payment_week_number = BUY_IN_WEEK if is_playoff_week(week_number) else week_number
    week = nfl_week_repository.get_by_season_and_week(
        db, season=league.season, week_number=payment_week_number
    )
    if week is None:
        raise NotFoundError(f"Week {week_number} does not exist for this league's season.")
    return week


def _member_or_404(db: Session, *, league: League, user_id: uuid.UUID) -> LeagueMember:
    member = league_member_repository.get_by_league_and_user(db, league.id, user_id)
    if member is None:
        raise NotFoundError("League member not found.")
    return member


def list_payment_statuses(
    db: Session, *, league: League, week_number: int
) -> tuple[int, list[tuple[LeagueMember, MemberWeeklyPayment | None, int]]]:
    week = _get_week(db, league=league, week_number=week_number)
    members = league_member_repository.list_by_league(db, league.id)
    payments = {
        payment.user_id: payment
        for payment in member_weekly_payment_repository.list_by_league_and_week(
            db, league_id=league.id, week_id=week.id
        )
    }
    return week_number, [
        (
            member,
            payments.get(member.user_id),
            pick_repository.count_voided_by_user_and_week(
                db, user_id=member.user_id, week_id=week.id
            ),
        )
        for member in members
    ]


def mark_payment(
    db: Session,
    *,
    league: League,
    marked_by: uuid.UUID,
    user_id: uuid.UUID,
    week_number: int,
    is_paid: bool,
) -> None:
    _member_or_404(db, league=league, user_id=user_id)
    week = _get_week(db, league=league, week_number=week_number)
    payment = member_weekly_payment_repository.get_by_league_week_user(
        db, league_id=league.id, week_id=week.id, user_id=user_id
    )
    marked_at = datetime.now(timezone.utc)
    if payment is None:
        member_weekly_payment_repository.create(
            db,
            league_id=league.id,
            week_id=week.id,
            user_id=user_id,
            is_paid=is_paid,
            marked_at=marked_at,
            marked_by_user_id=marked_by,
        )
    else:
        payment.is_paid = is_paid
        payment.marked_at = marked_at
        payment.marked_by_user_id = marked_by
    db.commit()


def void_unpaid_picks(
    db: Session, *, league: League, week_number: int, voided_by: uuid.UUID
) -> tuple[int, int]:
    week = _get_week(db, league=league, week_number=week_number)
    members = league_member_repository.list_by_league(db, league.id)
    payments = {
        payment.user_id: payment
        for payment in member_weekly_payment_repository.list_by_league_and_week(
            db, league_id=league.id, week_id=week.id
        )
    }
    unpaid_user_ids = {
        member.user_id
        for member in members
        if not payments.get(member.user_id, None) or not payments[member.user_id].is_paid
    }
    if is_playoff_week(week_number):
        # An unpaid playoff buy-in voids every playoff pick, which also puts the member out.
        picks = [
            pick
            for pick in pick_repository.list_in_weeks(
                db, season=league.season, week_numbers=PLAYOFF_WEEKS
            )
            if pick.user_id in unpaid_user_ids
        ]
    else:
        picks = pick_repository.list_by_week_and_users(
            db, week_id=week.id, user_ids=unpaid_user_ids
        )
    now = datetime.now(timezone.utc)
    for pick in picks:
        if pick.voided_at is None:
            pick.voided_at = now
            pick.voided_by_user_id = voided_by
            pick.points_earned = None
    affected_user_ids: set[uuid.UUID] = set()
    voided_pick_count = 0
    for pick in picks:
        if pick.voided_at == now:
            affected_user_ids.add(pick.user_id)
            voided_pick_count += 1
    db.flush()
    for week_id in {pick.game.week_id for pick in picks} | {week.id}:
        scoring_service.score_week(db, league=league, week_id=week_id)
    return voided_pick_count, len(affected_user_ids)


@dataclass(frozen=True)
class LeaguePot:
    week_number: int
    locks_at: datetime | None
    is_visible: bool
    submitted_member_count: int
    pot_cents: int
    first_place_cents: int
    second_place_cents: int
    third_place_cents: int


def get_league_pot(db: Session, *, league: League) -> LeaguePot:
    """Current week's pot and prize split, from submitted-member counts and the
    current week's earliest kickoff — both already-authoritative data
    (`WeekSubmission`, `NflGame.kickoff_time`), not a separately stored pot
    value. A member counts if they submitted or autosaved a complete card (same
    rule as the leaderboard). Based on entries, not payment status.
    """
    week = weeks_service.get_current_week(db)
    # In the playoffs the pot is the one buy-in, counted from Wild Card entries.
    pot_week = week
    if is_playoff_week(week.week_number):
        pot_week = (
            nfl_week_repository.get_by_season_and_week(
                db, season=league.season, week_number=BUY_IN_WEEK
            )
            or week
        )
    _, statuses = picks_service.list_submission_statuses(
        db, league=league, week_number=pot_week.week_number
    )
    submitted_member_count = sum(
        1 for _, submission, _, has_complete_card in statuses if submission or has_complete_card
    )
    pot_cents = submitted_member_count * MEMBER_FEE_CENTS
    first_place_cents, second_place_cents, third_place_cents = prize_split_cents(
        submitted_member_count
    )

    locks_at = min((game.kickoff_time for game in pot_week.games), default=None)
    is_visible = locks_at is not None and locks_at <= datetime.now(timezone.utc)

    return LeaguePot(
        week_number=week.week_number,
        locks_at=locks_at,
        is_visible=is_visible,
        submitted_member_count=submitted_member_count,
        pot_cents=pot_cents,
        first_place_cents=first_place_cents,
        second_place_cents=second_place_cents,
        third_place_cents=third_place_cents,
    )
