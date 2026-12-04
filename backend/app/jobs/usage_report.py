"""The usage section of the weekly report: the last 7 days of member activity.

It rides inside the weekly commissioner report (see `app.jobs.nfl_schedule`), so it has no
schedule, recipients or delivery tracking of its own.
"""

import logging
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.services import usage_report_service

logger = logging.getLogger(__name__)

WINDOW_DAYS = 7


def usage_section_html(db: Session) -> str:
    """The section's HTML, or "" if it can't be built: it must never block the league report."""
    try:
        tz = get_settings().scheduler_timezone
        until = datetime.now(ZoneInfo(tz)).date()
        since = until - timedelta(days=WINDOW_DAYS)
        # Savepoint: a failed query would otherwise leave the caller's transaction aborted.
        with db.begin_nested():
            data = usage_report_service.collect(db, since, tz)
        return usage_report_service.render_section_html(data, since, until)
    except Exception:
        logger.exception("Usage section skipped from the weekly report")
        return ""
