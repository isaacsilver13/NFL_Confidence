import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { trackSectionOpen } from '@/api/events'
import { fetchLeaguePot, joinLeagueWithCode, refreshLeagueData } from '@/api/league'
import { fetchCurrentPicksCard, fetchSessionBootstrap, type SessionBootstrap } from '@/api/session'
import { fetchStartedWeeks } from '@/api/nfl'
import { fetchSeasonStandings, fetchWeeklyLeaderboard } from '@/api/leaderboard'
import { DashboardPage } from './DashboardPage'

vi.mock('./LeaderboardPage', () => ({
  LeaderboardPage: ({ onWeekChange }: { onWeekChange?: (week: number) => void }) => (
    <div>
      Leaderboard section body<button onClick={() => onWeekChange?.(1)}>Review week 1</button>
    </div>
  ),
}))

vi.mock('@/components/leaderboard/WeeklyGameBreakdownSection', () => ({
  WeeklyGameBreakdownSection: () => <div>Breakdown section body</div>,
}))

vi.mock('./StandingsPage', () => ({
  StandingsPage: () => <div>Standings section body</div>,
}))

vi.mock('./ProfilePage', () => ({
  ProfilePage: () => <div>Profile section body</div>,
}))

vi.mock('@/api/events', () => ({
  trackSectionOpen: vi.fn(),
}))

vi.mock('@/api/league', () => ({
  createLeague: vi.fn(),
  joinLeagueWithCode: vi.fn(),
  fetchLeaguePot: vi.fn(),
  refreshLeagueData: vi.fn(),
}))

vi.mock('@/api/session', () => ({
  fetchSessionBootstrap: vi.fn(),
  fetchCurrentPicksCard: vi.fn(),
}))

vi.mock('@/api/nfl', () => ({
  fetchStartedWeeks: vi.fn(),
  fetchPickHistory: vi.fn(),
  fetchWeekGames: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/api/leaderboard', () => ({
  fetchSeasonStandings: vi.fn(),
  fetchWeeklyLeaderboard: vi.fn(),
}))

const mockedJoinLeagueWithCode = vi.mocked(joinLeagueWithCode)
const mockedFetchLeaguePot = vi.mocked(fetchLeaguePot)
const mockedRefreshLeagueData = vi.mocked(refreshLeagueData)
const mockedFetchSessionBootstrap = vi.mocked(fetchSessionBootstrap)
const mockedFetchCurrentPicksCard = vi.mocked(fetchCurrentPicksCard)
const mockedFetchStartedWeeks = vi.mocked(fetchStartedWeeks)
const mockedFetchSeasonStandings = vi.mocked(fetchSeasonStandings)
const mockedFetchWeeklyLeaderboard = vi.mocked(fetchWeeklyLeaderboard)

const nonMemberSession: SessionBootstrap = {
  user: {
    id: 'user-1',
    displayName: 'New User',
    email: 'new@example.com',
    avatarUrl: null,
  },
  league: null,
  currentWeek: null,
  membership: { status: 'not_member', role: null },
}

const noLeagueSession: SessionBootstrap = {
  ...nonMemberSession,
  membership: { status: 'no_league', role: null },
}

const memberSession: SessionBootstrap = {
  ...nonMemberSession,
  league: {
    id: 'league-1',
    name: 'Test League',
    season: 2026,
    memberCount: 2,
    commissionerName: 'Commissioner',
    inviteCode: 'invite-code',
    isActive: true,
  },
  currentWeek: {
    id: 'week-1',
    season: 2026,
    weekNumber: 1,
    startDate: '2026-09-01T00:00:00Z',
    endDate: '2026-09-08T00:00:00Z',
    status: 'regular',
  },
  membership: { status: 'member', role: 'member' },
}

const commissionerSession: SessionBootstrap = {
  ...memberSession,
  membership: { status: 'member', role: 'owner' },
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('DashboardPage league access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/')
    mockedFetchSessionBootstrap.mockResolvedValue(nonMemberSession)
    mockedFetchCurrentPicksCard.mockResolvedValue({
      week: memberSession.currentWeek!,
      games: [],
      picks: [],
      submission: { submittedAt: null },
    })
    mockedFetchStartedWeeks.mockResolvedValue([])
    mockedFetchSeasonStandings.mockResolvedValue({ season: 2026, standings: [] })
    mockedFetchLeaguePot.mockResolvedValue({
      weekNumber: 1,
      locksAt: null,
      isVisible: false,
      submittedMemberCount: 0,
      potCents: 0,
      firstPlaceCents: 0,
      secondPlaceCents: 2000,
      thirdPlaceCents: 1000,
    })
  })

  it('prompts a signed-in non-member for the shared league passcode', async () => {
    renderPage()

    expect(await screen.findByLabelText('League passcode')).toBeInTheDocument()
    expect(screen.getByText(/not a member yet/i)).toBeInTheDocument()
  })

  it('shows the create-league form when no league exists', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(noLeagueSession)
    renderPage()

    expect(await screen.findByLabelText('League name')).toBeInTheDocument()
    expect(screen.queryByLabelText('League passcode')).not.toBeInTheDocument()
  })

  it('shows a specific message for an invalid passcode', async () => {
    const user = userEvent.setup()
    mockedJoinLeagueWithCode.mockRejectedValueOnce(
      new ApiError(422, 'VALIDATION_ERROR', 'That league passcode is invalid.'),
    )
    renderPage()

    await user.type(await screen.findByLabelText('League passcode'), 'wrong-code')
    await user.click(screen.getByRole('button', { name: /join league/i }))

    expect(
      await screen.findByText('That league passcode is invalid. Please check it and try again.'),
    ).toBeInTheDocument()
  })

  it('shows a specific message when the user is already a member', async () => {
    const user = userEvent.setup()
    mockedJoinLeagueWithCode.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', 'You are already a member of this league.'),
    )
    renderPage()

    await user.type(await screen.findByLabelText('League passcode'), 'league-code')
    await user.click(screen.getByRole('button', { name: /join league/i }))

    expect(await screen.findByText('You are already a member of this league.')).toBeInTheDocument()
  })

  it('hides the Refresh button from regular members', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    await screen.findByRole('button', { name: /^Weekly Leaderboard/ })
    expect(screen.getByRole('button', { name: /make picks/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument()
  })

  it('lets a commissioner refresh picks and outcomes from the dashboard', async () => {
    const user = userEvent.setup()
    mockedFetchSessionBootstrap.mockResolvedValue(commissionerSession)
    mockedRefreshLeagueData.mockResolvedValue({ weeksRefreshed: 2, gamesFinal: 5 })
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Refresh' }))

    await waitFor(() => expect(mockedRefreshLeagueData).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Refreshed 2 weeks.')).toBeInTheDocument()
  })

  it('puts Make picks before Refresh for commissioners', async () => {
    mockedFetchSessionBootstrap.mockResolvedValue(commissionerSession)
    renderPage()

    await screen.findByRole('button', { name: 'Refresh' })
    const names = screen
      .getAllByRole('button')
      .map((button) => button.textContent?.trim())
      .filter((name) => name === 'Refresh' || name?.startsWith('Make picks'))
    expect(names).toEqual(['Make picks', 'Refresh'])
  })

  it('disables Refresh while a refresh is running', async () => {
    const user = userEvent.setup()
    mockedFetchSessionBootstrap.mockResolvedValue(commissionerSession)
    let resolveRefresh: (value: { weeksRefreshed: number; gamesFinal: number }) => void = () => {}
    mockedRefreshLeagueData.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve
      }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Refresh' }))

    expect(await screen.findByRole('button', { name: 'Refreshing...' })).toBeDisabled()
    resolveRefresh({ weeksRefreshed: 1, gamesFinal: 3 })
    expect(await screen.findByText('Refreshed 1 week.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  })

  it('shows the server message when a refresh fails', async () => {
    const user = userEvent.setup()
    mockedFetchSessionBootstrap.mockResolvedValue(commissionerSession)
    mockedRefreshLeagueData.mockRejectedValueOnce(
      new ApiError(502, 'UPSTREAM_ERROR', 'Could not reach the NFL data provider.'),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Refresh' }))

    expect(await screen.findByText('Could not reach the NFL data provider.')).toBeInTheDocument()
    expect(screen.queryByText(/^Refreshed/)).not.toBeInTheDocument()
  })

  it('falls back to a generic message when a refresh fails unexpectedly', async () => {
    const user = userEvent.setup()
    mockedFetchSessionBootstrap.mockResolvedValue(commissionerSession)
    mockedRefreshLeagueData.mockRejectedValueOnce(new Error('network down'))
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Refresh' }))

    expect(
      await screen.findByText('Could not refresh scores. Please try again.'),
    ).toBeInTheDocument()
  })

  it('places Weekly Game Breakdown between the leaderboard and season standings', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    await screen.findByRole('button', { name: /^Weekly Leaderboard/ })
    const titles = screen
      .getAllByRole('button', { expanded: false })
      .concat(screen.getAllByRole('button', { expanded: true }))
      .map((button) => button.textContent ?? '')
    const order = ['Weekly Leaderboard', 'Weekly Game Breakdown', 'Season Standings', 'My Picks']
    const positions = order.map((title) => titles.findIndex((text) => text.startsWith(title)))
    expect(positions.every((position) => position >= 0)).toBe(true)
    const sections = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent ?? '')
    const indexes = order.map((title) => sections.findIndex((text) => text.startsWith(title)))
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b))
  })

  it('opens only Weekly Leaderboard by default and fetches its data', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    const leaderboardSection = await screen.findByRole('button', { name: /^Weekly Leaderboard/ })
    const standingsSection = screen.getByRole('button', { name: /^Season Standings/ })
    expect(leaderboardSection).toHaveAttribute('aria-expanded', 'true')
    expect(standingsSection).toHaveAttribute('aria-expanded', 'false')
    expect(await screen.findByText('Leaderboard section body')).toBeInTheDocument()
    expect(mockedFetchStartedWeeks).toHaveBeenCalledTimes(1)
  })

  it('hides the league pot before the visibility cutoff', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    await screen.findByText(/season · Week 1/)
    expect(screen.queryByText('League pot')).not.toBeInTheDocument()
  })

  it('shows the league pot and prize split once visible', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    mockedFetchLeaguePot.mockResolvedValue({
      weekNumber: 1,
      locksAt: '2026-09-10T00:00:00Z',
      isVisible: true,
      submittedMemberCount: 8,
      potCents: 16000,
      firstPlaceCents: 13000,
      secondPlaceCents: 2000,
      thirdPlaceCents: 1000,
    })
    renderPage()

    expect(await screen.findByText('League pot')).toBeInTheDocument()
    expect(screen.getByText('$160')).toBeInTheDocument()
    expect(screen.getByText('$130')).toBeInTheDocument()
    expect(screen.getByText('$20')).toBeInTheDocument()
    expect(screen.getByText('$10')).toBeInTheDocument()
  })

  it('shows the live current week rank in the summary before any week completes', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    mockedFetchStartedWeeks.mockResolvedValue([])
    mockedFetchWeeklyLeaderboard.mockResolvedValue({
      week: { weekNumber: 1, seasonNumber: 2026 },
      standings: [
        {
          rank: 2,
          memberId: 'user-1',
          memberName: 'New User',
          totalPoints: 5,
          correctPicks: 1,
          incorrectPicks: 0,
          weeklyWins: 0,
          firstPlaceFinishes: 0,
          secondPlaceFinishes: 0,
          thirdPlaceFinishes: 0,
          payoutCents: 0,
          pointsRemaining: 10,
          maxPointsPossible: 0,
          isEliminated: false,
          nightGamePicks: [],
        },
      ],
      nightGames: [],
      picksRevealed: true,
    })
    renderPage()

    expect(await screen.findByText('Your current rank is #2')).toBeInTheDocument()
  })

  it('lists all commissioners and loads the season record while its section is collapsed', async () => {
    mockedFetchSessionBootstrap.mockResolvedValue({
      ...memberSession,
      league: {
        ...memberSession.league!,
        commissionerNames: ['Alex', 'Sam'],
      },
    })
    mockedFetchSeasonStandings.mockResolvedValue({
      season: 2026,
      standings: [
        {
          rank: 1,
          memberId: 'user-1',
          memberName: 'New User',
          totalPoints: 25,
          correctPicks: 12,
          incorrectPicks: 4,
          weeklyWins: 1,
          firstPlaceFinishes: 1,
          secondPlaceFinishes: 0,
          thirdPlaceFinishes: 0,
          payoutCents: 0,
          pointsRemaining: 0,
          maxPointsPossible: 0,
          isEliminated: false,
          nightGamePicks: [],
        },
      ],
    })
    renderPage()
    expect(await screen.findByText('Commissioners Alex, Sam')).toBeInTheDocument()
    expect(await screen.findByText('Your season pick record is 12-4')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Season Standings/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('keeps the weekly summary on the current week and follows the week selector', async () => {
    mockedFetchSessionBootstrap.mockResolvedValue({
      ...memberSession,
      currentWeek: {
        ...memberSession.currentWeek!,
        weekNumber: 2,
      },
    })
    mockedFetchStartedWeeks.mockResolvedValue([{ weekNumber: 1, seasonNumber: 2026 }])
    mockedFetchWeeklyLeaderboard.mockResolvedValue({
      week: { weekNumber: 2, seasonNumber: 2026 },
      standings: [],
      nightGames: [],
      picksRevealed: true,
    })
    renderPage()
    await screen.findByRole('button', { name: 'Review week 1' })
    expect(mockedFetchWeeklyLeaderboard).toHaveBeenCalledWith(2)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Review week 1' }))
    await screen.findByText('Leaderboard section body')
    expect(mockedFetchWeeklyLeaderboard).toHaveBeenCalledWith(1)
  })

  it('tracks a section opened by a deep-link hash, once', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    window.history.replaceState(null, '', '/#standings')
    renderPage()

    await screen.findByRole('button', { name: /^Season Standings/ })
    const standingsCalls = vi
      .mocked(trackSectionOpen)
      .mock.calls.filter(([section]) => section === 'standings')
    expect(standingsCalls).toHaveLength(1)
  })

  it('tracks the default-open Weekly Leaderboard once when the page loads without a hash', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    await screen.findByRole('button', { name: /^Weekly Leaderboard/ })
    expect(vi.mocked(trackSectionOpen)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(trackSectionOpen)).toHaveBeenCalledWith('leaderboard')
  })

  it('tracks a persisted open section and a different hash section once each', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    window.localStorage.setItem(
      `nfl-confidence:open-sections:${memberSession.user.id}`,
      JSON.stringify(['breakdown']),
    )
    window.history.replaceState(null, '', '/#standings')
    renderPage()

    await screen.findByRole('button', { name: /^Season Standings/ })
    expect(
      vi
        .mocked(trackSectionOpen)
        .mock.calls.map(([section]) => section)
        .sort(),
    ).toEqual(['breakdown', 'standings'])
  })

  it('tracks a hash section that is also persisted open only once', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    window.history.replaceState(null, '', '/#leaderboard')
    renderPage()

    await screen.findByRole('button', { name: /^Weekly Leaderboard/ })
    expect(vi.mocked(trackSectionOpen)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(trackSectionOpen)).toHaveBeenCalledWith('leaderboard')
  })

  it('opens a section named by the URL hash and keeps the persisted default open too', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    window.history.replaceState(null, '', '/#standings')
    renderPage()

    expect(await screen.findByRole('button', { name: /^Season Standings/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('button', { name: /^Weekly Leaderboard/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('opens the newly-hashed section and closes the previous one on a later hash change', async () => {
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    window.history.replaceState(null, '', '/#profile')
    renderPage()

    expect(await screen.findByRole('button', { name: /^My Picks/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )

    act(() => {
      window.location.hash = 'standings'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })

    expect(await screen.findByRole('button', { name: /^Season Standings/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByRole('button', { name: /^My Picks/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    // Weekly Leaderboard was never explicitly toggled, but it's the persisted default — it stays open.
    expect(screen.getByRole('button', { name: /^Weekly Leaderboard/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('keeps a manually-opened section open even after the hash moves elsewhere', async () => {
    const user = userEvent.setup()
    mockedFetchSessionBootstrap.mockResolvedValueOnce(memberSession)
    renderPage()

    const profileSection = await screen.findByRole('button', { name: /^My Picks/ })
    await user.click(profileSection)
    expect(profileSection).toHaveAttribute('aria-expanded', 'true')

    act(() => {
      window.location.hash = 'standings'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })

    expect(await screen.findByRole('button', { name: /^Season Standings/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(profileSection).toHaveAttribute('aria-expanded', 'true')
  })
})
