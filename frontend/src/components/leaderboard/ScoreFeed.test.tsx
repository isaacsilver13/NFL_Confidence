import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchPickHistory, fetchWeekGames } from '@/api/nfl'
import type { HistoricalPick, NflGame } from '@/types/nfl'
import { ScoreFeed } from './ScoreFeed'

vi.mock('@/api/nfl', () => ({
  fetchWeekGames: vi.fn(),
  fetchPickHistory: vi.fn(),
}))

const mockedGames = vi.mocked(fetchWeekGames)
const mockedHistory = vi.mocked(fetchPickHistory)

function game(id: string, overrides: Partial<NflGame>): NflGame {
  return {
    id,
    awayTeam: 'CHI',
    homeTeam: 'MIN',
    kickoff: '2026-11-08T18:00:00Z',
    status: 'final',
    venueName: null,
    venueLocation: null,
    spreadTeam: null,
    spread: null,
    awayScore: 0,
    homeScore: 0,
    winningTeam: null,
    isTie: false,
    clock: null,
    period: null,
    awayRecord: null,
    homeRecord: null,
    ...overrides,
  }
}

function pick(gameId: string, overrides: Partial<HistoricalPick>): HistoricalPick {
  return {
    id: `pick-${gameId}`,
    gameId,
    awayTeam: 'CHI',
    homeTeam: 'MIN',
    kickoff: '2026-11-08T18:00:00Z',
    status: 'final',
    team: 'CHI',
    confidence: 4,
    submittedAt: '2026-11-07T12:00:00Z',
    winningTeam: null,
    isTie: false,
    pointsEarned: null,
    outcome: 'unscored',
    ...overrides,
  }
}

const games = [
  game('g1', { kickoff: '2026-11-08T18:00:00Z', awayScore: 24, homeScore: 17, winningTeam: 'CHI' }),
  game('g2', {
    awayTeam: 'KC',
    homeTeam: 'DEN',
    kickoff: '2026-11-08T21:25:00Z',
    status: 'live',
    awayScore: 10,
    homeScore: 7,
    period: 3,
    clock: '8:12',
  }),
  game('g3', { awayTeam: 'GB', homeTeam: 'DET', kickoff: '2026-11-08T18:00:01Z' }),
  game('g4', { awayTeam: 'BUF', homeTeam: 'MIA', kickoff: '2026-11-08T18:00:02Z' }),
  game('g5', {
    awayTeam: 'SEA',
    homeTeam: 'LAR',
    kickoff: '2026-11-09T01:20:00Z',
    status: 'scheduled',
  }),
]

function renderFeed() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ScoreFeed week={10} />
    </QueryClientProvider>,
  )
  return { ...view, queryClient }
}

describe('ScoreFeed', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedGames.mockResolvedValue(games)
    mockedHistory.mockResolvedValue({
      season: 2026,
      weeks: [
        {
          weekNumber: 10,
          picks: [
            pick('g1', { outcome: 'correct', pointsEarned: 4 }),
            pick('g2', { team: 'KC', confidence: 6 }),
          ],
        },
      ],
    })
  })

  it('lists started games newest kickoff first, three at a time, with your pick', async () => {
    renderFeed()

    const list = await screen.findByRole('list')
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]).toHaveTextContent('Q3 8:12')
    expect(items[0]).toHaveTextContent('Chiefs 10, Broncos 7')
    expect(await within(items[0]).findByText('Your Chiefs pick · 6 points riding')).toBeVisible()
    expect(screen.queryByText(/Seahawks/)).not.toBeInTheDocument()

    const toggle = screen.getByRole('button', { name: 'Show all 4 games' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(toggle)
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(screen.getByText('Your Bears pick earned 4 points')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('marks only games whose score changed since the last poll', async () => {
    const { queryClient } = renderFeed()
    await screen.findByText('Chiefs 10, Broncos 7')
    expect(screen.queryByText(/Updated/)).not.toBeInTheDocument()

    mockedGames.mockResolvedValue(
      games.map((g) => (g.id === 'g2' ? { ...g, awayScore: 17, clock: '2:01' } : g)),
    )
    await queryClient.refetchQueries({ queryKey: ['games', 'week', 10] })

    const updated = await screen.findByText('Chiefs 17, Broncos 7')
    expect(updated.closest('li')).toHaveTextContent('Updated')
    expect(screen.getAllByText(/Updated/)).toHaveLength(1)
  })

  it('renders nothing before any game kicks off', async () => {
    mockedGames.mockResolvedValue([game('g5', { status: 'scheduled' })])
    const { container } = renderFeed()
    await vi.waitFor(() => expect(mockedGames).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
