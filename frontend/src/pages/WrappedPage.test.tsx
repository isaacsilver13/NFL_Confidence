import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { fetchMyWrapped } from '@/api/wrapped'
import type { Wrapped, WrappedWeek } from '@/types/wrapped'
import { WrappedPage } from './WrappedPage'

vi.mock('@/api/wrapped', () => ({
  fetchMyWrapped: vi.fn(),
  fetchWrappedStatus: vi.fn(),
}))

const mockedFetchMyWrapped = vi.mocked(fetchMyWrapped)

const week = (weekNumber: number, overrides: Partial<WrappedWeek> = {}): WrappedWeek => ({
  weekNumber,
  points: 80,
  weeklyRank: 4,
  fieldSize: 23,
  seasonRank: 4,
  seasonFieldSize: 26,
  poolAveragePoints: 60,
  marginScore: 500,
  cumulativeMarginScore: 500 * weekNumber,
  poolAverageMarginScore: 300,
  ...overrides,
})

const team = (name: string, pickedFor: number) => ({
  team: name,
  pickedFor,
  winsFor: pickedFor - 1,
  lossesFor: 1,
  pickedAgainst: 2,
  winsAgainst: 1,
  lossesAgainst: 1,
  pointsEarned: 20,
  pointsLost: 5,
})

const wrapped: Wrapped = {
  season: 2026,
  memberId: 'me',
  memberName: 'Avery Stone',
  isPreview: true,
  lastWeekNumber: 14,
  weeksPlayed: 2,
  totalPoints: 1126,
  seasonRank: 4,
  memberCount: 26,
  correctPicks: 136,
  incorrectPicks: 74,
  averagePoints: 80,
  poolAveragePoints: 60,
  weeksAbovePoolAverage: 2,
  weeklyWins: 1,
  topThreeWeeks: 2,
  bestWeek: week(9, { points: 117 }),
  weeks: [week(1, { seasonRank: 8 }), week(2, { seasonRank: 4, marginScore: -5 })],
  lonelyHits: [
    { weekNumber: 8, team: 'ARI', opponent: 'SEA', confidence: 6, pickers: 1, gamePickers: 18 },
  ],
  lonelyHitCount: 1,
  biggestMisses: [
    { weekNumber: 2, team: 'TB', opponent: 'ATL', confidence: 16, pickers: 0, gamePickers: 0 },
  ],
  bigSwingHits: 30,
  bigSwingPicks: 42,
  poolBigSwingHitRate: 0.79,
  marginScoreTotal: 8814,
  marginScoreRank: 5,
  bestMarginWeek: week(9, { marginScore: 1432 }),
  worstMarginWeek: week(7, { marginScore: -5 }),
  mostPickedTeam: team('SEA', 13),
  bestTeam: team('JAX', 9),
  worstTeam: team('HOU', 6),
  teams: [team('SEA', 13), team('BUF', 12)],
  persona: { title: 'The Metronome', reason: 'Above the pool average every week you played.' },
  highlights: [
    {
      key: 'weeks_played',
      title: 'Showed up',
      value: '14 weeks',
      poolValue: '8 weeks',
      rank: 1,
      fieldSize: 26,
      tied: true,
      detail: 'Weeks you entered a full card.',
    },
  ],
  profit: null,
  uniqueStats: [
    {
      key: 'solo_call',
      headline: 'Only you took ARI',
      detail: 'Week 8, over SEA. 17 others went the other way, and ARI won.',
    },
    {
      key: 'team_points',
      headline: 'Nobody cashed in on JAX more',
      detail: '92 points from JAX picks, 9-1 overall.',
    },
  ],
  awards: [
    {
      key: 'margin',
      title: 'Biggest margin score',
      memberId: 'someone',
      memberName: 'Blake Reed',
      value: '+11,141',
    },
  ],
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <WrappedPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('WrappedPage', () => {
  beforeEach(() => {
    mockedFetchMyWrapped.mockReset()
  })

  it('walks through the slides with the member stats', async () => {
    mockedFetchMyWrapped.mockResolvedValue(wrapped)
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('Avery, your season, wrapped.')).toBeInTheDocument()
    expect(screen.getByText(/Commissioner preview/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /back/i })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('1,126')).toBeInTheDocument()
    expect(screen.getByText('4TH')).toBeInTheDocument()
    expect(screen.getByText('136-74')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Above the pool in 2 of 2 weeks')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Week 1: you 80, pool 60/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Points a week')).toBeInTheDocument()
    expect(screen.getByText('71%')).toBeInTheDocument()
    expect(screen.getByText('79%')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('One thing you did better than most.')).toBeInTheDocument()
    expect(screen.getByText('Showed up')).toBeInTheDocument()
    expect(screen.getByText('Tied 1st of 26')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('From 8th to 4th.')).toBeInTheDocument()
    expect(screen.getByText('117 pts')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Week 1 8th, Week 2 4th/ })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Top half in 2 of 2 weeks')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByRole('heading', { name: '+8,814' })).toBeInTheDocument()
    expect(screen.getAllByText(/5th in the pool/).length).toBeGreaterThan(0)
    expect(screen.getByRole('table', { name: /margin score by quarter/i })).toHaveTextContent('Q1')

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText(/Only you, of 18, took them over SEA/)).toBeInTheDocument()
    expect(screen.getByText("That's you")).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('JAX paid you 20 points.')).toBeInTheDocument()
    expect(screen.getByText('Ride or die')).toBeInTheDocument()
    expect(screen.getByText('Burned you most')).toBeInTheDocument()
    expect(screen.getByText('−5 points')).toBeInTheDocument()
    expect(screen.getByText('Hardest miss')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    const table = screen.getByRole('table', { name: /for and against each team/i })
    expect(table).toHaveTextContent('SEA12-11-1+15')

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Only you took ARI')).toBeInTheDocument()
    expect(screen.getByText('Nobody cashed in on JAX more')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Blake Reed')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('The Metronome')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /save image/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /done/i })).toHaveAttribute('href', '/')
  })

  it('keeps a low final place off the page but shows the rest of the season', async () => {
    mockedFetchMyWrapped.mockResolvedValue({
      ...wrapped,
      seasonRank: 20,
      correctPicks: 70,
      incorrectPicks: 90,
      averagePoints: 50,
      weeksAbovePoolAverage: 0,
      marginScoreTotal: -300,
      marginScoreRank: 24,
      weeks: [
        week(1, { seasonRank: 20, weeklyRank: 18, points: 50, marginScore: -200 }),
        week(2, { seasonRank: 20, weeklyRank: 19, points: 55, marginScore: -100 }),
      ],
      highlights: [],
    })
    const user = userEvent.setup()
    renderPage()
    expect(await screen.findByText('Avery, your season, wrapped.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Your best week')).toBeInTheDocument()
    expect(screen.getByText('117')).toBeInTheDocument()
    expect(screen.queryByText('20TH')).not.toBeInTheDocument()
    expect(screen.getByText('70-90')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Your points, week by week')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Points a week')).toBeInTheDocument()

    // No climb or weekly finish page: the final place and every weekly finish were low.
    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByRole('heading', { name: '-300' })).toBeInTheDocument()
    expect(screen.queryAllByText(/in the pool/)).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText(/Only you, of 18, took them over SEA/)).toBeInTheDocument()
  })

  it('explains when the wrapped is not open yet', async () => {
    mockedFetchMyWrapped.mockRejectedValue(
      new ApiError(403, 'forbidden', 'Your season wrapped opens once Week 18 is final.'),
    )
    renderPage()
    expect(
      await screen.findByText('Your season wrapped opens once Week 18 is final.'),
    ).toBeInTheDocument()
  })

  it('adds the profit slide only for members who came out ahead', async () => {
    mockedFetchMyWrapped.mockResolvedValue({
      ...wrapped,
      profit: {
        netCents: 3500,
        winningsCents: 11000,
        buyInsCents: 7500,
        paidWeeks: [{ weekNumber: 6, place: 1, cents: 11000 }],
      },
    })
    const user = userEvent.setup()
    renderPage()
    expect(await screen.findByText('1 of 15')).toBeInTheDocument()
    for (let step = 0; step < 13; step += 1) {
      await user.click(screen.getByRole('button', { name: /next/i }))
    }
    expect(screen.getByText('+$35')).toBeInTheDocument()
    expect(screen.getByText('Week 6 · 1st')).toBeInTheDocument()
  })

  it('has no profit slide for members who did not come out ahead', async () => {
    mockedFetchMyWrapped.mockResolvedValue(wrapped)
    renderPage()
    expect(await screen.findByText('1 of 14')).toBeInTheDocument()
  })
})
