"""Picks the NFL data source: `NFL_DATA_SOURCE=nflverse` (default) or `espn`."""

from app.core.config import get_settings
from app.integrations import espn, nflverse
from app.integrations.espn import EspnGame


def _source():
    return espn if get_settings().nfl_data_source == "espn" else nflverse


def fetch_schedule(season: int, week_number: int) -> list[EspnGame]:
    return _source().fetch_schedule(season, week_number)


def fetch_total_offense(espn_game_id: str) -> int | None:
    return _source().fetch_total_offense(espn_game_id)
