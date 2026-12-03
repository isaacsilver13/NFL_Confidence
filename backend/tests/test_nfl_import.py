"""Tests for normalized ESPN NFL schedule imports."""

from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.integrations.espn import EspnGame, fetch_schedule
from app.models.enums import WeekStatus
from app.models.nfl_game import NflGame
from app.models.nfl_week import NflWeek
from app.services.nfl_schedule_service import _END_OF_WEEK_BUFFER, import_games


def _espn_game(
    *,
    venue_name: str | None = "Arrowhead Stadium",
    kickoff_time: datetime | None = None,
) -> EspnGame:
    return EspnGame(
        espn_game_id="espn-import-test-1",
        season=2026,
        week_number=1,
        kickoff_time=kickoff_time or datetime(2026, 9, 10, 0, 0, tzinfo=timezone.utc),
        away_team="BUF",
        home_team="KC",
        game_status="scheduled",
        away_score=None,
        home_score=None,
        winning_team=None,
        is_tie=False,
        clock=None,
        period=None,
        venue_name=venue_name,
        venue_location="Kansas City, MO" if venue_name else None,
        spread_team="KC" if venue_name else None,
        spread=-3.5 if venue_name else None,
    )


def _live_espn_game() -> EspnGame:
    return EspnGame(
        espn_game_id="espn-import-test-live-1",
        season=2026,
        week_number=1,
        kickoff_time=datetime(2026, 9, 10, 0, 0, tzinfo=timezone.utc),
        away_team="BUF",
        home_team="KC",
        game_status="live",
        away_score=14,
        home_score=10,
        winning_team=None,
        is_tie=False,
        clock="8:42",
        period=2,
        venue_name="Arrowhead Stadium",
        venue_location="Kansas City, MO",
        spread_team="KC",
        spread=-3.5,
    )


def test_import_games_upserts_metadata_and_allows_missing_feed_values(
    db_session: Session,
) -> None:
    assert import_games(db_session, [_espn_game()]) == 1
    assert import_games(db_session, [_espn_game(venue_name=None)]) == 1

    week = db_session.scalar(select(NflWeek).where(NflWeek.season == 2026))
    game = db_session.scalar(select(NflGame).where(NflGame.espn_game_id == "espn-import-test-1"))

    assert week is not None
    assert game is not None
    assert game.week_id == week.id
    assert game.venue_name is None
    assert game.venue_location is None
    assert game.spread_team is None
    assert game.spread is None


def test_import_games_persists_live_score_clock_and_period(db_session: Session) -> None:
    assert import_games(db_session, [_live_espn_game()]) == 1

    game = db_session.scalar(
        select(NflGame).where(NflGame.espn_game_id == "espn-import-test-live-1")
    )

    assert game is not None
    assert game.game_status.value == "live"
    assert game.away_score == 14
    assert game.home_score == 10
    assert game.clock == "8:42"
    assert game.period == 2


def test_import_games_releases_new_week_and_marks_it_regular(db_session: Session) -> None:
    kickoff_time = datetime.now(timezone.utc) + timedelta(days=1)

    assert import_games(db_session, [_espn_game(kickoff_time=kickoff_time)]) == 1

    week = db_session.scalar(select(NflWeek).where(NflWeek.season == 2026))

    assert week is not None
    assert week.status == WeekStatus.REGULAR
    assert week.start_date < kickoff_time
    # end_date is padded past the last kickoff so the week's date window
    # stays open long enough for that game to actually finish and sync.
    assert week.end_date == kickoff_time + _END_OF_WEEK_BUFFER


def test_fetch_schedule_normalizes_espn_venue_and_favorite_spread() -> None:
    payload = {
        "events": [
            {
                "id": "espn-event-1",
                "date": "2026-09-10T00:00:00Z",
                "competitions": [
                    {
                        "competitors": [
                            {
                                "homeAway": "away",
                                "team": {"abbreviation": "BUF"},
                                "records": [{"type": "total", "summary": "1-2"}],
                            },
                            {
                                "homeAway": "home",
                                "team": {"abbreviation": "KC"},
                                "records": [{"type": "total", "summary": "2-1"}],
                            },
                        ],
                        "venue": {
                            "fullName": "GEHA Field at Arrowhead Stadium",
                            "address": {"city": "Kansas City", "state": "MO"},
                        },
                        "odds": [{"details": "KC -3.5"}],
                    }
                ],
            }
        ]
    }
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    with httpx.Client(transport=transport, base_url="https://example.test") as client:
        games = fetch_schedule(2026, 1, client=client)

    assert len(games) == 1
    assert games[0].venue_name == "GEHA Field at Arrowhead Stadium"
    assert games[0].venue_location == "Kansas City, MO"
    assert games[0].spread_team == "KC"
    assert games[0].spread == -3.5
    assert games[0].away_record == "1-2"
    assert games[0].home_record == "2-1"


def test_fetch_schedule_leaves_record_none_when_espn_omits_it() -> None:
    payload = {
        "events": [
            {
                "id": "espn-event-2",
                "date": "2026-09-10T00:00:00Z",
                "competitions": [
                    {
                        "competitors": [
                            {"homeAway": "away", "team": {"abbreviation": "BUF"}},
                            {"homeAway": "home", "team": {"abbreviation": "KC"}},
                        ],
                    }
                ],
            }
        ]
    }
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    with httpx.Client(transport=transport, base_url="https://example.test") as client:
        games = fetch_schedule(2026, 1, client=client)

    assert games[0].away_record is None
    assert games[0].home_record is None


def test_import_games_persists_team_records(db_session: Session) -> None:
    game = _espn_game()
    game = EspnGame(**{**vars(game), "away_record": "1-2", "home_record": "2-1"})

    assert import_games(db_session, [game]) == 1

    imported = db_session.scalar(
        select(NflGame).where(NflGame.espn_game_id == "espn-import-test-1")
    )

    assert imported is not None
    assert imported.away_record == "1-2"
    assert imported.home_record == "2-1"


def test_import_keeps_stored_team_spelling_when_source_uses_an_alias(db_session: Session) -> None:
    import_games(db_session, [replace(_espn_game(), home_team="LAR", spread_team="LAR")])
    alias = replace(
        _espn_game(),
        home_team="LA",
        spread_team="LA",
        game_status="final",
        home_score=20,
        away_score=10,
        winning_team="LA",
    )
    import_games(db_session, [alias])

    game = db_session.scalar(select(NflGame).where(NflGame.espn_game_id == "espn-import-test-1"))
    assert game is not None
    assert (game.home_team, game.spread_team, game.winning_team) == ("LAR", "LAR", "LAR")
