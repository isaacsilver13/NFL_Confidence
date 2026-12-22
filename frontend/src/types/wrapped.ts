// Season wrapped: a member's recap of the regular season (GET /leaderboard/wrapped).

export interface WrappedStatus {
  season: number
  unlocked: boolean
  canPreview: boolean
  unlocksAfterWeek: number
}

export interface WrappedWeek {
  weekNumber: number
  points: number
  weeklyRank: number | null
  fieldSize: number
  seasonRank: number | null
  seasonFieldSize: number
  poolAveragePoints: number
  marginScore: number
  cumulativeMarginScore: number
  poolAverageMarginScore: number
}

export interface WrappedPick {
  weekNumber: number
  team: string
  opponent: string
  confidence: number
  pickers: number
  gamePickers: number
}

export interface WrappedTeam {
  team: string
  pickedFor: number
  winsFor: number
  lossesFor: number
  pickedAgainst: number
  winsAgainst: number
  lossesAgainst: number
  pointsEarned: number
  pointsLost: number
  // How often the whole pool's picks in this team's games hit; null when none were decided.
  poolHitRate?: number | null
}

export interface WrappedAward {
  key: string
  title: string
  memberId: string
  memberName: string
  value: string
}

// Something only this member did in the pool; ties with anyone else don't count.
export interface WrappedUniqueStat {
  key: string
  headline: string
  detail: string
}

// A stat where this member beat the pool's average member.
export interface WrappedHighlight {
  key: string
  title: string
  value: string
  poolValue: string
  rank: number
  fieldSize: number
  tied: boolean
  detail: string
}

// Weekly pot money for the regular season; the server sends it only when the net is positive.
export interface WrappedProfit {
  netCents: number
  winningsCents: number
  buyInsCents: number
  paidWeeks: { weekNumber: number; place: number; cents: number }[]
}

export interface Wrapped {
  season: number
  memberId: string
  memberName: string
  isPreview: boolean
  lastWeekNumber: number
  weeksPlayed: number
  totalPoints: number
  seasonRank: number | null
  memberCount: number
  correctPicks: number
  incorrectPicks: number
  averagePoints: number
  poolAveragePoints: number
  weeksAbovePoolAverage: number
  weeklyWins: number
  topThreeWeeks: number
  bestWeek: WrappedWeek | null
  weeks: WrappedWeek[]
  lonelyHits: WrappedPick[]
  lonelyHitCount: number
  // Wins where this member was the only one in the pool to take that team.
  soloHits: WrappedPick[]
  biggestMisses: WrappedPick[]
  bigSwingHits: number
  bigSwingPicks: number
  poolBigSwingHitRate: number
  marginScoreTotal: number
  marginScoreRank: number | null
  bestMarginWeek: WrappedWeek | null
  worstMarginWeek: WrappedWeek | null
  mostPickedTeam: WrappedTeam | null
  bestTeam: WrappedTeam | null
  worstTeam: WrappedTeam | null
  teams: WrappedTeam[]
  persona: { title: string; reason: string }
  uniqueStats: WrappedUniqueStat[]
  highlights: WrappedHighlight[]
  profit: WrappedProfit | null
  awards: WrappedAward[]
}
