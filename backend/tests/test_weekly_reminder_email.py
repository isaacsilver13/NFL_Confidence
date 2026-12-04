"""Weekly picks reminder wording: plain language, singular/plural, readable deadline."""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.jobs.nfl_schedule import _friendly_deadline
from app.services.email_service import send_weekly_reminder


def _html_for(remaining: int) -> str:
    with patch("app.services.email_service.send_email") as mock_send:
        send_weekly_reminder(
            to="a@example.com",
            week_number=14,
            remaining_picks=remaining,
            deadline="Sunday, Dec 6 at 12:00 PM CST",
            picks_link="https://example.com/picks",
        )
    return mock_send.call_args.kwargs["html"]


@pytest.mark.parametrize(
    ("remaining", "phrase"),
    [(1, "1 pick</strong>"), (2, "2 picks</strong>"), (16, "16 picks</strong>")],
)
def test_pick_is_singular_only_for_one(remaining: int, phrase: str) -> None:
    html = _html_for(remaining)
    assert phrase in html
    assert "pick(s)" not in html


def test_reminder_is_plain_language() -> None:
    html = _html_for(3)
    assert "Week 14" in html
    assert "Sunday, Dec 6 at 12:00 PM CST" in html
    assert "T18:00" not in html and "season" not in html.lower()


@pytest.mark.parametrize(
    ("utc", "expected"),
    [
        ((2026, 12, 6, 18, 0), "Sunday, Dec 6 at 12:00 PM CST"),
        ((2026, 9, 13, 17, 0), "Sunday, Sep 13 at 12:00 PM CDT"),
        ((2026, 12, 7, 1, 5), "Sunday, Dec 6 at 7:05 PM CST"),  # hour above 12, non-zero minutes
        ((2026, 12, 6, 6, 30), "Sunday, Dec 6 at 12:30 AM CST"),  # just after local midnight
    ],
)
def test_deadline_reads_in_chicago_time(
    monkeypatch: pytest.MonkeyPatch, utc: tuple[int, ...], expected: str
) -> None:
    # Pin the zone so a developer's SCHEDULER_TIMEZONE can't change the result.
    monkeypatch.setattr(
        "app.jobs.nfl_schedule.get_settings",
        lambda: SimpleNamespace(scheduler_timezone="America/Chicago"),
    )
    assert _friendly_deadline(datetime(*utc, tzinfo=timezone.utc)) == expected
