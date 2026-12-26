"""Extra score syncs while a game is being played, started by the tick or by an open app."""

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.auth.jwt import create_access_token
from app.core.config import get_settings
from app.jobs import nfl_schedule, tick
from app.models import NflGame, NflWeek, Pick, User, WeeklyResult
from app.models.enums import GameStatus, WeekStatus
from app.models.job_execution import JobExecution
from app.services import scoring_service
from tests.test_internal_tick import calls, executions  # noqa: F401

CHICAGO = ZoneInfo("America/Chicago")
# The Friday after Thanksgiving: a game day with no fixed-hour sync.
FRIDAY = datetime(2026, 11, 27, 15, 5, tzinfo=CHICAGO)


@pytest.fixture(autouse=True)
def live_sync_on(live_sync_off, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "live_sync_minutes", 10)
    monkeypatch.setattr(tick, "_live_slot_checked", None)


def add_game(
    db: Session,
    league,
    kickoff: datetime,
    *,
    status: GameStatus = GameStatus.SCHEDULED,
    week_status: WeekStatus = WeekStatus.REGULAR,
) -> NflGame:
    week = NflWeek(
        season=league.season,
        week_number=12,
        start_date=kickoff - timedelta(days=3),
        end_date=kickoff + timedelta(days=3),
        status=week_status,
    )
    db.add(week)
    db.flush()
    game = NflGame(
        week_id=week.id,
        espn_game_id=f"live-{uuid.uuid4().hex}",
        kickoff_time=kickoff,
        away_team="CHI",
        home_team="GB",
        game_status=status,
    )
    db.add(game)
    db.flush()
    return game


def add_run(db: Session, job_name: str, started_at: datetime, status: str = "success") -> None:
    db.add(JobExecution(job_name=job_name, started_at=started_at, status=status))
    db.flush()


def skip_overnight(db: Session, now: datetime) -> None:
    """The overnight sync already ran at 02:05, as on any normal day."""
    day = f"{now:%Y-%m-%d}"
    db.add(
        JobExecution(
            job_name="overnight_score_sync",
            slot_key=f"overnight_score_sync:{day}",
            started_at=now.replace(hour=2),
            status="success",
        )
    )
    db.flush()


def auth(user: User) -> dict[str, str]:
    token, _ = create_access_token(user.id)
    return {"Authorization": f"Bearer {token}"}


# --- when a live sync is due -------------------------------------------------------------


@pytest.mark.parametrize("status", [GameStatus.SCHEDULED, GameStatus.LIVE])
def test_due_from_kickoff_whatever_the_weekday(db_session, league_with_owner, status) -> None:
    add_game(db_session, league_with_owner, FRIDAY - timedelta(hours=1), status=status)

    slot = tick.due_live_sync(db_session, FRIDAY)

    # 15:05 in Chicago is 21:05 UTC, in the slot that starts at 21:00.
    assert slot is not None
    assert (slot.job_name, slot.key) == ("live_score_sync", "live_score_sync:2026-11-27T21:00Z")


def test_not_due_before_kickoff(db_session, league_with_owner) -> None:
    add_game(db_session, league_with_owner, FRIDAY + timedelta(minutes=1))
    assert tick.due_live_sync(db_session, FRIDAY) is None


@pytest.mark.parametrize("status", [GameStatus.FINAL, GameStatus.CANCELLED, GameStatus.POSTPONED])
def test_not_due_once_the_game_is_over_or_off(db_session, league_with_owner, status) -> None:
    add_game(db_session, league_with_owner, FRIDAY - timedelta(hours=1), status=status)
    assert tick.due_live_sync(db_session, FRIDAY) is None


def test_a_late_game_is_still_covered_after_midnight(db_session, league_with_owner) -> None:
    kickoff = datetime(2026, 11, 26, 19, 20, tzinfo=CHICAGO)
    add_game(db_session, league_with_owner, kickoff, status=GameStatus.LIVE)
    assert tick.due_live_sync(db_session, datetime(2026, 11, 27, 0, 40, tzinfo=CHICAGO))


def test_a_game_that_never_turns_final_stops_after_six_hours(db_session, league_with_owner) -> None:
    game = add_game(db_session, league_with_owner, FRIDAY, status=GameStatus.LIVE)
    assert tick.due_live_sync(db_session, game.kickoff_time + timedelta(hours=5, minutes=59))
    assert tick.due_live_sync(db_session, game.kickoff_time + timedelta(hours=6)) is None


def test_not_due_for_a_completed_week_no_league_or_when_turned_off(
    db_session, league_with_owner, monkeypatch
) -> None:
    game = add_game(db_session, league_with_owner, FRIDAY - timedelta(hours=1))
    assert tick.due_live_sync(db_session, FRIDAY)

    monkeypatch.setattr(get_settings(), "live_sync_minutes", 0)
    assert tick.due_live_sync(db_session, FRIDAY) is None
    monkeypatch.setattr(get_settings(), "live_sync_minutes", 10)

    game.week.status = WeekStatus.COMPLETE
    db_session.flush()
    assert tick.due_live_sync(db_session, FRIDAY) is None
    game.week.status = WeekStatus.REGULAR

    league_with_owner.is_active = False
    db_session.flush()
    assert tick.due_live_sync(db_session, FRIDAY) is None


@pytest.mark.parametrize(
    ("job_name", "status"),
    [
        ("manual_score_sync", "success"),
        ("sunday_score_sync", "running"),
        ("live_score_sync", "failed"),  # a source that is down is retried next slot, not at once
    ],
)
def test_any_score_sync_started_in_the_slot_covers_it(
    db_session, league_with_owner, job_name, status
) -> None:
    add_game(db_session, league_with_owner, FRIDAY - timedelta(hours=1))
    add_run(db_session, job_name, FRIDAY - timedelta(minutes=1), status)

    assert tick.due_live_sync(db_session, FRIDAY) is None
    assert tick.due_live_sync(db_session, FRIDAY + timedelta(minutes=10)) is not None


# --- started by the tick -----------------------------------------------------------------


def test_tick_syncs_a_friday_game_once_per_slot(
    db_session, league_with_owner, calls  # noqa: F811
) -> None:
    add_game(db_session, league_with_owner, FRIDAY - timedelta(hours=1))
    skip_overnight(db_session, FRIDAY)

    first = tick.run_tick(FRIDAY)
    second = tick.run_tick(FRIDAY + timedelta(minutes=1))

    assert ("live_score_sync", "success") in [(j["job"], j["status"]) for j in first["jobs"]]
    assert "live_score_sync" not in [j["job"] for j in second["jobs"]]
    assert calls["live_score_sync"] == 1


def test_tick_does_not_sync_twice_when_a_fixed_hour_sync_just_ran(
    db_session, league_with_owner, calls  # noqa: F811
) -> None:
    sunday = datetime(2026, 11, 29, 15, 5, tzinfo=CHICAGO)
    add_game(db_session, league_with_owner, sunday - timedelta(hours=1))

    tick.run_tick(sunday)

    assert calls["sunday_score_sync"] == 1
    assert "live_score_sync" not in calls


def test_tick_adds_nothing_on_a_day_without_games(
    db_session, league_with_owner, calls  # noqa: F811
) -> None:
    add_game(db_session, league_with_owner, FRIDAY + timedelta(days=2))
    tick.run_tick(FRIDAY)
    assert "live_score_sync" not in calls


# --- started by an open app --------------------------------------------------------------


@pytest.mark.parametrize("path", ["/api/v1/weeks/last-refreshed", "/api/v1/leaderboard/week"])
def test_an_open_app_starts_one_sync_per_slot(
    client, db_session, owner_user, league_with_owner, calls, path  # noqa: F811
) -> None:
    game = add_game(db_session, league_with_owner, datetime.now(timezone.utc) - timedelta(hours=1))
    # The leaderboard answers 404 until someone has a full card for the week.
    db_session.add(
        Pick(user_id=owner_user.id, game_id=game.id, picked_team="GB", confidence_value=1)
    )
    db_session.flush()
    scoring_service.score_week(db_session, league=league_with_owner, week_id=game.week_id)

    for _ in range(3):
        assert client.get(path, headers=auth(owner_user)).status_code == 200

    assert calls == {"live_score_sync": 1}
    [run] = executions(db_session)
    assert run.status == "success"


def test_an_open_app_starts_nothing_without_a_game_in_play(
    client, db_session, owner_user, league_with_owner, calls  # noqa: F811
) -> None:
    add_game(db_session, league_with_owner, datetime.now(timezone.utc) + timedelta(hours=1))
    client.get("/api/v1/weeks/last-refreshed", headers=auth(owner_user))
    assert calls == {}


def test_a_signed_out_request_starts_nothing(
    client, db_session, league_with_owner, calls  # noqa: F811
) -> None:
    add_game(db_session, league_with_owner, datetime.now(timezone.utc) - timedelta(hours=1))
    assert client.get("/api/v1/weeks/last-refreshed").status_code == 401
    assert calls == {}
    assert tick._live_slot_checked is None  # and does not use up the slot's check


def test_a_failing_live_sync_does_not_break_the_page(
    client, db_session, owner_user, league_with_owner, calls, monkeypatch  # noqa: F811
) -> None:
    def boom() -> int:
        raise RuntimeError("source is down")

    monkeypatch.setitem(tick.JOB_FUNCTIONS, "live_score_sync", boom)
    add_game(db_session, league_with_owner, datetime.now(timezone.utc) - timedelta(hours=1))

    response = client.get("/api/v1/weeks/last-refreshed", headers=auth(owner_user))

    assert response.status_code == 200
    [run] = executions(db_session)
    assert (run.status, run.error_message) == ("failed", "source is down")


def test_two_callers_at_once_run_the_sync_once(db_engine, monkeypatch) -> None:
    ran: list[int] = []
    monkeypatch.setattr(tick, "SessionLocal", lambda: Session(bind=db_engine))
    monkeypatch.setitem(tick.JOB_FUNCTIONS, "live_score_sync", lambda: ran.append(1) or 1)
    key = f"live_score_sync:{uuid.uuid4().hex}"
    barrier = Barrier(2)

    def call(_: int) -> str:
        barrier.wait(timeout=10)
        return tick.run_slot("live_score_sync", key)["status"]

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(call, range(2))) == ["skipped", "success"]
        assert len(ran) == 1
    finally:
        with Session(bind=db_engine) as db:
            db.execute(delete(JobExecution).where(JobExecution.slot_key == key))
            db.commit()


# --- closing the week --------------------------------------------------------------------


def test_live_sync_scores_the_last_game_but_leaves_closing_the_week_to_a_later_sync(
    db_session, owner_user, league_with_owner, monkeypatch
) -> None:
    game = add_game(
        db_session,
        league_with_owner,
        datetime.now(timezone.utc) - timedelta(hours=4),
        status=GameStatus.FINAL,
    )
    game.away_score, game.home_score, game.winning_team = 17, 24, "GB"
    db_session.add(
        Pick(user_id=owner_user.id, game_id=game.id, picked_team="GB", confidence_value=9)
    )
    db_session.commit()
    week = game.week
    monkeypatch.setattr(
        nfl_schedule,
        "SessionLocal",
        lambda: Session(bind=db_session.get_bind(), join_transaction_mode="create_savepoint"),
    )

    with (
        patch.object(nfl_schedule, "fetch_schedule", return_value=[]),
        patch.object(nfl_schedule, "import_games", return_value=0),
        patch.object(nfl_schedule, "sync_monday_night_offense"),
    ):
        for _ in range(3):  # repeated syncs never add points twice
            nfl_schedule.run_live_score_sync()
        db_session.refresh(week)
        assert week.status == WeekStatus.REGULAR
        result = db_session.query(WeeklyResult).filter_by(week_id=week.id).one()
        assert (result.total_points, result.weekly_rank) == (9, 1)

        nfl_schedule.run_current_week_sync()
        db_session.refresh(week)
        assert week.status == WeekStatus.COMPLETE
