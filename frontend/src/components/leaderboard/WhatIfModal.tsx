import { useContext, useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { fetchWeeklyWhatIf } from '@/api/leaderboard'
import { Button } from '@/components/ui/Button'
import { AuthContext } from '@/features/auth/AuthContext'
import type { WhatIf, WhatIfGame, WhatIfMember } from '@/types/leaderboard'
import { ordinal } from './ordinal'
import { weekLabel } from '@/features/nfl/weekLabel'

function RankChange({ member }: { member: WhatIfMember }) {
  const moved = member.baselineRank - member.rank
  if (moved === 0) return <span className="text-ink-muted dark:text-night-muted">—</span>
  return (
    <span className={moved > 0 ? 'font-bold text-success' : 'font-bold text-danger'}>
      <span aria-hidden="true">{moved > 0 ? '▲' : '▼'}</span>
      <span className="sr-only">{moved > 0 ? 'up' : 'down'}</span> {Math.abs(moved)}
    </span>
  )
}

function GamePicker({
  game,
  winner,
  onPick,
}: {
  game: WhatIfGame
  winner: string | undefined
  onPick: (team: string) => void
}) {
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      {[game.awayTeam, game.homeTeam].map((team, index) => (
        <span key={team} className="contents">
          {index === 1 && (
            <span aria-hidden="true" className="text-xs font-bold text-ink-muted">
              @
            </span>
          )}
          <button
            type="button"
            aria-pressed={winner === team}
            aria-label={`${team} wins ${game.awayTeam} @ ${game.homeTeam}`}
            onClick={() => onPick(team)}
            className={`min-h-11 min-w-16 rounded-xl border px-3 text-sm font-black transition-colors ${
              winner === team
                ? 'border-accent bg-accent text-white'
                : 'border-slate-300 bg-surface text-ink hover:border-accent dark:border-night-line-strong dark:bg-night-card dark:text-night-ink-soft'
            }`}
          >
            {team}
          </button>
        </span>
      ))}
      <span className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted dark:text-night-muted">
        {game.status === 'live' ? 'Live' : 'Not final'}
      </span>
      {game.isImpactful && (
        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs font-black text-accent">
          Can change the top 3
        </span>
      )}
    </li>
  )
}

function Standings({ data, meId }: { data: WhatIf; meId: string | undefined }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Standings under this scenario</caption>
      <thead className="bg-surface-muted text-xs uppercase tracking-[0.14em] text-ink-muted dark:bg-night-page dark:text-night-muted">
        <tr>
          <th scope="col" className="px-3 py-2 font-bold">
            Rank
          </th>
          <th scope="col" className="px-3 py-2 font-bold">
            Member
          </th>
          <th scope="col" className="px-3 py-2 text-right font-bold">
            Points
          </th>
          <th scope="col" className="px-3 py-2 text-right font-bold">
            Move
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200 dark:divide-night-line">
        {data.standings.map((member) => {
          const isMe = member.memberId === meId
          return (
            <tr
              key={member.memberId}
              aria-current={isMe ? 'true' : undefined}
              className={isMe ? 'bg-accent/10 font-bold' : undefined}
            >
              <td className="px-3 py-2">{ordinal(member.rank)}</td>
              <td className="px-3 py-2">
                {member.memberName}
                {isMe && ' (you)'}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{member.points}</td>
              <td className="px-3 py-2 text-right">
                <RankChange member={member} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

export function WhatIfModal({ week, onClose }: { week: number; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  // Read the context directly (not useAuth) so the leaderboard still renders without a provider.
  const meId = useContext(AuthContext)?.user?.id
  const [winners, setWinners] = useState<Record<string, string>>({})
  const { data, isPending, isFetching, error } = useQuery({
    queryKey: ['leaderboard', 'what-if', week, winners],
    queryFn: () => fetchWeeklyWhatIf(week, winners),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  })
  const me = data?.standings.find((member) => member.memberId === meId)

  function pick(gameId: string, team: string) {
    setWinners((current) => {
      const next = { ...current }
      if (next[gameId] === team) delete next[gameId]
      else next[gameId] = team
      return next
    })
  }

  // Focus once on open: the page refetches every minute and re-creates onClose, which would
  // otherwise pull focus back to Close while the user is picking winners.
  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="what-if-title"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-3xl rounded-2xl border border-slate-200 bg-surface p-5 shadow-lg dark:border-night-line dark:bg-night-card"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="what-if-title" className="text-lg font-black text-primary dark:text-night-ink">
              What if — {weekLabel(week)}
            </h2>
            <p className="mt-1 text-sm text-ink-muted dark:text-night-muted">
              Pick winners for any unfinished games. Nothing is saved.
            </p>
          </div>
          <Button ref={closeRef} type="button" variant="quiet" onClick={onClose}>
            Close
          </Button>
        </div>
        <div className="mt-4 max-h-[70vh] space-y-4 overflow-auto">
          {isPending && (
            <p className="text-sm text-ink-muted dark:text-night-muted">Loading games…</p>
          )}
          {error && (
            <p className="text-sm text-danger" role="alert">
              {error instanceof ApiError ? error.message : 'Could not calculate this scenario.'}
            </p>
          )}
          {me && (
            <p className="text-base font-black text-primary dark:text-night-ink">
              <span aria-live="polite">
                You: {ordinal(me.baselineRank)}
                {me.rank !== me.baselineRank && ` → ${ordinal(me.rank)}`}
              </span>
              {isFetching && (
                <span className="ml-2 text-xs font-bold text-ink-muted">updating…</span>
              )}
            </p>
          )}
          {data && data.games.length === 0 && (
            <p className="text-sm text-ink-muted dark:text-night-muted">
              Every game this week is final, so there is nothing left to change.
            </p>
          )}
          {data && data.games.length > 0 && (
            <section aria-label="Remaining games">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black text-primary dark:text-night-ink">
                  Remaining games
                </h3>
                <Button
                  type="button"
                  variant="quiet"
                  disabled={Object.keys(winners).length === 0}
                  onClick={() => setWinners({})}
                >
                  Clear all
                </Button>
              </div>
              <ul className="divide-y divide-slate-200 dark:divide-night-line">
                {data.games.map((game) => (
                  <GamePicker
                    key={game.gameId}
                    game={game}
                    winner={winners[game.gameId]}
                    onPick={(team) => pick(game.gameId, team)}
                  />
                ))}
              </ul>
            </section>
          )}
          {data && <Standings data={data} meId={meId} />}
        </div>
      </div>
    </div>
  )
}
