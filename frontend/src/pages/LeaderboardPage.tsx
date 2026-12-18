import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trophy } from 'lucide-react'
import { ApiError } from '@/api/client'
import { fetchWeeklyLeaderboard } from '@/api/leaderboard'
import { fetchCurrentWeek, fetchStartedWeeks } from '@/api/nfl'
import { LastRefreshed } from '@/components/nfl/LastRefreshed'
import { AllPicksModal } from '@/components/leaderboard/AllPicksModal'
import { OutcomeScenariosModal } from '@/components/leaderboard/OutcomeScenariosModal'
import { ScoreFeed } from '@/components/leaderboard/ScoreFeed'
import { WhatIfModal } from '@/components/leaderboard/WhatIfModal'
import { Button } from '@/components/ui/Button'
import { SortableTh } from '@/components/ui/SortableTable'
import { useTableSort } from '@/components/ui/useTableSort'
import type { GameLabel, LeaderboardMember, MemberGamePick } from '@/types/leaderboard'
import { isPlayoffWeek, weekLabel } from '@/features/nfl/weekLabel'

interface WeekOption {
  weekNumber: number
  isCurrent: boolean
}

function buildWeekOptions(
  completedWeeks: { weekNumber: number }[],
  currentWeekNumber: number | undefined,
): WeekOption[] {
  const options = completedWeeks.map((week) => ({ weekNumber: week.weekNumber, isCurrent: false }))
  if (currentWeekNumber !== undefined && !options.some((o) => o.weekNumber === currentWeekNumber)) {
    options.push({ weekNumber: currentWeekNumber, isCurrent: true })
  }
  return options.sort((a, b) => a.weekNumber - b.weekNumber)
}

function formatPicksRemaining(picks: MemberGamePick[]): string {
  const formatted = picks
    .filter((pick) => pick.team && pick.confidence !== null)
    .map((pick) => `${pick.team} (${pick.confidence})`)
  return formatted.length > 0 ? formatted.join(', ') : '—'
}

// Rank and Member stay pinned while the wide table scrolls, so Points (third) is always
// visible on a phone. Pinned cells need opaque backgrounds to cover what scrolls under them.
const CELL = 'px-3 py-4 sm:px-5'
const STICKY_RANK = 'sticky left-0 z-10 w-12 min-w-12 px-2 sm:w-16 sm:min-w-16 sm:px-5'
const STICKY_MEMBER =
  'sticky left-12 z-10 w-24 min-w-24 px-2 break-words sm:left-16 sm:break-normal sm:w-auto sm:min-w-28 sm:px-5'
// The "Rank" header is wider than its one-digit cells, so it shrinks on phones to keep the column slim.
const RANK_HEAD_PHONE = 'text-[0.65rem] tracking-normal sm:text-xs sm:tracking-[0.14em]'
const STICKY_HEAD_BG = 'bg-surface-muted dark:bg-night-page'
const STICKY_BODY_BG = 'bg-surface dark:bg-night-card'

function LeaderboardTable({
  standings,
  nightGames,
  onSelectMember,
}: {
  standings: LeaderboardMember[]
  nightGames: GameLabel[]
  /** Set once picks are revealed; makes each member name open that member's picks. */
  onSelectMember?: (member: LeaderboardMember) => void
}) {
  // Once nothing is left to play every non-podium finisher is "eliminated", which says nothing.
  const showEliminated = standings.some((member) => member.pointsRemaining > 0)
  // The backend sends night games only once Sunday night has kicked off.
  const showPicksRemaining = nightGames.length > 0
  const sort = useTableSort(standings, {
    rank: { value: (m) => m.rank },
    member: { value: (m) => m.memberName },
    correct: { value: (m) => m.correctPicks, numeric: true },
    points: { value: (m) => m.totalPoints, numeric: true },
    pointsLeft: { value: (m) => m.pointsRemaining, numeric: true },
    maxPoints: { value: (m) => m.maxPointsPossible, numeric: true },
    // Confidence points still riding on the night games.
    nightGames: {
      value: (m) =>
        m.nightGamePicks.length === 0
          ? null
          : m.nightGamePicks.reduce((sum, pick) => sum + (pick.confidence ?? 0), 0),
      numeric: true,
    },
  })
  return (
    <div className="space-y-2">
      {/* isolate: keeps the pinned cells' z-10 inside the table so they can't paint over the sticky app header. */}
      <div className="isolate overflow-x-auto rounded-2xl border border-slate-200 bg-surface shadow-sm dark:border-night-line dark:bg-night-card">
        <table className="w-full min-w-[600px] text-left text-sm">
          <caption className="sr-only">Weekly leaderboard rankings</caption>
          <thead className="bg-surface-muted text-xs uppercase tracking-[0.14em] text-ink-muted dark:bg-night-page dark:text-night-muted">
            <tr>
              <SortableTh
                label="Rank"
                columnKey="rank"
                sort={sort}
                hideIconOnPhone
                className={`${STICKY_RANK} ${STICKY_HEAD_BG} ${RANK_HEAD_PHONE} py-4`}
              />
              <SortableTh
                label="Member"
                columnKey="member"
                sort={sort}
                className={`${STICKY_MEMBER} ${STICKY_HEAD_BG} py-4`}
              />
              <SortableTh
                label="Points"
                columnKey="points"
                sort={sort}
                align="right"
                className={CELL}
              />
              <SortableTh
                label="Correct"
                columnKey="correct"
                sort={sort}
                align="right"
                className={CELL}
              />
              <SortableTh
                label="Points Left"
                columnKey="pointsLeft"
                sort={sort}
                align="right"
                className={CELL}
              />
              <SortableTh
                label="Max Points"
                columnKey="maxPoints"
                sort={sort}
                align="right"
                className={CELL}
              />
              {showPicksRemaining && (
                <SortableTh
                  label="SNF/MNF"
                  columnKey="nightGames"
                  sort={sort}
                  align="right"
                  className={`${CELL} whitespace-nowrap`}
                />
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-night-line">
            {sort.sortedRows.map((member) => (
              <tr
                key={member.memberId}
                className={`transition-colors hover:bg-surface-muted/60 dark:hover:bg-slate-950/60 dev-dark:hover:bg-surface-hover ${
                  showEliminated && member.isEliminated ? 'opacity-60' : ''
                }`}
              >
                <th
                  scope="row"
                  className={`${STICKY_RANK} ${STICKY_BODY_BG} py-4 font-black text-primary dark:text-night-ink`}
                >
                  {member.rank}
                </th>
                <td className={`${STICKY_MEMBER} ${STICKY_BODY_BG} py-4 font-bold`}>
                  {onSelectMember ? (
                    <button
                      type="button"
                      onClick={() => onSelectMember(member)}
                      className="text-left font-bold underline decoration-dotted underline-offset-4 hover:text-accent"
                    >
                      {member.memberName}
                    </button>
                  ) : (
                    member.memberName
                  )}
                  {showEliminated && member.isEliminated && (
                    <span className="mt-1 block w-fit rounded-full sm:ml-2 sm:mt-0 sm:inline bg-danger/10 px-2 py-0.5 text-[0.65rem] font-black uppercase tracking-[0.1em] text-danger">
                      Eliminated
                    </span>
                  )}
                </td>
                <td className={`${CELL} text-right font-black text-accent`}>
                  {member.totalPoints}
                </td>
                <td className={`${CELL} text-right`}>{member.correctPicks}</td>
                <td className={`${CELL} text-right`}>{member.pointsRemaining}</td>
                <td className={`${CELL} text-right`}>{member.maxPointsPossible}</td>
                {showPicksRemaining && (
                  <td className={`${CELL} text-right whitespace-nowrap`}>
                    {formatPicksRemaining(member.nightGamePicks)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {showEliminated && standings.some((member) => member.isEliminated) && (
        <p className="text-xs text-ink-muted dark:text-night-muted">
          Eliminated: can no longer finish in the top 3, whatever the remaining games do.
        </p>
      )}
    </div>
  )
}

export function LeaderboardPage({
  week: controlledWeek,
  onWeekChange,
}: { week?: number; onWeekChange?: (week: number) => void } = {}) {
  const [week, setWeek] = useState<number>()
  const [showAllPicks, setShowAllPicks] = useState(false)
  const [selectedMember, setSelectedMember] = useState<{ id: string; name: string }>()
  const [showOutcomeScenarios, setShowOutcomeScenarios] = useState(false)
  const [showWhatIf, setShowWhatIf] = useState(false)
  const weeksQuery = useQuery({
    queryKey: ['leaderboard', 'weeks', 'started'],
    queryFn: fetchStartedWeeks,
    staleTime: 10 * 60_000,
  })
  const currentWeekQuery = useQuery({
    queryKey: ['weeks', 'current'],
    queryFn: fetchCurrentWeek,
    staleTime: 60_000,
  })
  const completedWeeks = weeksQuery.data ?? []
  const weekOptions = buildWeekOptions(completedWeeks, currentWeekQuery.data?.weekNumber)
  const selectedWeek =
    controlledWeek ?? week ?? currentWeekQuery.data?.weekNumber ?? weekOptions.at(-1)?.weekNumber
  const query = useQuery({
    queryKey: ['leaderboard', 'week', selectedWeek],
    queryFn: () => fetchWeeklyLeaderboard(selectedWeek as number),
    enabled: selectedWeek !== undefined,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  // A playoff round has no winner of its own, so the top-3 tools only apply to regular weeks.
  const isPlayoffRound = isPlayoffWeek(selectedWeek)
  const canShowOutcomeScenarios =
    !isPlayoffRound &&
    selectedWeek === currentWeekQuery.data?.weekNumber &&
    query.data?.outcomeScenariosAvailable === true
  const canShowWhatIf =
    !isPlayoffRound &&
    selectedWeek === currentWeekQuery.data?.weekNumber &&
    query.data?.picksRevealed === true

  return (
    <div className="animate-fade-in space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">Weekly race</p>
          <h1 className="mt-2 flex items-center gap-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
            <Trophy className="text-gold" size={25} aria-hidden="true" /> Weekly Leaderboard
          </h1>
          <LastRefreshed className="mt-1" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {query.data && query.data.standings.length > 0 && query.data.picksRevealed && (
            <Button type="button" variant="secondary" onClick={() => setShowAllPicks(true)}>
              See everyone&apos;s picks
            </Button>
          )}
          {canShowOutcomeScenarios && (
            <Button type="button" variant="secondary" onClick={() => setShowOutcomeScenarios(true)}>
              See possible finishes
            </Button>
          )}
          {canShowWhatIf && (
            <Button type="button" variant="secondary" onClick={() => setShowWhatIf(true)}>
              What if…
            </Button>
          )}
          <label className="flex items-center gap-3 text-sm font-bold text-ink-muted dark:text-night-text">
            Week
            <select
              value={selectedWeek ?? ''}
              onChange={(event) => {
                const nextWeek = Number(event.target.value)
                setWeek(nextWeek)
                onWeekChange?.(nextWeek)
              }}
              className="min-h-11 rounded-xl border border-slate-300 bg-surface px-3 text-ink shadow-sm dark:border-night-line-strong dark:bg-night-card dark:text-night-ink-soft"
            >
              {weekOptions.map(({ weekNumber, isCurrent }) => (
                <option key={weekNumber} value={weekNumber}>
                  {weekLabel(weekNumber)}
                  {isCurrent ? ' — Live' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      {showAllPicks && selectedWeek !== undefined && (
        <AllPicksModal week={selectedWeek} onClose={() => setShowAllPicks(false)} />
      )}
      {selectedMember && selectedWeek !== undefined && (
        <AllPicksModal
          week={selectedWeek}
          member={selectedMember}
          onClose={() => setSelectedMember(undefined)}
        />
      )}
      {showOutcomeScenarios && selectedWeek !== undefined && (
        <OutcomeScenariosModal week={selectedWeek} onClose={() => setShowOutcomeScenarios(false)} />
      )}
      {showWhatIf && selectedWeek !== undefined && (
        <WhatIfModal week={selectedWeek} onClose={() => setShowWhatIf(false)} />
      )}

      {selectedWeek === undefined && !weeksQuery.isPending && !currentWeekQuery.isPending && (
        <p className="text-slate-600 dark:text-night-text">No weeks available yet.</p>
      )}
      {selectedWeek !== undefined && query.isPending && (
        <p className="text-slate-600 dark:text-night-text" aria-live="polite">
          Loading weekly results...
        </p>
      )}
      {query.error && (
        <p className="text-danger" role="alert">
          {query.error instanceof ApiError && query.error.status === 404
            ? `${weekLabel(selectedWeek)} has no completed results.`
            : 'Could not load the weekly leaderboard.'}
        </p>
      )}
      {query.data && query.data.standings.length === 0 && (
        <p className="text-slate-600 dark:text-night-text">No completed results for this week.</p>
      )}
      {isPlayoffRound && (
        <p className="text-sm text-slate-600 dark:text-night-text">
          These are this round&apos;s results. There&apos;s no round winner: the playoff top 3 is
          decided across all four rounds, under Standings.
        </p>
      )}
      {selectedWeek !== undefined && <ScoreFeed week={selectedWeek} />}
      {!isPlayoffRound && query.data?.impactfulGames && query.data.impactfulGames.length > 0 && (
        <section
          aria-labelledby="impactful-games-heading"
          className="rounded-2xl border border-slate-200 bg-surface p-4 shadow-sm dark:border-night-line dark:bg-night-card"
        >
          <h2
            id="impactful-games-heading"
            className="text-sm font-black text-primary dark:text-night-ink"
          >
            Games that can change the top 3
          </h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {query.data.impactfulGames.map((game) => (
              <li
                key={game.gameId}
                className="rounded-full bg-accent/10 px-3 py-1.5 text-xs font-black text-accent"
              >
                {game.awayTeam} @ {game.homeTeam}
              </li>
            ))}
          </ul>
        </section>
      )}
      {query.data && query.data.standings.length > 0 && (
        <LeaderboardTable
          standings={query.data.standings}
          nightGames={query.data.nightGames}
          onSelectMember={
            query.data.picksRevealed
              ? (member) => setSelectedMember({ id: member.memberId, name: member.memberName })
              : undefined
          }
        />
      )}
    </div>
  )
}
