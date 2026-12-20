import { lazy, Suspense, useEffect, useState } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  Gift,
  KeyRound,
  LoaderCircle,
  RefreshCw,
  Users,
} from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { ApiError } from '@/api/client'
import { trackSectionOpen } from '@/api/events'
import { createLeague, fetchLeaguePot, joinLeagueWithCode, refreshLeagueData } from '@/api/league'
import { fetchStartedWeeks, fetchPickHistory } from '@/api/nfl'
import { fetchWeeklyLeaderboard, fetchSeasonStandings } from '@/api/leaderboard'
import { fetchCurrentPicksCard, fetchSessionBootstrap } from '@/api/session'
import { fetchWrappedStatus } from '@/api/wrapped'
import { Button } from '@/components/ui/Button'
import { AccordionSection } from '@/components/ui/AccordionSection'
import { isPlayoffWeek, weekLabel } from '@/features/nfl/weekLabel'

const WeeklyGameBreakdownSection = lazy(() =>
  import('@/components/leaderboard/WeeklyGameBreakdownSection').then((module) => ({
    default: module.WeeklyGameBreakdownSection,
  })),
)
const LeaderboardPage = lazy(() =>
  import('./LeaderboardPage').then((module) => ({ default: module.LeaderboardPage })),
)
const StandingsPage = lazy(() =>
  import('./StandingsPage').then((module) => ({ default: module.StandingsPage })),
)
const ProfilePage = lazy(() =>
  import('./ProfilePage').then((module) => ({ default: module.ProfilePage })),
)

const SECTION_IDS = ['leaderboard', 'breakdown', 'standings', 'profile'] as const
type SectionId = (typeof SECTION_IDS)[number]
const OPEN_SECTIONS_STORAGE_PREFIX = 'nfl-confidence:open-sections:'

function sectionFromHash(): SectionId | null {
  const hash = window.location.hash.replace(/^#/, '')
  if (hash === 'profile-picks') return 'profile'
  return SECTION_IDS.includes(hash as SectionId) ? (hash as SectionId) : null
}

function storedOpenSections(userId: string): SectionId[] {
  try {
    const stored = window.localStorage.getItem(`${OPEN_SECTIONS_STORAGE_PREFIX}${userId}`)
    if (stored) {
      const parsed = JSON.parse(stored) as unknown
      if (Array.isArray(parsed)) {
        return parsed.filter((section): section is SectionId =>
          SECTION_IDS.includes(section as SectionId),
        )
      }
    }
  } catch {
    // fall through to the default below
  }
  return ['leaderboard']
}

function sectionSummary(value: string | undefined, fallback: string): string {
  return value ?? fallback
}

function DashboardSections({
  userId,
  currentWeekNumber,
}: {
  userId: string
  currentWeekNumber: number | undefined
}) {
  // `openSections` tracks the user's own manual expand/collapse choices and is
  // persisted per-user. `hashSection` tracks the *current* URL hash and always
  // forces that one section open, independent of history — so navigating to a
  // new hash (including a direct/bookmarked link) always opens the right
  // section instead of only ever adding to whatever happened to be open when
  // this component first mounted.
  const [openSections, setOpenSections] = useState<SectionId[]>(() => storedOpenSections(userId))
  const [hashSection, setHashSection] = useState<SectionId | null>(() => sectionFromHash())
  const [leaderboardWeek, setLeaderboardWeek] = useState<number>()
  const isOpen = (section: SectionId) => openSections.includes(section) || section === hashSection

  useEffect(() => {
    try {
      window.localStorage.setItem(
        `${OPEN_SECTIONS_STORAGE_PREFIX}${userId}`,
        JSON.stringify(openSections),
      )
    } catch {
      return
    }
  }, [openSections, userId])

  // Sections open on mount (persisted/default-open ones and a deep-link hash, which never fires
  // `hashchange`) count as opened once each per mount.
  useEffect(() => {
    const initial = new Set(openSections)
    if (hashSection) initial.add(hashSection)
    initial.forEach((section) => trackSectionOpen(section))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: initial open state
  }, [])

  useEffect(() => {
    function handleHashChange() {
      const section = sectionFromHash()
      setHashSection(section)
      if (section) trackSectionOpen(section)
    }
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  function toggleSection(section: SectionId) {
    const opening = !isOpen(section)
    if (opening) trackSectionOpen(section)
    setOpenSections((current) => {
      if (opening) return current.includes(section) ? current : [...current, section]
      return current.filter((currentSection) => currentSection !== section)
    })
    if (!opening && section === hashSection) {
      setHashSection(null)
    }
    const nextLocation = opening
      ? `${window.location.pathname}${window.location.search}#${section}`
      : `${window.location.pathname}${window.location.search}`
    window.history.replaceState(null, '', nextLocation)
  }

  const leaderboardWeeksQuery = useQuery({
    queryKey: ['leaderboard', 'weeks', 'started'],
    queryFn: fetchStartedWeeks,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  const summaryWeek =
    leaderboardWeek ?? currentWeekNumber ?? leaderboardWeeksQuery.data?.at(-1)?.weekNumber
  const leaderboardQuery = useQuery({
    queryKey: ['leaderboard', 'week', summaryWeek],
    queryFn: () => fetchWeeklyLeaderboard(summaryWeek as number),
    enabled: summaryWeek !== undefined,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  const standingsQuery = useQuery({
    queryKey: ['leaderboard', 'season'],
    queryFn: () => fetchSeasonStandings(),
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
  const picksQuery = useQuery({
    queryKey: ['picks', 'card', 'current'],
    queryFn: fetchCurrentPicksCard,
    enabled: isOpen('profile'),
    staleTime: 10_000,
  })
  const historyQuery = useQuery({
    queryKey: ['picks', 'history'],
    queryFn: fetchPickHistory,
    enabled: isOpen('profile'),
    staleTime: 10 * 60_000,
  })

  const weeklyMember = leaderboardQuery.data?.standings.find((member) => member.memberId === userId)
  const seasonMember = standingsQuery.data?.standings.find((member) => member.memberId === userId)
  const currentPickCount = picksQuery.data?.picks.filter((pick) => !pick.isVoided).length
  const currentGameCount = picksQuery.data?.games.length ?? 16
  const summaries: Record<SectionId, string> = {
    leaderboard: sectionSummary(
      weeklyMember ? `Your current rank is #${weeklyMember.rank}` : undefined,
      'See the weekly race and your current rank',
    ),
    breakdown: 'See how the league split its picks on each game once picks lock',
    standings: sectionSummary(
      seasonMember
        ? `Your season pick record is ${seasonMember.correctPicks}-${seasonMember.incorrectPicks}`
        : undefined,
      'See your season record and league standings',
    ),
    profile: sectionSummary(
      picksQuery.data
        ? `${currentPickCount ?? 0} of ${currentGameCount} picked this week`
        : historyQuery.data?.weeks.at(-1)
          ? `Last reviewed: ${weekLabel(historyQuery.data.weeks.at(-1)?.weekNumber)}`
          : undefined,
      'Review your current and completed-week picks',
    ),
  }

  const sectionContent: Record<SectionId, React.ReactNode> = {
    leaderboard: <LeaderboardPage week={summaryWeek} onWeekChange={setLeaderboardWeek} />,
    breakdown: <WeeklyGameBreakdownSection />,
    standings: <StandingsPage />,
    profile: <ProfilePage />,
  }
  const sectionTitles: Record<SectionId, string> = {
    leaderboard: 'Weekly Leaderboard',
    breakdown: 'Weekly Game Breakdown',
    standings: 'Season Standings',
    profile: 'My Picks',
  }

  return (
    <div className="space-y-4" aria-label="League sections">
      {SECTION_IDS.map((section) => (
        <AccordionSection
          key={section}
          id={section}
          title={sectionTitles[section]}
          summary={summaries[section]}
          isOpen={isOpen(section)}
          onToggle={() => toggleSection(section)}
        >
          <Suspense
            fallback={
              <p className="text-slate-600 dark:text-night-text" aria-live="polite">
                Loading {sectionTitles[section].toLowerCase()}...
              </p>
            }
          >
            {sectionContent[section]}
          </Suspense>
        </AccordionSection>
      ))}
    </div>
  )
}

const CURRENT_SEASON = new Date().getFullYear()

function CreateLeagueForm() {
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [season, setSeason] = useState(CURRENT_SEASON)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setIsSubmitting(true)
    try {
      await createLeague({ name: name.trim(), season })
      await queryClient.invalidateQueries({ queryKey: ['session', 'bootstrap'] })
    } catch (error) {
      setError(
        error instanceof ApiError
          ? error.message
          : 'Could not create the league. Please try again.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="max-w-sm space-y-4">
      <div>
        <label htmlFor="league-name" className="mb-1 block text-sm font-medium">
          League name
        </label>
        <input
          id="league-name"
          type="text"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
        />
      </div>
      <div>
        <label htmlFor="league-season" className="mb-1 block text-sm font-medium">
          Season
        </label>
        <input
          id="league-season"
          type="number"
          required
          value={season}
          onChange={(event) => setSeason(Number(event.target.value))}
          className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
        />
      </div>
      <Button type="submit" disabled={isSubmitting} fullWidth>
        {isSubmitting ? 'Creating…' : 'Create league'}
      </Button>
      {error && <p className="text-sm text-red-600 dark:text-night-error">{error}</p>}
    </form>
  )
}

function JoinLeagueForm() {
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setIsSubmitting(true)
    try {
      await joinLeagueWithCode(code.trim())
      await queryClient.invalidateQueries({ queryKey: ['session', 'bootstrap'] })
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setError('You are already a member of this league.')
      } else if (error instanceof ApiError && error.status === 422) {
        setError('That league passcode is invalid. Please check it and try again.')
      } else {
        setError('Could not join the league. Please try again.')
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="max-w-sm space-y-4">
      <div>
        <label htmlFor="league-passcode" className="mb-1 block text-sm font-medium">
          League passcode
        </label>
        <input
          id="league-passcode"
          type="text"
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
          className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
        />
      </div>
      <Button type="submit" disabled={isSubmitting} fullWidth>
        <KeyRound size={16} aria-hidden="true" />
        {isSubmitting ? 'Joining…' : 'Join league'}
      </Button>
      {error && <p className="text-sm text-red-600 dark:text-night-error">{error}</p>}
    </form>
  )
}

function formatCents(cents: number): string {
  return `$${Math.round(cents / 100)}`
}

function LeaguePot() {
  const { data: pot } = useQuery({
    queryKey: ['league', 'pot'],
    queryFn: fetchLeaguePot,
    staleTime: 60_000,
  })

  if (!pot || !pot.isVisible) return null

  return (
    <div className="mt-5 border-t border-white/15 pt-4">
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-sky dark:text-accent">
        {isPlayoffWeek(pot.weekNumber) ? 'Playoff pot' : 'League pot'}
      </p>
      <p className="mt-1 text-2xl font-black">{formatCents(pot.potCents)}</p>
      <div className="mt-2 flex flex-wrap gap-4 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true">🥇</span>
          <span className="font-bold">{formatCents(pot.firstPlaceCents)}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true">🥈</span>
          <span className="font-bold">{formatCents(pot.secondPlaceCents)}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true">🥉</span>
          <span className="font-bold">{formatCents(pot.thirdPlaceCents)}</span>
        </span>
      </div>
    </div>
  )
}

// Shown once the regular season is final, or to commissioners early as a preview.
function WrappedBanner() {
  const { data: status } = useQuery({
    queryKey: ['wrapped', 'status'],
    queryFn: fetchWrappedStatus,
    retry: false,
    staleTime: 10 * 60_000,
  })
  if (!status || !(status.unlocked || status.canPreview)) return null
  return (
    <Link
      to="/wrapped"
      className="flex items-center gap-4 rounded-2xl bg-[#F2C230] p-5 text-[#0B1F3A] shadow-sm transition hover:brightness-95"
    >
      <Gift className="h-8 w-8 shrink-0" aria-hidden="true" />
      <span className="flex flex-col">
        <span className="text-lg font-black">Your {status.season} season, wrapped</span>
        <span className="text-sm">
          {status.unlocked
            ? 'Your best week, boldest calls and more.'
            : `Commissioner preview. Members can open theirs after Week ${status.unlocksAfterWeek}.`}
        </span>
      </span>
    </Link>
  )
}

function DashboardHeader({ isCommissioner }: { isCommissioner: boolean }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  async function handleRefresh() {
    setError(null)
    setSuccessMessage(null)
    setIsRefreshing(true)
    try {
      const result = await refreshLeagueData()
      for (const key of ['leaderboard', 'picks', 'weeks', 'session']) {
        await queryClient.invalidateQueries({ queryKey: [key] })
      }
      setSuccessMessage(
        `Refreshed ${result.weeksRefreshed} ${result.weeksRefreshed === 1 ? 'week' : 'weeks'}.`,
      )
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : 'Could not refresh scores. Please try again.',
      )
    } finally {
      setIsRefreshing(false)
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">League hub</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
            Dashboard
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void navigate('/picks')}>
            Make picks <ArrowUpRight size={16} aria-hidden="true" />
          </Button>
          {isCommissioner && (
            <Button
              variant="secondary"
              onClick={() => void handleRefresh()}
              disabled={isRefreshing}
            >
              <RefreshCw
                size={16}
                className={isRefreshing ? 'animate-spin' : ''}
                aria-hidden="true"
              />
              {isRefreshing ? 'Refreshing...' : 'Refresh'}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p className="text-sm text-red-600 dark:text-night-error" role="alert">
          {error}
        </p>
      )}
      {successMessage && (
        <p className="text-sm text-green-600 dark:text-night-success" role="status">
          {successMessage}
        </p>
      )}
    </div>
  )
}

export function DashboardPage() {
  const {
    data: bootstrapData,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['session', 'bootstrap'],
    queryFn: fetchSessionBootstrap,
    retry: false,
    staleTime: 5 * 60_000,
  })

  const league = bootstrapData?.league ?? null
  const currentWeek = bootstrapData?.currentWeek ?? null
  const user = bootstrapData?.user

  if (isLoading) {
    return (
      <div
        className="flex items-center gap-2 py-10 text-sm font-semibold text-ink-muted dark:text-night-muted"
        role="status"
      >
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading...
      </div>
    )
  }

  if (
    (error instanceof ApiError && error.status === 404) ||
    bootstrapData?.membership.status === 'no_league'
  ) {
    return (
      <div className="animate-fade-in space-y-6">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">
            Your season starts here
          </p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
            Welcome to the pool.
          </h1>
        </div>
        <p className="text-slate-600 dark:text-night-text">
          No league has been created yet. Create one to get started.
        </p>
        <div className="max-w-md rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm dark:border-night-line dark:bg-night-card">
          <CreateLeagueForm />
        </div>
      </div>
    )
  }

  if (!league) {
    return (
      <div className="animate-fade-in space-y-6">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">League access</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
            Join your pool.
          </h1>
        </div>
        <p className="text-slate-600 dark:text-night-text">
          You are signed in, but you are not a member yet. Ask the commissioner for the league
          passcode to join.
        </p>
        <div className="max-w-md rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm dark:border-night-line dark:bg-night-card">
          <JoinLeagueForm />
        </div>
      </div>
    )
  }

  if (!user) return null

  return (
    <div className="animate-fade-in space-y-6">
      <DashboardHeader isCommissioner={bootstrapData?.membership.role === 'owner'} />
      {league && (
        <div className="overflow-hidden rounded-2xl border border-primary/10 bg-primary p-5 text-white shadow-lg shadow-primary/15">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-sky dark:text-accent">
            {league.season} season
            {currentWeek ? ` · Week ${currentWeek.weekNumber}` : ''}
          </p>
          <p className="mt-2 text-2xl font-black">{league.name}</p>
          <div className="mt-5 flex flex-wrap gap-3 text-sm text-slate-200">
            <span className="inline-flex items-center gap-2">
              <Users size={16} aria-hidden="true" /> {league.memberCount} member
              {league.memberCount === 1 ? '' : 's'}
            </span>
            <span className="inline-flex items-center gap-2">
              <CalendarDays size={16} aria-hidden="true" />
              {(league.commissionerNames?.length ?? 0) > 1 ? 'Commissioners' : 'Commissioner'}{' '}
              {league.commissionerNames?.length
                ? league.commissionerNames.join(', ')
                : league.commissionerName}
            </span>
          </div>
          <LeaguePot />
        </div>
      )}
      <WrappedBanner />
      <DashboardSections userId={user.id} currentWeekNumber={currentWeek?.weekNumber} />
    </div>
  )
}
