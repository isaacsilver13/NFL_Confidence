"""Schemas for a member's end-of-season recap ("season wrapped")."""

import uuid

from app.schemas.base import CamelModel


class WrappedStatusRead(CamelModel):
    season: int
    # Every member can open it once the last regular-season week is scored final.
    unlocked: bool
    # Commissioners can open it early to check it before the pool sees it.
    can_preview: bool
    unlocks_after_week: int


class WrappedWeekRead(CamelModel):
    week_number: int
    points: int
    # Weekly rank among the members who entered that week, and how many did.
    weekly_rank: int | None = None
    field_size: int = 0
    # Place in the season standings on cumulative points after this week.
    season_rank: int | None = None
    season_field_size: int = 0
    pool_average_points: float = 0
    # Sum over the week's picks of (final game margin x confidence), + on a hit, - on a miss.
    margin_score: int = 0
    cumulative_margin_score: int = 0
    pool_average_margin_score: float = 0


class WrappedPickRead(CamelModel):
    week_number: int
    team: str
    opponent: str
    confidence: int
    # Members who picked this team, out of the members who picked this game.
    pickers: int = 0
    game_pickers: int = 0


class WrappedTeamRead(CamelModel):
    team: str
    picked_for: int = 0
    wins_for: int = 0
    losses_for: int = 0
    picked_against: int = 0
    wins_against: int = 0
    losses_against: int = 0
    points_earned: int = 0
    points_lost: int = 0
    # How often the whole pool's decided picks in this team's games hit, for and against
    # together; None when nobody's pick in those games was decided.
    pool_hit_rate: float | None = None


class WrappedAwardRead(CamelModel):
    key: str
    title: str
    member_id: uuid.UUID
    member_name: str
    value: str


class WrappedUniqueStatRead(CamelModel):
    # Something only this member did in the pool; ties with anyone else don't count.
    key: str
    headline: str
    detail: str


class WrappedHighlightRead(CamelModel):
    # A stat where this member beat the pool's average member.
    key: str
    title: str
    value: str
    pool_value: str
    rank: int
    field_size: int
    # True when another member has the same value, so the rank is shared.
    tied: bool = False
    detail: str


class WrappedPaidWeekRead(CamelModel):
    week_number: int
    place: int
    cents: int


class WrappedProfitRead(CamelModel):
    # Weekly pot money for the regular season: prizes won minus a buy-in for each week entered.
    net_cents: int
    winnings_cents: int
    buy_ins_cents: int
    paid_weeks: list[WrappedPaidWeekRead] = []


class WrappedPersonaRead(CamelModel):
    title: str
    reason: str


class WrappedRead(CamelModel):
    season: int
    member_id: uuid.UUID
    member_name: str
    is_preview: bool = False
    last_week_number: int = 0
    weeks_played: int = 0
    total_points: int = 0
    season_rank: int | None = None
    member_count: int = 0
    correct_picks: int = 0
    incorrect_picks: int = 0
    average_points: float = 0
    pool_average_points: float = 0
    weeks_above_pool_average: int = 0
    weekly_wins: int = 0
    top_three_weeks: int = 0
    best_week: WrappedWeekRead | None = None
    weeks: list[WrappedWeekRead] = []
    lonely_hits: list[WrappedPickRead] = []
    lonely_hit_count: int = 0
    # Wins where this member was the only one in the pool to take that team.
    solo_hits: list[WrappedPickRead] = []
    biggest_misses: list[WrappedPickRead] = []
    # The member's three highest confidence values each week.
    big_swing_hits: int = 0
    big_swing_picks: int = 0
    pool_big_swing_hit_rate: float = 0
    margin_score_total: int = 0
    margin_score_rank: int | None = None
    best_margin_week: WrappedWeekRead | None = None
    worst_margin_week: WrappedWeekRead | None = None
    most_picked_team: WrappedTeamRead | None = None
    best_team: WrappedTeamRead | None = None
    worst_team: WrappedTeamRead | None = None
    teams: list[WrappedTeamRead] = []
    persona: WrappedPersonaRead
    unique_stats: list[WrappedUniqueStatRead] = []
    highlights: list[WrappedHighlightRead] = []
    # Present only when the member came out ahead; nobody sees a loss.
    profit: WrappedProfitRead | None = None
    awards: list[WrappedAwardRead] = []
