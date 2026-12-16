import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NflGame } from '@/types/nfl'
import { withLiveScores } from './liveScores'

const kickoff = new Date(Date.now() - 60 * 60_000).toISOString()

function game(overrides: Partial<NflGame> = {}): NflGame {
  return {
    id: '1',
    awayTeam: 'BUF',
    homeTeam: 'GB',
    kickoff,
    status: 'live',
    awayScore: null,
    homeScore: null,
    clock: null,
    period: null,
    ...overrides,
  } as NflGame
}

function espn(state: string, completed = false, date = kickoff) {
  const competitors = [
    { homeAway: 'home', score: '30', team: { abbreviation: 'GB' } },
    { homeAway: 'away', score: '27', team: { abbreviation: 'BUF' } },
  ]
  const status = { period: 3, displayClock: '1:25', type: { state, completed } }
  return new Response(
    JSON.stringify({ events: [{ date, status, competitions: [{ competitors }] }] }),
  )
}

describe('withLiveScores', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('adds ESPN score, quarter and clock to a game in progress', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(espn('in'))
    const [result] = await withLiveScores([game({ status: 'scheduled' })])
    expect(result).toMatchObject({
      status: 'live',
      awayScore: 27,
      homeScore: 30,
      period: 3,
      clock: '1:25',
    })
  })

  it('shows a completed ESPN game as final without naming a winner', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(espn('post', true))
    const [result] = await withLiveScores([game()])
    expect(result).toMatchObject({ status: 'final', homeScore: 30 })
    expect(result.winningTeam).toBeUndefined()
  })

  it.each([
    ['the game has not started on ESPN', () => espn('pre')],
    ['the game was postponed', () => espn('post', false)],
    ['the same teams played on another date', () => espn('in', false, '2020-01-01T00:00Z')],
    ['ESPN returns an error', () => new Response('no', { status: 403 })],
    ['ESPN returns something unexpected', () => new Response('{}')],
  ])('leaves the game unchanged when %s', async (_name, response) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response())
    await expect(withLiveScores([game()])).resolves.toEqual([game()])
  })

  it('leaves games unchanged when ESPN is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('blocked'))
    await expect(withLiveScores([game()])).resolves.toEqual([game()])
  })

  it('does not call ESPN when no game is in progress', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const future = new Date(Date.now() + 60 * 60_000).toISOString()
    await withLiveScores([
      game({ status: 'final' }),
      game({ status: 'scheduled', kickoff: future }),
    ])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
