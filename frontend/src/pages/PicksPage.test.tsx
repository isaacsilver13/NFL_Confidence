import { describe, expect, it, beforeEach, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError } from '@/api/client'
import { fetchLastRefreshed, savePicks, submitPicks } from '@/api/nfl'
import { fetchCurrentPicksCard } from '@/api/session'
import {
  getPicksCardRefetchInterval,
  LIVE_GAME_POLL_INTERVAL_MS,
} from '@/features/nfl/picksPolling'
import type { NflGame, NflPick, NflWeek } from '@/types/nfl'
import { PicksPage } from './PicksPage'

vi.mock('@/api/nfl', () => ({
  fetchLastRefreshed: vi.fn(),
  savePicks: vi.fn(),
  submitPicks: vi.fn(),
}))

vi.mock('@/api/session', () => ({
  fetchCurrentPicksCard: vi.fn(),
}))

const mockedFetchCurrentPicksCard = vi.mocked(fetchCurrentPicksCard)
const mockedSavePicks = vi.mocked(savePicks)
const mockedFetchLastRefreshed = vi.mocked(fetchLastRefreshed)
const mockedSubmitPicks = vi.mocked(submitPicks)

const week: NflWeek = {
  id: 'week-1',
  season: 2026,
  weekNumber: 1,
  startDate: '2026-08-23T00:00:00Z',
  endDate: '2026-08-31T00:00:00Z',
  status: 'regular',
}

const games: NflGame[] = [
  {
    id: 'game-1',
    awayTeam: 'BUF',
    homeTeam: 'KC',
    kickoff: '2099-08-25T20:00:00Z',
    status: 'scheduled',
    venueName: 'Highmark Stadium',
    venueLocation: 'Orchard Park, NY',
    spreadTeam: 'KC',
    spread: -3.5,
    awayScore: null,
    homeScore: null,
    winningTeam: null,
    isTie: false,
    clock: null,
    period: null,
    awayRecord: '1-2',
    homeRecord: '2-1',
  },
  {
    id: 'game-2',
    awayTeam: 'GB',
    homeTeam: 'CHI',
    kickoff: '2099-08-26T20:00:00Z',
    status: 'scheduled',
    venueName: null,
    venueLocation: null,
    spreadTeam: null,
    spread: null,
    awayScore: null,
    homeScore: null,
    winningTeam: null,
    isTie: false,
    clock: null,
    period: null,
    awayRecord: null,
    homeRecord: null,
  },
]

function renderPage(
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <PicksPage />
    </QueryClientProvider>,
  )
}

// Opens a card's Points chooser and picks a value, the way a member does.
async function chooseConfidence(
  user: ReturnType<typeof userEvent.setup>,
  gameId: string,
  value: number,
) {
  const card = screen.getByTestId(`pick-card-${gameId}`)
  // Choosing a winner may already have opened it.
  const closed = within(card).queryByRole('button', { expanded: false })
  if (closed) await user.click(closed)
  const chooser = within(card).getByRole('group', { name: /^Confidence for/ })
  await user.click(
    within(chooser).getByRole('button', { name: new RegExp(`^${value}( already used)?$`) }),
  )
}

describe('PicksPage', () => {
  it('uses team colors on the selected winner and marks the card picked once points are set', async () => {
    const user = userEvent.setup()
    renderPage()
    const button = await screen.findByRole('button', { name: 'Chiefs' })
    await user.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveStyle({ backgroundColor: '#e31837', color: '#ffffff' })
    const card = screen.getByTestId('pick-card-game-1')
    expect(within(card).getByText('Needs pick')).toBeInTheDocument()

    await chooseConfidence(user, 'game-1', 2)
    expect(within(card).getByText('Picked')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: '2 points' })).toBeInTheDocument()
  })

  it('opens one confidence chooser at a time and closes it after a choice', async () => {
    const user = userEvent.setup()
    renderPage()
    const firstCard = await screen.findByTestId('pick-card-game-1')
    const firstPoints = within(firstCard).getByRole('button', { name: 'Points' })
    const secondPoints = within(screen.getByTestId('pick-card-game-2')).getByRole('button', {
      name: 'Points',
    })
    expect(firstPoints).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById('confidence-game-1')).toHaveAttribute('inert')

    await user.click(firstPoints)
    expect(firstPoints).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('confidence-game-1')).not.toHaveAttribute('inert')

    await user.click(secondPoints)
    expect(firstPoints).toHaveAttribute('aria-expanded', 'false')
    expect(secondPoints).toHaveAttribute('aria-expanded', 'true')

    // Picking a team on another card closes the open chooser.
    await user.click(screen.getByRole('button', { name: 'Bills' }))
    expect(secondPoints).toHaveAttribute('aria-expanded', 'false')

    await user.click(secondPoints)
    const chooser = screen.getByRole('group', { name: 'Confidence for GB at CHI' })
    await user.click(within(chooser).getByRole('button', { name: '2' }))
    expect(secondPoints).toHaveAttribute('aria-expanded', 'false')
    expect(secondPoints).toHaveTextContent('2 points')
    expect(secondPoints).toHaveFocus()
  })

  it('keeps the open chooser and focus when a saved pick refreshes the card', async () => {
    const user = userEvent.setup()
    const savedPick = {
      id: 'pick-1',
      gameId: 'game-1',
      team: 'KC',
      confidence: 2,
      submittedAt: '2026-08-24T12:00:00Z',
    }
    mockedFetchCurrentPicksCard
      .mockResolvedValueOnce({ week, games, picks: [], submission: { submittedAt: null } })
      .mockResolvedValue({ week, games, picks: [savedPick], submission: { submittedAt: null } })
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await chooseConfidence(user, 'game-1', 2)
    await user.click(
      within(screen.getByTestId('pick-card-game-2')).getByRole('button', { name: 'Points' }),
    )
    await waitFor(() => expect(mockedFetchCurrentPicksCard).toHaveBeenCalledTimes(2))

    expect(document.getElementById('points-game-2')).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('points-game-2')).toHaveFocus()
  })

  it('opens the points menu after a winner is chosen, only while the game has no points', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = await screen.findByTestId('pick-card-game-1')
    const chooser = () => document.getElementById('confidence-game-1')

    await user.click(within(card).getByRole('button', { name: 'Chiefs' }))
    expect(chooser()).not.toHaveAttribute('inert')

    await chooseConfidence(user, 'game-1', 2)
    await user.click(within(card).getByRole('button', { name: 'Bills' }))
    expect(chooser()).toHaveAttribute('inert')
  })

  it('keeps picks made while an earlier save is refreshing the card', async () => {
    const user = userEvent.setup()
    const card: Awaited<ReturnType<typeof fetchCurrentPicksCard>> = {
      week,
      games,
      picks: [],
      submission: { submittedAt: null },
    }
    let finishRefetch: () => void = () => {}
    mockedFetchCurrentPicksCard.mockResolvedValueOnce(card).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefetch = () =>
            resolve({
              ...card,
              picks: [
                {
                  id: 'pick-1',
                  gameId: 'game-1',
                  team: 'KC',
                  confidence: 2,
                  submittedAt: '2026-08-24T12:00:00Z',
                },
              ],
            })
        }),
    )
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await chooseConfidence(user, 'game-1', 2)
    await waitFor(() => expect(mockedFetchCurrentPicksCard).toHaveBeenCalledTimes(2))

    await user.click(screen.getByRole('button', { name: 'Bears' }))
    await chooseConfidence(user, 'game-2', 1)
    await act(async () => finishRefetch())

    expect(screen.getByRole('button', { name: 'Bears' })).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() =>
      expect(mockedSavePicks).toHaveBeenLastCalledWith(
        expect.objectContaining({
          picks: [
            { gameId: 'game-1', team: 'KC', confidence: 2 },
            { gameId: 'game-2', team: 'CHI', confidence: 1 },
          ],
        }),
        expect.anything(),
      ),
    )
  })

  // Stores saves the way the backend does: voided games come back flagged, not removed.
  function mockStoredPicks(initial: { gameId: string; team: string; confidence: number }[]) {
    let stored: NflPick[] = initial.map((pick) => ({
      ...pick,
      id: `pick-${pick.gameId}`,
      submittedAt: '2026-08-24T12:00:00Z',
    }))
    mockedFetchCurrentPicksCard.mockImplementation(async () => ({
      week,
      games,
      picks: stored,
      submission: { submittedAt: null },
    }))
    mockedSavePicks.mockImplementation(async ({ picks, voidedGameIds = [] }) => {
      stored = [
        ...stored
          .filter((pick) => !picks.some((saved) => saved.gameId === pick.gameId))
          .map((pick) =>
            voidedGameIds.includes(pick.gameId) ? { ...pick, isVoided: true } : pick,
          ),
        ...picks.map((pick) => ({
          ...pick,
          id: `pick-${pick.gameId}`,
          submittedAt: '2026-08-24T12:00:00Z',
        })),
      ]
      return []
    })
    return {
      active: () =>
        stored
          .filter((pick) => !pick.isVoided)
          .map(({ gameId, team, confidence }) => ({ gameId, team, confidence }))
          .sort((a, b) => a.gameId.localeCompare(b.gameId)),
      voidElsewhere: (gameId: string) => {
        stored = stored.map((pick) => (pick.gameId === gameId ? { ...pick, isVoided: true } : pick))
      },
    }
  }

  const fullCard = [
    { gameId: 'game-1', team: 'KC', confidence: 2 },
    { gameId: 'game-2', team: 'CHI', confidence: 1 },
  ]

  it('keeps both games while two confidence values are swapped on a full card', async () => {
    const user = userEvent.setup()
    const server = mockStoredPicks(fullCard)
    renderPage()

    // The first half of the swap saves as a conflict, so the server voids both games.
    await screen.findByRole('button', { name: 'Chiefs' })
    await chooseConfidence(user, 'game-1', 1)
    await screen.findByText(/Picks saved, but conflicts must be resolved/)
    await waitFor(() => expect(mockedFetchCurrentPicksCard).toHaveBeenCalledTimes(2))
    expect(server.active()).toEqual([])
    expect(screen.getByRole('button', { name: 'Chiefs' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Bears' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('2 of 2 picked')).toBeInTheDocument()
    expect(screen.queryByText('All changes saved')).not.toBeInTheDocument()

    await chooseConfidence(user, 'game-2', 2)
    await screen.findByText('All changes saved')
    expect(screen.getByTestId('card-status')).toHaveTextContent('Card complete and saved')
    expect(server.active()).toEqual([
      { gameId: 'game-1', team: 'KC', confidence: 1 },
      { gameId: 'game-2', team: 'CHI', confidence: 2 },
    ])
  })

  it('still clears a pick that was removed somewhere else', async () => {
    const user = userEvent.setup()
    const server = mockStoredPicks(fullCard)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    renderPage(queryClient)

    // Save a swap first, so the card has its own voids behind it.
    await screen.findByRole('button', { name: 'Chiefs' })
    await chooseConfidence(user, 'game-1', 1)
    await screen.findByText(/Picks saved, but conflicts must be resolved/)
    await chooseConfidence(user, 'game-2', 2)
    await screen.findByText('All changes saved')

    server.voidElsewhere('game-1')
    await act(() => queryClient.invalidateQueries())

    await screen.findByText('1 of 2 picked')
    expect(screen.getByRole('button', { name: 'Chiefs' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Bears' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('offers a retry when a save fails without an error message', async () => {
    const user = userEvent.setup()
    mockedSavePicks.mockRejectedValueOnce(new ApiError(502, 'UNKNOWN_ERROR', ''))
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await chooseConfidence(user, 'game-1', 2)

    expect(await screen.findByText("Could not save this week's picks.")).toBeInTheDocument()
    expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry save' }))
    await screen.findByText('All changes saved')
  })

  it('saves a pick still waiting on the debounce when the page is left', async () => {
    const user = userEvent.setup()
    const view = renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await chooseConfidence(user, 'game-1', 2)
    view.unmount()

    await waitFor(() =>
      expect(mockedSavePicks).toHaveBeenCalledWith(
        expect.objectContaining({ picks: [{ gameId: 'game-1', team: 'KC', confidence: 2 }] }),
        expect.anything(),
      ),
    )
  })

  it('opens the first conflicting game from the conflict list', async () => {
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Bills' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 1)
    await chooseConfidence(user, 'game-2', 1)

    await user.click(await screen.findByRole('button', { name: /1 point: BUF at KC, GB at CHI/ }))
    const firstPoints = document.getElementById('points-game-1')
    expect(firstPoints).toHaveAttribute('aria-expanded', 'true')
    expect(firstPoints).toHaveFocus()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    mockedFetchLastRefreshed.mockResolvedValue({ lastRefreshedAt: '2026-09-27T21:12:00Z' })
    const picksCard = {
      week,
      games,
      picks: [],
      submission: { submittedAt: null },
    }
    mockedFetchCurrentPicksCard.mockResolvedValue(picksCard)
    mockedSavePicks.mockResolvedValue([] as NflPick[])
    mockedSubmitPicks.mockResolvedValue({ submittedAt: '2026-09-21T15:00:00Z' })
  })

  it('renders current games and submits one unique confidence value per game', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByRole('button', { name: 'Bills' })).toBeInTheDocument()
    expect(screen.getByTestId('picks-scroll-pane')).toHaveClass('pb-4', 'sm:pb-0')
    expect(screen.getByRole('button', { name: 'Packers' })).toBeInTheDocument()
    expect(screen.getByText(/Highmark Stadium/)).toBeInTheDocument()
    expect(screen.getByText(/Line: KC -3.5/)).toBeInTheDocument()
    expect(screen.getByTestId('team-record-game-1-away')).toHaveTextContent('(1-2)')
    expect(screen.getByTestId('team-record-game-1-home')).toHaveTextContent('(2-1)')

    await user.click(screen.getByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)

    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(mockedSavePicks.mock.calls[0][0]).toEqual({
      week: 1,
      voidedGameIds: [],
      picks: [
        { gameId: 'game-1', team: 'KC', confidence: 2 },
        { gameId: 'game-2', team: 'GB', confidence: 1 },
      ],
    })
    expect(screen.queryByRole('button', { name: 'Save picks' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Saving…')).not.toBeInTheDocument())
    expect(screen.queryByText('Picks saved.')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('needs the Monday Night guesses for a complete card and saves them with the picks', async () => {
    const user = userEvent.setup()
    mockedFetchCurrentPicksCard.mockResolvedValue({
      week,
      games,
      picks: [],
      submission: { submittedAt: null, requiresMnfGuess: true },
    })
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)
    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalled())
    expect(await screen.findByTestId('card-status')).toHaveTextContent(
      'Add your Monday Night guesses to finish your card',
    )

    await user.type(screen.getByLabelText('Monday Night total points'), '44')
    await user.type(screen.getByLabelText('Monday Night total offense (yards)'), '710')
    await waitFor(() =>
      expect(mockedSavePicks.mock.lastCall?.[0]).toMatchObject({
        mnfGuessPoints: 44,
        mnfGuessYards: 710,
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('card-status')).toHaveTextContent('Card complete and saved'),
    )
    expect(screen.queryByRole('button', { name: /submit picks/i })).not.toBeInTheDocument()
    expect(mockedSubmitPicks).not.toHaveBeenCalled()
  })

  it('offers values 1 to 13 in a playoff round and greys out those used in earlier rounds', async () => {
    const user = userEvent.setup()
    mockedFetchCurrentPicksCard.mockResolvedValue({
      week: { ...week, weekNumber: 20, status: 'playoff', label: 'Divisional', isPlayoff: true },
      games,
      picks: [],
      submission: {
        submittedAt: null,
        requiresMnfGuess: false,
        confidenceMax: 13,
        usedConfidences: [8, 9, 10, 11, 12, 13],
        playoffOutReason: null,
      },
    })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Divisional picks' })).toBeInTheDocument()
    expect(
      screen.getByText('Use each value from 1 to 13 once across the playoffs.'),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Confidence 13 used in an earlier round')).toBeInTheDocument()

    const card = screen.getByTestId('pick-card-game-1')
    await user.click(within(card).getByRole('button', { expanded: false }))
    const chooser = within(card).getByRole('group', { name: /^Confidence for/ })
    expect(within(chooser).getAllByRole('button')).toHaveLength(13)
    expect(
      within(chooser).getByRole('button', { name: '13 used in an earlier round' }),
    ).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Chiefs' }))
    await user.click(within(chooser).getByRole('button', { name: '7' }))
    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalled(), { timeout: 3000 })
    expect(mockedSavePicks.mock.lastCall?.[0].picks).toEqual([
      { gameId: 'game-1', team: 'KC', confidence: 7 },
    ])
  })

  it('asks for the Super Bowl guess in the Super Bowl round', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValue({
      week: { ...week, weekNumber: 22, status: 'super_bowl', label: 'Super Bowl', isPlayoff: true },
      games: [games[0]],
      picks: [],
      submission: { submittedAt: null, requiresMnfGuess: true, confidenceMax: 13 },
    })
    renderPage()

    expect(await screen.findByLabelText('Super Bowl total points')).toBeInTheDocument()
    expect(screen.getByLabelText('Super Bowl total offense (yards)')).toBeInTheDocument()
  })

  it('shows a member who is out of the playoff pool a read-only round', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValue({
      week: { ...week, weekNumber: 20, status: 'playoff', label: 'Divisional', isPlayoff: true },
      games,
      picks: [],
      submission: {
        submittedAt: null,
        confidenceMax: 13,
        usedConfidences: [],
        playoffOutReason: 'Missed the Wild Card round',
      },
    })
    renderPage()

    expect(
      await screen.findByText(/out of the playoff pool: Missed the Wild Card round/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/earliest game has started/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Submit picks' })).not.toBeInTheDocument()
  })

  it('has no Submit button and keeps the save status in a sticky bar', async () => {
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    expect(screen.queryByRole('button', { name: /submit picks/i })).not.toBeInTheDocument()
    const savedNote = await screen.findByText('All changes saved')
    expect(savedNote.closest('[data-testid="submit-bar"]')).toHaveClass('sticky')
  })

  it('shows the confidence values as a four-column grid on the card and in the chooser', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('button', { name: 'Chiefs' })
    expect(screen.getByRole('list', { name: 'Confidence values' })).toHaveClass('grid-cols-4')
    const card = screen.getByTestId('pick-card-game-1')
    await user.click(within(card).getByRole('button', { expanded: false }))
    expect(within(card).getByRole('group', { name: /^Confidence for/ })).toHaveClass('grid-cols-4')
  })

  it('marks the card complete once every game is picked, with no Submit step', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByTestId('card-status')).toHaveTextContent(
      '2 games left · picks save as you go',
    )
    await user.click(screen.getByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)

    await waitFor(() =>
      expect(screen.getByTestId('card-status')).toHaveTextContent('Card complete and saved'),
    )
    expect(screen.getByText('Complete')).toBeInTheDocument()
    expect(mockedSubmitPicks).not.toHaveBeenCalled()
  })

  it('says the card is still saving until the latest autosave finishes', async () => {
    const user = userEvent.setup()
    let resolveSave!: (picks: NflPick[]) => void
    mockedSavePicks.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSave = resolve
      }),
    )
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)
    expect(screen.getByTestId('card-status')).toHaveTextContent('Card complete, saving…')
    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Saving…')).toBeInTheDocument()
    resolveSave([])
    await waitFor(() =>
      expect(screen.getByTestId('card-status')).toHaveTextContent('Card complete and saved'),
    )
    expect(screen.getByText('All changes saved')).toBeInTheDocument()
  })

  it('lets a failed autosave be retried', async () => {
    const user = userEvent.setup()
    mockedSavePicks.mockRejectedValueOnce(new Error('network down')).mockResolvedValue([])
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)
    await screen.findByText("Could not save this week's picks.")
    expect(screen.queryByText('All changes saved')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry save' }))
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeInTheDocument())
    expect(mockedSavePicks).toHaveBeenCalledTimes(2)
    expect(mockedSavePicks.mock.calls[1][0].picks).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Retry save' })).not.toBeInTheDocument()
  })

  it('makes picks read-only after the earliest kickoff', async () => {
    const user = userEvent.setup()
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week,
      games: [{ ...games[0], kickoff: '2026-08-25T19:00:00Z' }, games[1]],
      picks: [],
      submission: { submittedAt: null },
    })
    renderPage()

    expect(await screen.findByText('Picks locked')).toBeInTheDocument()
    expect(screen.getByText(/This week's picks are read-only/)).toBeInTheDocument()
    expect(await screen.findByText(/Last refreshed Sun, Sep 27, 4:12 PM CDT/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Bills' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Points' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /^Confidence for/ })).not.toBeInTheDocument()
    expect(screen.getAllByText('No pick saved')).toHaveLength(2)
    expect(within(screen.getByTestId('pick-card-game-1')).getByText('No pick')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /submit picks/i })).not.toBeInTheDocument()

    await user.click(screen.getByText('Week 1 picks'))
    expect(mockedSavePicks).not.toHaveBeenCalled()
  })

  it('shows a locked pick as read-only text', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week: { ...week, isLocked: true },
      games,
      picks: [
        {
          id: 'pick-1',
          gameId: 'game-1',
          team: 'KC',
          confidence: 2,
          submittedAt: '2026-08-24T12:00:00Z',
        },
      ],
      submission: { submittedAt: null },
    })
    renderPage()

    expect(await screen.findByText('Pick: Chiefs · Confidence 2')).toBeInTheDocument()
    expect(within(screen.getByTestId('pick-card-game-1')).getByText('Picked')).toBeInTheDocument()
    expect(within(screen.getByTestId('pick-card-game-2')).getByText('No pick')).toBeInTheDocument()
  })

  it('voids incomplete and conflicting drafts while keeping the save flow live', async () => {
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('heading', { name: /Week 1 picks/i })
    await user.click(screen.getByRole('button', { name: 'Bills' }))
    await chooseConfidence(user, 'game-1', 1)

    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(mockedSavePicks.mock.calls[0][0]).toEqual({
      week: 1,
      picks: [{ gameId: 'game-1', team: 'BUF', confidence: 1 }],
      voidedGameIds: ['game-2'],
    })
    // The save has settled once the card is refetched; the notice must not appear after it.
    await waitFor(() => expect(mockedFetchCurrentPicksCard.mock.calls.length).toBeGreaterThan(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(
      screen.queryByText(/incomplete or conflicting picks were voided/i),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-2', 1)

    expect(await screen.findByText('Conflicting picks')).toBeInTheDocument()
    expect(screen.getByText(/1 point: BUF at KC, GB at CHI/)).toBeInTheDocument()
    expect(screen.getByText(/These picks will be voided unless fixed/)).toBeInTheDocument()
    expect(screen.getByTestId('pick-card-game-1')).toHaveClass('border-danger')
    expect(screen.getByTestId('pick-card-game-2')).toHaveClass('border-danger')
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2')
    expect(
      screen.getByRole('listitem', { name: 'Confidence 1 used, conflict' }),
    ).toBeInTheDocument()

    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalledTimes(2), { timeout: 3000 })
    expect(mockedSavePicks.mock.calls[1][0]).toEqual({
      week: 1,
      picks: [],
      voidedGameIds: ['game-1', 'game-2'],
    })
  })

  it('toggles a hydrated pick off from the chooser', async () => {
    const user = userEvent.setup()
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week,
      games,
      picks: [
        {
          id: 'pick-1',
          gameId: 'game-1',
          team: 'BUF',
          confidence: 2,
          submittedAt: '2026-08-24T12:00:00Z',
        },
        {
          id: 'pick-2',
          gameId: 'game-2',
          team: 'GB',
          confidence: 1,
          submittedAt: '2026-08-24T12:00:00Z',
        },
      ],
      submission: { submittedAt: null },
    })
    renderPage()

    const winner = await screen.findByRole('button', { name: 'Bills' })
    const points = within(screen.getByTestId('pick-card-game-1')).getByRole('button', {
      name: '2 points',
    })
    const confidenceGroup = screen.getByRole('group', { name: 'Confidence for BUF at KC' })
    const confidence = within(confidenceGroup).getByRole('button', { name: '2' })
    expect(winner).toHaveAttribute('aria-pressed', 'true')
    expect(winner).toHaveStyle({ backgroundColor: '#00338d', color: '#ffffff' })
    expect(confidence).toHaveAttribute('aria-pressed', 'true')

    await user.click(winner)
    await user.click(points)
    await user.click(confidence)

    expect(winner).toHaveAttribute('aria-pressed', 'false')
    expect(confidence).toHaveAttribute('aria-pressed', 'false')
    expect(points).toHaveTextContent('Points')
    await waitFor(() => expect(mockedSavePicks).toHaveBeenCalledTimes(1), { timeout: 3000 })
    expect(mockedSavePicks.mock.calls[0][0]).toEqual({
      week: 1,
      picks: [{ gameId: 'game-2', team: 'GB', confidence: 1 }],
      voidedGameIds: ['game-1'],
    })
  })

  it('shows rejected saves inline', async () => {
    const user = userEvent.setup()
    mockedSavePicks.mockRejectedValueOnce(
      new ApiError(422, 'VALIDATION_ERROR', 'Picks are no longer editable.'),
    )
    renderPage()

    await screen.findByRole('heading', { name: /Week 1 picks/i })
    await user.click(screen.getByRole('button', { name: 'Chiefs' }))
    await user.click(screen.getByRole('button', { name: 'Packers' }))
    await chooseConfidence(user, 'game-1', 2)
    await chooseConfidence(user, 'game-2', 1)

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Picks are no longer editable.'),
    )
    expect(screen.queryByText('Picks saved.')).not.toBeInTheDocument()
  })

  it('hydrates an existing pick', async () => {
    const picksCard = {
      week,
      games,
      picks: [
        {
          id: 'pick-1',
          gameId: 'game-1',
          team: 'BUF',
          confidence: 2,
          submittedAt: '2026-08-24T12:00:00Z',
        },
      ],
      submission: { submittedAt: null },
    }
    mockedFetchCurrentPicksCard.mockResolvedValueOnce(picksCard)
    renderPage()

    expect(await screen.findByRole('button', { name: 'Bills' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: '2 points' })).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Confidence for BUF at KC' })).getByRole('button', {
        name: '2',
      }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('displays team logos for both teams in each game', async () => {
    renderPage()

    // Wait for the page to load
    await screen.findByRole('heading', { name: /Week 1 picks/i })

    // Verify that logo images are rendered for all teams
    // We look for img elements by their src attribute (images with logos)
    const allImages = document.querySelectorAll('img')

    // Filter for team logo images (they have .png filenames in /logos/)
    const teamLogoImages = Array.from(allImages).filter(
      (img) => img.src && img.src.includes('/logos/') && img.src.includes('.png'),
    )

    // We expect at least 4 logo images: 2 teams per game, and we have 2 games = 4 minimum
    // (displayed in the matchup header for each game)
    expect(teamLogoImages.length).toBeGreaterThanOrEqual(4)

    // Verify specific team logos are present
    const bufImages = teamLogoImages.filter((img) => img.src.includes('/BUF.png'))
    const kcImages = teamLogoImages.filter((img) => img.src.includes('/KC.png'))

    expect(bufImages.length).toBeGreaterThan(0)
    expect(kcImages.length).toBeGreaterThan(0)
  })

  it('shows the score and clock for an in-progress game', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week,
      games: [
        { ...games[0], status: 'live', awayScore: 14, homeScore: 21, period: 3, clock: '8:42' },
        games[1],
      ],
      picks: [],
      submission: { submittedAt: null },
    })
    renderPage()

    await screen.findByRole('heading', { name: /Week 1 picks/i })
    expect(screen.getByText('14–21')).toBeInTheDocument()
    expect(screen.getByText('Q3 8:42')).toBeInTheDocument()
  })

  it('shows the final score and highlights the winning team', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week,
      games: [
        {
          ...games[0],
          status: 'final',
          awayScore: 17,
          homeScore: 27,
          winningTeam: 'KC',
          isTie: false,
        },
        games[1],
      ],
      picks: [],
      submission: { submittedAt: null },
    })
    renderPage()

    await screen.findByRole('heading', { name: /Week 1 picks/i })
    expect(screen.getByText('17–27')).toBeInTheDocument()
    expect(screen.getByText('Final')).toBeInTheDocument()
    expect(screen.getByTestId('team-name-game-1-home')).toHaveClass('text-accent')
    expect(screen.getByTestId('team-name-game-1-away')).not.toHaveClass('text-accent')
  })

  it('shows a tied final score without highlighting either team', async () => {
    mockedFetchCurrentPicksCard.mockResolvedValueOnce({
      week,
      games: [
        {
          ...games[0],
          status: 'final',
          awayScore: 20,
          homeScore: 20,
          winningTeam: null,
          isTie: true,
        },
        games[1],
      ],
      picks: [],
      submission: { submittedAt: null },
    })
    renderPage()

    await screen.findByRole('heading', { name: /Week 1 picks/i })
    expect(screen.getByText('Final · Tie')).toBeInTheDocument()
    expect(screen.getByTestId('team-name-game-1-away')).not.toHaveClass('text-accent')
    expect(screen.getByTestId('team-name-game-1-home')).not.toHaveClass('text-accent')
  })

  it('polls the picks card only when a game is live', () => {
    const submission = { submittedAt: null }
    expect(getPicksCardRefetchInterval({ week, games, picks: [], submission })).toBe(false)
    expect(
      getPicksCardRefetchInterval({
        week,
        games: [{ ...games[0], status: 'live' }, games[1]],
        picks: [],
        submission,
      }),
    ).toBe(LIVE_GAME_POLL_INTERVAL_MS)
    expect(
      getPicksCardRefetchInterval({
        week,
        games: [{ ...games[0], status: 'final' }, games[1]],
        picks: [],
        submission,
      }),
    ).toBe(false)
  })

  it('explains what to do, without an error, when no NFL week is loaded yet', async () => {
    mockedFetchCurrentPicksCard.mockRejectedValue(
      new ApiError(404, 'NOT_FOUND', 'No current NFL week is available.'),
    )
    renderPage()

    expect(await screen.findByRole('heading', { name: 'No picks open yet' })).toBeInTheDocument()
    expect(screen.getByText(/ask your commissioner/)).toBeInTheDocument()
    expect(screen.queryByText('No current NFL week is available.')).not.toBeInTheDocument()
  })
})
