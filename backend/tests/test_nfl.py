"""Tests for current NFL weeks, games, and confidence picks."""

import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy.orm import Session

from app.auth.jwt import create_access_token
from app.core.config import get_settings
from app.core.exceptions import NotFoundError
from app.models import JobExecution, League, LeagueMember, NflGame, NflWeek, Pick, User
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.repositories import league_repository, nfl_game_repository, nfl_week_repository
from app.services import league_service, picks_service, weeks_service


def _make_user(db_session: Session) -> User:
    suffix = uuid.uuid4().hex
    user = User(
        google_id=f"nfl-test-{suffix}",
        email=f"nfl-test-{suffix}@example.com",
        display_name="NFL Test User",
    )
    db_session.add(user)
    db_session.flush()
    return user


def _auth_header(user: User) -> dict[str, str]:
    access_token, _ = create_access_token(user.id)
    return {"Authorization": f"Bearer {access_token}"}


def _ensure_current_fixture(db_session: Session, user: User) -> tuple[NflWeek, list[NflGame]]:
    league = league_repository.get_active(db_session)
    if league is None:
        league = league_service.create_league(
            db_session, owner=user, name="NFL API Test League", season=2026
        )

    now = datetime.now(timezone.utc)
    week = nfl_week_repository.get_current(db_session, season=league.season, at=now)
    if week is None:
        week = nfl_week_repository.get_by_season_and_week(
            db_session, season=league.season, week_number=1
        )
        if week is None:
            week = nfl_week_repository.create(
                db_session,
                season=league.season,
                week_number=1,
                start_date=now - timedelta(days=1),
                end_date=now + timedelta(days=7),
            )
        else:
            week.start_date = now - timedelta(days=1)
            week.end_date = now + timedelta(days=7)
            week.status = WeekStatus.REGULAR

    games = nfl_game_repository.get_by_week_id(db_session, week.id)
    if not games:
        games = [
            nfl_game_repository.create(
                db_session,
                week_id=week.id,
                espn_game_id=f"nfl-api-test-{uuid.uuid4().hex}-{index}",
                kickoff_time=now + timedelta(days=index),
                home_team=home_team,
                away_team=away_team,
            )
            for index, (away_team, home_team) in enumerate((("BUF", "KC"), ("GB", "CHI")), start=1)
        ]
    db_session.commit()
    return week, games


def test_current_nfl_endpoints_and_pick_update(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)

    week_response = client.get("/api/v1/weeks/current", headers=headers)
    games_response = client.get("/api/v1/games/current", headers=headers)

    assert week_response.status_code == 200
    assert week_response.json()["data"]["weekNumber"] == week.week_number
    assert games_response.status_code == 200
    returned_games = games_response.json()["data"]
    assert [game["id"] for game in returned_games] == [str(game.id) for game in games]
    assert returned_games[0]["venueName"] is None
    assert returned_games[0]["spreadTeam"] is None
    assert returned_games[0]["spread"] is None
    assert returned_games[0]["kickoff"] <= returned_games[-1]["kickoff"]

    pick_payloads = [
        {"gameId": str(game.id), "team": game.home_team, "confidence": index}
        for index, game in enumerate(games, start=1)
    ]
    payload = {"week": week.week_number, "picks": pick_payloads}
    save_response = client.post("/api/v1/picks", json=payload, headers=headers)
    assert save_response.status_code == 200
    assert len(save_response.json()["data"]) == len(games)

    pick_payloads[0]["team"] = games[0].away_team
    update_response = client.post("/api/v1/picks", json=payload, headers=headers)
    assert update_response.status_code == 200
    assert db_session.query(Pick).filter_by(user_id=user.id).count() == len(games)


def test_current_games_include_live_clock_and_period(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    games[0].clock = "8:42"
    games[0].period = 2
    db_session.commit()

    games_response = client.get("/api/v1/games/current", headers=_auth_header(user))

    assert games_response.status_code == 200
    returned_games = {game["id"]: game for game in games_response.json()["data"]}
    live_game = returned_games[str(games[0].id)]
    assert live_game["clock"] == "8:42"
    assert live_game["period"] == 2
    # Games without a clock/period yet (e.g. still scheduled) report null rather
    # than a default value.
    assert returned_games[str(games[1].id)]["clock"] is None
    assert returned_games[str(games[1].id)]["period"] is None


def test_get_current_week_falls_back_to_earliest_incomplete_week(db_session: Session) -> None:
    """A week's `end_date` is derived from its last game's kickoff time, so the
    strict date-range lookup can stop matching before that game (or the
    week's scoring) has actually finished -- e.g. the moment Monday Night
    Football kicks off. `get_current_week` must still resolve that week (so
    it stays reachable for sync) rather than raising, as long as it hasn't
    reached WeekStatus.COMPLETE.
    """
    user = _make_user(db_session)
    league = league_service.create_league(
        db_session, owner=user, name="Fallback Test League", season=2026
    )
    now = datetime.now(timezone.utc)

    # Simulate the window having closed right after the last kickoff, before
    # that game (or scoring) actually finished.
    stuck_week = nfl_week_repository.create(
        db_session,
        season=league.season,
        week_number=1,
        start_date=now - timedelta(days=8),
        end_date=now - timedelta(hours=1),
    )
    stuck_week.status = WeekStatus.REGULAR
    db_session.commit()

    resolved = weeks_service.get_current_week(db_session)
    assert resolved.id == stuck_week.id

    # Once the week is actually complete, it must no longer be treated as
    # current -- the fallback should not resurrect a finished week forever.
    stuck_week.status = WeekStatus.COMPLETE
    db_session.commit()

    with pytest.raises(NotFoundError):
        weeks_service.get_current_week(db_session)


def test_list_incomplete_weeks_excludes_complete_weeks_regardless_of_current(
    db_session: Session,
) -> None:
    """Unlike `get_current_week`, this must surface every unfinished week --
    including one the calendar has already rolled past -- so sync jobs can
    keep re-checking it instead of only ever looking at "current".
    """
    user = _make_user(db_session)
    league = league_service.create_league(
        db_session, owner=user, name="Incomplete Weeks Test League", season=2026
    )
    now = datetime.now(timezone.utc)

    orphaned_week = nfl_week_repository.create(
        db_session,
        season=league.season,
        week_number=1,
        start_date=now - timedelta(days=15),
        end_date=now - timedelta(days=8),
    )
    orphaned_week.status = WeekStatus.REGULAR

    finished_week = nfl_week_repository.create(
        db_session,
        season=league.season,
        week_number=2,
        start_date=now - timedelta(days=7),
        end_date=now - timedelta(days=1),
    )
    finished_week.status = WeekStatus.COMPLETE

    current_week = nfl_week_repository.create(
        db_session,
        season=league.season,
        week_number=3,
        start_date=now - timedelta(hours=1),
        end_date=now + timedelta(days=6),
    )
    current_week.status = WeekStatus.REGULAR
    db_session.commit()

    incomplete = weeks_service.list_incomplete_weeks(db_session, league=league)

    assert [week.id for week in incomplete] == [orphaned_week.id, current_week.id]


def test_picks_reject_duplicate_confidence_values(client, db_session: Session) -> None:
    user = _make_user(db_session)
    _, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)
    response = client.post(
        "/api/v1/picks",
        json={
            "week": 1,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": 1} for game in games
            ],
        },
        headers=headers,
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_picks_void_invalid_games_while_saving_valid_games(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)

    initial_response = client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(games[0].id), "team": games[0].home_team, "confidence": 1},
                {"gameId": str(games[1].id), "team": games[1].home_team, "confidence": 2},
            ],
        },
        headers=headers,
    )
    assert initial_response.status_code == 200

    response = client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(games[0].id), "team": games[0].home_team, "confidence": 1},
            ],
            "voidedGameIds": [str(games[1].id)],
        },
        headers=headers,
    )

    assert response.status_code == 200
    saved_pick = db_session.query(Pick).filter_by(user_id=user.id, game_id=games[0].id).one()
    voided_pick = db_session.query(Pick).filter_by(user_id=user.id, game_id=games[1].id).one()
    assert saved_pick.voided_at is None
    assert saved_pick.points_earned is None
    assert voided_pick.voided_at is not None
    assert voided_pick.voided_by_user_id == user.id

    response = client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(games[0].id), "team": games[0].away_team, "confidence": 2},
            ],
            "voidedGameIds": [str(games[1].id)],
        },
        headers=headers,
    )

    assert response.status_code == 200
    assert response.json()["data"][0]["isVoided"] is False
    assert response.json()["data"][0]["voidedAt"] is None
    assert (
        db_session.query(Pick).filter_by(user_id=user.id, game_id=games[0].id).one().picked_team
        == games[0].away_team
    )


def test_picks_lock_for_entire_week_at_first_kickoff(client, db_session: Session) -> None:
    user = _make_user(db_session)
    _, games = _ensure_current_fixture(db_session, user)
    games[0].kickoff_time = datetime.now(timezone.utc) - timedelta(minutes=1)
    games[1].kickoff_time = datetime.now(timezone.utc) + timedelta(days=1)
    db_session.commit()

    response = client.post(
        "/api/v1/picks",
        json={
            "week": 1,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=_auth_header(user),
    )

    assert response.status_code == 422
    assert "already kicked off" in response.json()["error"]["message"]


def test_submit_picks_requires_complete_card(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)

    incomplete_response = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=headers,
    )
    assert incomplete_response.status_code == 422
    assert incomplete_response.json()["error"]["code"] == "VALIDATION_ERROR"

    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=headers,
    )

    submit_response = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=headers,
    )
    assert submit_response.status_code == 200
    assert submit_response.json()["data"]["submittedAt"] is not None

    card_response = client.get("/api/v1/picks/card/current", headers=headers)
    assert card_response.json()["data"]["submission"]["submittedAt"] is not None


def _make_last_game_monday_night(db_session: Session, games: list[NflGame]) -> None:
    """Move the last game to a future Monday midday (Monday in every US timezone)."""
    now = datetime.now(timezone.utc)
    days = (7 - now.weekday()) % 7 or 7
    if days < 3:  # stay after the other fixture games, which can fall on tomorrow's Monday
        days += 7
    games[-1].kickoff_time = (now + timedelta(days=days)).replace(
        hour=18, minute=0, second=0, microsecond=0
    )
    db_session.commit()


def test_submit_requires_monday_night_guesses_and_stores_them(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    _make_last_game_monday_night(db_session, games)
    headers = _auth_header(user)
    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=headers,
    )

    missing = client.post("/api/v1/picks/submit", json={"week": week.week_number}, headers=headers)
    assert missing.status_code == 422

    ok = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 44, "mnfGuessYards": 710},
        headers=headers,
    )
    assert ok.status_code == 200

    submission = client.get("/api/v1/picks/card/current", headers=headers).json()["data"][
        "submission"
    ]
    assert submission["requiresMnfGuess"] is True
    assert (submission["mnfGuessPoints"], submission["mnfGuessYards"]) == (44, 710)


def test_submit_picks_can_be_resubmitted_before_lock(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)

    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=headers,
    )
    first_submit = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=headers,
    )
    assert first_submit.status_code == 200

    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(games[0].id), "team": games[0].away_team, "confidence": 1},
            ],
        },
        headers=headers,
    )
    second_submit = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=headers,
    )
    assert second_submit.status_code == 200
    assert (
        db_session.query(Pick).filter_by(user_id=user.id, game_id=games[0].id).one().picked_team
        == games[0].away_team
    )


def test_submit_picks_rejects_after_lock(client, db_session: Session) -> None:
    user = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user)
    headers = _auth_header(user)

    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=headers,
    )

    games[0].kickoff_time = datetime.now(timezone.utc) - timedelta(minutes=1)
    db_session.commit()

    response = client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=headers,
    )
    assert response.status_code == 422
    assert "already kicked off" in response.json()["error"]["message"]


def test_all_picks_hidden_until_earliest_kickoff_then_reveals_everyone(
    client, db_session: Session
) -> None:
    user_a = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, user_a)
    user_b = _make_user(db_session)
    league = league_repository.get_active(db_session)
    assert league is not None
    db_session.add(LeagueMember(league_id=league.id, user_id=user_b.id, role=LeagueRole.MEMBER))
    db_session.commit()

    client.post(
        "/api/v1/picks",
        json={
            "week": week.week_number,
            "picks": [
                {"gameId": str(game.id), "team": game.home_team, "confidence": index}
                for index, game in enumerate(games, start=1)
            ],
        },
        headers=_auth_header(user_a),
    )

    before = client.get("/api/v1/picks/all/current", headers=_auth_header(user_b))
    assert before.status_code == 422
    assert "revealed" in before.json()["error"]["message"].lower()

    games[0].kickoff_time = datetime.now(timezone.utc) - timedelta(minutes=1)
    db_session.commit()

    after = client.get("/api/v1/picks/all/current", headers=_auth_header(user_b))
    assert after.status_code == 200
    members = after.json()["data"]["members"]
    user_a_entry = next(m for m in members if m["userId"] == str(user_a.id))
    assert len(user_a_entry["picks"]) == len(games)
    assert {pick["gameId"]: pick["team"] for pick in user_a_entry["picks"]} == {
        str(game.id): game.home_team for game in games
    }
    # user_b never made picks, so they are not listed at all.
    assert all(m["userId"] != str(user_b.id) for m in members)


def test_all_picks_omits_members_without_a_complete_card(client, db_session: Session) -> None:
    complete = _make_user(db_session)
    week, games = _ensure_current_fixture(db_session, complete)
    partial = _make_user(db_session)
    submitted = _make_user(db_session)
    league = league_repository.get_active(db_session)
    assert league is not None
    db_session.add_all(
        [
            LeagueMember(league_id=league.id, user_id=partial.id, role=LeagueRole.MEMBER),
            LeagueMember(league_id=league.id, user_id=submitted.id, role=LeagueRole.MEMBER),
        ]
    )
    db_session.commit()

    full_card = [
        {"gameId": str(game.id), "team": game.home_team, "confidence": index}
        for index, game in enumerate(games, start=1)
    ]
    client.post(
        "/api/v1/picks",
        json={"week": week.week_number, "picks": full_card},
        headers=_auth_header(complete),
    )
    client.post(
        "/api/v1/picks",
        json={"week": week.week_number, "picks": full_card[:1]},
        headers=_auth_header(partial),
    )
    client.post(
        "/api/v1/picks",
        json={"week": week.week_number, "picks": full_card},
        headers=_auth_header(submitted),
    )
    client.post(
        "/api/v1/picks/submit",
        json={"week": week.week_number, "mnfGuessPoints": 40, "mnfGuessYards": 700},
        headers=_auth_header(submitted),
    )

    # A Monday (Chicago) kickoff is Monday Night Football, which the autosaved card has no
    # guesses for, so lock the games on a day that is never Monday.
    locked_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    if locked_at.astimezone(ZoneInfo(get_settings().scheduler_timezone)).weekday() == 0:
        locked_at -= timedelta(days=1)
    for game in games:
        game.kickoff_time = locked_at
    db_session.commit()

    response = client.get("/api/v1/picks/all/current", headers=_auth_header(complete))

    assert response.status_code == 200
    listed = {m["userId"] for m in response.json()["data"]["members"]}
    assert str(complete.id) in listed
    assert str(submitted.id) in listed
    assert str(partial.id) not in listed


def test_pick_history_is_private_and_includes_current_week(db_session: Session) -> None:
    suffix = uuid.uuid4().hex
    owner = _make_user(db_session)
    other_user = _make_user(db_session)
    league = League(
        name=f"History {suffix[:8]}",
        owner_id=owner.id,
        season=2000 + int(suffix[:4], 16) % 100,
        invite_code=f"history-{suffix[:24]}",
        is_active=False,
    )
    db_session.add(league)
    db_session.flush()
    db_session.add_all(
        [
            LeagueMember(league_id=league.id, user_id=owner.id, role=LeagueRole.OWNER),
            LeagueMember(league_id=league.id, user_id=other_user.id, role=LeagueRole.MEMBER),
        ]
    )
    complete_week = NflWeek(
        season=league.season,
        week_number=2,
        start_date=datetime(2026, 9, 1, tzinfo=timezone.utc),
        end_date=datetime(2026, 9, 7, tzinfo=timezone.utc),
        status=WeekStatus.COMPLETE,
    )
    now = datetime.now(timezone.utc)
    open_week = NflWeek(
        season=league.season,
        week_number=3,
        start_date=now - timedelta(days=1),
        end_date=now + timedelta(days=6),
        status=WeekStatus.REGULAR,
    )
    db_session.add_all([complete_week, open_week])
    db_session.flush()
    games = [
        NflGame(
            week_id=complete_week.id,
            espn_game_id=f"history-{suffix}-{index}",
            kickoff_time=datetime(2026, 9, 2 + index, tzinfo=timezone.utc),
            away_team=away,
            home_team=home,
            winning_team=home if index == 0 else None,
            game_status=GameStatus.FINAL if index == 0 else GameStatus.SCHEDULED,
            is_tie=index == 1,
        )
        for index, (away, home) in enumerate((("BUF", "KC"), ("GB", "CHI")))
    ]
    open_game = NflGame(
        week_id=open_week.id,
        espn_game_id=f"history-open-{suffix}",
        kickoff_time=now + timedelta(days=1),
        away_team="DAL",
        home_team="NYG",
        game_status=GameStatus.FINAL,
    )
    db_session.add_all([*games, open_game])
    db_session.flush()
    db_session.add_all(
        [
            Pick(
                user_id=owner.id,
                game_id=games[0].id,
                picked_team="KC",
                confidence_value=2,
                points_earned=2,
            ),
            Pick(
                user_id=owner.id,
                game_id=games[1].id,
                picked_team="GB",
                confidence_value=1,
                points_earned=None,
            ),
            Pick(
                user_id=owner.id,
                game_id=open_game.id,
                picked_team="DAL",
                confidence_value=1,
                points_earned=None,
            ),
            Pick(
                user_id=other_user.id,
                game_id=games[0].id,
                picked_team="BUF",
                confidence_value=2,
                points_earned=0,
            ),
        ]
    )
    db_session.flush()

    result = picks_service.get_user_pick_history(db_session, user=owner, league=league)

    assert [week.week_number for week in result.weeks] == [2, 3]
    assert [(pick.team, pick.outcome) for pick in result.weeks[0].picks] == [
        ("KC", "correct"),
        ("GB", "unscored"),
    ]
    assert [(pick.team, pick.outcome) for pick in result.weeks[1].picks] == [("DAL", "unscored")]


def test_all_picks_accepts_a_week_parameter_for_a_past_week(client, db_session: Session) -> None:
    user = _make_user(db_session)
    current_week, _ = _ensure_current_fixture(db_session, user)
    past_start = datetime.now(timezone.utc) - timedelta(days=14)
    past_week = NflWeek(
        season=current_week.season,
        week_number=current_week.week_number + 10,
        start_date=past_start,
        end_date=past_start + timedelta(days=6),
        status=WeekStatus.COMPLETE,
    )
    db_session.add(past_week)
    db_session.flush()
    past_game = NflGame(
        week_id=past_week.id,
        espn_game_id=f"past-{uuid.uuid4().hex}",
        kickoff_time=past_start + timedelta(days=1),
        away_team="BUF",
        home_team="KC",
        game_status=GameStatus.FINAL,
    )
    db_session.add(past_game)
    db_session.flush()
    db_session.add(
        Pick(user_id=user.id, game_id=past_game.id, picked_team="KC", confidence_value=1)
    )
    db_session.commit()

    response = client.get(
        f"/api/v1/picks/all/current?week={past_week.week_number}", headers=_auth_header(user)
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["week"]["weekNumber"] == past_week.week_number
    assert [game["id"] for game in data["games"]] == [str(past_game.id)]
    entry = next(m for m in data["members"] if m["userId"] == str(user.id))
    assert [pick["team"] for pick in entry["picks"]] == ["KC"]


def test_all_picks_unknown_week_returns_not_found(client, db_session: Session) -> None:
    user = _make_user(db_session)
    _ensure_current_fixture(db_session, user)

    response = client.get("/api/v1/picks/all/current?week=22", headers=_auth_header(user))

    assert response.status_code == 404


def test_last_refreshed_is_latest_successful_score_sync(client, db_session: Session) -> None:
    user = _make_user(db_session)
    _ensure_current_fixture(db_session, user)
    now = datetime.now(timezone.utc)

    def execution(job_name: str, status: str, completed_minutes_ago: int) -> JobExecution:
        completed = now - timedelta(minutes=completed_minutes_ago)
        return JobExecution(
            job_name=job_name,
            slot_key=f"{job_name}-{uuid.uuid4().hex}",
            started_at=completed - timedelta(seconds=30),
            completed_at=completed,
            status=status,
        )

    db_session.add_all(
        [
            execution("sunday_score_sync", "success", 90),
            execution("overnight_score_sync", "success", 30),  # latest successful score sync
            execution("monday_thursday_score_sync", "failed", 5),  # newer, but failed
            execution("weekly_report", "success", 1),  # newer, but not a score sync
        ]
    )
    db_session.commit()

    response = client.get("/api/v1/weeks/last-refreshed", headers=_auth_header(user))

    assert response.status_code == 200
    raw = response.json()["data"]["lastRefreshedAt"]
    refreshed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    assert abs((refreshed - (now - timedelta(minutes=30))).total_seconds()) < 1


def test_last_refreshed_is_null_before_any_sync(client, db_session: Session) -> None:
    user = _make_user(db_session)
    _ensure_current_fixture(db_session, user)

    response = client.get("/api/v1/weeks/last-refreshed", headers=_auth_header(user))

    assert response.status_code == 200
    assert response.json()["data"]["lastRefreshedAt"] is None
