import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWeeklyWhatIf } from '@/api/leaderboard'
import { AuthContext, type AuthContextValue } from '@/features/auth/AuthContext'
import type { WhatIf } from '@/types/leaderboard'
import { ordinal } from './ordinal'
import { WhatIfModal } from './WhatIfModal'

vi.mock('@/api/leaderboard', () => ({ fetchWeeklyWhatIf: vi.fn() }))
const mockedFetchWeeklyWhatIf = vi.mocked(fetchWeeklyWhatIf)

const games: WhatIf['games'] = [
  { gameId: 'g1', awayTeam: 'BUF', homeTeam: 'KC', status: 'live', isImpactful: true },
  { gameId: 'g2', awayTeam: 'GB', homeTeam: 'CHI', status: 'scheduled', isImpactful: false },
]

// Mirrors the backend fixture: R (me) passes S for third when BUF wins.
function scenario(winners: Record<string, string>): WhatIf {
  const bufWins = winners.g1 === 'BUF'
  return {
    week: { weekNumber: 7, seasonNumber: 2026 },
    games,
    standings: [
      { memberId: 'p', memberName: 'P', points: 20, rank: 1, baselineRank: 1 },
      { memberId: 'q', memberName: 'Q', points: 19, rank: 2, baselineRank: 2 },
      bufWins
        ? { memberId: 'me', memberName: 'R', points: 15, rank: 3, baselineRank: 4 }
        : { memberId: 's', memberName: 'S', points: 12, rank: 3, baselineRank: 3 },
      bufWins
        ? { memberId: 's', memberName: 'S', points: 12, rank: 4, baselineRank: 3 }
        : { memberId: 'me', memberName: 'R', points: 10, rank: 4, baselineRank: 4 },
    ],
  }
}

function renderModal() {
  const auth = {
    user: { id: 'me', displayName: 'R', email: 'r@example.com', avatarUrl: null },
  } as AuthContextValue
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>
        <WhatIfModal week={7} onClose={() => {}} />
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

describe('WhatIfModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedFetchWeeklyWhatIf.mockImplementation(async (_week, winners) => scenario(winners))
  })

  it('re-ranks when a winner is picked and clears on a second click', async () => {
    const user = userEvent.setup()
    renderModal()

    expect(await screen.findByText('You: 4th')).toBeInTheDocument()
    expect(screen.getByText('Can change the top 3')).toBeInTheDocument()

    const bufWins = screen.getByRole('button', { name: 'BUF wins BUF @ KC' })
    await user.click(bufWins)

    expect(await screen.findByText('You: 4th → 3rd')).toBeInTheDocument()
    expect(bufWins).toHaveAttribute('aria-pressed', 'true')
    expect(mockedFetchWeeklyWhatIf).toHaveBeenLastCalledWith(7, { g1: 'BUF' })
    expect(screen.getByRole('row', { current: true })).toHaveTextContent('R (you)')

    await user.click(screen.getByRole('button', { name: 'CHI wins GB @ CHI' }))
    expect(mockedFetchWeeklyWhatIf).toHaveBeenLastCalledWith(7, { g1: 'BUF', g2: 'CHI' })

    await user.click(bufWins)
    expect(mockedFetchWeeklyWhatIf).toHaveBeenLastCalledWith(7, { g2: 'CHI' })
    expect(await screen.findByText('You: 4th')).toBeInTheDocument()
  })

  it('says so when every game is final', async () => {
    mockedFetchWeeklyWhatIf.mockResolvedValue({ ...scenario({}), games: [] })
    renderModal()

    expect(await screen.findByText(/every game this week is final/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /wins/ })).not.toBeInTheDocument()
  })
})

describe('ordinal', () => {
  it('handles teens and regular suffixes', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 112].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '112th',
    ])
  })
})
