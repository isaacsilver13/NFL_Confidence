"""Playoff pool: rounds 19-22, values 1-13 used once across the playoffs, one overall result."""

import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy.orm import Session

from app.auth.jwt import create_access_token
from app.core import playoffs
from app.core.exceptions import NotFoundError
from app.integrations import espn, nflverse
from app.integrations.espn import EspnGame
from app.jobs import nfl_schedule
from app.models import LeagueMember, MnfGuess, NflGame, NflWeek, Pick, User
from app.models.enums import GameStatus, LeagueRole, WeekStatus
from app.services import (
    leaderboard_service,
    league_service,
    member_payment_service,
    picks_service,
    playoff_service,
    scoring_service,
)

_TEAMS = ["BUF", "KC", "GB", "CHI", "PHI", "DAL", "SF", "SEA", "DET", "MIN", "BAL", "PIT"]


def _user(db: Session, name: str) -> User:
    suffix = uuid.uuid4().hex
    user = User(
        google_id=f"playoffs-{suffix}", email=f"playoffs-{suffix}@example.com", display_name=name
    )
    db.add(user)
    db.flush()
    return user


def _headers(user: User) -> dict[str, str]:
    token, _ = create_access_token(user.id)
    return {"Authorization": f"Bearer {token}"}


def _round(
    db: Session,
    *,
    season: int,
    week_number: int,
    kickoff: datetime,
    status: WeekStatus = WeekStatus.PLAYOFF,
    game_status: GameStatus = GameStatus.SCHEDULED,
) -> tuple[NflWeek, list[NflGame]]:
    count = playoffs.expected_game_count(week_number) or 1
    week = NflWeek(
        season=season,
        week_number=week_number,
        start_date=kickoff - timedelta(days=4),
        end_date=kickoff + timedelta(days=2),
        status=status,
    )
    db.add(week)
    db.flush()
    games = []
    for index in range(count):
        away, home = _TEAMS[index * 2], _TEAMS[index * 2 + 1]
        game = NflGame(
            week_id=week.id,
            espn_game_id=f"playoffs-{uuid.uuid4().hex}",
            kickoff_time=kickoff + timedelta(hours=index),
            away_team=away,
            home_team=home,
            game_status=game_status,
            winning_team=home if game_status == GameStatus.FINAL else None,
            home_score=24 if game_status == GameStatus.FINAL else None,
            away_score=17 if game_status == GameStatus.FINAL else None,
        )
        db.add(game)
        games.append(game)
    db.flush()
    return week, games


def _card(
    db: Session, user: User, games: list[NflGame], values: list[int], *, home: bool = True
) -> list[Pick]:
    picks = [
        Pick(
            user_id=user.id,
            game_id=game.id,
            picked_team=game.home_team if home else game.away_team,
            confidence_value=value,
        )
        for game, value in zip(games, values, strict=True)
    ]
    db.add_all(picks)
    db.flush()
    return picks


@pytest.fixture()
def pool(db_session: Session):
    """Wild Card has been played and scored (home teams won); Divisional is open."""
    owner = _user(db_session, "Avery")
    member = _user(db_session, "Blake")
    skipper = _user(db_session, "Casey")
    league = league_service.create_league(db_session, owner=owner, name="Pool", season=2026)
    for user in (member, skipper):
        db_session.add(LeagueMember(league_id=league.id, user_id=user.id, role=LeagueRole.MEMBER))
    now = datetime.now(timezone.utc)
    wild_card, wc_games = _round(
        db_session,
        season=2026,
        week_number=19,
        kickoff=now - timedelta(days=5),
        status=WeekStatus.COMPLETE,
        game_status=GameStatus.FINAL,
    )
    # Avery picks every home team (all correct); Blake picks every away team (all wrong).
    _card(db_session, owner, wc_games, [13, 12, 11, 10, 9, 8])
    _card(db_session, member, wc_games, [1, 2, 3, 4, 5, 6], home=False)
    divisional, div_games = _round(
        db_session, season=2026, week_number=20, kickoff=now + timedelta(days=2)
    )
    db_session.commit()
    for week in (wild_card, divisional):
        scoring_service.score_week(db_session, league=league, week_id=week.id)
    return league, owner, member, skipper, wild_card, divisional, div_games


def test_week_labels_and_limits() -> None:
    assert playoffs.week_label(7) == "Week 7"
    assert playoffs.week_label(19) == "Wild Card"
    assert playoffs.week_label(22) == "Super Bowl"
    assert playoffs.PLAYOFF_GAME_COUNT == 13
    assert playoffs.PLAYOFF_MAX_POINTS == 91
    assert playoffs.confidence_max(20, 4) == 13
    assert playoffs.confidence_max(5, 16) == 16


def test_card_offers_values_left_from_earlier_rounds(client, db_session: Session, pool) -> None:
    _league, owner, *_rest = pool
    card = client.get("/api/v1/picks/card/current", headers=_headers(owner)).json()["data"]
    assert card["week"]["weekNumber"] == 20
    assert card["week"]["label"] == "Divisional"
    assert card["week"]["isPlayoff"] is True
    assert card["submission"]["confidenceMax"] == 13
    assert card["submission"]["usedConfidences"] == [8, 9, 10, 11, 12, 13]
    assert card["submission"]["playoffOutReason"] is None
    assert card["submission"]["requiresMnfGuess"] is False


def test_a_value_used_in_an_earlier_round_is_refused(client, db_session: Session, pool) -> None:
    _league, owner, _member, _skipper, _wc, _div, div_games = pool

    def save(values: list[int]) -> httpx.Response:
        return client.post(
            "/api/v1/picks",
            json={
                "week": 20,
                "picks": [
                    {"gameId": str(game.id), "team": game.home_team, "confidence": value}
                    for game, value in zip(div_games, values, strict=True)
                ],
            },
            headers=_headers(owner),
        )

    reused = save([13, 1, 2, 3])
    assert reused.status_code == 422
    assert "already used 13" in reused.json()["error"]["message"]

    too_high = save([14, 1, 2, 3])
    assert too_high.status_code == 422

    assert save([7, 1, 2, 3]).status_code == 200
    submitted = client.post("/api/v1/picks/submit", json={"week": 20}, headers=_headers(owner))
    assert submitted.status_code == 200
    assert owner.id in picks_service.list_complete_card_user_ids(db_session, week_id=_div.id)


def test_submit_needs_every_game_in_the_round(client, db_session: Session, pool) -> None:
    _league, owner, _member, _skipper, _wc, _div, div_games = pool
    client.post(
        "/api/v1/picks",
        json={
            "week": 20,
            "picks": [{"gameId": str(div_games[0].id), "team": "KC", "confidence": 7}],
        },
        headers=_headers(owner),
    )
    submitted = client.post("/api/v1/picks/submit", json={"week": 20}, headers=_headers(owner))
    assert submitted.status_code == 422
    assert "all 4 games" in submitted.json()["error"]["message"]


def test_member_who_missed_a_round_is_out(client, db_session: Session, pool) -> None:
    _league, _owner, _member, skipper, _wc, _div, div_games = pool
    card = client.get("/api/v1/picks/card/current", headers=_headers(skipper)).json()["data"]
    assert card["submission"]["playoffOutReason"] == "Missed the Wild Card round"

    saved = client.post(
        "/api/v1/picks",
        json={
            "week": 20,
            "picks": [{"gameId": str(div_games[0].id), "team": "KC", "confidence": 1}],
        },
        headers=_headers(skipper),
    )
    assert saved.status_code == 422
    assert "out of the playoff pool" in saved.json()["error"]["message"]


def test_playoff_standings_rank_entrants_and_keep_season_totals_apart(
    db_session: Session, pool
) -> None:
    league, owner, member, skipper, _wc, _div, _games = pool
    standings = playoff_service.get_playoff_standings(db_session, league=league)

    assert standings.entry_count == 2
    assert standings.pot_cents == 2000
    assert standings.is_final is False
    assert [round_.label for round_ in standings.rounds] == [
        "Wild Card",
        "Divisional",
        "Conference Championships",
        "Super Bowl",
    ]
    by_name = {row.member_name: row for row in standings.standings}
    assert set(by_name) == {"Avery", "Blake"}  # Casey never entered
    assert (by_name["Avery"].rank, by_name["Avery"].total_points) == (1, 63)
    assert by_name["Avery"].max_points_possible == 91
    assert by_name["Avery"].values_used == [8, 9, 10, 11, 12, 13]
    assert (by_name["Blake"].rank, by_name["Blake"].total_points) == (2, 0)
    assert by_name["Blake"].max_points_possible == 91 - 21
    assert all(row.payout_cents == 0 for row in standings.standings)  # not final yet

    # Playoff points stay out of the regular season standings.
    season = leaderboard_service.get_season_standings(db_session, league=league)
    assert all(row.total_points == 0 for row in season.standings)
    assert skipper.id not in {row.member_id for row in standings.standings}


def test_round_leaderboard_has_no_winner_prize(db_session: Session, pool) -> None:
    league, *_rest = pool
    board = leaderboard_service.get_weekly_leaderboard(db_session, league=league, week_number=19)
    assert board.week.label == "Wild Card"
    assert board.week.is_playoff is True
    assert all(row.payout_cents == 0 for row in board.standings)


def test_voided_picks_put_a_member_out(db_session: Session, pool) -> None:
    league, owner, member, *_rest = pool
    # Avery paid the buy-in; Blake didn't, so voiding unpaid picks voids Blake's playoff picks.
    member_payment_service.mark_payment(
        db_session,
        league=league,
        marked_by=owner.id,
        user_id=owner.id,
        week_number=20,
        is_paid=True,
    )
    voided, members = member_payment_service.void_unpaid_picks(
        db_session, league=league, week_number=20, voided_by=owner.id
    )
    assert (voided, members) == (6, 1)

    standings = playoff_service.get_playoff_standings(db_session, league=league)
    blake = next(row for row in standings.standings if row.member_name == "Blake")
    assert blake.is_eligible is False
    assert blake.rank is None
    assert blake.out_reason == "Picks voided"
    # The buy-in is recorded once, on the Wild Card week, whichever round it's marked from.
    _, statuses = member_payment_service.list_payment_statuses(
        db_session, league=league, week_number=21
    )
    paid = {member.user_id: payment.is_paid for member, payment, _ in statuses if payment}
    assert paid[owner.id] is True


def test_super_bowl_guess_breaks_ties_and_prizes_go_to_the_top_three(
    db_session: Session,
) -> None:
    owner = _user(db_session, "Dana")
    rival = _user(db_session, "Emery")
    league = league_service.create_league(db_session, owner=owner, name="Final", season=2026)
    db_session.add(LeagueMember(league_id=league.id, user_id=rival.id, role=LeagueRole.MEMBER))
    now = datetime.now(timezone.utc)
    weeks = {}
    for offset, week_number in enumerate(playoffs.PLAYOFF_WEEKS):
        weeks[week_number] = _round(
            db_session,
            season=2026,
            week_number=week_number,
            kickoff=now - timedelta(days=30 - offset * 7),
            status=WeekStatus.COMPLETE,
            game_status=GameStatus.FINAL,
        )
    values = iter(range(1, 14))
    cards = {
        week_number: [next(values) for _ in games] for week_number, (_, games) in weeks.items()
    }
    for user in (owner, rival):
        for week_number, (_, games) in weeks.items():
            _card(db_session, user, games, cards[week_number])
    super_bowl_week = weeks[22][0]
    # The Super Bowl ended 17-24 (41 points); Emery's guess is closer.
    db_session.add(MnfGuess(user_id=owner.id, week_id=super_bowl_week.id, points=30, yards=700))
    db_session.add(MnfGuess(user_id=rival.id, week_id=super_bowl_week.id, points=40, yards=700))
    db_session.commit()
    for week, _games in weeks.values():
        scoring_service.score_week(db_session, league=league, week_id=week.id)

    standings = playoff_service.get_playoff_standings(db_session, league=league)
    assert standings.is_final is True
    assert [(row.member_name, row.rank) for row in standings.standings] == [
        ("Emery", 1),
        ("Dana", 2),
    ]
    assert standings.standings[0].total_points == 91
    first, second, _ = member_payment_service.prize_split_cents(2)
    assert [row.payout_cents for row in standings.standings] == [first, second]


def test_tiebreak_game_is_the_super_bowl_in_the_playoffs(db_session: Session) -> None:
    now = datetime.now(timezone.utc)
    _, wc_games = _round(db_session, season=2030, week_number=19, kickoff=now)
    _, sb_games = _round(db_session, season=2030, week_number=22, kickoff=now)
    assert scoring_service.tiebreak_game(19, wc_games) is None
    assert scoring_service.tiebreak_game(22, sb_games) is sb_games[0]


def test_nflverse_reads_playoff_rounds_with_regular_season_records() -> None:
    header = (
        "game_id,season,game_type,week,gameday,gametime,away_team,away_score,"
        "home_team,home_score,result,total,espn,stadium,spread_line"
    )
    rows = "\n".join(
        [
            header,
            "2026_18_BUF_KC,2026,REG,18,2027-01-10,13:00,BUF,10,KC,20,10,30,501,,0",
            "2026_19_BUF_KC,2026,WC,19,2027-01-16,16:30,BUF,,KC,,,,502,Arrowhead,3",
            "2026_19_TBD_TBD,2026,WC,19,2027-01-17,13:00,,,,,,,503,,0",
            "2026_20_GB_DET,2026,DIV,20,2027-01-23,13:00,GB,,DET,,,,504,,0",
        ]
    )
    client = httpx.Client(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, text=rows))
    )
    games = nflverse.fetch_schedule(
        2026, 19, client=client, now=datetime(2027, 1, 12, tzinfo=timezone.utc)
    )
    assert [game.espn_game_id for game in games] == ["502"]
    assert (games[0].away_record, games[0].home_record) == ("0-1", "1-0")
    assert games[0].week_number == 19
    # Week 18 still reads only the regular season row.
    week_18 = nflverse.fetch_schedule(
        2026, 18, client=client, now=datetime(2027, 1, 12, tzinfo=timezone.utc)
    )
    assert [game.espn_game_id for game in week_18] == ["501"]


def test_espn_asks_for_playoff_weeks_by_season_type() -> None:
    assert espn._season_type_and_week(19) == {"seasontype": "3", "week": "1"}
    assert espn._season_type_and_week(22) == {"seasontype": "3", "week": "5"}
    assert espn._season_type_and_week(18) == {"seasontype": "2", "week": "18"}


def _espn_game(week_number: int, index: int, away: str = "BUF", home: str = "KC") -> EspnGame:
    return EspnGame(
        espn_game_id=f"import-{week_number}-{index}-{uuid.uuid4().hex}",
        season=2026,
        week_number=week_number,
        kickoff_time=datetime(2027, 1, 16, 18, tzinfo=timezone.utc) + timedelta(hours=index),
        away_team=away,
        home_team=home,
        game_status="scheduled",
        away_score=None,
        home_score=None,
        winning_team=None,
        is_tie=False,
        clock=None,
        period=None,
        venue_name=None,
        venue_location=None,
        spread_team=None,
        spread=None,
    )


def test_playoff_round_imports_only_with_its_full_slate(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = _user(db_session, "Finley")
    league = league_service.create_league(db_session, owner=owner, name="Import", season=2026)
    now = datetime.now(timezone.utc)
    db_session.add(
        NflWeek(
            season=league.season,
            week_number=18,
            start_date=now - timedelta(days=9),
            end_date=now - timedelta(days=2),
            status=WeekStatus.COMPLETE,
        )
    )
    db_session.commit()
    monkeypatch.setattr(nfl_schedule, "SessionLocal", lambda: Session(bind=db_session.get_bind()))

    partial = [_espn_game(19, i) for i in range(5)] + [_espn_game(19, 5, "TBD", "TBD")]
    with patch.object(nfl_schedule, "fetch_schedule", return_value=partial):
        assert nfl_schedule.run_next_week_import() == 0
    assert db_session.query(NflWeek).filter_by(season=2026, week_number=19).count() == 0

    full = [_espn_game(19, i) for i in range(6)]
    with patch.object(nfl_schedule, "fetch_schedule", return_value=full):
        assert nfl_schedule.run_next_week_import() == 6
    week = db_session.query(NflWeek).filter_by(season=2026, week_number=19).one()
    assert week.status == WeekStatus.PLAYOFF


def test_imports_stop_after_the_super_bowl(
    db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner = _user(db_session, "Gray")
    league = league_service.create_league(db_session, owner=owner, name="Done", season=2026)
    now = datetime.now(timezone.utc)
    db_session.add(
        NflWeek(
            season=league.season,
            week_number=22,
            start_date=now - timedelta(days=9),
            end_date=now - timedelta(days=2),
            status=WeekStatus.COMPLETE,
        )
    )
    db_session.commit()
    monkeypatch.setattr(nfl_schedule, "SessionLocal", lambda: Session(bind=db_session.get_bind()))
    with patch.object(nfl_schedule, "fetch_schedule") as fetch:
        assert nfl_schedule.run_next_week_import() == 0
    fetch.assert_not_called()


def test_playoff_standings_wait_for_the_wild_card_round(db_session: Session) -> None:
    owner = _user(db_session, "Harper")
    league = league_service.create_league(db_session, owner=owner, name="Wait", season=2026)
    with pytest.raises(NotFoundError):
        playoff_service.get_playoff_standings(db_session, league=league)
    _round(
        db_session,
        season=2026,
        week_number=19,
        kickoff=datetime.now(timezone.utc) + timedelta(days=3),
    )
    db_session.commit()
    standings = playoff_service.get_playoff_standings(db_session, league=league)
    assert standings.standings == []
