import { useQuery } from '@tanstack/react-query'
import { fetchPlayoffStandings } from '@/api/leaderboard'
import type { PlayoffRound, PlayoffStandings } from '@/types/leaderboard'

function formatCents(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100)
}

function roundStatus(round: PlayoffRound): string {
  if (round.isComplete) return 'Final'
  if (round.isLocked) return 'In progress'
  if (round.isImported) return 'Picks open'
  return 'Not set yet'
}

function PlayoffTable({ data }: { data: PlayoffStandings }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-surface shadow-sm dark:border-night-line dark:bg-night-card">
      <table className="w-full min-w-[640px] text-left text-sm">
        <caption className="sr-only">Playoff standings</caption>
        <thead className="bg-surface-muted text-xs uppercase tracking-[0.14em] text-ink-muted dark:bg-night-page dark:text-night-muted">
          <tr>
            <th className="px-3 py-3 sm:px-5">Rank</th>
            <th className="px-3 py-3 sm:px-5">Member</th>
            <th className="px-3 py-3 text-right sm:px-5">Points</th>
            <th className="px-3 py-3 text-right sm:px-5">Correct</th>
            <th className="px-3 py-3 text-right sm:px-5">Max Points</th>
            <th className="px-3 py-3 sm:px-5">Values used</th>
            {data.isFinal && <th className="px-3 py-3 text-right sm:px-5">Payout</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-night-line">
          {data.standings.map((member) => (
            <tr key={member.memberId} className={member.isEligible ? '' : 'opacity-60'}>
              <th
                scope="row"
                className="px-3 py-3 font-black text-primary sm:px-5 dark:text-night-ink"
              >
                {member.rank ?? '–'}
              </th>
              <td className="px-3 py-3 font-bold sm:px-5">
                {member.memberName}
                {!member.isEligible && (
                  <span className="mt-1 block w-fit rounded-full bg-danger/10 px-2 py-0.5 text-[0.65rem] font-black uppercase tracking-[0.1em] text-danger sm:ml-2 sm:mt-0 sm:inline">
                    Out: {member.outReason}
                  </span>
                )}
              </td>
              <td className="px-3 py-3 text-right font-black text-accent sm:px-5">
                {member.totalPoints}
              </td>
              <td className="px-3 py-3 text-right sm:px-5">{member.correctPicks}</td>
              <td className="px-3 py-3 text-right sm:px-5">{member.maxPointsPossible}</td>
              <td className="px-3 py-3 text-xs text-ink-muted sm:px-5 dark:text-night-muted">
                {member.valuesUsed.length > 0 ? member.valuesUsed.join(', ') : '–'}
              </td>
              {data.isFinal && (
                <td className="px-3 py-3 text-right font-bold sm:px-5">
                  {member.payoutCents > 0 ? formatCents(member.payoutCents) : ''}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The playoff pool: one result across all four rounds. Hidden until the Wild Card is set. */
export function PlayoffStandingsSection() {
  const query = useQuery({
    queryKey: ['leaderboard', 'playoffs'],
    queryFn: fetchPlayoffStandings,
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
  })
  const data = query.data
  if (!data) return null

  return (
    <section aria-labelledby="playoff-standings-heading" className="space-y-3">
      <div>
        <h2
          id="playoff-standings-heading"
          className="text-2xl font-black tracking-tight text-primary dark:text-night-ink"
        >
          Playoffs
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-night-text">
          Each value from 1 to {data.totalGames} is used once across the {data.totalGames} playoff
          games. Missing a round or having picks voided puts a member out.
        </p>
      </div>
      <ul className="flex flex-wrap gap-2" aria-label="Playoff rounds">
        {data.rounds.map((round) => (
          <li
            key={round.weekNumber}
            className="rounded-full bg-surface-muted px-3 py-1.5 text-xs font-bold text-ink dark:bg-night-hover dark:text-night-ink"
          >
            {round.label}: {roundStatus(round)}
          </li>
        ))}
      </ul>
      {data.entryCount > 0 && (
        <p className="text-sm text-slate-600 dark:text-night-text">
          {data.entryCount} {data.entryCount === 1 ? 'entry' : 'entries'}, pot{' '}
          <span className="font-bold">{formatCents(data.potCents)}</span>: 1st{' '}
          {formatCents(data.firstPlaceCents)}, 2nd {formatCents(data.secondPlaceCents)}, 3rd{' '}
          {formatCents(data.thirdPlaceCents)}.
        </p>
      )}
      {data.standings.length > 0 ? (
        <PlayoffTable data={data} />
      ) : (
        <p className="text-sm text-slate-600 dark:text-night-text">
          Standings show once the Wild Card round locks.
        </p>
      )}
    </section>
  )
}
