import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { LogOut, Moon, Sun } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { fetchSessionBootstrap } from '@/api/session'
import { fetchWrappedStatus } from '@/api/wrapped'
import { Button } from '@/components/ui/Button'
import { NflMark } from '@/components/nfl/NflMark'
import { useAuth } from '@/features/auth/AuthContext'
import { useUsageTracking } from '@/features/usage/useUsageTracking'
import { useTheme } from '@/features/theme/ThemeContext'

const NAV_LINKS = [
  { to: '/', label: 'Dashboard' },
  { to: '/picks', label: 'Picks' },
]

function navLinkClassName({ isActive }: { isActive: boolean }): string {
  return [
    'rounded-xl px-2 py-2 text-sm font-bold sm:px-3 transition-colors duration-150',
    isActive
      ? 'bg-primary text-white shadow-sm dark:bg-night-accent orange-trim dev-dark:text-white'
      : 'text-ink-muted hover:bg-surface-muted hover:text-primary dark:text-night-text dark:hover:bg-night-hover dark:hover:text-night-ink',
  ].join(' ')
}

export function AppLayout() {
  const { user, signOut } = useAuth()
  useUsageTracking()
  const { theme, toggleTheme } = useTheme()
  const navigate = useNavigate()
  const { data: bootstrapData } = useQuery({
    queryKey: ['session', 'bootstrap'],
    queryFn: fetchSessionBootstrap,
    enabled: Boolean(user),
    retry: false,
    staleTime: 5 * 60_000,
  })
  const isMember = bootstrapData?.membership.status === 'member'
  // The Wrapped tab appears once Week 18 is final; commissioners see it early as a preview.
  const { data: wrappedStatus } = useQuery({
    queryKey: ['wrapped', 'status'],
    queryFn: fetchWrappedStatus,
    enabled: isMember,
    retry: false,
    staleTime: 10 * 60_000,
  })
  const showWrapped = Boolean(wrappedStatus?.unlocked || wrappedStatus?.canPreview)
  const isCommissioner =
    bootstrapData?.membership.status === 'member' && bootstrapData.membership.role === 'owner'
  const navLinks = [
    ...NAV_LINKS,
    ...(showWrapped ? [{ to: '/wrapped', label: 'Wrapped' }] : []),
    ...(isCommissioner ? [{ to: '/league-settings', label: 'Members' }] : []),
  ]

  async function handleSignOut() {
    await signOut()
    void navigate('/login', { replace: true })
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-night-line dark:bg-night-page/95">
        <nav className="mx-auto flex max-w-5xl flex-nowrap items-center gap-x-1 px-4 py-3">
          <NavLink to="/" end className="mr-2 shrink-0 sm:mr-4" aria-label="NFL Confidence home">
            <NflMark hideWordmarkOnPhone />
          </NavLink>
          {navLinks.map((link) => (
            <NavLink key={link.to} to={link.to} end={link.to === '/'} className={navLinkClassName}>
              {link.label}
            </NavLink>
          ))}
          <span className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
            {user && (
              <span className="hidden max-w-32 truncate text-sm font-semibold text-ink-muted sm:inline dark:text-night-text">
                {user.displayName}
              </span>
            )}
            <Button
              variant="quiet"
              className="max-sm:px-2"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Moon size={16} aria-hidden="true" />
              )}
            </Button>
            {/* Icon-only on phones so the nav never clips; the label stays for screen readers. */}
            <Button
              variant="quiet"
              className="max-sm:px-2"
              aria-label="Sign out"
              onClick={() => void handleSignOut()}
            >
              <LogOut size={16} aria-hidden="true" />
              <span className="hidden sm:inline">Sign out</span>
            </Button>
          </span>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <Outlet />
      </main>
    </div>
  )
}
