"""Season wrapped emails: one email per member once the regular season is final.

Nothing calls this on a schedule. It runs only when someone runs it by hand with
`python -m scripts.run_job wrapped-emails --send`; without --send it only counts who
would get one. Each member gets at most one: a NotificationDelivery row records the send.
"""

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.playoffs import LAST_REGULAR_SEASON_WEEK
from app.db.session import SessionLocal
from app.models.notification_delivery import NotificationDelivery
from app.models.user import User
from app.repositories import league_repository, nfl_week_repository
from app.services import email_service, wrapped_service
from app.services.wrapped_email import render_wrapped_email

NOTIFICATION_TYPE = "season_wrapped"


@dataclass
class WrappedEmailRun:
    ready: int = 0
    sent: int = 0
    already_sent: int = 0
    reason: str = ""


def _run(db: Session, *, send: bool) -> WrappedEmailRun:
    league = league_repository.get_active(db)
    if league is None:
        return WrappedEmailRun(reason="No active league.")
    final_week = nfl_week_repository.get_by_season_and_week(
        db, season=league.season, week_number=LAST_REGULAR_SEASON_WEEK
    )
    recaps = wrapped_service.build_season_wrapped(db, league=league)
    if final_week is None or not recaps:
        return WrappedEmailRun(reason=f"Week {LAST_REGULAR_SEASON_WEEK} is not final yet.")
    already = set(
        db.execute(
            select(NotificationDelivery.user_id).where(
                NotificationDelivery.week_id == final_week.id,
                NotificationDelivery.notification_type == NOTIFICATION_TYPE,
            )
        ).scalars()
    )
    run = WrappedEmailRun(already_sent=sum(1 for r in recaps if r.member_id in already))
    app_url = get_settings().app_url
    for recap in recaps:
        if recap.member_id in already:
            continue
        user = db.get(User, recap.member_id)
        if user is None or not user.email:
            continue
        run.ready += 1
        if not send:
            continue
        subject, html = render_wrapped_email(recap, league_name=league.name, app_url=app_url)
        email_service.send_email(to=user.email, subject=subject, html=html)
        db.add(
            NotificationDelivery(
                user_id=user.id, week_id=final_week.id, notification_type=NOTIFICATION_TYPE
            )
        )
        db.commit()
        run.sent += 1
    return run


def send_season_wrapped_emails(db: Session | None = None, *, send: bool = False) -> WrappedEmailRun:
    if db is not None:
        return _run(db, send=send)
    with SessionLocal() as session:
        return _run(session, send=send)
