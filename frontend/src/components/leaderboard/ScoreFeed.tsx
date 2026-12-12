import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchPickHistory, fetchWeekGames } from '@/api/nfl'
import { getTeamNickname } from '@/assets/teamLogos'
import type { HistoricalPick, NflGame } from '@/types/nfl'

const COLLAPSED_COUNT = 3

function gameState(game: NflGame): string {
  if (game.status === 'final') return game.period && game.period > 4 ? 'Final/OT' : 'Final'
  if (!game.period) return 'Live'
  const quarter = game.period > 4 ? 'OT' : `Q${game.period}`
  return game.clock ? `${quarter} ${game.clock}` : quarter
}

function pickLine(game: NflGame, pick: HistoricalPick | undefined): string | null {
  if (!pick || pick.isVoided || pick.outcome === 'voided') return null
  const team = getTeamNickname(pick.team)
  if (pick.outcome === 'correct') return `Your ${team} pick earned ${pick.pointsEarned ?? 0} points`
  if (pick.outcome === 'incorrect') return `Your ${team} pick missed (${pick.confidence} points)`
  if (game.status === 'final') return `Your ${team} pick · ${pick.confidence} points pending`
  return `Your ${team} pick · ${pick.confidence} points riding`
}

/** What changes when a score update lands; a game whose signature changes gets the fresh marker. */
function signature(game: NflGame): string {
  return `${game.status}|${game.awayScore}|${game.homeScore}`
}

function signatures(games: NflGame[] | undefined): Map<string, string> | null {
  return games ? new Map(games.map((game) => [game.id, signature(game)])) : null
}

/**
 * Started games for the week, newest kickoff first, polled with the leaderboard. Games whose
 * score or status changed since the last poll fade in with an accent dot; the global
 * reduced-motion rule in index.css removes the fade.
 */
export function ScoreFeed({ week }: { week: number }) {
  const [expanded, setExpanded] = useState(false)
  const gamesQuery = useQuery({
    queryKey: ['games', 'week', week],
    queryFn: () => fetchWeekGames(week),
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  const historyQuery = useQuery({
    queryKey: ['picks', 'history'],
    queryFn: fetchPickHistory,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  // Compare each poll with the previous one during render (React's "adjust state when a prop
  // changes" pattern), so the marker survives unrelated re-renders like Show all.
  const [seen, setSeen] = useState(() => ({ data: gamesQuery.data, week }))
  const [fresh, setFresh] = useState<Set<string>>(() => new Set())
  if (seen.data !== gamesQuery.data || seen.week !== week) {
    const before = seen.week === week ? signatures(seen.data) : null
    const next = new Set<string>()
    if (before) {
      for (const game of gamesQuery.data ?? []) {
        const previous = before.get(game.id)
        if (previous !== undefined && previous !== signature(game)) next.add(game.id)
      }
    }
    setSeen({ data: gamesQuery.data, week })
    setFresh(next)
  }

  const started = (gamesQuery.data ?? [])
    .filter((game) => game.status === 'live' || game.status === 'final')
    .sort((a, b) => b.kickoff.localeCompare(a.kickoff))
  if (started.length === 0) return null

  const picksByGame = new Map(
    (historyQuery.data?.weeks.find((w) => w.weekNumber === week)?.picks ?? []).map((pick) => [
      pick.gameId,
      pick,
    ]),
  )
  const shown = expanded ? started : started.slice(0, COLLAPSED_COUNT)

  return (
    <section
      aria-labelledby="score-feed-heading"
      className="rounded-2xl border border-slate-200 bg-surface p-4 shadow-sm dark:border-night-line dark:bg-night-card"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="score-feed-heading" className="text-sm font-black text-primary dark:text-night-ink">
          Score updates
        </h2>
        <span className="text-xs text-ink-muted dark:text-night-muted">Newest kickoff first</span>
      </div>
      <ul id="score-feed-list" className="mt-2 divide-y divide-slate-200 dark:divide-night-line">
        {shown.map((game) => {
          const isFresh = fresh.has(game.id)
          const line = pickLine(game, picksByGame.get(game.id))
          return (
            <li
              key={game.id}
              className={`grid grid-cols-[10px_minmax(0,1fr)] items-baseline gap-2.5 py-2.5 ${isFresh ? 'animate-slide-up' : ''}`}
            >
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${isFresh ? 'bg-accent' : 'bg-slate-300 dark:bg-night-line-strong'}`}
              />
              <div className="min-w-0">
                <p className="text-xs text-ink-muted dark:text-night-muted">
                  {gameState(game)}
                  {isFresh && <span className="font-bold text-accent"> · Updated</span>}
                </p>
                <p className="font-bold text-ink dark:text-night-ink">
                  {getTeamNickname(game.awayTeam)} {game.awayScore ?? 0},{' '}
                  {getTeamNickname(game.homeTeam)} {game.homeScore ?? 0}
                </p>
                {line && <p className="text-xs text-ink-muted dark:text-night-text">{line}</p>}
              </div>
            </li>
          )
        })}
      </ul>
      {started.length > COLLAPSED_COUNT && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="score-feed-list"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1 min-h-11 text-sm font-bold text-accent underline-offset-4 hover:underline"
        >
          {expanded ? 'Show fewer' : `Show all ${started.length} games`}
        </button>
      )}
    </section>
  )
}
