export interface MemberGamePick {
  gameId: string
  team: string | null
  confidence: number | null
}

export interface LeaderboardMember {
  rank: number
  memberId: string
  memberName: string
  totalPoints: number
  correctPicks: number
  incorrectPicks: number
  weeklyWins: number
  // Season standings only.
  weeksPlayed?: number
  // Points from just the weeks played; the average per week is based on these.
  weeksPlayedPoints?: number
  firstPlaceFinishes: number
  secondPlaceFinishes: number
  thirdPlaceFinishes: number
  payoutCents: number
  pointsRemaining: number
  maxPointsPossible: number
  isEliminated: boolean
  nightGamePicks: MemberGamePick[]
}

export interface CompletedWeek {
  weekNumber: number
  seasonNumber: number
  label?: string
  isPlayoff?: boolean
}

export interface PlayoffRound {
  weekNumber: number
  label: string
  gameCount: number
  isImported: boolean
  isLocked: boolean
  isComplete: boolean
}

export interface PlayoffMember {
  rank: number | null
  memberId: string
  memberName: string
  totalPoints: number
  correctPicks: number
  incorrectPicks: number
  maxPointsPossible: number
  valuesUsed: number[]
  isEligible: boolean
  outReason: string | null
  payoutCents: number
}

export interface PlayoffStandings {
  season: number
  totalGames: number
  maxPoints: number
  entryCount: number
  potCents: number
  firstPlaceCents: number
  secondPlaceCents: number
  thirdPlaceCents: number
  isFinal: boolean
  rounds: PlayoffRound[]
  standings: PlayoffMember[]
}

export interface GameLabel {
  gameId: string
  awayTeam: string
  homeTeam: string
}

export interface WeeklyLeaderboard {
  week: CompletedWeek
  standings: LeaderboardMember[]
  nightGames: GameLabel[]
  picksRevealed: boolean
  outcomeScenariosAvailable?: boolean
  // Unfinished games that can still change 1st-3rd; null while picks are hidden.
  impactfulGames?: GameLabel[] | null
}

export interface OutcomeScenario {
  sundayWinner: string
  mondayWinner: string
  firstPlace: string[]
  secondPlace: string[]
  thirdPlace: string[]
}

export interface OutcomeScenarios {
  sundayGame: GameLabel
  mondayGame: GameLabel
  scenarios: OutcomeScenario[]
}

export interface SeasonStandings {
  season: number
  standings: LeaderboardMember[]
}

export interface TeamPickCount {
  team: string
  userCount: number
}

export interface GamePickBreakdown {
  gameId: string
  awayTeam: string
  homeTeam: string
  awayRecord: string | null
  homeRecord: string | null
  medianConfidence: number | null
  teamCounts: TeamPickCount[]
}

export interface WeeklyPickBreakdown {
  weekNumber: number
  games: GamePickBreakdown[]
}

export interface PickBreakdown {
  season: number
  weeks: WeeklyPickBreakdown[]
}

export interface GamePickDetail {
  memberName: string
  team: string
  confidence: number
  isCorrect: boolean | null
}

export interface GamePicks {
  gameId: string
  awayTeam: string
  homeTeam: string
  picks: GamePickDetail[]
}

export interface WhatIfGame {
  gameId: string
  awayTeam: string
  homeTeam: string
  status: string
  isImpactful: boolean
}

export interface WhatIfMember {
  memberId: string
  memberName: string
  points: number
  rank: number
  // Rank with no hypothetical winners applied.
  baselineRank: number
}

export interface WhatIf {
  week: { weekNumber: number; seasonNumber: number }
  games: WhatIfGame[]
  standings: WhatIfMember[]
}
