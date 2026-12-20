import type { Wrapped, WrappedStatus } from '@/types/wrapped'
import { apiFetch } from './client'

export function fetchWrappedStatus(): Promise<WrappedStatus> {
  return apiFetch<WrappedStatus>('/leaderboard/wrapped/status')
}

// 403 for members until the last regular-season week is final; commissioners can preview.
export function fetchMyWrapped(): Promise<Wrapped> {
  return apiFetch<Wrapped>('/leaderboard/wrapped')
}
