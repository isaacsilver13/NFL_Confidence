import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, Check } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { savePicks } from '@/api/nfl'
import { fetchCurrentPicksCard } from '@/api/session'
import { getTeamNickname } from '@/assets/teamLogos'
import { LastRefreshed } from '@/components/nfl/LastRefreshed'
import { TeamLogo } from '@/components/nfl/TeamLogo'
import { getTeamSelectionStyle } from '@/components/nfl/teamPalette'
import { getPicksCardRefetchInterval } from '@/features/nfl/picksPolling'
import { isPlayoffWeek, SUPER_BOWL_WEEK, weekLabel } from '@/features/nfl/weekLabel'
import { gameState } from '@/api/liveScores'
import type { NflGame, NflPick, NflWeek, PickInput, WeekSubmission } from '@/types/nfl'

const AUTO_SAVE_DEBOUNCE_MS = 400

interface PickDraft {
  team: string
  confidence: string
}

type PickDrafts = Record<string, PickDraft>

interface PendingSave {
  drafts: PickDrafts
  version: number
}

interface DraftSavePayload {
  submissions: PickInput[]
  voidedGameIds: string[]
}

function formatKickoff(kickoff: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(kickoff))
}

function formatSpread(spread: number): string {
  return spread > 0 ? `+${spread}` : String(spread)
}

function formatDeadline(deadline: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(deadline))
}

function initialDrafts(games: NflGame[], picks: NflPick[]): PickDrafts {
  const picksByGame = new Map(picks.map((pick) => [pick.gameId, pick]))
  return Object.fromEntries(
    games.map((game) => {
      const pick = picksByGame.get(game.id)
      const activePick = pick?.isVoided ? undefined : pick
      return [
        game.id,
        {
          team: activePick?.team ?? '',
          confidence: activePick ? String(activePick.confidence) : '',
        },
      ]
    }),
  )
}

function isCompleteDraft(game: NflGame, draft: PickDraft | undefined, gameCount: number): boolean {
  const confidence = Number(draft?.confidence ?? 0)
  return (
    Boolean(draft?.team) &&
    (draft?.team === game.awayTeam || draft?.team === game.homeTeam) &&
    Number.isInteger(confidence) &&
    confidence >= 1 &&
    confidence <= gameCount
  )
}

function draftSavePayload(
  games: NflGame[],
  drafts: PickDrafts,
  maxConfidence: number = games.length,
): DraftSavePayload {
  const candidates = games.map((game) => {
    const draft = drafts[game.id]
    const confidence = Number(draft?.confidence ?? 0)
    const isComplete = isCompleteDraft(game, draft, maxConfidence)
    return { game, team: draft?.team ?? '', confidence, isComplete }
  })
  const confidenceCounts = new Map<number, number>()
  for (const candidate of candidates) {
    if (candidate.isComplete) {
      confidenceCounts.set(
        candidate.confidence,
        (confidenceCounts.get(candidate.confidence) ?? 0) + 1,
      )
    }
  }

  const submissions: PickInput[] = []
  const voidedGameIds: string[] = []
  for (const candidate of candidates) {
    if (candidate.isComplete && confidenceCounts.get(candidate.confidence) === 1) {
      submissions.push({
        gameId: candidate.game.id,
        team: candidate.team,
        confidence: candidate.confidence,
      })
    } else {
      voidedGameIds.push(candidate.game.id)
    }
  }
  return { submissions, voidedGameIds }
}

// What the server can hold for each game without anyone else having changed it: the value it
// last returned, then every value this page has saved since, oldest first.
type ExpectedDrafts = Record<string, PickDraft[]>

function expectServerDrafts(server: PickDrafts): ExpectedDrafts {
  return Object.fromEntries(Object.entries(server).map(([gameId, draft]) => [gameId, [draft]]))
}

// Games that were voided, not submitted, come back from the server with no pick.
function expectSavedDrafts(expected: ExpectedDrafts, submissions: PickInput[]): ExpectedDrafts {
  const submittedByGame = new Map(submissions.map((pick) => [pick.gameId, pick]))
  return Object.fromEntries(
    Object.entries(expected).map(([gameId, values]) => {
      const pick = submittedByGame.get(gameId)
      const stored = { team: pick?.team ?? '', confidence: pick ? String(pick.confidence) : '' }
      return [gameId, [...values, stored]]
    }),
  )
}

// Takes the server's value only for games changed somewhere else, so a team without points
// or a conflicting pair, which this page saves as no pick, isn't wiped by its own refresh.
function mergeDrafts(
  local: PickDrafts,
  expected: ExpectedDrafts,
  server: PickDrafts,
): { drafts: PickDrafts; expected: ExpectedDrafts } {
  const drafts: PickDrafts = {}
  const stillExpected: ExpectedDrafts = {}
  for (const [gameId, next] of Object.entries(server)) {
    const values = expected[gameId] ?? []
    const seenAt = values.findLastIndex(
      (value) => value.team === next.team && value.confidence === next.confidence,
    )
    drafts[gameId] = seenAt === -1 ? next : (local[gameId] ?? next)
    // Keep the later saves: a refresh can still be showing the card from before them.
    stillExpected[gameId] = seenAt === -1 ? [next] : values.slice(seenAt)
  }
  return { drafts, expected: stillExpected }
}

// Sent with every autosave so the guesses count as part of a complete card.
function mnfGuessPayload(guesses: { points: string; yards: string }) {
  if (guesses.points.trim() === '' || guesses.yards.trim() === '') return {}
  return { mnfGuessPoints: Number(guesses.points), mnfGuessYards: Number(guesses.yards) }
}

function GamesForm({
  week,
  games,
  picks,
  submission,
}: {
  week: NflWeek
  games: NflGame[]
  picks: NflPick[]
  submission: WeekSubmission
}) {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<PickDrafts>(() => initialDrafts(games, picks))
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [isDraftSaved, setIsDraftSaved] = useState(true)
  const [mnfPoints, setMnfPoints] = useState(String(submission.mnfGuessPoints ?? ''))
  const [mnfYards, setMnfYards] = useState(String(submission.mnfGuessYards ?? ''))
  const [now, setNow] = useState(() => Date.now())
  const gameKickoffs = games
    .map((game) => Date.parse(game.kickoff))
    .filter((kickoff) => Number.isFinite(kickoff))
  const earliestKickoff = gameKickoffs.length > 0 ? Math.min(...gameKickoffs) : null
  const locksAt = week.locksAt ? Date.parse(week.locksAt) : earliestKickoff
  const isPastLock = Boolean(week.isLocked || (locksAt !== null && locksAt <= now))
  // A member who is out of the playoff pool sees the round read-only, like a locked week.
  const outReason = submission.playoffOutReason ?? null
  const isLocked = isPastLock || outReason !== null
  const draftsRef = useRef(drafts)
  const guessesRef = useRef({ points: mnfPoints, yards: mnfYards })
  const draftVersionRef = useRef(0)
  const isLockedRef = useRef(isLocked)
  const saveTimerRef = useRef<number | null>(null)
  const pendingSaveRef = useRef<PendingSave | null>(null)
  const savingRef = useRef(false)
  const expectedDraftsRef = useRef(expectServerDrafts(initialDrafts(games, picks)))
  const flushSaveRef = useRef(() => {})
  const [openChooserId, setOpenChooserId] = useState<string | null>(null)

  useEffect(() => {
    if (locksAt === null || isLocked) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isLocked, locksAt])

  useEffect(() => {
    isLockedRef.current = isLocked
  }, [isLocked])

  // Pick up changes saved elsewhere, but never over edits still waiting to be saved.
  useEffect(() => {
    if (!isDraftSaved) return
    const server = initialDrafts(games, picks)
    const merged = mergeDrafts(draftsRef.current, expectedDraftsRef.current, server)
    expectedDraftsRef.current = merged.expected
    draftsRef.current = merged.drafts
    setDrafts(merged.drafts)
  }, [games, picks, isDraftSaved])

  // Leaving the page inside the debounce window still saves the last pick.
  useEffect(() => {
    return () => flushSaveRef.current()
  }, [])

  // In the playoffs each value from 1 to 13 is used once across all four rounds, so the
  // card offers every value and greys out the ones used in earlier rounds.
  const maxConfidence = submission.confidenceMax ?? games.length
  const usedInEarlierRounds = useMemo(
    () => new Set(submission.usedConfidences ?? []),
    [submission.usedConfidences],
  )
  const isPlayoff = week.isPlayoff ?? isPlayoffWeek(week.weekNumber)
  const tiebreakGame = week.weekNumber === SUPER_BOWL_WEEK ? 'Super Bowl' : 'Monday Night'
  const roundLabel = week.label ?? weekLabel(week.weekNumber)
  const confidenceValues = Array.from({ length: maxConfidence }, (_, index) => index + 1)
  const confidenceUsageByValue = useMemo(() => {
    const usage = new Map<number, string[]>()
    for (const game of games) {
      if (!isCompleteDraft(game, drafts[game.id], maxConfidence)) continue
      const confidence = Number(drafts[game.id]?.confidence)
      const gameIds = usage.get(confidence) ?? []
      gameIds.push(game.id)
      usage.set(confidence, gameIds)
    }
    return usage
  }, [drafts, games, maxConfidence])
  const confidenceConflicts = useMemo(
    () => Array.from(confidenceUsageByValue.entries()).filter(([, gameIds]) => gameIds.length > 1),
    [confidenceUsageByValue],
  )
  const conflictingGameIds = useMemo(
    () => new Set(confidenceConflicts.flatMap(([, gameIds]) => gameIds)),
    [confidenceConflicts],
  )
  const pickedCount = useMemo(
    () => games.filter((game) => isCompleteDraft(game, drafts[game.id], maxConfidence)).length,
    [drafts, games, maxConfidence],
  )
  const hasConflicts = confidenceConflicts.length > 0
  const saveMutation = useMutation({
    mutationFn: savePicks,
  })
  // There is no Submit button: every selection saves, and a complete, conflict-free saved card
  // (with the tie-breaker guesses when the week has one) is the member's entry for the week.
  const allGamesPicked = pickedCount === games.length && games.length > 0
  const requiresGuess = submission.requiresMnfGuess === true
  const hasGuesses = mnfPoints.trim() !== '' && mnfYards.trim() !== ''
  const isCardComplete = allGamesPicked && !hasConflicts && (!requiresGuess || hasGuesses)
  const gamesLeft = games.length - pickedCount
  const isSaving = saveMutation.isPending || (!isLocked && !isDraftSaved && !submitError)
  const showSavedNote = !isLocked && !isSaving && !hasConflicts && !submitError && saved
  const cardStatus = isCardComplete
    ? isDraftSaved
      ? 'Card complete and saved'
      : 'Card complete, saving…'
    : allGamesPicked && !hasConflicts
      ? `Add your ${tiebreakGame} guesses to finish your card`
      : hasConflicts
        ? 'Each confidence value can be used only once'
        : `${gamesLeft} game${gamesLeft === 1 ? '' : 's'} left · picks save as you go`

  async function saveDraft(pendingSave: PendingSave) {
    if (savingRef.current) {
      pendingSaveRef.current = pendingSave
      return
    }

    if (isLockedRef.current) {
      if (pendingSave.version === draftVersionRef.current) {
        setSaved(false)
        setSubmitError('Picks are locked after the earliest game kickoff.')
      }
      return
    }

    const { submissions, voidedGameIds } = draftSavePayload(
      games,
      pendingSave.drafts,
      maxConfidence,
    )

    savingRef.current = true
    try {
      await saveMutation.mutateAsync({
        week: week.weekNumber,
        picks: submissions,
        voidedGameIds,
        ...mnfGuessPayload(guessesRef.current),
      })
      expectedDraftsRef.current = expectSavedDrafts(expectedDraftsRef.current, submissions)
      if (pendingSave.version === draftVersionRef.current) {
        await queryClient.invalidateQueries({ queryKey: ['picks', 'card', 'current'] })
        if (pendingSave.version === draftVersionRef.current) {
          setIsDraftSaved(true)
          setSaved(true)
          setSubmitError(null)
        }
      }
    } catch (error) {
      if (pendingSave.version === draftVersionRef.current) {
        setSaved(false)
        // A gateway error page carries no message, and an empty one would hide Retry.
        setSubmitError(
          (error instanceof ApiError && error.message) || "Could not save this week's picks.",
        )
      }
    } finally {
      savingRef.current = false
      const queuedSave = pendingSaveRef.current
      if (queuedSave && queuedSave.version > pendingSave.version) {
        pendingSaveRef.current = null
        scheduleSave(queuedSave, 0)
      } else if (draftVersionRef.current > pendingSave.version) {
        scheduleSave({ drafts: draftsRef.current, version: draftVersionRef.current }, 0)
      }
    }
  }

  function scheduleSave(pendingSave: PendingSave, delay = AUTO_SAVE_DEBOUNCE_MS) {
    pendingSaveRef.current = pendingSave
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      const nextSave = pendingSaveRef.current
      pendingSaveRef.current = null
      if (nextSave) void saveDraft(nextSave)
    }, delay)
  }

  useEffect(() => {
    flushSaveRef.current = () => {
      if (saveTimerRef.current === null) return
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      const nextSave = pendingSaveRef.current
      pendingSaveRef.current = null
      if (nextSave) void saveDraft(nextSave)
    }
  })

  function updateDraft(gameId: string, update: Partial<PickDraft>) {
    const currentDraft = draftsRef.current[gameId]
    const nextDraft = { ...currentDraft, ...update }
    if (
      nextDraft.team === currentDraft?.team &&
      nextDraft.confidence === currentDraft?.confidence
    ) {
      return
    }
    const nextDrafts = {
      ...draftsRef.current,
      [gameId]: nextDraft,
    }
    const nextVersion = draftVersionRef.current + 1
    draftsRef.current = nextDrafts
    draftVersionRef.current = nextVersion
    setIsDraftSaved(false)
    setSaved(false)
    setSubmitError(null)
    setDrafts(nextDrafts)
    scheduleSave({ drafts: nextDrafts, version: nextVersion })
  }

  function updateGuess(kind: 'points' | 'yards', value: string) {
    guessesRef.current = { ...guessesRef.current, [kind]: value }
    if (kind === 'points') setMnfPoints(value)
    else setMnfYards(value)
    const nextVersion = draftVersionRef.current + 1
    draftVersionRef.current = nextVersion
    setIsDraftSaved(false)
    setSaved(false)
    setSubmitError(null)
    scheduleSave({ drafts: draftsRef.current, version: nextVersion })
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    scheduleSave({ drafts: draftsRef.current, version: draftVersionRef.current }, 0)
  }

  // One chooser open at a time. Choosing a winner opens it if the game has no points yet.
  function chooseTeam(gameId: string, team: string) {
    const needsPoints = team !== '' && !draftsRef.current[gameId]?.confidence
    if (needsPoints) setOpenChooserId(gameId)
    else if (openChooserId !== gameId) setOpenChooserId(null)
    updateDraft(gameId, { team })
  }

  // Focus moves back to the Points button before the chooser goes inert.
  function chooseConfidence(gameId: string, confidence: string) {
    focusPointsButton(gameId)
    setOpenChooserId(null)
    updateDraft(gameId, { confidence })
  }

  function jumpToGame(gameId: string) {
    if (!isLocked) setOpenChooserId(gameId)
    focusPointsButton(gameId)
    const card = document.getElementById(`game-${gameId}`)
    if (card && 'scrollIntoView' in card) {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      card.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 pb-5 dark:border-night-line">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">
            {week.status} season {week.season}
          </p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
            {roundLabel} picks
          </h1>
        </div>
        <div className="text-right text-sm text-slate-600 dark:text-night-text">
          <p>
            {isPlayoff
              ? `Use each value from 1 to ${maxConfidence} once across the playoffs.`
              : `Use each confidence value from 1 to ${games.length} once.`}
          </p>
          {(week.locksAt || isPastLock) && (
            <p className={isPastLock ? 'font-bold text-danger' : 'font-semibold text-accent'}>
              {isPastLock
                ? 'Picks locked'
                : week.locksAt
                  ? `Locks ${formatDeadline(week.locksAt)}`
                  : null}
            </p>
          )}
          <LastRefreshed />
        </div>
      </div>

      {outReason && (
        <div className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-3">
          <p className="text-sm font-semibold text-danger">
            You&apos;re out of the playoff pool: {outReason}. Only members who play every round can
            finish in the top three.
          </p>
        </div>
      )}

      {isPastLock && (
        <div className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-3">
          <p className="text-sm font-semibold text-danger">
            The earliest game has started. This week&apos;s picks are read-only. See everyone&apos;s
            picks on the Leaderboard.
          </p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-[minmax(0,1.67fr)_minmax(15rem,1fr)] md:items-start">
        {/* Phones: this wrapper dissolves (`contents`) so the card summary sits above the games
            and the submit bar sticks to the bottom of the screen. md and up: the summary column
            sticks just below the app header. */}
        <div className="contents md:sticky md:top-20 md:col-start-2 md:row-start-1 md:block md:max-h-[calc(100dvh-6rem)] md:space-y-3 md:overflow-y-auto">
          <section
            aria-label="Your card"
            className="space-y-2.5 rounded-2xl border border-slate-200 bg-surface p-4 shadow-sm dark:border-night-line dark:bg-night-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-black text-primary dark:text-night-ink">Your card</h2>
              <span className="rounded-md bg-surface-muted px-2 py-0.5 text-xs font-bold text-ink dark:bg-night-hover dark:text-night-ink">
                {pickedCount} of {games.length} picked
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Games picked"
              aria-valuemin={0}
              aria-valuemax={games.length}
              aria-valuenow={pickedCount}
              className="h-2 overflow-hidden rounded-full bg-surface-muted dark:bg-night-hover"
            >
              <div
                className={`h-full rounded-full transition-[width] ${hasConflicts ? 'bg-danger' : 'bg-accent'}`}
                style={{ width: `${games.length ? (pickedCount / games.length) * 100 : 0}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!isLocked && (
                <p
                  data-testid="card-status"
                  className={`text-sm font-semibold ${isCardComplete ? 'text-accent' : 'text-ink-muted dark:text-night-muted'}`}
                >
                  {cardStatus}
                </p>
              )}
              {hasConflicts ? (
                <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-danger/10 px-2.5 py-1 text-xs font-black uppercase tracking-[0.1em] text-danger">
                  <AlertTriangle size={14} aria-hidden="true" /> Resolve conflicts
                </span>
              ) : isCardComplete ? (
                <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-2.5 py-1 text-xs font-black uppercase tracking-[0.1em] text-accent">
                  <Check size={14} aria-hidden="true" /> Complete
                </span>
              ) : null}
            </div>
            {requiresGuess && !isLocked && (
              <div className="grid grid-cols-2 gap-2 text-xs font-semibold sm:text-sm md:grid-cols-1">
                <label className="block">
                  {tiebreakGame} total points
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    id="mnf-points"
                    max={300}
                    value={mnfPoints}
                    onChange={(event) => updateGuess('points', event.target.value)}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 dark:border-night-line-strong dark:bg-night-page"
                  />
                </label>
                <label className="block">
                  {tiebreakGame} total offense (yards)
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    id="mnf-yards"
                    max={2000}
                    value={mnfYards}
                    onChange={(event) => updateGuess('yards', event.target.value)}
                    className="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 dark:border-night-line-strong dark:bg-night-page"
                  />
                </label>
                <p className="col-span-2 text-xs text-ink-muted md:col-span-1 dark:text-night-muted">
                  Tie-breaker only. Needed for a complete card.
                </p>
              </div>
            )}
            <div className="grid grid-cols-4 gap-1.5" role="list" aria-label="Confidence values">
              {confidenceValues.map((value) => {
                const usedBy = confidenceUsageByValue.get(value) ?? []
                const isConflict = usedBy.length > 1
                if (usedInEarlierRounds.has(value) && usedBy.length === 0)
                  return (
                    <span
                      key={value}
                      role="listitem"
                      aria-label={`Confidence ${value} used in an earlier round`}
                      title="Used in an earlier round"
                      className="inline-flex h-8 items-center justify-center rounded-md border border-dashed border-slate-300 px-1.5 text-xs font-bold text-ink-muted line-through opacity-60 dark:border-night-line-strong dark:text-night-faint"
                    >
                      {value}
                    </span>
                  )
                return (
                  <span
                    key={value}
                    role="listitem"
                    aria-label={`Confidence ${value}${usedBy.length ? ' used' : ' available'}${isConflict ? ', conflict' : ''}`}
                    className={`inline-flex h-8 items-center justify-center gap-0.5 rounded-md border px-1.5 text-xs font-bold ${isConflict ? 'border-danger bg-danger/10 text-danger' : usedBy.length ? 'border-slate-300 bg-surface-muted text-ink-muted line-through dark:border-night-line-strong dark:bg-night-page dark:text-night-faint' : 'border-accent/40 bg-accent/5 text-accent'}`}
                  >
                    {usedBy.length > 0 && <Check size={11} aria-hidden="true" />}
                    {value}
                  </span>
                )
              })}
            </div>
          </section>

          {(submitError || isSaving || showSavedNote || (saved && hasConflicts)) && (
            <div
              data-testid="submit-bar"
              className="sticky bottom-3 z-10 order-last flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-surface/95 p-3 shadow-lg shadow-primary/10 backdrop-blur md:static md:order-none md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none dark:border-night-line dark:bg-night-card/95 md:dark:bg-transparent"
            >
              {submitError ? null : isSaving ? (
                <p
                  role="status"
                  className="text-sm font-semibold text-ink-muted dark:text-night-muted"
                >
                  Saving…
                </p>
              ) : saved && hasConflicts ? (
                <p role="status" className="text-sm font-semibold text-accent">
                  Picks saved, but conflicts must be resolved before this week is complete.
                </p>
              ) : showSavedNote ? (
                <p
                  role="status"
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent"
                >
                  <Check size={14} aria-hidden="true" /> All changes saved
                </p>
              ) : null}
              {submitError && (
                <>
                  <p role="alert" className="text-sm text-danger">
                    {submitError}
                  </p>
                  {!isLocked && (
                    <button
                      type="button"
                      disabled={saveMutation.isPending}
                      onClick={() =>
                        scheduleSave(
                          { drafts: draftsRef.current, version: draftVersionRef.current },
                          0,
                        )
                      }
                      className="min-h-11 rounded-xl border border-current px-3 py-2 text-sm font-bold disabled:opacity-60"
                    >
                      Retry save
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-3 md:col-start-1 md:row-start-1">
          {confidenceConflicts.length > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger"
            >
              <p className="font-bold">Conflicting picks</p>
              <p className="mt-1">
                These picks will be voided unless fixed. They remain invalid until fixed because
                each confidence value can be used only once.
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {confidenceConflicts.map(([confidence, gameIds]) => (
                  <li key={confidence}>
                    <button
                      type="button"
                      className="text-left font-semibold underline decoration-danger/40 underline-offset-2 hover:decoration-danger"
                      onClick={() => jumpToGame(gameIds[0])}
                    >
                      {confidence} point{confidence === 1 ? '' : 's'}:{' '}
                      {gameIds
                        .map((gameId) => {
                          const game = games.find((candidate) => candidate.id === gameId)
                          return game ? `${game.awayTeam} at ${game.homeTeam}` : gameId
                        })
                        .join(', ')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {games.map((game) => {
            const draft = drafts[game.id] ?? { team: '', confidence: '' }
            const selectedConfidence = Number(draft.confidence)
            const isPicked = isCompleteDraft(game, draft, maxConfidence)
            const isConflicting = conflictingGameIds.has(game.id)
            const isChoosing = !isLocked && openChooserId === game.id
            const matchup = `${game.awayTeam} at ${game.homeTeam}`
            const statusLabel = isConflicting
              ? 'Conflict'
              : isPicked
                ? 'Picked'
                : !isLocked
                  ? 'Needs pick'
                  : draft.team
                    ? 'Incomplete'
                    : 'No pick'
            return (
              <fieldset
                key={game.id}
                id={`game-${game.id}`}
                data-testid={`pick-card-${game.id}`}
                className={`min-w-0 scroll-mt-24 rounded-2xl border bg-surface p-3 shadow-sm transition-colors sm:px-4 dark:bg-night-card ${isConflicting ? 'border-danger bg-danger/5 dark:border-danger' : isChoosing ? 'border-accent dark:border-accent' : 'border-slate-200 dark:border-night-line'}`}
              >
                <legend className="sr-only">{matchup}</legend>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                  <span className="font-semibold text-ink-muted dark:text-night-muted">
                    {formatKickoff(game.kickoff)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-bold ${isConflicting ? 'bg-danger/10 text-danger' : isPicked ? 'bg-success/15 text-success dark:text-night-success' : 'bg-surface-muted text-ink-muted dark:bg-night-hover dark:text-night-muted'}`}
                  >
                    {isConflicting ? (
                      <AlertTriangle size={12} aria-hidden="true" />
                    ) : isPicked ? (
                      <Check size={12} aria-hidden="true" />
                    ) : null}
                    {statusLabel}
                  </span>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                  <MatchupTeam game={game} side="away" />
                  {game.status !== 'scheduled' &&
                  game.awayScore !== null &&
                  game.homeScore !== null ? (
                    <div className="flex flex-col items-center leading-tight">
                      <span className="text-sm font-black text-primary dark:text-night-ink">
                        {game.awayScore}–{game.homeScore}
                      </span>
                      <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-ink-muted dark:text-night-muted">
                        {game.isTie ? 'Final · Tie' : gameState(game)}
                      </span>
                    </div>
                  ) : (
                    <span className="text-xs font-semibold text-ink-muted dark:text-night-muted">
                      at
                    </span>
                  )}
                  <MatchupTeam game={game} side="home" />
                </div>
                <p className="mt-2 text-[11px] text-ink-muted dark:text-night-faint">
                  {game.venueName ?? 'Venue unavailable'}
                  {game.venueLocation && ` · ${game.venueLocation}`} · Line:{' '}
                  {game.spreadTeam && game.spread !== null
                    ? `${game.spreadTeam} ${formatSpread(game.spread)}`
                    : 'Not available'}
                </p>
                {isLocked ? (
                  <p className="mt-2.5 rounded-lg bg-surface-muted px-2.5 py-2 text-sm font-bold text-ink dark:bg-night-hover dark:text-night-ink-soft">
                    {draft.team
                      ? `Pick: ${getTeamNickname(draft.team)}${draft.confidence ? ` · Confidence ${draft.confidence}` : ''}`
                      : 'No pick saved'}
                  </p>
                ) : (
                  <>
                    <div className="mt-2.5 grid grid-cols-3 gap-2">
                      <div
                        role="group"
                        aria-label={`Winner for ${matchup}`}
                        className="col-span-2 grid grid-cols-2 gap-2"
                      >
                        {[game.awayTeam, game.homeTeam].map((team) => {
                          const isSelected = draft.team === team
                          return (
                            <button
                              key={team}
                              id={`team-${game.id}-${team}`}
                              type="button"
                              aria-pressed={isSelected}
                              onClick={() => chooseTeam(game.id, isSelected ? '' : team)}
                              style={isSelected ? getTeamSelectionStyle(team) : undefined}
                              className={`min-h-11 min-w-0 rounded-lg border px-2 py-1.5 text-sm font-bold leading-tight transition-colors duration-150 ${isSelected ? 'shadow-sm' : 'border-slate-300 bg-white text-ink hover:border-sky hover:bg-sky/10 dark:border-night-line-strong dark:bg-night-page dark:text-night-ink-soft dark:hover:border-night-accent'}`}
                            >
                              {getTeamNickname(team)}
                            </button>
                          )
                        })}
                      </div>
                      <button
                        id={`points-${game.id}`}
                        type="button"
                        aria-expanded={isChoosing}
                        aria-controls={`confidence-${game.id}`}
                        onClick={() => setOpenChooserId(isChoosing ? null : game.id)}
                        className={`min-h-11 min-w-0 rounded-lg border px-2 py-1.5 text-sm font-bold leading-tight transition-colors duration-150 ${isChoosing ? 'border-accent bg-accent/10 text-accent' : draft.confidence ? 'border-gold bg-gold/10 text-ink dark:text-night-ink' : 'border-slate-300 bg-white text-ink hover:border-gold hover:bg-gold/10 dark:border-night-line-strong dark:bg-night-page dark:text-night-ink-soft'}`}
                      >
                        {draft.confidence
                          ? `${draft.confidence} point${draft.confidence === '1' ? '' : 's'}`
                          : 'Points'}
                      </button>
                    </div>
                    <div
                      id={`confidence-${game.id}`}
                      inert={!isChoosing}
                      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${isChoosing ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
                    >
                      <div className="min-h-0 overflow-hidden">
                        <div
                          role="group"
                          aria-label={`Confidence for ${matchup}`}
                          className="grid max-w-sm grid-cols-4 gap-1.5 p-0.5 pt-2"
                        >
                          {confidenceValues.map((value) => {
                            const isSelected = selectedConfidence === value
                            const isUsedElsewhere =
                              confidenceUsageByValue
                                .get(value)
                                ?.some((gameId) => gameId !== game.id) ?? false
                            const isUsedEarlier = usedInEarlierRounds.has(value) && !isSelected
                            return (
                              <button
                                key={value}
                                type="button"
                                aria-pressed={isSelected}
                                disabled={isUsedEarlier}
                                aria-label={`${value}${isUsedEarlier ? ' used in an earlier round' : isUsedElsewhere ? ' already used' : ''}`}
                                title={
                                  isUsedEarlier
                                    ? 'Used in an earlier round.'
                                    : isUsedElsewhere
                                      ? 'This confidence value is already used.'
                                      : undefined
                                }
                                onClick={() =>
                                  chooseConfidence(game.id, isSelected ? '' : String(value))
                                }
                                className={`h-11 w-full rounded-lg border text-sm font-bold transition-colors duration-150 ${isSelected ? 'border-gold bg-gold text-white shadow-sm' : isUsedEarlier ? 'cursor-not-allowed border-dashed border-slate-300 bg-surface-muted text-ink-muted line-through opacity-60 dark:border-night-line-strong dark:bg-night-page dark:text-night-faint' : isUsedElsewhere ? 'border-gold/60 bg-gold/10 text-gold hover:bg-gold/20' : 'border-slate-300 bg-white text-ink hover:border-gold hover:bg-gold/10 dark:border-night-line-strong dark:bg-night-page dark:text-night-ink-soft'}`}
                              >
                                {value}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </fieldset>
            )
          })}
        </div>
      </div>
    </form>
  )
}

function MatchupTeam({ game, side }: { game: NflGame; side: 'away' | 'home' }) {
  const team = side === 'away' ? game.awayTeam : game.homeTeam
  const record = side === 'away' ? game.awayRecord : game.homeRecord
  const isWinner = game.status === 'final' && !game.isTie && game.winningTeam === team
  return (
    <div
      className={`flex min-w-0 items-center gap-1.5 ${side === 'home' ? 'justify-end text-right' : ''}`}
    >
      <TeamLogo code={team} size="sm" decorative />
      <div className="min-w-0">
        <span
          data-testid={`team-name-${game.id}-${side}`}
          className={`block text-sm font-bold [overflow-wrap:anywhere] ${isWinner ? 'text-accent' : 'text-ink dark:text-night-ink'}`}
        >
          {getTeamNickname(team)}
        </span>
        {record && (
          <span
            data-testid={`team-record-${game.id}-${side}`}
            className="text-[11px] font-semibold text-ink-muted dark:text-night-muted"
          >
            ({record})
          </span>
        )}
      </div>
    </div>
  )
}

function focusPointsButton(gameId: string) {
  document.getElementById(`points-${gameId}`)?.focus({ preventScroll: true })
}

function PicksScrollPane({ children }: { children: ReactNode }) {
  return (
    <div data-testid="picks-scroll-pane" className="pb-4 sm:pb-0">
      {children}
    </div>
  )
}

function NoPicksOpenYet() {
  return (
    <div className="animate-fade-in space-y-2">
      <h1 className="text-3xl font-black text-primary dark:text-night-ink">No picks open yet</h1>
      <p className="text-slate-600 dark:text-night-text">
        Picks open once the next NFL week is loaded. Check back soon or ask your commissioner.
      </p>
    </div>
  )
}

export function PicksPage() {
  const {
    data: picksCard,
    isPending,
    error,
  } = useQuery({
    queryKey: ['picks', 'card', 'current'],
    queryFn: fetchCurrentPicksCard,
    staleTime: 10_000,
    refetchInterval: (query) => getPicksCardRefetchInterval(query.state.data),
  })

  if (isPending)
    return (
      <p className="animate-fade-in text-slate-600 dark:text-night-text">
        Loading this week&apos;s games…
      </p>
    )

  // The server answers 404 between seasons / before the next week is loaded: not a failure.
  if (error instanceof ApiError && error.status === 404) return <NoPicksOpenYet />

  if (error)
    return (
      <p className="animate-fade-in text-danger">
        {error instanceof ApiError ? error.message : "Could not load this week's games."}
      </p>
    )

  const week = picksCard?.week
  const games = picksCard?.games
  const picks = picksCard?.picks
  const submission = picksCard?.submission

  if (!week || !games || !picks || !submission) return <NoPicksOpenYet />

  if (games.length === 0)
    return (
      <div className="animate-fade-in space-y-2">
        <h1 className="text-3xl font-black text-primary dark:text-night-ink">
          {weekLabel(week.weekNumber)}
        </h1>
        <p className="text-slate-600 dark:text-night-text">No games are scheduled for this week.</p>
      </div>
    )

  return (
    <PicksScrollPane>
      <GamesForm key={week.id} week={week} games={games} picks={picks} submission={submission} />
    </PicksScrollPane>
  )
}
