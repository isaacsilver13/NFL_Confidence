"""Import normalized ESPN schedule data into NFL game records."""

import logging
import uuid
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy.orm import Session

from app.core.playoffs import SUPER_BOWL_WEEK, is_playoff_week
from app.integrations.espn import EspnGame
from app.integrations.nfl_data import fetch_total_offense
from app.models.enums import GameStatus, WeekStatus
from app.models.nfl_week import NflWeek
from app.repositories import nfl_game_repository, nfl_week_repository
from app.services import scoring_service

logger = logging.getLogger(__name__)

_STATUS_MAP = {status.value: status for status in GameStatus}

# Games rarely run past ~4 hours even with overtime; padding the last
# kickoff by this much keeps the week's date window open long enough for
# that game to actually finish (and get synced) instead of closing at the
# moment it merely starts. `weeks_service.get_current_week` also falls back
# to the earliest non-complete week when this window closes too early, so
# this buffer is a second layer of defense, not the only guard.
_END_OF_WEEK_BUFFER = timedelta(hours=6)


# Alternate spellings of the same team across data sources.
_CANON = {"LA": "LAR", "WAS": "WSH"}


def _open_status(week_number: int) -> WeekStatus:
    if week_number == SUPER_BOWL_WEEK:
        return WeekStatus.SUPER_BOWL
    return WeekStatus.PLAYOFF if is_playoff_week(week_number) else WeekStatus.REGULAR


def import_games(db: Session, games: list[EspnGame]) -> int:
    if not games:
        return 0
    grouped: dict[tuple[int, int], list[EspnGame]] = {}
    for game in games:
        grouped.setdefault((game.season, game.week_number), []).append(game)

    imported = 0
    for (season, week_number), week_games in grouped.items():
        first_kickoff = min(game.kickoff_time for game in week_games)
        end_date = max(game.kickoff_time for game in week_games) + _END_OF_WEEK_BUFFER
        week = nfl_week_repository.get_by_season_and_week(
            db, season=season, week_number=week_number
        )
        if week is None:
            release_date = min(datetime.now(timezone.utc), first_kickoff)
            week = nfl_week_repository.create(
                db,
                season=season,
                week_number=week_number,
                start_date=release_date,
                end_date=end_date,
            )
            week.status = _open_status(week_number)
        else:
            week.start_date = min(week.start_date, first_kickoff)
            week.end_date = max(week.end_date, end_date)
            if week.status == WeekStatus.PRESEASON:
                week.status = _open_status(week_number)

        for imported_game in week_games:
            db_game = nfl_game_repository.get_by_espn_game_id(db, imported_game.espn_game_id)
            if db_game is None:
                db_game = nfl_game_repository.create(
                    db,
                    espn_game_id=imported_game.espn_game_id,
                    week_id=week.id,
                    kickoff_time=imported_game.kickoff_time,
                    home_team=imported_game.home_team,
                    away_team=imported_game.away_team,
                )
            # Keep the stored spelling of a team (LA/LAR, WAS/WSH) so picks still match.
            codes = {}
            for field in ("home_team", "away_team"):
                new_code = getattr(imported_game, field)
                old_code = getattr(db_game, field)
                codes[new_code] = (
                    old_code
                    if _CANON.get(old_code, old_code) == _CANON.get(new_code, new_code)
                    else new_code
                )
                setattr(db_game, field, codes[new_code])
            db_game.week_id = week.id
            db_game.kickoff_time = imported_game.kickoff_time
            db_game.venue_name = imported_game.venue_name
            db_game.venue_location = imported_game.venue_location
            db_game.spread = imported_game.spread
            db_game.away_record = imported_game.away_record
            db_game.home_record = imported_game.home_record
            spread_team = imported_game.spread_team
            db_game.spread_team = codes.get(spread_team, spread_team) if spread_team else None
            db_game.game_status = _STATUS_MAP[imported_game.game_status]
            db_game.home_score = imported_game.home_score
            db_game.away_score = imported_game.away_score
            winner = imported_game.winning_team
            db_game.winning_team = codes.get(winner, winner) if winner else None
            db_game.is_tie = imported_game.is_tie
            db_game.clock = imported_game.clock
            db_game.period = imported_game.period
            db_game.last_synced = datetime.now(timezone.utc)
            imported += 1
    db.commit()
    return imported


def import_schedule(
    db: Session,
    *,
    season: int,
    week_number: int,
    games: list[EspnGame],
) -> int:
    selected_games = [
        game for game in games if game.season == season and game.week_number == week_number
    ]
    return import_games(db, selected_games)


def sync_monday_night_offense(db: Session, *, week_id: uuid.UUID) -> None:
    """Store total yards for a final Monday Night game that lacks them. Failures are non-fatal:
    the yards tie-break just stays inactive until the next sync."""
    games = nfl_game_repository.get_by_week_id(db, week_id)
    week = db.get(NflWeek, week_id)
    if week is None:
        return
    game = scoring_service.tiebreak_game(week.week_number, games)
    if game is None or game.game_status != GameStatus.FINAL or game.total_offense_yards:
        return
    try:
        game.total_offense_yards = fetch_total_offense(game.espn_game_id)
    except (httpx.HTTPError, ValueError):
        logger.warning("Could not fetch total offense for game %s", game.espn_game_id)
        return
    db.commit()
