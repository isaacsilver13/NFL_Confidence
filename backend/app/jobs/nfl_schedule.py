"""Callable Monday schedule import job."""

import argparse
import logging
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.config import get_settings
from app.core.exceptions import NotFoundError
from app.core.playoffs import SUPER_BOWL_WEEK, expected_game_count, week_label
from app.db.session import SessionLocal
from app.integrations.espn import EspnGame
from app.integrations.nfl_data import fetch_schedule
from app.jobs.usage_report import usage_section_html
from app.models.nfl_game import NflGame
from app.models.notification_delivery import NotificationDelivery
from app.models.reminder_preference import ReminderPreference
from app.repositories import (
    league_member_repository,
    league_repository,
    nfl_game_repository,
    nfl_week_repository,
    pick_repository,
)
from app.services import report_service, scoring_service, weeks_service
from app.services.email_service import send_email, send_weekly_reminder
from app.services.nfl_schedule_service import import_games, sync_monday_night_offense

logger = logging.getLogger(__name__)


def run_schedule_import(*, season: int, week_number: int) -> int:
    games = fetch_schedule(season, week_number)
    with SessionLocal() as db:
        return import_games(db, games)


def run_current_week_sync(*, close_weeks: bool = True) -> int:
    """Import and recompute outcomes for every week that hasn't finished scoring yet.

    Syncing only the current week let a week get permanently orphaned if one
    game's final result didn't land before the calendar rolled into the next
    week (see `weeks_service.list_incomplete_weeks`). Looping over every
    incomplete week instead means a stuck week keeps getting re-checked on
    every run until it actually completes.
    """

    with SessionLocal() as db:
        league = league_repository.get_active(db)
        if league is None:
            logger.info("Skipping NFL sync because no active league exists")
            return 0
        weeks = weeks_service.list_incomplete_weeks(db, league=league)
        total_imported_games = 0
        for week in weeks:
            imported_games = import_games(db, fetch_schedule(league.season, week.week_number))
            sync_monday_night_offense(db, week_id=week.id)
            finalized_games = scoring_service.score_week(
                db, league=league, week_id=week.id, close_week=close_weeks
            )
            total_imported_games += imported_games
            logger.info(
                "NFL sync complete season=%s week=%s imported_games=%s finalized_games=%s",
                league.season,
                week.week_number,
                imported_games,
                finalized_games,
            )
        return total_imported_games


def run_live_score_sync() -> int:
    """The same sync during games, except that it never marks a week complete.

    Closing a week is permanent and stops its syncs, and the Monday Night yards that break ties
    are only published overnight. Closing minutes after the final whistle would lose them, so
    the overnight sync closes the week.
    """
    return run_current_week_sync(close_weeks=False)


_PLACEHOLDER_TEAMS = {"", "TBD", "TBA"}


def _set_matchups(games: list[EspnGame]) -> list[EspnGame]:
    """Games whose two teams are both known (not a TBD placeholder) and have a kickoff."""
    return [
        game
        for game in games
        if game.home_team.upper() not in _PLACEHOLDER_TEAMS
        and game.away_team.upper() not in _PLACEHOLDER_TEAMS
    ]


def run_next_week_import() -> int:
    """Import the next unimported week for the active league."""

    with SessionLocal() as db:
        league = league_repository.get_active(db)
        if league is None:
            logger.info("Skipping NFL schedule import because no active league exists")
            return 0
        weeks = nfl_week_repository.list_by_season(db, season=league.season)
        week_number = max((week.week_number for week in weeks), default=0) + 1
        if week_number > SUPER_BOWL_WEEK:
            logger.info("NFL schedule import skipped: the season's last round is imported")
            return 0
        games = fetch_schedule(league.season, week_number)
        expected = expected_game_count(week_number)
        if expected is not None and len(_set_matchups(games)) != expected:
            # A playoff round opens for picks only with its full slate of matchups.
            logger.info(
                "NFL playoff import waiting season=%s week=%s matchups_set=%s expected=%s",
                league.season,
                week_number,
                len(_set_matchups(games)),
                expected,
            )
            return 0
        imported_games = import_games(db, games)
        logger.info(
            "NFL schedule import complete season=%s week=%s imported_games=%s",
            league.season,
            week_number,
            imported_games,
        )
        return imported_games


def lock_expired_picks() -> int:
    """Stamp all picks once the active week's earliest kickoff has passed."""

    with SessionLocal() as db:
        league = league_repository.get_active(db)
        if league is None:
            return 0
        week = weeks_service.get_current_week(db)

        # Eager load picks to avoid N+1 queries
        games = list(
            db.execute(
                select(NflGame)
                .where(NflGame.week_id == week.id)
                .options(selectinload(NflGame.picks))
            ).scalars()
        )
        if not games:
            return 0
        deadline = min(game.kickoff_time for game in games)
        now = datetime.now(timezone.utc)
        if deadline > now:
            return 0
        locked = 0
        for game in games:
            for pick in game.picks:
                if pick.locked_at is None:
                    pick.locked_at = deadline
                    locked += 1
        db.commit()
        if locked:
            logger.info(
                "NFL picks locked season=%s week=%s count=%s",
                league.season,
                week.week_number,
                locked,
            )
        return locked


def _friendly_deadline(deadline: datetime) -> str:
    """e.g. 'Sunday, Dec 6 at 12:00 PM CST' in the league's timezone."""
    local = deadline.astimezone(ZoneInfo(get_settings().scheduler_timezone))
    return f"{local:%A, %b} {local.day} at {local.hour % 12 or 12}:{local:%M %p %Z}"


def _send_weekly_reminders(db: Session) -> int:
    league = league_repository.get_active(db)
    if league is None:
        return 0
    week = weeks_service.get_current_week(db)
    games = nfl_game_repository.get_by_week_id(db, week.id)
    if not games:
        return 0
    deadline = min(game.kickoff_time for game in games)
    members = league_member_repository.list_by_league(db, league.id)
    user_ids = [member.user_id for member in members]
    preferences = {
        preference.user_id: preference
        for preference in db.execute(
            select(ReminderPreference).where(ReminderPreference.user_id.in_(user_ids))
        ).scalars()
    }
    delivered = {
        user_id
        for user_id in db.execute(
            select(NotificationDelivery.user_id).where(
                NotificationDelivery.week_id == week.id,
                NotificationDelivery.notification_type == "weekly_picks_reminder",
            )
        ).scalars()
    }
    sent = 0
    for member in members:
        preference = preferences.get(member.user_id)
        if preference is not None and (
            not preference.email_enabled or not preference.weekly_reminder
        ):
            continue
        if member.user_id in delivered:
            continue
        picks = pick_repository.list_by_user_and_week(db, user_id=member.user_id, week_id=week.id)
        remaining = len(games) - len(picks)
        if remaining <= 0:
            continue
        send_weekly_reminder(
            to=member.user.email,
            week_number=week.week_number,
            remaining_picks=remaining,
            deadline=_friendly_deadline(deadline),
            picks_link=f"{get_settings().app_url.rstrip('/')}/picks",
        )
        db.add(
            NotificationDelivery(
                user_id=member.user_id,
                week_id=week.id,
                notification_type="weekly_picks_reminder",
            )
        )
        # Commit per recipient: if a later send fails, the slot is reclaimed and retried, and the
        # members already emailed must stay marked delivered rather than be emailed again.
        db.commit()
        sent += 1
    logger.info(
        "Weekly reminder run season=%s week=%s sent=%s",
        league.season,
        week.week_number,
        sent,
    )
    return sent


def send_weekly_reminders(db: Session | None = None) -> int:
    if db is not None:
        return _send_weekly_reminders(db)
    with SessionLocal() as session:
        return _send_weekly_reminders(session)


def _send_weekly_report(db: Session) -> int:
    league = league_repository.get_active(db)
    if league is None:
        return 0
    try:
        week = report_service.get_most_recently_completed_week(db, league=league)
    except NotFoundError:
        return 0

    commissioners = report_service.commissioners(db, league=league)
    if not commissioners:
        return 0

    already_sent = {
        user_id
        for user_id in db.execute(
            select(NotificationDelivery.user_id).where(
                NotificationDelivery.week_id == week.id,
                NotificationDelivery.notification_type == "weekly_report",
            )
        ).scalars()
    }
    pending = [c for c in commissioners if c.user_id not in already_sent]
    if not pending:
        return 0

    html = report_service.render_weekly_report_html(
        db,
        league=league,
        week_number=week.week_number,
        extra_html=usage_section_html(db),
    )
    subject = f"{league.name}: {week_label(week.week_number)} Report"
    for commissioner in pending:
        send_email(to=commissioner.user.email, subject=subject, html=html)
        db.add(
            NotificationDelivery(
                user_id=commissioner.user_id,
                week_id=week.id,
                notification_type="weekly_report",
            )
        )
        db.commit()  # per recipient, so a retry after a failed send never re-emails earlier ones
    logger.info(
        "Weekly report run season=%s week=%s recipients=%s",
        league.season,
        week.week_number,
        len(pending),
    )
    return len(pending)


def send_weekly_report(db: Session | None = None) -> int:
    if db is not None:
        return _send_weekly_report(db)
    with SessionLocal() as session:
        return _send_weekly_report(session)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--season", type=int, required=True)
    parser.add_argument("--week", type=int, required=True)
    args = parser.parse_args()
    imported = run_schedule_import(season=args.season, week_number=args.week)
    print(f"Imported {imported} games for {args.season} week {args.week}.")


if __name__ == "__main__":
    get_settings()
    main()
