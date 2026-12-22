import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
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
  poolHitRate: 0.6,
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
  soloHits: [
    { weekNumber: 8, team: 'ARI', opponent: 'SEA', confidence: 6, pickers: 1, gamePickers: 18 },
  ],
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
    const next = () => user.click(screen.getByRole('button', { name: /next/i }))

    expect(await screen.findByText('Avery, your season, wrapped.')).toBeInTheDocument()
    expect(screen.getByText(/Commissioner preview/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /back/i })).toBeDisabled()

    await next()
    expect(screen.getByText('1,126')).toBeInTheDocument()
    expect(screen.getByText('4TH')).toBeInTheDocument()
    expect(screen.getByText('of 26 players · top 15%')).toBeInTheDocument()
    expect(screen.getByText('136-74')).toBeInTheDocument()
    expect(screen.getByText('65% of picks right')).toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: 'Avery climbs to fourth' })).toBeInTheDocument()
    expect(screen.getByText('You moved up 4 spots from Week 1.')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Week 1 8th, Week 2 4th/ })).toBeInTheDocument()
    expect(screen.getByText('+4')).toBeInTheDocument()

    await next()
    expect(
      screen.getByRole('heading', { name: 'Above the pool average in 2 of 2 weeks' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Week 1: you 80, pool 60/ })).toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: 'Weeks 1 to 2 lit it up' })).toBeInTheDocument()
    expect(screen.getByText('How margin score works')).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'Margin each week: Week 1 +500, Week 2 -5' }),
    ).toBeInTheDocument()
    expect(screen.getByText('+495')).toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: '+8,814' })).toBeInTheDocument()
    expect(screen.getAllByText(/5th in the pool/).length).toBeGreaterThan(0)
    expect(screen.getByRole('table', { name: /margin score by quarter/i })).toHaveTextContent('Q1')

    await next()
    expect(screen.getByText('Showed up · tied 1st of 26')).toBeInTheDocument()
    expect(screen.getByText('14 weeks')).toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: 'Only you took ARI' })).toBeInTheDocument()
    expect(screen.getByText("That's you")).toBeInTheDocument()
    expect(
      screen.getByText('17 members took SEA. You put 6 points on ARI, and they won.'),
    ).toBeInTheDocument()
    expect(screen.getByText('The only one in the pool who got it right')).toBeInTheDocument()
    expect(screen.getByText('ARI over SEA · Week 8')).toBeInTheDocument()

    await next()
    expect(screen.getByText('Ride or die')).toBeInTheDocument()
    expect(screen.getByText('+20 points')).toBeInTheDocument()
    expect(screen.getByText('Lone pick, Week 8')).toBeInTheDocument()
    expect(screen.getByText('Burned you most')).toBeInTheDocument()
    expect(screen.getByText('−5 points')).toBeInTheDocument()
    expect(screen.getByText('Hardest miss')).toBeInTheDocument()

    await next()
    const table = screen.getByRole('table', { name: /for and against each team/i })
    expect(table).toHaveTextContent('SEA12-11-113-287%60%+15')
    const firstTeam = () => within(table).getAllByRole('row')[1]
    expect(firstTeam()).toHaveTextContent(/^SEA/)
    await user.click(within(table).getByRole('button', { name: 'Team' }))
    expect(firstTeam()).toHaveTextContent(/^BUF/)
    expect(within(table).getByRole('columnheader', { name: /Team/ })).toHaveAttribute(
      'aria-sort',
      'ascending',
    )

    await next()
    expect(screen.getByText('Only you took ARI')).toBeInTheDocument()
    expect(screen.getByText('Nobody cashed in on JAX more')).toBeInTheDocument()

    await next()
    expect(screen.getByText('Blake Reed')).toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: 'The Metronome' })).toBeInTheDocument()
    expect(screen.getByText('Lone call that hit')).toBeInTheDocument()
    expect(screen.getByText('ARI · Wk 8')).toBeInTheDocument()

    await next()
    expect(screen.getByText('The Metronome · 2026')).toBeInTheDocument()
    expect(screen.getByText('Winning weeks')).toBeInTheDocument()
    expect(screen.getByText('+495 margin')).toBeInTheDocument()
    expect(screen.getByText('Only you got right')).toBeInTheDocument()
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
    const next = () => user.click(screen.getByRole('button', { name: /next/i }))
    expect(await screen.findByText('Avery, your season, wrapped.')).toBeInTheDocument()

    await next()
    expect(screen.getByText('Your best week')).toBeInTheDocument()
    expect(screen.getByText('117')).toBeInTheDocument()
    expect(screen.queryByText('20TH')).not.toBeInTheDocument()
    expect(screen.getByText('70-90')).toBeInTheDocument()

    // The climb becomes points added up week by week, which never names the final place.
    await next()
    expect(
      screen.getByRole('heading', { name: 'Weeks 1 to 2 were your best run' }),
    ).toBeInTheDocument()
    expect(screen.getByText('105 pts')).toBeInTheDocument()

    // A season margin below zero shows points added up, with no weekly margin columns.
    await next()
    expect(screen.getByRole('heading', { name: 'Weeks 1 to 2 lit it up' })).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /Margin each week/ })).not.toBeInTheDocument()

    await next()
    expect(screen.getByRole('heading', { name: '-300' })).toBeInTheDocument()
    expect(screen.queryAllByText(/in the pool/)).toHaveLength(0)

    // No highlights, so the beat-the-pool page is skipped.
    await next()
    expect(screen.getByRole('heading', { name: 'Only you took ARI' })).toBeInTheDocument()

    for (let step = 0; step < 6; step += 1) await next()
    expect(screen.getByText('The Metronome · 2026')).toBeInTheDocument()
    expect(screen.getByText('best week')).toBeInTheDocument()
    expect(screen.queryByText(/20TH|of 26/)).not.toBeInTheDocument()
  })

  it('gives a badge to members who played every week', async () => {
    mockedFetchMyWrapped.mockResolvedValue({ ...wrapped, weeksPlayed: 14 })
    const user = userEvent.setup()
    renderPage()
    expect(await screen.findByText('Avery, your season, wrapped.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /next/i }))
    expect(screen.getByText('Played every week')).toBeInTheDocument()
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
    for (let step = 0; step < 12; step += 1) {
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
