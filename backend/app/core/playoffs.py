"""The playoff pool's fixed format, kept in one place.

The regular season is weeks 1-18. The playoffs follow as four rounds, numbered the way
nflverse numbers them: Wild Card (19), Divisional (20), Conference (21) and Super Bowl (22).
Across the 13 playoff games each member uses every confidence value from 1 to 13 once,
and there is one overall result for the playoffs rather than a winner per round.
"""

LAST_REGULAR_SEASON_WEEK = 18
WILD_CARD_WEEK = 19
SUPER_BOWL_WEEK = 22

# week number -> (round name, games in the round)
PLAYOFF_ROUNDS: dict[int, tuple[str, int]] = {
    19: ("Wild Card", 6),
    20: ("Divisional", 4),
    21: ("Conference Championships", 2),
    22: ("Super Bowl", 1),
}
PLAYOFF_WEEKS = tuple(PLAYOFF_ROUNDS)
PLAYOFF_GAME_COUNT = sum(games for _, games in PLAYOFF_ROUNDS.values())
# The highest score possible across the playoffs: 1 + 2 + ... + 13.
PLAYOFF_MAX_POINTS = PLAYOFF_GAME_COUNT * (PLAYOFF_GAME_COUNT + 1) // 2
# The one buy-in for the playoffs is recorded on the Wild Card week.
BUY_IN_WEEK = WILD_CARD_WEEK


def is_playoff_week(week_number: int) -> bool:
    return week_number in PLAYOFF_ROUNDS


def expected_game_count(week_number: int) -> int | None:
    """Games a playoff round must have before it opens for picks; None for regular weeks."""
    round_info = PLAYOFF_ROUNDS.get(week_number)
    return round_info[1] if round_info else None


def week_label(week_number: int) -> str:
    """'Week 7' for the regular season, the round's name in the playoffs."""
    round_info = PLAYOFF_ROUNDS.get(week_number)
    return round_info[0] if round_info else f"Week {week_number}"


def confidence_max(week_number: int, game_count: int) -> int:
    """Largest confidence value a pick may use this week."""
    return PLAYOFF_GAME_COUNT if is_playoff_week(week_number) else game_count
