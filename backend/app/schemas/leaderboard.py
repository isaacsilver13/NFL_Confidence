"""Schemas for weekly, season, and pick breakdown leaderboard data."""

import uuid

from pydantic import model_validator

from app.core.playoffs import is_playoff_week, week_label
from app.schemas.base import CamelModel


class MemberGamePickRead(CamelModel):
    game_id: uuid.UUID
    team: str | None = None
    confidence: int | None = None


class LeaderboardMemberRead(CamelModel):
    rank: int
    member_id: uuid.UUID
    member_name: str
    total_points: int
    correct_picks: int = 0
    incorrect_picks: int = 0
    weekly_wins: int = 0
    # Season only: completed weeks this member entered complete picks for, and the points
    # scored in just those weeks (the average per week uses these, not total_points).
    weeks_played: int = 0
    weeks_played_points: int = 0
    first_place_finishes: int = 0
    second_place_finishes: int = 0
    third_place_finishes: int = 0
    payout_cents: int = 0
    points_remaining: int = 0
    # total_points + points_remaining; the most this member can still finish with.
    max_points_possible: int = 0
    # Weekly only: can no longer reach the paid top three, whatever the remaining games do.
    is_eliminated: bool = False
    night_game_picks: list[MemberGamePickRead] = []


class WeekLabelRead(CamelModel):
    week_number: int
    season_number: int
    label: str = ""
    is_playoff: bool = False

    @model_validator(mode="after")
    def _fill_label(self) -> "WeekLabelRead":
        self.label = week_label(self.week_number)
        self.is_playoff = is_playoff_week(self.week_number)
        return self


class GameLabelRead(CamelModel):
    game_id: uuid.UUID
    away_team: str
    home_team: str


class WeeklyLeaderboardRead(CamelModel):
    week: WeekLabelRead
    standings: list[LeaderboardMemberRead]
    night_games: list[GameLabelRead] = []
    # True once the week's earliest game has kicked off (all picks lock and become visible).
    picks_revealed: bool = False
    # True only for the live week after the Sunday afternoon slate, when exactly the
    # Sunday-night and Monday-night games remain to be decided.
    outcome_scenarios_available: bool = False
    # Unfinished games whose winner can change who holds 1st, 2nd or 3rd. None while picks are
    # hidden, or while too many games are unfinished to evaluate.
    impactful_games: list[GameLabelRead] | None = None


class OutcomeScenarioRead(CamelModel):
    sunday_winner: str
    monday_winner: str
    first_place: list[str]
    second_place: list[str]
    third_place: list[str]


class OutcomeScenariosRead(CamelModel):
    sunday_game: GameLabelRead
    monday_game: GameLabelRead
    scenarios: list[OutcomeScenarioRead]


class WhatIfRequest(CamelModel):
    # game id -> hypothetical winning team, for any of the week's unfinished games.
    winners: dict[uuid.UUID, str] = {}


class WhatIfGameRead(CamelModel):
    game_id: uuid.UUID
    away_team: str
    home_team: str
    status: str
    # Its winner can change who holds 1st, 2nd or 3rd (see impactful_games).
    is_impactful: bool = False


class WhatIfMemberRead(CamelModel):
    member_id: uuid.UUID
    member_name: str
    points: int
    rank: int
    # Rank with no hypothetical winners applied, on the same tie-breakers.
    baseline_rank: int


class WhatIfRead(CamelModel):
    week: WeekLabelRead
    # The week's unfinished games, the ones a scenario can set.
    games: list[WhatIfGameRead]
    standings: list[WhatIfMemberRead]


class SeasonStandingsRead(CamelModel):
    season: int
    standings: list[LeaderboardMemberRead]


class TeamPickCountRead(CamelModel):
    team: str
    user_count: int


class GamePickBreakdownRead(CamelModel):
    game_id: uuid.UUID
    away_team: str
    home_team: str
    away_record: str | None = None
    home_record: str | None = None
    median_confidence: float | None = None
    team_counts: list[TeamPickCountRead]


class WeeklyPickBreakdownRead(CamelModel):
    week_number: int
    games: list[GamePickBreakdownRead]


class PickBreakdownRead(CamelModel):
    season: int
    weeks: list[WeeklyPickBreakdownRead]


class GamePickDetailRead(CamelModel):
    member_name: str
    team: str
    confidence: int
    is_correct: bool | None = None


class GamePicksRead(CamelModel):
    game_id: uuid.UUID
    away_team: str
    home_team: str
    picks: list[GamePickDetailRead]


class PlayoffRoundRead(CamelModel):
    week_number: int
    label: str
    game_count: int
    is_imported: bool = False
    is_locked: bool = False
    is_complete: bool = False


class PlayoffMemberRead(CamelModel):
    rank: int | None = None
    member_id: uuid.UUID
    member_name: str
    total_points: int = 0
    correct_picks: int = 0
    incorrect_picks: int = 0
    max_points_possible: int = 0
    # Values on picks in rounds that have locked, so everyone can see what is left.
    values_used: list[int] = []
    is_eligible: bool = True
    out_reason: str | None = None
    payout_cents: int = 0


class PlayoffStandingsRead(CamelModel):
    season: int
    total_games: int
    max_points: int
    entry_count: int = 0
    pot_cents: int = 0
    first_place_cents: int = 0
    second_place_cents: int = 0
    third_place_cents: int = 0
    is_final: bool = False
    rounds: list[PlayoffRoundRead] = []
    standings: list[PlayoffMemberRead] = []
