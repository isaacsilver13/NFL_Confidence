import type { CompletedWeek } from '@/types/leaderboard'
import type {
  AllPicks,
  LastRefreshed,
  NflGame,
  NflPick,
  NflWeek,
  PickHistory,
  SavePicksInput,
  MnfGuesses,
  WeekSubmission,
} from '@/types/nfl'
import { apiFetch } from './client'
import { withLiveScores } from './liveScores'

export function fetchCurrentWeek(): Promise<NflWeek> {
  return apiFetch<NflWeek>('/weeks/current')
}

export function fetchWeeks(): Promise<NflWeek[]> {
  return apiFetch<NflWeek[]>('/weeks')
}

export function fetchCurrentGames(): Promise<NflGame[]> {
  return apiFetch<NflGame[]>('/games/current')
}

export function fetchWeekGames(week: number): Promise<NflGame[]> {
  return apiFetch<NflGame[]>(`/games?week=${week}`).then(withLiveScores)
}

export function fetchCurrentPicks(): Promise<NflPick[]> {
  return apiFetch<NflPick[]>('/picks/current')
}

export function fetchPickHistory(): Promise<PickHistory> {
  return apiFetch<PickHistory>('/picks/history')
}

export function fetchStartedWeeks(): Promise<CompletedWeek[]> {
  return apiFetch<CompletedWeek[]>('/leaderboard/weeks?includeStarted=true')
}

export function fetchCompletedWeeks(): Promise<CompletedWeek[]> {
  return apiFetch<CompletedWeek[]>('/leaderboard/weeks')
}

export function savePicks(input: SavePicksInput): Promise<NflPick[]> {
  return apiFetch<NflPick[]>('/picks', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function submitPicks(week: number, guesses?: MnfGuesses): Promise<WeekSubmission> {
  return apiFetch<WeekSubmission>('/picks/submit', {
    method: 'POST',
    body: JSON.stringify({ week, ...guesses }),
  })
}

export function fetchLastRefreshed(): Promise<LastRefreshed> {
  return apiFetch<LastRefreshed>('/weeks/last-refreshed')
}

export function fetchAllPicksForWeek(week: number): Promise<AllPicks> {
  return apiFetch<AllPicks>(`/picks/all/current?week=${week}`)
}
