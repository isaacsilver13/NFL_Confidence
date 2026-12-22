import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSessionBootstrap } from '@/api/session'
import { fetchWrappedStatus } from '@/api/wrapped'
import { AuthContext } from '@/features/auth/AuthContext'
import { ThemeProvider } from '@/features/theme/ThemeProvider'
import type { User } from '@/types/auth'
import type { SessionBootstrap } from '@/api/session'
import { AppLayout } from './AppLayout'

vi.mock('@/api/session', () => ({
  fetchSessionBootstrap: vi.fn(),
}))

vi.mock('@/api/wrapped', () => ({
  fetchWrappedStatus: vi.fn(),
}))

const mockedFetchSessionBootstrap = vi.mocked(fetchSessionBootstrap)
const mockedFetchWrappedStatus = vi.mocked(fetchWrappedStatus)

const user: User = {
  id: 'user-1',
  displayName: 'Test User',
  email: 'test@example.com',
  avatarUrl: null,
}

function renderLayout(membership: SessionBootstrap['membership']) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mockedFetchSessionBootstrap.mockResolvedValue({
    user,
    league: null,
    currentWeek: null,
    membership,
  })
  return render(
    <ThemeProvider>
      <AuthContext.Provider
        value={{
          user,
          isLoading: false,
          isAuthenticated: true,
          setUser: vi.fn(),
          signOut: vi.fn().mockResolvedValue(undefined),
        }}
      >
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/']}>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="/" element={<p>Dashboard content</p>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </AuthContext.Provider>
    </ThemeProvider>,
  )
}

describe('AppLayout commissioner navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedFetchWrappedStatus.mockResolvedValue({
      season: 2026,
      unlocked: false,
      canPreview: false,
      unlocksAfterWeek: 18,
    })
    localStorage.clear()
    document.documentElement.className = ''
  })

  it('shows the Members tab to owners', async () => {
    renderLayout({ status: 'member', role: 'owner' })

    expect(await screen.findByRole('link', { name: 'Members' })).toHaveAttribute(
      'href',
      '/league-settings',
    )
  })

  it('hides the Members tab from regular members', async () => {
    renderLayout({ status: 'member', role: 'member' })

    await screen.findByText('Dashboard content')
    expect(screen.queryByRole('link', { name: 'Members' })).not.toBeInTheDocument()
  })

  it('keeps Sign out reachable by name even when only its icon shows on phones', async () => {
    renderLayout({ status: 'member', role: 'member' })

    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })

  it('keeps the tabs on one row at phone width: no wrapping, wordmark hidden below sm', async () => {
    renderLayout({ status: 'member', role: 'owner' })

    const nav = (await screen.findByRole('link', { name: 'Members' })).closest('nav')
    expect(nav).toHaveClass('flex-nowrap')
    expect(nav).not.toHaveClass('flex-wrap')
    expect(screen.getByText('Confidence').parentElement).toHaveClass('hidden', 'sm:block')
  })

  it('hides the Wrapped tab until the regular season is final', async () => {
    renderLayout({ status: 'member', role: 'member' })

    await screen.findByText('Dashboard content')
    expect(screen.queryByRole('link', { name: 'Wrapped' })).not.toBeInTheDocument()
  })

  it('shows the Wrapped tab to members once Week 18 is final', async () => {
    mockedFetchWrappedStatus.mockResolvedValue({
      season: 2026,
      unlocked: true,
      canPreview: false,
      unlocksAfterWeek: 18,
    })
    renderLayout({ status: 'member', role: 'member' })

    expect(await screen.findByRole('link', { name: 'Wrapped' })).toHaveAttribute('href', '/wrapped')
  })

  it('shows the Wrapped tab early to commissioners as a preview', async () => {
    mockedFetchWrappedStatus.mockResolvedValue({
      season: 2026,
      unlocked: false,
      canPreview: true,
      unlocksAfterWeek: 18,
    })
    renderLayout({ status: 'member', role: 'owner' })

    expect(await screen.findByRole('link', { name: 'Wrapped' })).toBeInTheDocument()
  })
})
