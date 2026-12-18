"""Business logic for validating and saving weekly confidence picks."""

import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError, ValidationError
from app.core.playoffs import (
    PLAYOFF_GAME_COUNT,
    PLAYOFF_WEEKS,
    confidence_max,
    is_playoff_week,
    week_label,
)
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.mnf_guess import MnfGuess
from app.models.nfl_game import NflGame
from app.models.nfl_week import NflWeek
from app.models.pick import Pick
from app.models.user import User
from app.models.week_submission import WeekSubmission
from app.repositories import (
    league_member_repository,
    mnf_guess_repository,
    nfl_game_repository,
    nfl_week_repository,
    pick_repository,
    week_submission_repository,
)
from app.schemas.nfl import HistoricalPickRead, HistoricalWeekRead, PickHistoryRead
from app.services import scoring_service, weeks_service


@dataclass(frozen=True)
class PickSubmission:
    game_id: uuid.UUID
    team: str
    confidence: int


def get_user_picks(db: Session, *, user: User) -> list[Pick]:
    week = weeks_service.get_pick_week(db)
    return pick_repository.list_by_user_and_week(db, user_id=user.id, week_id=week.id)


def get_user_pick_history(db: Session, *, user: User, league: League) -> PickHistoryRead:
    current_week = nfl_week_repository.get_current(
        db, season=league.season, at=datetime.now(timezone.utc)
    )
    picks = pick_repository.list_by_user_and_history_season(
        db,
        user_id=user.id,
        league_id=league.id,
        season=league.season,
        current_week_id=current_week.id if current_week is not None else None,
    )
    picks_by_week: dict[int, list[HistoricalPickRead]] = {}
    for pick in picks:
        game = pick.game
        if pick.voided_at is not None:
            outcome = "voided"
        elif pick.points_earned is None:
            outcome = "unscored"
        elif pick.points_earned > 0:
            outcome = "correct"
        else:
            outcome = "incorrect"
        picks_by_week.setdefault(game.week.week_number, []).append(
            HistoricalPickRead(
                id=pick.id,
                game_id=pick.game_id,
                away_team=game.away_team,
                home_team=game.home_team,
                kickoff=game.kickoff_time,
                status=game.game_status.value,
                team=pick.picked_team,
                confidence=pick.confidence_value,
                submitted_at=pick.submitted_at,
                winning_team=game.winning_team,
                is_tie=game.is_tie,
                points_earned=pick.points_earned,
                outcome=outcome,
                is_voided=pick.voided_at is not None,
            )
        )
    return PickHistoryRead(
        season=league.season,
        weeks=[
            HistoricalWeekRead(week_number=week_number, picks=week_picks)
            for week_number, week_picks in picks_by_week.items()
        ],
    )


def create_picks(
    db: Session,
    *,
    user: User,
    week_number: int,
    submissions: list[PickSubmission],
    voided_game_ids: list[uuid.UUID] | None = None,
    mnf_guess_points: int | None = None,
    mnf_guess_yards: int | None = None,
) -> list[Pick]:
    """Create or update confidence picks for the current week.

    All picks for a week lock together at the earliest kickoff among that week's
    games; there is no independent per-game lock.
    Confidence values must be unique across all active picks (locked + submitted editable).
    Allows partial card submission (subset of week's games).

    Args:
        db: Database session
        user: Current user
        week_number: NFL week number (must match current week)
        submissions: List of game picks to create/update
        voided_game_ids: Game IDs whose existing picks should be excluded from scoring

    Returns:
        List of saved Pick records

    Raises:
        ValidationError: If week doesn't match, game already kicked off, or confidence conflict
    """
    # Serialize a user's submission while allowing different users to proceed.
    pick_repository.lock_user(db, user_id=user.id)

    week = weeks_service.get_pick_week(db)
    if week.week_number != week_number:
        raise ValidationError("Picks must be submitted for the current NFL week.")

    games = nfl_game_repository.get_by_week_id(db, week.id)
    game_by_id = {game.id: game for game in games}

    # Validate submission format
    submitted_game_ids = [submission.game_id for submission in submissions]
    submitted_confidences = [submission.confidence for submission in submissions]
    voided_game_ids = list(voided_game_ids or [])
    submitted_game_id_set = set(submitted_game_ids)
    voided_game_id_set = set(voided_game_ids)

    if len(submitted_game_ids) != len(set(submitted_game_ids)):
        raise ValidationError("Each game may only be picked once per submission.")

    if len(voided_game_ids) != len(voided_game_id_set):
        raise ValidationError("Each game may only be voided once per submission.")

    if submitted_game_id_set & voided_game_id_set:
        raise ValidationError("A game cannot be submitted and voided in the same request.")

    max_value = confidence_max(week.week_number, len(games))
    if not all(1 <= c <= max_value for c in submitted_confidences):
        raise ValidationError(f"Confidence values must be between 1 and {max_value}.")

    # Check week-level lock: ALL picks lock when earliest game (first kickoff) occurs
    now = datetime.now(timezone.utc)
    earliest_kickoff = min((g.kickoff_time for g in games), default=None)

    if earliest_kickoff and earliest_kickoff <= now:
        raise ValidationError("Picks are locked after the earliest game has already kicked off.")

    # Validate all submission games exist in current week
    for submission in submissions:
        game = game_by_id.get(submission.game_id)
        if game is None:
            raise ValidationError(f"Game {submission.game_id} is not in the current week.")

    for game_id in voided_game_ids:
        if game_id not in game_by_id:
            raise ValidationError(f"Game {game_id} is not in the current week.")

    # Get all existing picks for this user/week
    existing_picks = pick_repository.list_by_user_and_week(db, user_id=user.id, week_id=week.id)
    existing_pick_by_game = {pick.game_id: pick for pick in existing_picks}

    # Validate uniqueness on the final active card. Voided and replaced picks do not
    # reserve their previous confidence value.
    final_confidences_by_game = {
        pick.game_id: pick.confidence_value
        for pick in existing_picks
        if pick.voided_at is None
        and pick.game_id not in submitted_game_id_set
        and pick.game_id not in voided_game_id_set
    }
    final_confidences_by_game.update(
        {submission.game_id: submission.confidence for submission in submissions}
    )
    all_confidences = list(final_confidences_by_game.values())

    # Check for confidence value conflicts
    if len(all_confidences) != len(set(all_confidences)):
        raise ValidationError(
            "Confidence values must be unique across all your picks (locked and submitted)."
        )
    if is_playoff_week(week.week_number):
        _check_playoff_card(db, user=user, week=week, confidences=all_confidences, now=now)

    # Validate team choices
    for submission in submissions:
        game = game_by_id.get(submission.game_id)
        if game is None:
            raise ValidationError("Every pick must reference a current-week game.")
        if submission.team not in {game.home_team, game.away_team}:
            raise ValidationError(f"{submission.team} is not a team in game {game.id}.")

    # Void invalid picks first, then create or repair the valid submissions.
    voided_at = datetime.now(timezone.utc)
    for game_id in voided_game_ids:
        pick = existing_pick_by_game.get(game_id)
        if pick is not None:
            pick.voided_at = voided_at
            pick.voided_by_user_id = user.id
            pick.points_earned = None

    saved_picks: list[Pick] = []
    for submission in submissions:
        pick = existing_pick_by_game.get(submission.game_id)
        if pick is None:
            pick = pick_repository.create(
                db,
                user_id=user.id,
                game_id=submission.game_id,
                picked_team=submission.team,
                confidence_value=submission.confidence,
            )
        else:
            pick.picked_team = submission.team
            pick.confidence_value = submission.confidence
            pick.voided_at = None
            pick.voided_by_user_id = None
            pick.points_earned = None
        saved_picks.append(pick)

    if mnf_guess_points is not None and mnf_guess_yards is not None:
        mnf_guess_repository.upsert(
            db, user_id=user.id, week_id=week.id, points=mnf_guess_points, yards=mnf_guess_yards
        )

    db.commit()
    for pick in saved_picks:
        db.refresh(pick)
    return saved_picks


def get_mnf_guess(db: Session, *, user: User, week_id: uuid.UUID) -> MnfGuess | None:
    return mnf_guess_repository.get(db, user_id=user.id, week_id=week_id)


def get_week_submission(db: Session, *, user: User, week_number: int) -> WeekSubmission | None:
    week = weeks_service.get_pick_week(db)
    if week.week_number != week_number:
        return None
    return week_submission_repository.get_by_user_and_week(db, user_id=user.id, week_id=week.id)


def submit_picks(
    db: Session,
    *,
    user: User,
    week_number: int,
    mnf_guess_points: int | None = None,
    mnf_guess_yards: int | None = None,
) -> WeekSubmission:
    """Formally submit the user's current draft as their official entry for the week.

    Requires a complete, conflict-free card (every game picked, confidence values
    1..N each used exactly once) and that the week hasn't locked yet. Calling this
    again before lock resubmits/overwrites the submission timestamp.
    """
    week = weeks_service.get_pick_week(db)
    if week.week_number != week_number:
        raise ValidationError("Picks must be submitted for the current NFL week.")

    games = nfl_game_repository.get_by_week_id(db, week.id)
    if not games:
        raise ValidationError("There are no games to submit picks for this week.")

    now = datetime.now(timezone.utc)
    earliest_kickoff = min(game.kickoff_time for game in games)
    if earliest_kickoff <= now:
        raise ValidationError("Picks are locked after the earliest game has already kicked off.")

    if mnf_guess_points is not None and mnf_guess_yards is not None:
        mnf_guess_repository.upsert(
            db, user_id=user.id, week_id=week.id, points=mnf_guess_points, yards=mnf_guess_yards
        )
    if scoring_service.tiebreak_game(week.week_number, games) is not None and (
        mnf_guess_repository.get(db, user_id=user.id, week_id=week.id) is None
    ):
        game_name = "Super Bowl" if is_playoff_week(week.week_number) else "Monday Night"
        raise ValidationError(f"Enter your {game_name} total points and total offense guesses.")

    picks = pick_repository.list_by_user_and_week(db, user_id=user.id, week_id=week.id)
    active_picks = [pick for pick in picks if pick.voided_at is None]
    if len(active_picks) != len(games):
        raise ValidationError(f"Submit requires a pick for all {len(games)} games.")

    confidence_values = sorted(pick.confidence_value for pick in active_picks)
    if is_playoff_week(week.week_number):
        if len(set(confidence_values)) != len(confidence_values) or not all(
            1 <= value <= PLAYOFF_GAME_COUNT for value in confidence_values
        ):
            raise ValidationError(
                f"Use a different value from 1 to {PLAYOFF_GAME_COUNT} on each game."
            )
        _check_playoff_card(db, user=user, week=week, confidences=confidence_values, now=now)
    elif confidence_values != list(range(1, len(games) + 1)):
        raise ValidationError(
            f"Confidence values must use each value from 1 to {len(games)} exactly once."
        )

    submission = week_submission_repository.upsert(db, user_id=user.id, week_id=week.id)
    db.commit()
    db.refresh(submission)
    return submission


def list_complete_card_user_ids(db: Session, *, week_id: uuid.UUID) -> set[uuid.UUID]:
    """Users whose saved picks form a complete, conflict-free card for the week.

    Autosave is the fallback for the Submit button: a member with a complete card counts
    as submitted even if they never pressed Submit.
    """
    games = nfl_game_repository.get_by_week_id(db, week_id)
    week = db.get(NflWeek, week_id)
    week_number = week.week_number if week is not None else 0
    complete = pick_repository.list_complete_user_ids_for_week(
        db,
        week_id=week_id,
        game_count=len(games),
        max_value=PLAYOFF_GAME_COUNT if is_playoff_week(week_number) else None,
    )
    if scoring_service.tiebreak_game(week_number, games) is None:
        return complete
    # The Monday Night guesses count as one more pick: no guesses, no complete card.
    guessed = {guess.user_id for guess in mnf_guess_repository.list_by_week(db, week_id=week_id)}
    locked = min(game.kickoff_time for game in games) <= datetime.now(timezone.utc)
    if locked and not guessed:
        # A week that locked before guesses existed: keep counting its complete cards.
        return complete
    return complete & guessed


def list_submitted_user_ids(db: Session, *, week_id: uuid.UUID) -> set[uuid.UUID]:
    """Users with an official entry for the week: a formal submission or a complete card.

    Submit is the formal entry, but a complete autosaved card counts too.
    """
    return week_submission_repository.list_user_ids_for_week(
        db, week_id=week_id
    ) | list_complete_card_user_ids(db, week_id=week_id)


def get_all_picks_for_week(
    db: Session, *, league: League, week_number: int | None = None
) -> tuple[NflWeek, list[NflGame], list[tuple[LeagueMember, list[Pick]]]]:
    """Every league member's picks for a week (default: the current week), once it has locked.

    Members without a submitted or complete card are left out, matching the leaderboard.
    Raises ValidationError while the week is still open, so members can't see
    each other's picks before the earliest kickoff.
    """
    if week_number is None:
        week = weeks_service.get_current_week(db)
    else:
        found = nfl_week_repository.get_by_season_and_week(
            db, season=league.season, week_number=week_number
        )
        if found is None:
            raise NotFoundError(f"Week {week_number} does not exist for this league's season.")
        week = found
    games = nfl_game_repository.get_by_week_id(db, week.id)
    if not games:
        raise ValidationError("There are no games to reveal picks for this week.")

    now = datetime.now(timezone.utc)
    earliest_kickoff = min(game.kickoff_time for game in games)
    if earliest_kickoff > now:
        raise ValidationError("Picks aren't revealed until the earliest game kicks off.")

    submitted_user_ids = list_submitted_user_ids(db, week_id=week.id)
    members = [
        member
        for member in league_member_repository.list_by_league(db, league.id)
        if member.user_id in submitted_user_ids
    ]
    all_picks = pick_repository.list_by_week_and_users(
        db, week_id=week.id, user_ids={member.user_id for member in members}
    )
    picks_by_user: dict[uuid.UUID, list[Pick]] = defaultdict(list)
    for pick in all_picks:
        if pick.voided_at is None:
            picks_by_user[pick.user_id].append(pick)

    return (
        week,
        games,
        [(member, picks_by_user.get(member.user_id, [])) for member in members],
    )


def list_submission_statuses(
    db: Session, *, league: League, week_number: int
) -> tuple[int, list[tuple[LeagueMember, WeekSubmission | None, int, bool]]]:
    """Per-member submission status for a week, for the commissioner's submitted-picks view."""
    week = nfl_week_repository.get_by_season_and_week(
        db, season=league.season, week_number=week_number
    )
    if week is None:
        raise NotFoundError(f"Week {week_number} does not exist for this league's season.")

    members = league_member_repository.list_by_league(db, league.id)
    submissions = {
        submission.user_id: submission
        for submission in week_submission_repository.list_by_week(db, week_id=week.id)
    }
    complete_user_ids = list_complete_card_user_ids(db, week_id=week.id)
    return week_number, [
        (
            member,
            submissions.get(member.user_id),
            pick_repository.count_active_by_user_and_week(
                db, user_id=member.user_id, week_id=week.id
            ),
            member.user_id in complete_user_ids,
        )
        for member in members
    ]


def used_playoff_confidences(
    db: Session, *, user_id: uuid.UUID, season: int, exclude_week_id: uuid.UUID | None = None
) -> dict[int, int]:
    """Confidence value -> playoff week number, for values this member has used in rounds
    other than `exclude_week_id`. Voided picks don't hold a value."""
    picks = pick_repository.list_active_in_weeks(
        db,
        season=season,
        week_numbers=PLAYOFF_WEEKS,
        user_id=user_id,
        exclude_week_id=exclude_week_id,
    )
    return {pick.confidence_value: pick.game.week.week_number for pick in picks}


def playoff_entrant_ids(
    db: Session, *, week: NflWeek, locks_at: datetime | None = None
) -> set[uuid.UUID]:
    """Members with an entry in a playoff round: an official entry, or picks voided after it locked.

    A member whose picks the commissioner voided still entered the round, so they stay in
    the playoff standings (marked out) instead of disappearing from them.
    """
    if locks_at is None:
        locks_at = min((game.kickoff_time for game in week.games), default=None)
    voided_after_lock = {
        pick.user_id
        for pick in pick_repository.list_in_weeks(
            db, season=week.season, week_numbers=(week.week_number,)
        )
        if pick.voided_at is not None and locks_at is not None and pick.voided_at >= locks_at
    }
    return list_submitted_user_ids(db, week_id=week.id) | voided_after_lock


def playoff_out_reasons(
    db: Session,
    *,
    season: int,
    before_week_number: int | None = None,
    now: datetime | None = None,
) -> dict[uuid.UUID, str]:
    """Members who are out of the playoff pool, with the reason, from rounds that have locked.

    Missing a round (no complete card when it locked) puts a member out for the rest of the
    playoffs, and so does a pick the commissioner voided after the round locked. Only rounds
    before `before_week_number` count when it is given.
    """
    now = now or datetime.now(timezone.utc)
    reasons: dict[uuid.UUID, str] = {}
    weeks = [
        week
        for week in nfl_week_repository.list_by_season(db, season=season)
        if is_playoff_week(week.week_number)
        and (before_week_number is None or week.week_number < before_week_number)
        and week.games
    ]
    locks_at = {week.id: min(game.kickoff_time for game in week.games) for week in weeks}
    locked_weeks = [week for week in weeks if locks_at[week.id] <= now]
    if not locked_weeks:
        return reasons

    for pick in pick_repository.list_in_weeks(
        db, season=season, week_numbers=tuple(week.week_number for week in locked_weeks)
    ):
        week_id = pick.game.week_id
        if pick.voided_at is not None and pick.voided_at >= locks_at[week_id]:
            reasons.setdefault(pick.user_id, "Picks voided")

    entrants: set[uuid.UUID] | None = None
    for week in sorted(locked_weeks, key=lambda w: w.week_number):
        submitted = playoff_entrant_ids(db, week=week, locks_at=locks_at[week.id])
        if entrants is None:
            entrants = set(submitted)
        for user_id in entrants - submitted:
            reasons.setdefault(user_id, f"Missed the {week_label(week.week_number)} round")
    return reasons


def playoff_out_reason_for(
    db: Session, *, user_id: uuid.UUID, season: int, week_number: int
) -> str | None:
    """Why this member can't pick in this playoff round, or None if they can."""
    if not is_playoff_week(week_number):
        return None
    reasons = playoff_out_reasons(db, season=season, before_week_number=week_number)
    if user_id in reasons:
        return reasons[user_id]
    if week_number != PLAYOFF_WEEKS[0]:
        first_round = nfl_week_repository.get_by_season_and_week(
            db, season=season, week_number=PLAYOFF_WEEKS[0]
        )
        if first_round is None or user_id not in list_submitted_user_ids(
            db, week_id=first_round.id
        ):
            return f"Missed the {week_label(PLAYOFF_WEEKS[0])} round"
    return None


def _check_playoff_card(
    db: Session, *, user: User, week: NflWeek, confidences: list[int], now: datetime
) -> None:
    """A playoff card may only use values not spent in earlier rounds, and only members
    still in the playoff pool may pick."""
    reason = playoff_out_reason_for(
        db, user_id=user.id, season=week.season, week_number=week.week_number
    )
    if reason is not None:
        raise ValidationError(f"You're out of the playoff pool: {reason.lower()}.")
    used = used_playoff_confidences(
        db, user_id=user.id, season=week.season, exclude_week_id=week.id
    )
    reused = sorted(value for value in set(confidences) if value in used)
    if reused:
        values = ", ".join(str(value) for value in reused)
        raise ValidationError(
            f"You already used {values} in an earlier round. Each value from 1 to "
            f"{PLAYOFF_GAME_COUNT} can be used once across the playoffs."
        )
