import type {
  GamePicks,
  OutcomeScenarios,
  PickBreakdown,
  PlayoffStandings,
  SeasonStandings,
  WeeklyLeaderboard,
  WhatIf,
} from '@/types/leaderboard'
import { apiFetch } from './client'

function withQuery(path: string, values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value))
  }
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

export function fetchWeeklyLeaderboard(week?: number): Promise<WeeklyLeaderboard> {
  return apiFetch<WeeklyLeaderboard>(withQuery('/leaderboard/week', { week }))
}

export function fetchWeeklyOutcomeScenarios(week: number): Promise<OutcomeScenarios> {
  return apiFetch<OutcomeScenarios>(`/leaderboard/week/${week}/outcome-scenarios`)
}

// game id -> hypothetical winner. Read-only on the server; POST only to carry the body.
export function fetchWeeklyWhatIf(week: number, winners: Record<string, string>): Promise<WhatIf> {
  return apiFetch<WhatIf>(`/leaderboard/week/${week}/what-if`, {
    method: 'POST',
    body: JSON.stringify({ winners }),
  })
}

export function fetchSeasonStandings(season?: number): Promise<SeasonStandings> {
  return apiFetch<SeasonStandings>(withQuery('/leaderboard/season', { season }))
}

// 404 until the Wild Card round's games are imported.
export function fetchPlayoffStandings(): Promise<PlayoffStandings> {
  return apiFetch<PlayoffStandings>('/leaderboard/playoffs')
}

export function fetchPickBreakdown(): Promise<PickBreakdown> {
  return apiFetch<PickBreakdown>('/leaderboard/pick-breakdown')
}

export function fetchGamePicks(gameId: string): Promise<GamePicks> {
  return apiFetch<GamePicks>(`/leaderboard/games/${gameId}/picks`)
}
