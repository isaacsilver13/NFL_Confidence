"""nflverse reader: ESPN-shaped games from the public schedule and team-stats CSVs."""

from datetime import datetime, timezone

import httpx

from app.integrations import nfl_data, nflverse
from app.integrations.espn import EspnGame

_H = (
    "game_id,season,game_type,week,gameday,gametime,away_team,away_score,"
    "home_team,home_score,result,total,espn,stadium,spread_line"
)
_GAMES = "\n".join(
    [
        _H,
        "2026_12_CAR_TB,2026,REG,12,2026-11-22,13:00,CAR,10,TB,17,7,27,401000001,Raymond James,3.5",
        "2026_13_KC_LA,2026,REG,13,2026-12-03,20:15,KC,,LA,,,,401000002,SoFi,2.5",
        "2026_13_CHI_WAS,2026,REG,13,2026-12-06,13:00,CHI,20,WAS,20,0,40,401000003,,0",
        "2026_13_MID_GAME,2026,REG,13,2026-12-06,13:00,MID,7,GAME,3,,,401000006,,0",
        "2026_13_FLEX_TBD,2026,REG,13,2026-12-07,,FLEX,,TBD,,,,401000005,,0",
        "2026_13_X_Y,2026,POST,13,2026-12-06,13:00,X,1,Y,2,1,3,401000004,,0",
    ]
)
_STATS = (
    "game_id,team,passing_yards,sack_yards_lost,rushing_yards\n"
    "2026_12_CAR_TB,CAR,200,-20,50\n"
    "2026_12_CAR_TB,TB,300,-10,413\n"
)


def _client(stats: str = _STATS) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=_GAMES if "games.csv" in str(request.url) else stats)

    return httpx.Client(transport=httpx.MockTransport(handler))


def _week(week: int, now: datetime) -> dict[str, EspnGame]:
    return {
        g.espn_game_id: g for g in nflverse.fetch_schedule(2026, week, client=_client(), now=now)
    }


def test_final_game_maps_scores_winner_records_and_spread() -> None:
    game = _week(12, datetime(2026, 11, 23, tzinfo=timezone.utc))["401000001"]
    assert (game.game_status, game.winning_team, game.is_tie) == ("final", "TB", False)
    assert (game.away_score, game.home_score) == (10, 17)
    assert game.kickoff_time == datetime(2026, 11, 22, 18, 0, tzinfo=timezone.utc)
    assert (game.spread_team, game.spread) == ("TB", -3.5)
    assert (game.away_record, game.home_record) == ("0-0", "0-0")


def test_team_codes_status_and_ties() -> None:
    before = _week(13, datetime(2026, 12, 3, 12, tzinfo=timezone.utc))
    assert before["401000002"].game_status == "scheduled"
    assert before["401000002"].home_team == "LAR"
    live = _week(13, datetime(2026, 12, 4, 2, tzinfo=timezone.utc))
    assert live["401000002"].game_status == "live"  # no scores yet
    done = _week(13, datetime(2026, 12, 7, tzinfo=timezone.utc))
    tie = done["401000003"]
    assert (tie.home_team, tie.is_tie, tie.winning_team, tie.spread) == ("WSH", True, None, None)
    # running scores without a result are a game in progress, not a final
    assert done["401000006"].game_status == "live"
    assert done["401000006"].winning_team is None
    assert "401000004" not in done  # postseason ignored
    assert "401000005" not in done  # no kickoff time yet


def test_logs_early_final_and_week_counts(caplog) -> None:
    caplog.set_level("INFO", logger="app.integrations.nflverse")
    _week(13, datetime(2026, 12, 6, 19, tzinfo=timezone.utc))  # one hour after the 1pm ET kickoff
    assert "EARLY final game=2026_13_CHI_WAS" in caplog.text
    assert "week=13 final=1 live=2 scheduled=0" in caplog.text
    caplog.clear()
    _week(13, datetime(2026, 12, 6, 22, tzinfo=timezone.utc))  # three hours in: filled is normal
    assert "EARLY" not in caplog.text


def test_total_offense_is_net_yards_for_both_teams() -> None:
    assert nflverse.fetch_total_offense("401000001", client=_client()) == 933


def test_total_offense_is_none_until_stats_published() -> None:
    assert nflverse.fetch_total_offense("401000001", client=_client("game_id\n")) is None
    assert nflverse.fetch_total_offense("nope", client=_client()) is None


def test_dispatcher_follows_setting(monkeypatch) -> None:
    class S:
        nfl_data_source = "espn"

    monkeypatch.setattr(nfl_data, "get_settings", lambda: S())
    assert nfl_data._source() is nfl_data.espn
    S.nfl_data_source = "nflverse"
    assert nfl_data._source() is nflverse
