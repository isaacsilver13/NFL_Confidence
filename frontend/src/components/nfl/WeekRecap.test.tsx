import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HistoricalPick } from '@/types/nfl'
import { WeekRecap } from './WeekRecap'

function pick(
  id: string,
  kickoff: string,
  team: string,
  confidence: number,
  outcome: HistoricalPick['outcome'],
): HistoricalPick {
  return {
    id,
    gameId: `game-${id}`,
    awayTeam: team,
    homeTeam: 'NYG',
    kickoff,
    status: 'final',
    team,
    confidence,
    submittedAt: '2026-11-07T12:00:00Z',
    winningTeam: outcome === 'correct' ? team : 'NYG',
    isTie: false,
    pointsEarned: outcome === 'correct' ? confidence : outcome === 'incorrect' ? 0 : null,
    outcome,
  }
}

// Listed out of kickoff order on purpose: the recap sorts by kickoff.
const picks = [
  pick('b', '2026-11-08T21:25:00Z', 'GB', 3, 'incorrect'),
  pick('a', '2026-11-08T18:00:00Z', 'CHI', 2, 'correct'),
  pick('c', '2026-11-09T01:20:00Z', 'KC', 5, 'correct'),
  { ...pick('v', '2026-11-08T18:00:00Z', 'DAL', 1, 'voided'), isVoided: true },
]

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce, media: query }))
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('WeekRecap', () => {
  it('autoplays cumulative points in kickoff order, then offers a replay', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    render(<WeekRecap picks={picks} />)

    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'off')
    expect(screen.getByRole('button', { name: 'Pause recap' })).toBeVisible()

    act(() => vi.advanceTimersByTime(360))
    expect(screen.getByRole('listitem', { name: 'Game 1: 2 cumulative points' })).toHaveAttribute(
      'aria-current',
      'step',
    )
    expect(screen.getByRole('status')).toHaveTextContent('Bears pick · 2 confidence · 2 earned')

    act(() => vi.advanceTimersByTime(360))
    act(() => vi.advanceTimersByTime(360))
    expect(screen.getByRole('listitem', { name: 'Game 3: 7 cumulative points' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('button', { name: 'Replay from start' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Step forward' })).toBeDisabled()

    expect(screen.getByText('7 across 2 correct picks')).toBeVisible()
    expect(screen.getByText('Chiefs · +5 points')).toBeVisible()
    expect(screen.getByText('Packers · 3 confidence points at stake')).toBeVisible()
  })

  it('pauses and steps manually', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    render(<WeekRecap picks={picks} />)

    act(() => screen.getByRole('button', { name: 'Pause recap' }).click())
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getByRole('status')).toHaveTextContent('Ready to replay')

    act(() => screen.getByRole('button', { name: 'Step forward' }).click())
    expect(screen.getByRole('listitem', { name: 'Game 1: 2 cumulative points' })).toBeVisible()
    expect(screen.getByRole('listitem', { name: 'Game 2: awaiting replay' })).toBeVisible()
  })

  it('shows the full chart without autoplay under reduced motion', () => {
    vi.useFakeTimers()
    mockReducedMotion(true)
    render(<WeekRecap picks={picks} />)

    expect(screen.queryByRole('button', { name: /play|pause/i })).not.toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: 'Game 3: 7 cumulative points' })).toBeVisible()
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
  })

  it('starts the replay when the week finishes while the page is open', () => {
    vi.useFakeTimers()
    mockReducedMotion(true)
    const pending = pick('d', '2026-11-10T01:15:00Z', 'SF', 4, 'unscored')
    const { container, rerender } = render(<WeekRecap picks={[...picks, pending]} />)
    expect(container).toBeEmptyDOMElement()

    rerender(<WeekRecap picks={[...picks, { ...pending, outcome: 'correct', pointsEarned: 4 }]} />)
    expect(screen.getByRole('listitem', { name: 'Game 4: 11 cumulative points' })).toBeVisible()
  })

  it('ignores cancelled games', () => {
    mockReducedMotion(true)
    const cancelled = {
      ...pick('x', '2026-11-08T18:00:00Z', 'NE', 6, 'unscored'),
      status: 'cancelled',
    }
    render(<WeekRecap picks={[...picks, cancelled]} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
  })

  it('stays hidden until every counted pick is scored', () => {
    const { container } = render(
      <WeekRecap picks={[...picks, pick('d', '2026-11-10T01:15:00Z', 'SF', 4, 'unscored')]} />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})
