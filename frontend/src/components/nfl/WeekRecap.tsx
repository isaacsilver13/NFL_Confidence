import { useEffect, useState } from 'react'
import { getTeamNickname } from '@/assets/teamLogos'
import { Button } from '@/components/ui/Button'
import type { HistoricalPick } from '@/types/nfl'

const RECAP_STEP_MS = 360

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** Scored picks in kickoff order, or null while any non-voided pick is still unscored. */
function recapPicks(picks: HistoricalPick[]): HistoricalPick[] | null {
  // Cancelled games are never scored, so they would otherwise hold the recap back forever.
  const counted = picks.filter(
    (pick) => !pick.isVoided && pick.outcome !== 'voided' && pick.status !== 'cancelled',
  )
  if (counted.length === 0 || counted.some((pick) => pick.outcome === 'unscored')) return null
  return [...counted].sort((a, b) => a.kickoff.localeCompare(b.kickoff))
}

/**
 * Replays a finished week's cumulative points one game at a time. Autoplays once on mount;
 * under prefers-reduced-motion it starts on the full chart with no autoplay or Play button.
 * Callers key it by week so a new week starts a fresh replay.
 */
export function WeekRecap({ picks }: { picks: HistoricalPick[] }) {
  const games = recapPicks(picks)
  // Mounting the replay only once the week is complete means a week that finishes while the
  // page is open starts from a fresh replay state (and the full chart under reduced motion).
  return games ? <RecapReplay games={games} /> : null
}

function RecapReplay({ games }: { games: HistoricalPick[] }) {
  const [reduced] = useState(prefersReducedMotion)
  const count = games.length
  const [step, setStep] = useState(reduced ? count : 0)
  const [wantsPlay, setWantsPlay] = useState(!reduced)
  const playing = wantsPlay && step < count

  useEffect(() => {
    if (!playing) return
    const timer = window.setTimeout(() => setStep((value) => value + 1), RECAP_STEP_MS)
    return () => window.clearTimeout(timer)
  }, [playing, step])

  const cumulative = games.reduce<number[]>(
    (totals, pick) => [...totals, (totals.at(-1) ?? 0) + (pick.pointsEarned ?? 0)],
    [],
  )
  const finalPoints = cumulative.at(-1) ?? 0
  const correct = games.filter((pick) => pick.outcome === 'correct')
  const best = correct.reduce<HistoricalPick | null>(
    (top, pick) => (!top || (pick.pointsEarned ?? 0) > (top.pointsEarned ?? 0) ? pick : top),
    null,
  )
  const miss = games
    .filter((pick) => pick.outcome === 'incorrect')
    .reduce<HistoricalPick | null>(
      (top, pick) => (!top || pick.confidence > top.confidence ? pick : top),
      null,
    )
  const active = step > 0 ? games[step - 1] : null
  const facts: [string, string][] = [
    ['Points earned', `${finalPoints} across ${correct.length} correct picks`],
  ]
  if (best)
    facts.push(['Best call', `${getTeamNickname(best.team)} · +${best.pointsEarned} points`])
  if (miss)
    facts.push([
      'Costliest miss',
      `${getTeamNickname(miss.team)} · ${miss.confidence} confidence points at stake`,
    ])

  return (
    <section
      aria-labelledby="week-recap-heading"
      className="rounded-2xl border border-slate-200 bg-surface p-4 shadow-sm dark:border-night-line dark:bg-night-card"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="week-recap-heading" className="text-sm font-black text-primary dark:text-night-ink">
          Week recap
        </h3>
        <span className="text-xs text-ink-muted dark:text-night-muted">Kickoff order</span>
      </div>
      <div className="mt-3 grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div>
          <ol
            aria-label="Cumulative points by game"
            className="grid items-end gap-1"
            style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
          >
            {games.map((pick, index) => {
              const shown = step > index
              return (
                <li
                  key={pick.id}
                  aria-label={`Game ${index + 1}: ${shown ? `${cumulative[index]} cumulative points` : 'awaiting replay'}`}
                  aria-current={step === index + 1 ? 'step' : undefined}
                  className="grid justify-items-center gap-1 text-[0.7rem] font-bold text-ink-muted dark:text-night-muted"
                >
                  <span aria-hidden="true">{shown ? cumulative[index] : '–'}</span>
                  <span
                    aria-hidden="true"
                    className={`flex h-20 w-full max-w-8 items-end overflow-hidden rounded-md bg-surface-muted dark:bg-night-page ${step === index + 1 ? 'outline-2 outline-offset-2 outline-accent' : ''}`}
                  >
                    <span
                      className="w-full rounded-t-md bg-accent transition-[height] duration-300 ease-out"
                      style={{
                        height: `${shown && finalPoints > 0 ? (cumulative[index] / finalPoints) * 100 : 0}%`,
                      }}
                    />
                  </span>
                  <span aria-hidden="true">{index + 1}</span>
                </li>
              )
            })}
          </ol>
          <div
            role="status"
            aria-live={playing ? 'off' : 'polite'}
            className="mt-3 rounded-xl bg-surface-muted px-3 py-2.5 dark:bg-night-page"
          >
            <p className="font-bold text-ink dark:text-night-ink">
              {active
                ? `${getTeamNickname(active.awayTeam)} at ${getTeamNickname(active.homeTeam)}`
                : 'Ready to replay'}
            </p>
            <p className="text-xs text-ink-muted dark:text-night-text">
              {active
                ? `${getTeamNickname(active.team)} pick · ${active.confidence} confidence · ${active.pointsEarned ?? 0} earned · ${cumulative[step - 1]} total`
                : 'Step through the week in kickoff order.'}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {!reduced && (
              <Button
                onClick={() => {
                  if (playing) return setWantsPlay(false)
                  if (step >= count) setStep(0)
                  setWantsPlay(true)
                }}
              >
                {playing ? 'Pause recap' : step >= count ? 'Replay from start' : 'Play recap'}
              </Button>
            )}
            <Button
              variant={reduced ? 'primary' : 'secondary'}
              disabled={playing || step >= count}
              onClick={() => setStep((value) => Math.min(value + 1, count))}
            >
              Step forward
            </Button>
            <Button
              variant="quiet"
              disabled={step === 0}
              onClick={() => {
                setWantsPlay(false)
                setStep(0)
              }}
            >
              Start over
            </Button>
          </div>
        </div>
        <dl className="divide-y divide-slate-200 dark:divide-night-line">
          {facts.map(([label, value]) => (
            <div key={label} className="py-2.5 first:pt-0">
              <dt className="text-sm font-black text-ink dark:text-night-ink">{label}</dt>
              <dd className="text-xs text-ink-muted dark:text-night-text">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}
