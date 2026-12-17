export interface NflWeek {
  id: string
  season: number
  weekNumber: number
  startDate: string
  endDate: string
  status: string
  locksAt?: string | null
  isLocked?: boolean
  label?: string
  isPlayoff?: boolean
}

export interface LastRefreshed {
  lastRefreshedAt: string | null
}

export interface NflGame {
  id: string
  awayTeam: string
  homeTeam: string
  kickoff: string
  status: string
  venueName: string | null
  venueLocation: string | null
  spreadTeam: string | null
  spread: number | null
  awayScore: number | null
  homeScore: number | null
  winningTeam: string | null
  isTie: boolean
  clock: string | null
  period: number | null
  awayRecord: string | null
  homeRecord: string | null
}

export interface NflPick {
  id: string
  gameId: string
  team: string
  confidence: number
  submittedAt: string
  voidedAt?: string | null
  isVoided?: boolean
}

export type PickOutcome = 'correct' | 'incorrect' | 'unscored' | 'voided'

export interface HistoricalPick {
  id: string
  gameId: string
  awayTeam: string
  homeTeam: string
  kickoff: string
  status: string
  team: string
  confidence: number
  submittedAt: string
  winningTeam: string | null
  isTie: boolean
  pointsEarned: number | null
  outcome: PickOutcome
  isVoided?: boolean
}

export interface HistoricalWeek {
  weekNumber: number
  picks: HistoricalPick[]
}

export interface PickHistory {
  season: number
  weeks: HistoricalWeek[]
}

export interface PickInput {
  gameId: string
  team: string
  confidence: number
}

export interface SavePicksInput {
  week: number
  picks: PickInput[]
  voidedGameIds: string[]
  mnfGuessPoints?: number
  mnfGuessYards?: number
}

export interface WeekSubmission {
  submittedAt: string | null
  requiresMnfGuess?: boolean
  mnfGuessPoints?: number | null
  mnfGuessYards?: number | null
  // Playoffs: the highest value on the card (13), the values used in earlier rounds,
  // and why the member can't pick (missed a round, or picks voided).
  confidenceMax?: number
  usedConfidences?: number[]
  playoffOutReason?: string | null
}

export interface MnfGuesses {
  mnfGuessPoints: number
  mnfGuessYards: number
}

export interface MemberPicks {
  userId: string
  displayName: string
  picks: NflPick[]
}

export interface AllPicks {
  week: NflWeek
  games: NflGame[]
  members: MemberPicks[]
}
