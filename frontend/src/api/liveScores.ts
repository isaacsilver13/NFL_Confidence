import type { NflGame } from '@/types/nfl'

// Fetched by the browser: ESPN blocks our server's (Fly.io) addresses. Unofficial and
// display only; final results and scoring still come from the server.
const SCOREBOARD_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'
const SAME_GAME_MS = 36 * 60 * 60_000

interface EspnEvent {
  date: string
  status: { period: number; displayClock: string; type: { state: string; completed: boolean } }
  competitions: {
    competitors: { homeAway: string; score: string; team: { abbreviation: string } }[]
  }[]
}

function inProgress(game: NflGame): boolean {
  return game.status !== 'final' && Date.parse(game.kickoff) <= Date.now()
}

/** Overlays ESPN's live score on started games. Any ESPN failure returns the games unchanged. */
export async function withLiveScores(games: NflGame[]): Promise<NflGame[]> {
  if (!games?.some(inProgress)) return games
  try {
    const response = await fetch(SCOREBOARD_URL, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) return games
    const { events } = (await response.json()) as { events: EspnEvent[] }
    return games.map((game) => (inProgress(game) ? overlay(game, events) : game))
  } catch {
    return games
  }
}

function overlay(game: NflGame, events: EspnEvent[]): NflGame {
  for (const { date, status, competitions } of events) {
    if (Math.abs(Date.parse(date) - Date.parse(game.kickoff)) > SAME_GAME_MS) continue
    const side = (homeAway: string) =>
      competitions[0].competitors.find((c) => c.homeAway === homeAway)
    const home = side('home')
    const away = side('away')
    if (home?.team.abbreviation !== game.homeTeam || away?.team.abbreviation !== game.awayTeam)
      continue
    const { state, completed } = status.type
    // A postponed or cancelled game is also "post", but never completed.
    if (state !== 'in' && !completed) return game
    return {
      ...game,
      status: completed ? 'final' : 'live',
      awayScore: Number(away.score),
      homeScore: Number(home.score),
      period: status.period,
      clock: completed ? null : status.displayClock,
    }
  }
  return game
}

/** "Q3 1:25", "Final/OT", or "Live" when no clock is available. */
export function gameState(game: NflGame): string {
  if (game.status === 'final') return game.period && game.period > 4 ? 'Final/OT' : 'Final'
  if (!game.period) return 'Live'
  const quarter = game.period > 4 ? 'OT' : `Q${game.period}`
  return game.clock ? `${quarter} ${game.clock}` : quarter
}
