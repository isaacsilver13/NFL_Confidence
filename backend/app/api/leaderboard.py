"""Authenticated leaderboard, standings, and pick breakdown routes."""

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, Query
from sqlalchemy.orm import Session

from app.auth.dependencies import get_active_league_member, get_current_user
from app.core.responses import success
from app.db.session import get_db
from app.jobs import tick
from app.models.enums import WeekStatus
from app.models.league import League
from app.models.league_member import LeagueMember
from app.models.nfl_week import NflWeek
from app.models.user import User
from app.repositories import nfl_game_repository, nfl_week_repository
from app.schemas.leaderboard import WeekLabelRead, WhatIfRequest
from app.services import leaderboard_service, playoff_service, wrapped_service

router = APIRouter(prefix="/leaderboard", tags=["leaderboard"])


@router.get("/weeks")
def get_completed_weeks(
    include_started: bool = Query(False, alias="includeStarted"),
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    weeks = nfl_week_repository.list_by_season(db, season=league.season)
    now = datetime.now(timezone.utc)

    def is_listed(week: NflWeek) -> bool:
        if week.status == WeekStatus.COMPLETE:
            return True
        # A week that has kicked off but isn't scored final yet (e.g. a stuck last game)
        # would otherwise vanish from the picker once it stops being the current week.
        return include_started and any(
            game.kickoff_time <= now for game in nfl_game_repository.get_by_week_id(db, week.id)
        )

    return success(
        [
            WeekLabelRead(week_number=week.week_number, season_number=week.season).model_dump(
                by_alias=True
            )
            for week in weeks
            if is_listed(week)
        ]
    )


@router.get("/week")
def get_weekly_leaderboard(
    background: BackgroundTasks,
    week: int | None = Query(None, ge=1, le=22),
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = leaderboard_service.get_weekly_leaderboard(db, league=league, week_number=week)
    tick.queue_live_sync(db, background)
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/week/{week_number}/outcome-scenarios")
def get_weekly_outcome_scenarios(
    week_number: int,
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = leaderboard_service.get_weekly_outcome_scenarios(
        db, league=league, week_number=week_number
    )
    return success(result.model_dump(mode="json", by_alias=True))


@router.post("/week/{week_number}/what-if")
def get_weekly_what_if(
    week_number: int,
    body: WhatIfRequest,
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    """Read-only projection: POST only to carry the chosen winners in a body."""
    league, member = league_member
    result = leaderboard_service.get_what_if(
        db, league=league, week_number=week_number, winners=body.winners
    )
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/season")
def get_season_standings(
    season: int | None = Query(None, ge=2000, le=2100),
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = leaderboard_service.get_season_standings(db, league=league, season=season)
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/playoffs")
def get_playoff_standings(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = playoff_service.get_playoff_standings(db, league=league)
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/pick-breakdown")
def get_pick_breakdown(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = leaderboard_service.get_pick_breakdown(db, league=league, viewer_id=current_user.id)
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/games/{game_id}/picks")
def get_game_picks(
    game_id: uuid.UUID,
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = leaderboard_service.get_game_picks(
        db, league=league, viewer_id=current_user.id, game_id=game_id
    )
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/wrapped/status")
def get_wrapped_status(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    league, member = league_member
    result = wrapped_service.get_status(db, league=league, member=member)
    return success(result.model_dump(mode="json", by_alias=True))


@router.get("/wrapped")
def get_my_wrapped(
    league_member: tuple[League, LeagueMember] = Depends(get_active_league_member),
    db: Session = Depends(get_db),
) -> dict:
    """The signed-in member's own season recap. There is no way to ask for another member's."""
    league, member = league_member
    result = wrapped_service.get_member_wrapped(db, league=league, member=member)
    return success(result.model_dump(mode="json", by_alias=True))
