// Weeks 19-22 are the playoff rounds; the backend uses the same numbers.
const PLAYOFF_ROUND_LABELS: Record<number, string> = {
  19: 'Wild Card',
  20: 'Divisional',
  21: 'Conference Championships',
  22: 'Super Bowl',
}

export const SUPER_BOWL_WEEK = 22

export function isPlayoffWeek(weekNumber: number | null | undefined): boolean {
  return weekNumber != null && weekNumber in PLAYOFF_ROUND_LABELS
}

/** "Week 7" in the regular season, the round's name in the playoffs. */
export function weekLabel(weekNumber: number | null | undefined): string {
  if (weekNumber == null) return 'Week'
  return PLAYOFF_ROUND_LABELS[weekNumber] ?? `Week ${weekNumber}`
}

const SHORT_PLAYOFF_LABELS: Record<number, string> = { 19: 'WC', 20: 'DIV', 21: 'CONF', 22: 'SB' }

/** A short label for narrow columns: "Week 7", or WC, DIV, CONF and SB in the playoffs. */
export function shortWeekLabel(weekNumber: number): string {
  return SHORT_PLAYOFF_LABELS[weekNumber] ?? `Week ${weekNumber}`
}
