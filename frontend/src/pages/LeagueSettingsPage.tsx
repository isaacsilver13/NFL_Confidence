import { useState } from 'react'
import {
  KeyRound,
  LoaderCircle,
  Mail,
  Pencil,
  Save,
  ShieldCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Navigate } from 'react-router-dom'
import { ApiError } from '@/api/client'
import {
  createInvite,
  fetchMemberPaymentStatuses,
  fetchMemberSubmissionStatuses,
  fetchLeague,
  fetchLeagueMembers,
  removeLeagueMember,
  updateLeagueMember,
  updateMemberPayment,
  voidUnpaidPicks,
} from '@/api/league'
import { fetchCurrentWeek, fetchWeeks } from '@/api/nfl'
import { fetchSessionBootstrap } from '@/api/session'
import { Button } from '@/components/ui/Button'
import { AccordionSection } from '@/components/ui/AccordionSection'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { SortableTh } from '@/components/ui/SortableTable'
import { useTableSort } from '@/components/ui/useTableSort'
import type { LeagueMember, MemberSubmissionStatus } from '@/types/league'
import { weekLabel } from '@/features/nfl/weekLabel'

function SectionLoader() {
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

function InviteForm({ onInvited }: { onInvited: () => void }) {
  const [email, setEmail] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setSuccessMessage(null)
    setIsSubmitting(true)
    try {
      const invite = await createInvite(email.trim())
      setSuccessMessage(`Invite sent to ${invite.email}.`)
      setEmail('')
      onInvited()
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : 'Could not send the invite. Please try again.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="max-w-sm space-y-3">
      <div>
        <label htmlFor="invite-email" className="mb-1 block text-sm font-medium">
          Invite by email
        </label>
        <input
          id="invite-email"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
        />
      </div>
      <Button type="submit" disabled={isSubmitting}>
        <Mail size={16} aria-hidden="true" />
        {isSubmitting ? 'Sending…' : 'Send invite'}
      </Button>
      {successMessage && (
        <p className="text-sm text-green-600 dark:text-night-success">{successMessage}</p>
      )}
      {error && <p className="text-sm text-red-600 dark:text-night-error">{error}</p>}
    </form>
  )
}

// The weeks list is ordered Week 1 first, so default to the current week instead of its head.
function useWeekSelection(selectedWeek: number | null) {
  const { data: weeks } = useQuery({
    queryKey: ['weeks'],
    queryFn: fetchWeeks,
    staleTime: 5 * 60_000,
  })
  const { data: currentWeek, isPending: currentPending } = useQuery({
    queryKey: ['weeks', 'current'],
    queryFn: fetchCurrentWeek,
    staleTime: 60_000,
  })
  // Hold at 0 (query disabled) while the current week loads so Week 1 isn't fetched first.
  const fallback = currentPending ? 0 : (weeks?.[0]?.weekNumber ?? 0)
  return { weeks, weekNumber: selectedWeek ?? currentWeek?.weekNumber ?? fallback }
}

function formatSubmittedAt(submittedAt: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(submittedAt))
}

type PicksStatus = 'submitted' | 'complete' | 'not-submitted'

function picksStatus(submission: MemberSubmissionStatus | undefined): PicksStatus {
  if (submission?.submittedAt) return 'submitted'
  return submission?.isComplete ? 'complete' : 'not-submitted'
}

const PICKS_ORDER: Record<PicksStatus, number> = { submitted: 0, complete: 1, 'not-submitted': 2 }

function SubmissionBadge({ submission }: { submission: MemberSubmissionStatus | undefined }) {
  const pill =
    'inline-flex rounded-full px-2 py-1 text-[10px] font-black uppercase leading-tight tracking-[0.06em] sm:px-2.5 sm:text-xs sm:tracking-[0.1em]'
  if (submission?.submittedAt) {
    return (
      <span className={`${pill} bg-accent/10 text-accent`}>
        Submitted {formatSubmittedAt(submission.submittedAt)}
      </span>
    )
  }
  if (submission?.isComplete) {
    return <span className={`${pill} bg-accent/10 text-accent`}>Complete (autosaved)</span>
  }
  const saved = submission && submission.pickCount > 0 ? ` (${submission.pickCount} saved)` : ''
  return <span className={`${pill} bg-danger/10 text-danger`}>Not submitted{saved}</span>
}

function WeeklyStatus() {
  const [selectedWeek, setSelectedWeek] = useState<number | null>(null)
  const [actionUserId, setActionUserId] = useState<string | null>(null)
  const [isVoiding, setIsVoiding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmingVoid, setConfirmingVoid] = useState(false)
  const queryClient = useQueryClient()
  const { weeks, weekNumber } = useWeekSelection(selectedWeek)
  const { data: paymentStatuses, isLoading } = useQuery({
    queryKey: ['league', 'payments', weekNumber],
    queryFn: () => fetchMemberPaymentStatuses(weekNumber),
    enabled: weekNumber > 0,
  })
  const { data: submissionStatuses, isLoading: isLoadingSubmissions } = useQuery({
    queryKey: ['league', 'submissions', weekNumber],
    queryFn: () => fetchMemberSubmissionStatuses(weekNumber),
    enabled: weekNumber > 0,
  })
  const submissionsByUser = new Map(submissionStatuses?.members.map((m) => [m.userId, m]))
  const [picksFilter, setPicksFilter] = useState<'all' | PicksStatus>('all')
  const [paidFilter, setPaidFilter] = useState<'all' | 'paid' | 'unpaid'>('all')
  const visibleMembers = (paymentStatuses?.members ?? []).filter(
    (payment) =>
      (picksFilter === 'all' ||
        picksStatus(submissionsByUser.get(payment.userId)) === picksFilter) &&
      (paidFilter === 'all' || payment.isPaid === (paidFilter === 'paid')),
  )
  const sort = useTableSort(visibleMembers, {
    member: { value: (payment) => payment.displayName },
    picks: {
      value: (payment) => PICKS_ORDER[picksStatus(submissionsByUser.get(payment.userId))],
    },
    paid: { value: (payment) => (payment.isPaid ? 1 : 0), numeric: true },
  })

  async function handlePaymentChange(userId: string, isPaid: boolean) {
    if (weekNumber === 0) return
    setError(null)
    setActionUserId(userId)
    try {
      await updateMemberPayment(userId, weekNumber, isPaid)
      await queryClient.invalidateQueries({ queryKey: ['league', 'payments', weekNumber] })
    } catch (error) {
      setError(
        error instanceof ApiError
          ? error.message
          : 'Could not update payment status. Please try again.',
      )
    } finally {
      setActionUserId(null)
    }
  }

  async function handleVoidUnpaid() {
    if (weekNumber === 0) return
    setError(null)
    setIsVoiding(true)
    try {
      await voidUnpaidPicks(weekNumber)
      await queryClient.invalidateQueries({ queryKey: ['league', 'payments', weekNumber] })
      await queryClient.invalidateQueries({ queryKey: ['picks'] })
      await queryClient.invalidateQueries({ queryKey: ['leaderboard'] })
    } catch (error) {
      setError(
        error instanceof ApiError
          ? error.message
          : 'Could not void unpaid picks. Please try again.',
      )
    } finally {
      setIsVoiding(false)
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Weekly status</h2>
          <p className="text-sm text-slate-600 dark:text-night-text">
            See who has submitted picks and mark who has paid before voiding unpaid picks.
          </p>
        </div>
        <label className="text-sm font-medium">
          Week
          <select
            aria-label="Status week"
            value={weekNumber || ''}
            onChange={(event) => setSelectedWeek(Number(event.target.value))}
            className="ml-2 min-h-11 rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
          >
            {weeks?.map((week) => (
              <option key={week.id} value={week.weekNumber}>
                {weekLabel(week.weekNumber)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm font-medium">
        <label>
          Picks
          <select
            aria-label="Filter by picks"
            value={picksFilter}
            onChange={(event) => setPicksFilter(event.target.value as 'all' | PicksStatus)}
            className="mt-1 block min-h-11 w-full rounded-md border border-slate-300 bg-white px-2 py-2 dark:border-night-line-strong dark:bg-night-card"
          >
            <option value="all">All</option>
            <option value="submitted">Submitted</option>
            <option value="complete">Complete (autosaved)</option>
            <option value="not-submitted">Not submitted</option>
          </select>
        </label>
        <label>
          Paid
          <select
            aria-label="Filter by paid"
            value={paidFilter}
            onChange={(event) => setPaidFilter(event.target.value as 'all' | 'paid' | 'unpaid')}
            className="mt-1 block min-h-11 w-full rounded-md border border-slate-300 bg-white px-2 py-2 dark:border-night-line-strong dark:bg-night-card"
          >
            <option value="all">All</option>
            <option value="paid">Paid</option>
            <option value="unpaid">Unpaid</option>
          </select>
        </label>
      </div>
      {error && <p className="text-sm text-red-600 dark:text-night-error">{error}</p>}
      {isLoading || isLoadingSubmissions ? (
        <p className="text-sm text-slate-500 dark:text-night-muted">Loading weekly status...</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-surface shadow-sm dark:border-night-line dark:bg-night-card">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Weekly status</caption>
              <thead className="bg-surface-muted text-xs uppercase tracking-[0.14em] text-ink-muted dark:bg-night-page dark:text-night-muted">
                <tr>
                  <SortableTh
                    label="Member"
                    columnKey="member"
                    sort={sort}
                    className="px-2 py-3 sm:px-3"
                  />
                  <SortableTh
                    label="Picks"
                    columnKey="picks"
                    sort={sort}
                    className="px-2 py-3 sm:px-3"
                  />
                  <SortableTh
                    label="Paid"
                    columnKey="paid"
                    sort={sort}
                    className="px-2 py-3 sm:px-3"
                  />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-night-line">
                {sort.sortedRows.map((payment) => {
                  const submission = submissionsByUser.get(payment.userId)
                  return (
                    <tr key={payment.userId}>
                      <th scope="row" className="px-2 py-3 font-normal sm:px-3">
                        <p className="font-medium">{payment.displayName}</p>
                        <p className="break-all text-xs text-slate-500 dark:text-night-muted">
                          {payment.email}
                        </p>
                        {payment.voidedPickCount > 0 && (
                          <p className="text-xs text-amber-700 dark:text-night-warning">
                            {payment.voidedPickCount} pick(s) already voided
                          </p>
                        )}
                      </th>
                      <td className="px-2 py-3 sm:px-3">
                        <SubmissionBadge submission={submission} />
                      </td>
                      <td className="px-2 py-3 sm:px-3">
                        <button
                          type="button"
                          aria-pressed={payment.isPaid}
                          // Starts with the visible word so voice control can say "click Unpaid".
                          aria-label={`${payment.isPaid ? 'Paid' : 'Unpaid'} status for ${payment.displayName}`}
                          disabled={actionUserId === payment.userId || isVoiding}
                          onClick={() => void handlePaymentChange(payment.userId, !payment.isPaid)}
                          className={`min-h-11 min-w-20 rounded-xl border px-3 text-sm font-bold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${
                            payment.isPaid
                              ? 'border-success/40 bg-success-bg text-success dark:bg-success/15'
                              : 'border-accent/40 bg-accent-muted text-accent dark:bg-accent/15'
                          }`}
                        >
                          {payment.isPaid ? 'Paid' : 'Unpaid'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <Button
            type="button"
            variant="danger"
            onClick={() => setConfirmingVoid(true)}
            disabled={isVoiding || weekNumber === 0}
          >
            {isVoiding ? 'Voiding unpaid picks...' : 'Void unpaid picks'}
          </Button>
        </>
      )}
      <ConfirmDialog
        open={confirmingVoid}
        title="Void unpaid picks?"
        description={`This voids every unpaid member's picks for Week ${weekNumber}. This can't be undone.`}
        confirmLabel="Void picks"
        isDangerous
        onConfirm={() => {
          setConfirmingVoid(false)
          void handleVoidUnpaid()
        }}
        onCancel={() => setConfirmingVoid(false)}
      />
    </section>
  )
}

function AdminSection({
  id,
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  id: string
  title: string
  summary: string
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  return (
    <AccordionSection
      id={id}
      title={title}
      summary={summary}
      isOpen={isOpen}
      onToggle={() => setIsOpen(!isOpen)}
    >
      {children}
    </AccordionSection>
  )
}

export function LeagueSettingsPage() {
  const { data: bootstrapData, isLoading: isLoadingMembership } = useQuery({
    queryKey: ['session', 'bootstrap'],
    queryFn: fetchSessionBootstrap,
    retry: false,
    staleTime: 5 * 60_000,
  })
  const isCommissioner =
    bootstrapData?.membership.status === 'member' && bootstrapData.membership.role === 'owner'
  const [removingUserId, setRemovingUserId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [editingUserId, setEditingUserId] = useState<string | null>(null)
  const [draftDisplayName, setDraftDisplayName] = useState('')
  const [draftRole, setDraftRole] = useState<LeagueMember['role']>('member')
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [confirmingRemoveMember, setConfirmingRemoveMember] = useState<LeagueMember | null>(null)
  const { data: league, isLoading: isLoadingLeague } = useQuery({
    queryKey: ['league'],
    queryFn: fetchLeague,
    enabled: isCommissioner,
    retry: false,
    staleTime: 5 * 60_000,
  })
  const { data: members } = useQuery({
    queryKey: ['league', 'members'],
    queryFn: fetchLeagueMembers,
    enabled: isCommissioner && !!league,
    staleTime: 2 * 60_000,
  })
  const queryClient = useQueryClient()

  if (isLoadingMembership) {
    return <SectionLoader />
  }

  if (!isCommissioner) {
    return <Navigate to="/" replace />
  }

  if (isLoadingLeague) {
    return <SectionLoader />
  }

  if (!league) {
    return (
      <div className="animate-fade-in space-y-4">
        <h1 className="text-2xl font-bold">League Settings</h1>
        <p className="text-slate-600 dark:text-night-text">
          Create a league from the dashboard before configuring settings.
        </p>
      </div>
    )
  }

  function startEditing(member: LeagueMember) {
    setEditingUserId(member.userId)
    setDraftDisplayName(member.displayName)
    setDraftRole(member.role)
    setUpdateError(null)
  }

  function cancelEditing() {
    setEditingUserId(null)
    setUpdateError(null)
  }

  async function handleUpdateMember(event: React.FormEvent, userId: string) {
    event.preventDefault()
    setUpdateError(null)
    setUpdatingUserId(userId)
    try {
      await updateLeagueMember(userId, {
        displayName: draftDisplayName.trim(),
        role: draftRole,
      })
      await queryClient.invalidateQueries({ queryKey: ['league', 'members'] })
      await queryClient.invalidateQueries({ queryKey: ['session', 'bootstrap'] })
      setEditingUserId(null)
    } catch (error) {
      setUpdateError(
        error instanceof ApiError
          ? error.message
          : 'Could not update this member. Please try again.',
      )
    } finally {
      setUpdatingUserId(null)
    }
  }

  async function handleRemoveMember(userId: string, displayName: string) {
    setRemoveError(null)
    setRemovingUserId(userId)
    try {
      await removeLeagueMember(userId)
      await queryClient.invalidateQueries({ queryKey: ['league', 'members'] })
      await queryClient.invalidateQueries({ queryKey: ['session', 'bootstrap'] })
    } catch (error) {
      setRemoveError(
        error instanceof ApiError
          ? error.message
          : `Could not remove ${displayName}. Please try again.`,
      )
    } finally {
      setRemovingUserId(null)
    }
  }

  return (
    <div className="animate-fade-in space-y-6">
      <div>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-accent">
          League administration
        </p>
        <h1 className="mt-2 text-3xl font-black tracking-tight text-primary dark:text-night-ink">
          Members
        </h1>
      </div>
      <div className="rounded-2xl border border-slate-200 bg-surface p-5 shadow-sm dark:border-night-line dark:bg-night-card">
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-sky/15 p-3 text-sky dark:text-accent">
            <ShieldCheck size={22} aria-hidden="true" />
          </span>
          <div>
            <p className="text-lg font-bold">{league.name}</p>
            <p className="text-sm text-slate-600 dark:text-night-text">
              Season {league.season} · Commissioner {league.commissionerName}
            </p>
          </div>
        </div>
      </div>

      <AdminSection
        id="member-weekly-status"
        title="Weekly status"
        summary="Who has submitted picks and who has paid"
      >
        <WeeklyStatus />
      </AdminSection>

      {isCommissioner && (
        <AdminSection
          id="member-invites"
          title="Invitations & passcode"
          summary="Share the league code or invite members by email"
        >
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-lg font-bold">
              <KeyRound size={18} aria-hidden="true" /> League passcode
            </h2>
            <p className="text-sm text-slate-600 dark:text-night-text">
              Share this code with people you want to add to the league.
            </p>
            <code className="inline-block rounded-lg bg-slate-100 px-4 py-3 text-lg font-bold tracking-widest text-primary dark:bg-night-hover dark:text-night-ink">
              {league.inviteCode}
            </code>
          </div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <Mail size={18} aria-hidden="true" /> Invite members
          </h2>
          <InviteForm
            onInvited={() =>
              void queryClient.invalidateQueries({ queryKey: ['league', 'members'] })
            }
          />
        </AdminSection>
      )}

      <AdminSection
        id="member-roster"
        title="Member roster"
        summary={`${members?.length ?? league.memberCount} members · manage names and roles`}
      >
        <h2 className="flex items-center gap-2 text-lg font-bold">
          <Users size={18} aria-hidden="true" /> Members
        </h2>
        {(removeError || updateError) && (
          <p className="text-sm text-red-600 dark:text-night-error">{removeError || updateError}</p>
        )}
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-sm dark:divide-night-line dark:border-night-line dark:bg-night-card">
          {members?.map((member) => (
            <li key={member.id} className="px-4 py-3">
              {editingUserId === member.userId ? (
                <form
                  onSubmit={(event) => void handleUpdateMember(event, member.userId)}
                  className="space-y-3"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor={`member-name-${member.userId}`}
                        className="mb-1 block text-sm font-medium"
                      >
                        Display name
                      </label>
                      <input
                        id={`member-name-${member.userId}`}
                        type="text"
                        required
                        value={draftDisplayName}
                        onChange={(event) => setDraftDisplayName(event.target.value)}
                        className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`member-role-${member.userId}`}
                        className="mb-1 block text-sm font-medium"
                      >
                        Role
                      </label>
                      <select
                        id={`member-role-${member.userId}`}
                        value={draftRole}
                        onChange={(event) =>
                          setDraftRole(event.target.value as LeagueMember['role'])
                        }
                        className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-night-line-strong dark:bg-night-card"
                      >
                        <option value="member">Member</option>
                        <option value="owner">Commissioner</option>
                      </select>
                    </div>
                  </div>
                  <p className="text-sm text-slate-500 dark:text-night-muted">
                    Email: {member.email} (read-only)
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={updatingUserId === member.userId}>
                      <Save size={16} aria-hidden="true" />
                      {updatingUserId === member.userId ? 'Saving...' : 'Save changes'}
                    </Button>
                    <Button type="button" variant="quiet" onClick={cancelEditing}>
                      <X size={16} aria-hidden="true" />
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p>{member.displayName}</p>
                    <p className="text-sm text-slate-500 dark:text-night-muted">{member.email}</p>
                    <p className="text-sm capitalize text-slate-500 dark:text-night-muted">
                      {member.role === 'owner' ? 'Commissioner' : 'Member'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => startEditing(member)}
                      aria-label={`Edit ${member.displayName}`}
                    >
                      <Pencil size={16} aria-hidden="true" />
                      Edit
                    </Button>
                    {member.role !== 'owner' && (
                      <Button
                        variant="danger"
                        onClick={() => setConfirmingRemoveMember(member)}
                        disabled={removingUserId === member.userId}
                        aria-label={`Remove ${member.displayName}`}
                      >
                        <UserMinus size={16} aria-hidden="true" />
                        {removingUserId === member.userId ? 'Removing...' : 'Remove'}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </AdminSection>

      <ConfirmDialog
        open={confirmingRemoveMember !== null}
        title="Remove member?"
        description={`Remove ${confirmingRemoveMember?.displayName ?? 'this member'} from the league? This can't be undone.`}
        confirmLabel="Remove"
        isDangerous
        onConfirm={() => {
          if (!confirmingRemoveMember) return
          const member = confirmingRemoveMember
          setConfirmingRemoveMember(null)
          void handleRemoveMember(member.userId, member.displayName)
        }}
        onCancel={() => setConfirmingRemoveMember(null)}
      />
    </div>
  )
}
