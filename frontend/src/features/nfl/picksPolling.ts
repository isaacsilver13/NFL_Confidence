import type { CurrentPicksCard } from '@/api/session'

export const LIVE_GAME_POLL_INTERVAL_MS = 30_000

export function getPicksCardRefetchInterval(data: CurrentPicksCard | undefined): number | false {
  // A score with no winner or tie is an ESPN final the server has not recorded yet: keep polling.
  const waiting = data?.games.some(
    (game) =>
      game.status === 'live' ||
      (game.status === 'final' && game.homeScore !== null && !game.winningTeam && !game.isTie),
  )
  return waiting ? LIVE_GAME_POLL_INTERVAL_MS : false
}
