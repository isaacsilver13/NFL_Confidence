"""nflverse schedule, score and team-yardage reader.

A free replacement for the ESPN scoreboard: it returns the same `EspnGame` objects, carrying
ESPN's own event id (nflverse publishes it in the `espn` column), so existing games and picks
keep their identity. It has no live clock or quarter, and team yardage lands nightly.
"""

import csv
import io
import logging
import time
from collections import Counter
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx

from app.core.playoffs import is_playoff_week
from app.integrations.espn import EspnGame

GAMES_URL = "https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv"
TEAM_STATS_URL = (
    "https://github.com/nflverse/nflverse-data/releases/download/stats_team/"
    "stats_team_week_{season}.csv"
)
_TIMEOUT_SECONDS = 30.0
_CACHE_SECONDS = 60.0
# nflverse lists kickoff in Eastern time, including west-coast games.
_KICKOFF_TZ = ZoneInfo("America/New_York")
# nflverse codes that differ from the ESPN codes the app stores.
_TEAM_CODES = {"LA": "LAR", "WAS": "WSH"}
# A `result` filled sooner than this after kickoff means nflverse marked a game final mid-play.
_MIN_GAME = timedelta(minutes=135)
# nflverse `game_type` for the four playoff rounds (weeks 19-22).
_PLAYOFF_GAME_TYPES = {"WC", "DIV", "CON", "SB"}
logger = logging.getLogger(__name__)
_cache: dict[str, tuple[float, list[dict[str, str]]]] = {}


def _rows(url: str, client: httpx.Client | None) -> list[dict[str, str]]:
    """Fetch a CSV as dict rows. Raises httpx.HTTPError on failure, like the ESPN client."""
    if client is None:
        hit = _cache.get(url)
        if hit and time.monotonic() - hit[0] < _CACHE_SECONDS:
            return hit[1]
    request_client = client or httpx.Client(timeout=_TIMEOUT_SECONDS, follow_redirects=True)
    try:
        response = request_client.get(url)
        response.raise_for_status()
        rows = list(csv.DictReader(io.StringIO(response.text)))
    finally:
        if client is None:
            request_client.close()
    if client is None:
        _cache[url] = (time.monotonic(), rows)
    return rows


def _code(team: str) -> str:
    return _TEAM_CODES.get(team, team)


def _score(value: str | None) -> int | None:
    return int(float(value)) if value else None


def _kickoff(row: dict[str, str]) -> datetime:
    local = datetime.fromisoformat(f"{row['gameday']}T{row['gametime']}").replace(
        tzinfo=_KICKOFF_TZ
    )
    return local.astimezone(timezone.utc)


def _status(row: dict[str, str], kickoff: datetime, now: datetime) -> str:
    """nflverse has no status column. `result` (the final margin) is blank until a game ends."""
    if row["result"] != "":
        return "final"
    return "live" if now >= kickoff else "scheduled"


def _spread(row: dict[str, str], away: str, home: str) -> tuple[str | None, float | None]:
    """nflverse `spread_line` is the home team's expected margin; ESPN lists the favorite."""
    line = row.get("spread_line") or ""
    if line == "" or float(line) == 0:
        return None, None
    value = float(line)
    return (home, -value) if value > 0 else (away, value)


def _records(season_rows: list[dict[str, str]]) -> dict[str, tuple[str, str]]:
    """game_id -> (away, home) record entering that game, from the season's finished games.

    Only regular season rows are counted. A playoff game shows each team's final regular
    season record, the way the playoff seeding lists it.
    """
    standing: dict[str, list[int]] = {}
    out: dict[str, tuple[str, str]] = {}

    def fmt(team: str) -> str:
        w, loss, t = standing.get(team, [0, 0, 0])
        return f"{w}-{loss}-{t}" if t else f"{w}-{loss}"

    regular = [r for r in season_rows if r["game_type"] == "REG"]
    for row in sorted(regular, key=lambda r: (r["gameday"], r["gametime"])):
        away, home = row["away_team"], row["home_team"]
        out[row["game_id"]] = (fmt(away), fmt(home))
        a, h = _score(row["away_score"]), _score(row["home_score"])
        if a is None or h is None:
            continue
        for team, mine, theirs in ((away, a, h), (home, h, a)):
            record = standing.setdefault(team, [0, 0, 0])
            record[0 if mine > theirs else 1 if mine < theirs else 2] += 1
    for row in season_rows:
        if row["game_type"] != "REG":
            out[row["game_id"]] = (fmt(row["away_team"]), fmt(row["home_team"]))
    return out


def fetch_schedule(
    season: int,
    week_number: int,
    *,
    client: httpx.Client | None = None,
    now: datetime | None = None,
) -> list[EspnGame]:
    now = now or datetime.now(timezone.utc)
    game_types = {"REG"} | (_PLAYOFF_GAME_TYPES if is_playoff_week(week_number) else set())
    season_rows = [
        r
        for r in _rows(GAMES_URL, client)
        if r["season"] == str(season) and r["game_type"] in {"REG", *_PLAYOFF_GAME_TYPES}
    ]
    records = _records(season_rows)
    games: list[EspnGame] = []
    for row in season_rows:
        if row["week"] != str(week_number) or not row.get("espn"):
            continue
        if row["game_type"] not in game_types:
            continue
        if not row["away_team"] or not row["home_team"]:
            continue  # a playoff matchup that isn't set yet
        away_score, home_score = _score(row["away_score"]), _score(row["home_score"])
        away, home = _code(row["away_team"]), _code(row["home_team"])
        try:
            kickoff = _kickoff(row)
        except ValueError:
            continue  # kickoff time not set yet (flex/TBD); skip this game, keep the week
        status = _status(row, kickoff, now)
        if status == "final" and now - kickoff < _MIN_GAME:
            logger.warning(
                "nflverse EARLY final game=%s result=%s minutes_after_kickoff=%d",
                row["game_id"],
                row["result"],
                (now - kickoff).total_seconds() // 60,
            )
        # Partial scores may exist mid-game; only a final game has a winner or a tie.
        is_final = status == "final"
        is_tie = is_final and away_score == home_score
        winner = None
        if is_final and away_score is not None and home_score is not None and not is_tie:
            winner = away if away_score > home_score else home
        spread_team, spread = _spread(row, away, home)
        away_record, home_record = records[row["game_id"]]
        games.append(
            EspnGame(
                espn_game_id=row["espn"],
                season=season,
                week_number=week_number,
                kickoff_time=kickoff,
                away_team=away,
                home_team=home,
                game_status=status,
                away_score=away_score,
                home_score=home_score,
                winning_team=winner,
                is_tie=is_tie,
                clock=None,
                period=None,
                venue_name=row.get("stadium") or None,
                venue_location=None,
                spread_team=_code(spread_team) if spread_team else None,
                spread=spread,
                away_record=away_record,
                home_record=home_record,
            )
        )
    counts = Counter(g.game_status for g in games)
    logger.info(
        "nflverse week=%s final=%d live=%d scheduled=%d",
        week_number,
        counts["final"],
        counts["live"],
        counts["scheduled"],
    )
    return games


def fetch_total_offense(espn_game_id: str, *, client: httpx.Client | None = None) -> int | None:
    """Both teams' net yards (passing minus sack yards, plus rushing); None until published.

    nflverse team stats land nightly, so this is None until the morning after the game.
    """
    games = _rows(GAMES_URL, client)
    game_id = next((r["game_id"] for r in games if r.get("espn") == espn_game_id), None)
    if game_id is None:
        return None
    season = game_id.split("_")[0]
    stats = [
        r for r in _rows(TEAM_STATS_URL.format(season=season), client) if r["game_id"] == game_id
    ]
    if len(stats) != 2:
        return None
    return sum(
        int(float(r["passing_yards"]))
        + int(float(r["sack_yards_lost"]))
        + int(float(r["rushing_yards"]))
        for r in stats
    )
