"""Authenticated confidence-pick routes."""

import logging
import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.auth.dependencies import get_active_league_member, get_current_user
from app.core.playoffs import confidence_max, is_playoff_week
from app.core.responses import success
from app.db.session import get_db
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.pick import Pick
from app.models.user import User
from app.repositories import nfl_game_repository
from app.schemas.nfl import (
    AllPicksRead,
    GameRead,
    MemberPicksRead,
    PickRead,
    PicksCreateRequest,
    PicksSubmitRequest,
    WeekRead,
    WeekSubmissionRead,
)
from app.services import picks_service, scoring_service, weeks_service
from app.services.picks_service import PickSubmission

router = APIRouter(prefix="/picks", tags=["picks"])
logger = logging.getLogger(__name__)


def _score_now(db: Session, league: League, week_id: uuid.UUID) -> None:
    """Create the leaderboard rows now so a new entry shows up before the next sync.

    The picks are already saved; a scoring failure must not fail the request.
    """
    try:
        scoring_service.score_week(db, league=league, week_id=week_id)
    except Exception:
        db.rollback()
        logger.exception("Immediate scoring failed league=%s week=%s", league.id, week_id)


def _pick_read(pick: Pick) -> dict:
    return PickRead(
        id=pick.id,
        game_id=pick.game_id,
        team=pick.picked_team,
        confidence=pick.confidence_value,
        submitted_at=pick.submitted_at,
        voided_at=pick.voided_at,
        is_voided=pick.voided_at is not None,
    ).model_dump(by_alias=True)


@router.get("/current")
def get_current_picks(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    return success(
        [_pick_read(pick) for pick in picks_service.get_user_picks(db, user=current_user)]
    )


@router.get("/history")
def get_pick_history(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = picks_service.get_user_pick_history(db, user=current_user, league=league)
    return success(result.model_dump(mode="json", by_alias=True))


@router.post("")
def save_picks(
    body: PicksCreateRequest,
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    submissions = [
        PickSubmission(
            game_id=pick.game_id,
            team=pick.team,
            confidence=pick.confidence,
        )
        for pick in body.picks
    ]
    saved_picks = picks_service.create_picks(
        db,
        user=current_user,
        week_number=body.week,
        submissions=submissions,
        voided_game_ids=body.voided_game_ids,
        mnf_guess_points=body.mnf_guess_points,
        mnf_guess_yards=body.mnf_guess_yards,
    )
    result = success([_pick_read(pick) for pick in saved_picks])
    _score_now(db, league, weeks_service.get_pick_week(db).id)
    return result


@router.post("/submit")
def submit_picks(
    body: PicksSubmitRequest,
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    submission = picks_service.submit_picks(
        db,
        user=current_user,
        week_number=body.week,
        mnf_guess_points=body.mnf_guess_points,
        mnf_guess_yards=body.mnf_guess_yards,
    )
    result = success(
        WeekSubmissionRead(submitted_at=submission.submitted_at).model_dump(by_alias=True)
    )
    _score_now(db, league, submission.week_id)
    return result


@router.get("/card/current")
def get_current_card(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    """Get the current week's picks card: week + games + user's picks.

    Combines three separate queries into one round-trip to reduce latency
    on the picks page load.

    Returns:
        {
            week: Current NFL week,
            games: List of games for the current week,
            picks: User's picks for the current week
        }
    """
    league, member = league_member

    # The week members are picking for (next week once this week has locked)
    week = weeks_service.get_pick_week(db)
    week_data = WeekRead(
        id=week.id,
        season=week.season,
        week_number=week.week_number,
        start_date=week.start_date,
        end_date=week.end_date,
        status=week.status,
    ).model_dump(by_alias=True)

    # Get games for current week
    games = nfl_game_repository.get_by_week_id(db, week.id)
    games_data = [
        GameRead(
            id=game.id,
            away_team=game.away_team,
            home_team=game.home_team,
            kickoff=game.kickoff_time,
            status=game.game_status,
            venue_name=game.venue_name,
            venue_location=game.venue_location,
            spread_team=game.spread_team,
            spread=game.spread,
            away_score=game.away_score,
            home_score=game.home_score,
            winning_team=game.winning_team,
            is_tie=game.is_tie,
            away_record=game.away_record,
            home_record=game.home_record,
        ).model_dump(by_alias=True)
        for game in games
    ]

    # Get user's picks for current week
    user_picks = picks_service.get_user_picks(db, user=current_user)
    picks_data = [_pick_read(pick) for pick in user_picks]

    submission = picks_service.get_week_submission(
        db, user=current_user, week_number=week.week_number
    )
    guess = picks_service.get_mnf_guess(db, user=current_user, week_id=week.id)
    is_playoff = is_playoff_week(week.week_number)
    submission_data = WeekSubmissionRead(
        submitted_at=submission.submitted_at if submission else None,
        requires_mnf_guess=scoring_service.tiebreak_game(week.week_number, games) is not None,
        mnf_guess_points=guess.points if guess else None,
        mnf_guess_yards=guess.yards if guess else None,
        confidence_max=confidence_max(week.week_number, len(games)),
        used_confidences=(
            sorted(
                picks_service.used_playoff_confidences(
                    db, user_id=current_user.id, season=week.season, exclude_week_id=week.id
                )
            )
            if is_playoff
            else []
        ),
        playoff_out_reason=picks_service.playoff_out_reason_for(
            db, user_id=current_user.id, season=week.season, week_number=week.week_number
        ),
    ).model_dump(by_alias=True)

    return success(
        {
            "week": week_data,
            "games": games_data,
            "picks": picks_data,
            "submission": submission_data,
        }
    )


@router.get("/all/current")
def get_all_picks_current_week(
    week: int | None = Query(None, ge=1, le=22),
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    """Every league member's picks for a week (default: current), once it has locked."""
    league, member = league_member
    week_row, games, member_picks = picks_service.get_all_picks_for_week(
        db, league=league, week_number=week
    )
    return success(
        AllPicksRead(
            week=WeekRead(
                id=week_row.id,
                season=week_row.season,
                week_number=week_row.week_number,
                start_date=week_row.start_date,
                end_date=week_row.end_date,
                status=week_row.status,
            ),
            games=[
                GameRead(
                    id=game.id,
                    away_team=game.away_team,
                    home_team=game.home_team,
                    kickoff=game.kickoff_time,
                    status=game.game_status,
                    venue_name=game.venue_name,
                    venue_location=game.venue_location,
                    spread_team=game.spread_team,
                    spread=game.spread,
                    away_score=game.away_score,
                    home_score=game.home_score,
                    winning_team=game.winning_team,
                    is_tie=game.is_tie,
                    away_record=game.away_record,
                    home_record=game.home_record,
                )
                for game in games
            ],
            members=[
                MemberPicksRead(
                    user_id=league_member_entry.user_id,
                    display_name=league_member_entry.user.display_name,
                    picks=[
                        PickRead(
                            id=pick.id,
                            game_id=pick.game_id,
                            team=pick.picked_team,
                            confidence=pick.confidence_value,
                            submitted_at=pick.submitted_at,
                            voided_at=pick.voided_at,
                            is_voided=pick.voided_at is not None,
                        )
                        for pick in picks
                    ],
                )
                for league_member_entry, picks in member_picks
            ],
        ).model_dump(by_alias=True)
    )
