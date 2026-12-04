"""Tests for the scheduled job bodies that the tick endpoint runs."""

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.jobs import nfl_schedule
from app.models import LeagueMember, NflGame, NflWeek, Pick, ReminderPreference, User
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.services import league_service


def _make_user(db_session: Session, label: str) -> User:
    suffix = uuid.uuid4().hex
    user = User(
        google_id=f"reminder-{label}-{suffix}",
        email=f"reminder-{label}-{suffix}@example.com",
        display_name=f"Reminder {label}",
    )
    db_session.add(user)
    db_session.flush()
    return user


def test_weekly_reminders_target_incomplete_members_and_are_idempotent(
    db_session: Session, monkeypatch
) -> None:
    owner = _make_user(db_session, "owner")
    incomplete = _make_user(db_session, "incomplete")
    disabled = _make_user(db_session, "disabled")
    complete = _make_user(db_session, "complete")
    league = league_service.create_league(
        db_session, owner=owner, name="Reminder Test League", season=2026
    )
    db_session.add_all(
        [
            LeagueMember(league_id=league.id, user_id=incomplete.id, role=LeagueRole.MEMBER),
            LeagueMember(league_id=league.id, user_id=disabled.id, role=LeagueRole.MEMBER),
            LeagueMember(league_id=league.id, user_id=complete.id, role=LeagueRole.MEMBER),
        ]
    )
    now = datetime.now(timezone.utc)
    week = NflWeek(
        season=league.season,
        week_number=1,
        start_date=now - timedelta(days=1),
        end_date=now + timedelta(days=7),
        status=WeekStatus.REGULAR,
    )
    db_session.add(week)
    db_session.flush()
    games = [
        NflGame(
            week_id=week.id,
            espn_game_id=f"reminder-game-{uuid.uuid4().hex}-{index}",
            kickoff_time=now + timedelta(days=index),
            away_team=f"AW{index}",
            home_team=f"HM{index}",
            game_status=GameStatus.SCHEDULED,
        )
        for index in (1, 2)
    ]
    db_session.add_all(games)
    db_session.flush()
    db_session.add(
        ReminderPreference(user_id=disabled.id, email_enabled=False, weekly_reminder=True)
    )
    db_session.add_all(
        [
            Pick(
                user_id=user.id,
                game_id=game.id,
                picked_team=game.home_team,
                confidence_value=index,
            )
            for user in (owner, complete)
            for index, game in enumerate(games, start=1)
        ]
    )
    sent: list[dict[str, object]] = []
    monkeypatch.setattr(
        nfl_schedule,
        "send_weekly_reminder",
        lambda **kwargs: sent.append(kwargs),
    )

    assert nfl_schedule.send_weekly_reminders(db_session) == 1
    assert nfl_schedule.send_weekly_reminders(db_session) == 0
    assert [message["to"] for message in sent] == [incomplete.email]
    # The job hands over the readable Chicago-time deadline, not a raw ISO timestamp.
    deadline = str(sent[0]["deadline"])
    assert deadline == nfl_schedule._friendly_deadline(min(g.kickoff_time for g in games))
    assert deadline.endswith(("CST", "CDT"))


def test_weekly_report_emails_commissioners_once_per_completed_week(
    db_session: Session, monkeypatch
) -> None:
    owner = _make_user(db_session, "owner")
    member = _make_user(db_session, "member")
    league = league_service.create_league(
        db_session, owner=owner, name="Report Test League", season=2026
    )
    db_session.add(LeagueMember(league_id=league.id, user_id=member.id, role=LeagueRole.MEMBER))
    now = datetime.now(timezone.utc)
    complete_week = NflWeek(
        season=league.season,
        week_number=1,
        start_date=now - timedelta(days=8),
        end_date=now - timedelta(days=1),
        status=WeekStatus.COMPLETE,
    )
    db_session.add(complete_week)
    db_session.flush()
    game = NflGame(
        week_id=complete_week.id,
        espn_game_id=f"report-game-{uuid.uuid4().hex}",
        kickoff_time=now - timedelta(days=7),
        away_team="BUF",
        home_team="KC",
        home_score=21,
        away_score=14,
        winning_team="KC",
        game_status=GameStatus.FINAL,
    )
    db_session.add(game)
    db_session.flush()
    db_session.add(
        Pick(
            user_id=owner.id,
            game_id=game.id,
            picked_team="KC",
            confidence_value=1,
            points_earned=1,
        )
    )
    db_session.commit()

    sent: list[dict[str, object]] = []
    monkeypatch.setattr(nfl_schedule, "send_email", lambda **kwargs: sent.append(kwargs))

    assert nfl_schedule.send_weekly_report(db_session) == 1
    assert nfl_schedule.send_weekly_report(db_session) == 0
    assert [message["to"] for message in sent] == [owner.email]
    assert "Week 1" in str(sent[0]["subject"])
    assert "BUF" in str(sent[0]["html"])
    assert "NFL Confidence member usage" in str(sent[0]["html"])  # usage rides in the same email


def test_weekly_report_still_sends_when_the_usage_section_fails(
    db_session: Session, monkeypatch
) -> None:
    owner = _make_user(db_session, "owner")
    league = league_service.create_league(
        db_session, owner=owner, name="Report Test League", season=2026
    )
    now = datetime.now(timezone.utc)
    db_session.add(
        NflWeek(
            season=league.season,
            week_number=1,
            start_date=now - timedelta(days=8),
            end_date=now - timedelta(days=1),
            status=WeekStatus.COMPLETE,
        )
    )
    db_session.commit()
    sent: list[dict[str, object]] = []
    monkeypatch.setattr(nfl_schedule, "send_email", lambda **kwargs: sent.append(kwargs))
    monkeypatch.setattr(nfl_schedule, "usage_section_html", lambda db: "")

    assert nfl_schedule.send_weekly_report(db_session) == 1
    assert "member usage" not in str(sent[0]["html"])


def test_weekly_report_is_skipped_when_no_week_has_completed(
    db_session: Session, monkeypatch
) -> None:
    owner = _make_user(db_session, "owner")
    league_service.create_league(db_session, owner=owner, name="Quiet League", season=2026)
    sent: list[dict[str, object]] = []
    monkeypatch.setattr(nfl_schedule, "send_email", lambda **kwargs: sent.append(kwargs))

    assert nfl_schedule.send_weekly_report(db_session) == 0
    assert sent == []  # a quiet week sends nothing, usage section included


def test_a_failed_reminder_send_never_re_emails_members_already_sent(
    db_session: Session, monkeypatch
) -> None:
    owner = _make_user(db_session, "owner")
    first = _make_user(db_session, "first")
    second = _make_user(db_session, "second")
    league = league_service.create_league(
        db_session, owner=owner, name="Partial Failure League", season=2026
    )
    db_session.add_all(
        [
            LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER)
            for user in (first, second)
        ]
    )
    now = datetime.now(timezone.utc)
    week = NflWeek(
        season=league.season,
        week_number=1,
        start_date=now - timedelta(days=1),
        end_date=now + timedelta(days=7),
        status=WeekStatus.REGULAR,
    )
    db_session.add(week)
    db_session.flush()
    db_session.add(
        NflGame(
            week_id=week.id,
            espn_game_id=f"partial-{uuid.uuid4().hex}",
            kickoff_time=now + timedelta(days=1),
            away_team="AW",
            home_team="HM",
            game_status=GameStatus.SCHEDULED,
        )
    )
    db_session.flush()
    sent: list[str] = []

    def fail_on_second(**kwargs: object) -> None:
        if len(sent) == 2:  # owner and one member went out; the third send fails
            raise RuntimeError("provider down")
        sent.append(str(kwargs["to"]))

    def run() -> int:
        # A fresh session per run, as in production (the tick's SessionLocal): a failed run's
        # uncommitted rows are discarded with its session.
        with Session(bind=db_session.get_bind(), join_transaction_mode="create_savepoint") as s:
            return nfl_schedule.send_weekly_reminders(s)

    monkeypatch.setattr(nfl_schedule, "send_weekly_reminder", fail_on_second)
    try:
        run()
    except RuntimeError:
        pass
    already = list(sent)
    retried: list[str] = []
    monkeypatch.setattr(
        nfl_schedule, "send_weekly_reminder", lambda **kw: retried.append(str(kw["to"]))
    )

    assert run() == 1
    assert len(retried) == 1 and retried[0] not in already
