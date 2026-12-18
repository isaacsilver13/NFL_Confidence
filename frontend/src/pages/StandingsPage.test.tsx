import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { fetchPlayoffStandings, fetchSeasonStandings } from '@/api/leaderboard'
import type { PlayoffStandings, SeasonStandings } from '@/types/leaderboard'
import { StandingsPage } from './StandingsPage'

vi.mock('@/api/leaderboard', () => ({
  fetchSeasonStandings: vi.fn(),
  fetchPlayoffStandings: vi.fn(),
}))

const mockedFetchSeasonStandings = vi.mocked(fetchSeasonStandings)
const mockedFetchPlayoffStandings = vi.mocked(fetchPlayoffStandings)

const round = (weekNumber: number, label: string, gameCount: number, done: boolean) => ({
  weekNumber,
  label,
  gameCount,
  isImported: done,
  isLocked: done,
  isComplete: done,
})

const playoffs: PlayoffStandings = {
  season: 2026,
  totalGames: 13,
  maxPoints: 91,
  entryCount: 2,
  potCents: 2000,
  firstPlaceCents: 2000,
  secondPlaceCents: 0,
  thirdPlaceCents: 0,
  isFinal: false,
  rounds: [
    round(19, 'Wild Card', 6, true),
    round(20, 'Divisional', 4, false),
    round(21, 'Conference Championships', 2, false),
    round(22, 'Super Bowl', 1, false),
  ],
  standings: [
    {
      rank: 1,
      memberId: 'user-1',
      memberName: 'Avery',
      totalPoints: 63,
      correctPicks: 6,
      incorrectPicks: 0,
      maxPointsPossible: 91,
      valuesUsed: [8, 9, 10, 11, 12, 13],
      isEligible: true,
      outReason: null,
      payoutCents: 0,
    },
    {
      rank: null,
      memberId: 'user-2',
      memberName: 'Blake',
      totalPoints: 0,
      correctPicks: 0,
      incorrectPicks: 6,
      maxPointsPossible: 70,
      valuesUsed: [1, 2, 3, 4, 5, 6],
      isEligible: false,
      outReason: 'Picks voided',
      payoutCents: 0,
    },
  ],
}

const standings: SeasonStandings = {
  season: 2026,
  standings: [
    {
      rank: 1,
      memberId: 'user-1',
      memberName: 'Owner',
      totalPoints: 42,
      correctPicks: 10,
      incorrectPicks: 2,
      weeklyWins: 2,
      weeksPlayed: 3,
      weeksPlayedPoints: 42,
      firstPlaceFinishes: 2,
      secondPlaceFinishes: 1,
      thirdPlaceFinishes: 0,
      payoutCents: 0,
      pointsRemaining: 0,
      maxPointsPossible: 0,
      isEliminated: false,
      nightGamePicks: [],
    },
  ],
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <StandingsPage />
    </QueryClientProvider>,
  )
}

describe('StandingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // No playoffs yet unless a test says so.
    mockedFetchPlayoffStandings.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'not found'))
  })

  it('shows the playoff pool once the playoffs start', async () => {
    mockedFetchSeasonStandings.mockResolvedValue(standings)
    mockedFetchPlayoffStandings.mockResolvedValue(playoffs)

    renderPage()

    expect(await screen.findByRole('heading', { name: 'Playoffs' })).toBeInTheDocument()
    expect(screen.getByText('Wild Card: Final')).toBeInTheDocument()
    expect(screen.getByText('Divisional: Not set yet')).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Playoff standings' })
    expect(within(table).getByText('Avery')).toBeInTheDocument()
    expect(within(table).getByText('63')).toBeInTheDocument()
    expect(within(table).getByText('Out: Picks voided')).toBeInTheDocument()
    expect(within(table).queryByText('Payout')).not.toBeInTheDocument()
  })

  it('hides the playoff pool before the playoffs', async () => {
    mockedFetchSeasonStandings.mockResolvedValue(standings)

    renderPage()

    expect(await screen.findByText('Owner')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Playoffs' })).not.toBeInTheDocument()
  })

  it('shows a loading message while standings are pending', () => {
    mockedFetchSeasonStandings.mockReturnValue(new Promise(() => {}))

    renderPage()

    expect(screen.getByText('Loading season standings...')).toBeInTheDocument()
  })

  it('shows an empty-state message when there are no completed standings', async () => {
    mockedFetchSeasonStandings.mockResolvedValue({ season: 2026, standings: [] })

    renderPage()

    expect(
      await screen.findByText('No completed season results are available.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('renders the standings table when data is populated', async () => {
    mockedFetchSeasonStandings.mockResolvedValue(standings)

    renderPage()

    expect(await screen.findByText('Owner')).toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
  })

  it('shows weeks played and average points per week', async () => {
    mockedFetchSeasonStandings.mockResolvedValue(standings)

    renderPage()

    const row = within(await screen.findByRole('table')).getByRole('row', { name: /Owner/ })
    const cells = within(row).getAllByRole('cell')
    expect(cells[2]).toHaveTextContent('3')
    expect(cells[3]).toHaveTextContent('14.0')
  })

  it('averages only the points from weeks played', async () => {
    mockedFetchSeasonStandings.mockResolvedValue({
      ...standings,
      standings: [{ ...standings.standings[0], totalPoints: 50, weeksPlayedPoints: 30 }],
    })

    renderPage()

    const row = within(await screen.findByRole('table')).getByRole('row', { name: /Owner/ })
    const cells = within(row).getAllByRole('cell')
    expect(cells[1]).toHaveTextContent('50')
    expect(cells[3]).toHaveTextContent('10.0')
  })

  it('filters the standings by minimum weeks played', async () => {
    const user = userEvent.setup()
    mockedFetchSeasonStandings.mockResolvedValue({
      ...standings,
      standings: [
        { ...standings.standings[0], memberId: 'a', memberName: 'Alpha', weeksPlayed: 3 },
        { ...standings.standings[0], memberId: 'b', memberName: 'Bravo', weeksPlayed: 1 },
      ],
    })

    renderPage()

    await screen.findByText('Bravo')
    await user.selectOptions(screen.getByLabelText('Minimum weeks played'), '2')
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    expect(screen.queryByText('Bravo')).not.toBeInTheDocument()
  })

  it('sorts the standings when a column header is clicked', async () => {
    const user = userEvent.setup()
    mockedFetchSeasonStandings.mockResolvedValue({
      ...standings,
      standings: [
        { ...standings.standings[0], memberId: 'a', memberName: 'Alpha', rank: 1, totalPoints: 10 },
        { ...standings.standings[0], memberId: 'b', memberName: 'Bravo', rank: 2, totalPoints: 30 },
        {
          ...standings.standings[0],
          memberId: 'c',
          memberName: 'Charlie',
          rank: 3,
          totalPoints: 20,
        },
      ],
    })

    renderPage()

    const names = () =>
      within(screen.getByRole('table'))
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0].textContent)
    await screen.findByText('Alpha')
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie'])

    await user.click(screen.getByRole('button', { name: 'Sort by Points' }))
    expect(names()).toEqual(['Bravo', 'Charlie', 'Alpha'])

    await user.click(screen.getByRole('button', { name: 'Sort by Points' }))
    expect(names()).toEqual(['Alpha', 'Charlie', 'Bravo'])
    expect(screen.getByRole('button', { name: 'Sort by Points' }).closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending',
    )

    await user.click(screen.getByRole('button', { name: 'Sort by Member' }))
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('shows a specific message for a 404 error', async () => {
    mockedFetchSeasonStandings.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'not found'))

    renderPage()

    expect(await screen.findByText('No completed standings are available.')).toBeInTheDocument()
  })

  it('shows a generic error message for a non-404 failure', async () => {
    mockedFetchSeasonStandings.mockRejectedValue(new Error('boom'))

    renderPage()

    expect(await screen.findByText('Could not load standings.')).toBeInTheDocument()
  })
})
