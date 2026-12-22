import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { fetchMyWrapped } from '@/api/wrapped'
import type { Wrapped, WrappedTeam, WrappedWeek } from '@/types/wrapped'
import './WrappedPage.css'

// Stadium night 3: one stadium scoreboard on every page. Tokens, pages and timings follow the
// design-lab handoff (wrapped-motion-spec.md and wrapped-timing.json).
const PAGE = '#0C0E0D'
const AMBER = '#FFC566'
const TEXT = '#F2EEE3'
const BODY = '#E4E6E3'
const LABEL = '#C9CDC9'
const POOL_NUMBER = '#B9AC90'
const POOL_BAR = '#7D7666'
const RULE = '#2A302C'
const FONT_HREF =
  'https://fonts.googleapis.com/css2?family=Saira+Condensed:wght@600;800&family=JetBrains+Mono:wght@800&family=IBM+Plex+Sans:wght@400;600&display=swap'

// A strip of team color on each team panel; dark primaries use a brighter team color.
const TEAM_COLORS: Record<string, string> = {
  ARI: '#97233F',
  ATL: '#A71930',
  BAL: '#9E7C0C',
  BUF: '#00338D',
  CAR: '#0085CA',
  CHI: '#C83803',
  CIN: '#FB4F14',
  CLE: '#FF3C00',
  DAL: '#869397',
  DEN: '#FB4F14',
  DET: '#0076B6',
  GB: '#FFB612',
  HOU: '#A71930',
  IND: '#A2AAAD',
  JAX: '#00677F',
  KC: '#E31837',
  LAC: '#0080C6',
  LAR: '#FFA300',
  LV: '#A5ACAF',
  MIA: '#008E97',
  MIN: '#4F2683',
  NE: '#C60C30',
  NO: '#D3BC8D',
  NYG: '#A71930',
  NYJ: '#18A35B',
  PHI: '#A5ACAF',
  PIT: '#FFB612',
  SF: '#AA0000',
  SEA: '#69BE28',
  TB: '#D50A0A',
  TEN: '#4B92DB',
  WAS: '#FFB612',
}

function ordinal(value: number): string {
  const tens = value % 100
  if (tens >= 11 && tens <= 13) return `${value}th`
  return `${value}${{ 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] ?? 'th'}`
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

function signed(value: number): string {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString()}`
}

function record(wins: number, losses: number): string {
  return `${wins}-${losses}`
}

function percent(hits: number, picks: number): number {
  return picks ? Math.round((100 * hits) / picks) : 0
}

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString(undefined, {
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`
}

// Reads the number at the start of a stat such as "14 weeks" or "+14".
function leadingNumber(text: string): number | null {
  const match = text.replace(/,/g, '').match(/-?\d+(\.\d+)?/)
  return match ? Number(match[0]) : null
}

// The wrapped never spotlights a low final place or money lost; these helpers decide when a
// page or stat would.
function inTopHalf(rank: number | null, field: number): boolean {
  return rank !== null && rank <= Math.ceil(field / 2)
}

function goodStanding(data: Wrapped): boolean {
  return inTopHalf(data.seasonRank, data.memberCount)
}

function finishedWeeks(data: Wrapped): WrappedWeek[] {
  return data.weeks.filter((week) => week.weeklyRank !== null && week.fieldSize > 0)
}

const ORDINAL_WORDS = [
  '',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
]

function ordinalWord(value: number): string {
  return ORDINAL_WORDS[value] ?? ordinal(value)
}

function topPercent(rank: number, field: number): number {
  return Math.max(1, Math.round((rank / Math.max(field, 1)) * 100))
}

// The member's best weekly finish against that week's field, more points breaking a tie.
function bestFinish(data: Wrapped): WrappedWeek | null {
  const finished = finishedWeeks(data)
  if (!finished.length) return null
  return finished.reduce((best, week) => {
    const share = (week.weeklyRank ?? 0) / week.fieldSize
    const bestShare = (best.weeklyRank ?? 0) / best.fieldSize
    return share < bestShare || (share === bestShare && week.points > best.points) ? week : best
  })
}

function runningTotal(values: number[]): number[] {
  let sum = 0
  return values.map((value) => (sum += value))
}

interface Run {
  first: number
  last: number
  total: number
}

// The best stretch of consecutive weeks (by index into weeks), up to the given length.
function bestRun(weeks: WrappedWeek[], value: (week: WrappedWeek) => number, length: number): Run {
  const size = Math.min(length, weeks.length)
  let best: Run = { first: 0, last: Math.max(size - 1, 0), total: -Infinity }
  for (let first = 0; first + size <= weeks.length; first++) {
    const total = weeks.slice(first, first + size).reduce((sum, week) => sum + value(week), 0)
    if (total > best.total) best = { first, last: first + size - 1, total }
  }
  return { ...best, total: Number.isFinite(best.total) ? best.total : 0 }
}

function runWeeks(weeks: WrappedWeek[], run: Run): string {
  const first = weeks[run.first]?.weekNumber ?? 0
  const last = weeks[run.last]?.weekNumber ?? 0
  return first === last ? `Week ${first}` : `Weeks ${first} to ${last}`
}

function runWeeksShort(weeks: WrappedWeek[], run: Run): string {
  const first = weeks[run.first]?.weekNumber ?? 0
  const last = weeks[run.last]?.weekNumber ?? 0
  return first === last ? `Wk ${first}` : `Wk ${first}–${last}`
}

const COUNT_WORDS = ['no', 'one', 'two', 'three', 'four', 'five']

function weeksCount(count: number): string {
  return `${COUNT_WORDS[count] ?? count} ${count === 1 ? 'week' : 'weeks'}`
}

function compactNumber(value: number): string {
  if (Math.abs(value) < 1000) return String(Math.round(value))
  const thousands = value / 1000
  return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(1)}K`
}

// A round step for chart gridlines, about a third of the highest value.
function niceStep(high: number): number {
  const raw = Math.max(high / 3, 1)
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= raw) ?? 10
  return step * magnitude
}

interface TeamLine {
  team: string
  role: string
  stat: string
  accent?: boolean
}

// The teams page panels, in the design's order: ride or die, paid you most, boldest call,
// burned you most and hardest miss.
function teamLines(data: Wrapped): TeamLine[] {
  const lines: TeamLine[] = []
  const favorite = data.mostPickedTeam
  if (favorite) {
    lines.push({
      team: favorite.team,
      role: 'Ride or die',
      stat: `${plural(favorite.pickedFor, 'pick')}, ${record(favorite.winsFor, favorite.lossesFor)}`,
    })
  }
  if (data.bestTeam && data.bestTeam.pointsEarned > 0) {
    lines.push({
      team: data.bestTeam.team,
      role: 'Paid you most',
      stat: `+${data.bestTeam.pointsEarned} points`,
      accent: true,
    })
  }
  const bold = data.lonelyHits[0]
  if (bold) {
    lines.push({
      team: bold.team,
      role: 'Boldest call',
      stat:
        bold.pickers === 1
          ? `Lone pick, Week ${bold.weekNumber}`
          : `${bold.pickers} of ${bold.gamePickers}, Week ${bold.weekNumber}`,
    })
  }
  if (data.worstTeam && data.worstTeam.pointsLost > 0) {
    lines.push({
      team: data.worstTeam.team,
      role: 'Burned you most',
      stat: `−${data.worstTeam.pointsLost} points`,
    })
  }
  const miss = data.biggestMisses[0]
  if (miss) {
    lines.push({
      team: miss.team,
      role: 'Hardest miss',
      stat: `${miss.confidence} points, Week ${miss.weekNumber}`,
    })
  }
  return lines
}

interface SlideProps {
  data: Wrapped
}

function Label({ children, color = LABEL }: { children: React.ReactNode; color?: string }) {
  return (
    <p className="wr-label text-sm" style={{ color }}>
      {children}
    </p>
  )
}

function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`wr-panel ${className}`}>{children}</div>
}

// A small amber badge, such as for playing every week.
function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="wr-label inline-flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-xs"
      style={{ borderColor: AMBER, color: AMBER }}
    >
      <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
        <path
          d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9z"
          fill="currentColor"
        />
      </svg>
      {children}
    </span>
  )
}

function playedEveryWeek(data: Wrapped): boolean {
  return data.lastWeekNumber > 0 && data.weeksPlayed >= data.lastWeekNumber
}

// How the margin score is worked out, shown before the first page that uses it.
function MarginExplainer() {
  return (
    <Panel className="px-3.5 py-3">
      <Label>How margin score works</Label>
      <p className="mt-1 text-sm" style={{ color: BODY }}>
        Every right pick adds the final margin times your confidence, and every miss takes the same
        away. Put 10 points on a team that wins by 7 and you get +70. If they lose by 7, it's −70.
      </p>
    </Panel>
  )
}

// Split-flap letters. Each tile flips in after the one before it; the words are read from
// the label, so the tiles themselves are hidden from screen readers.
function Flaps({
  text,
  start,
  maxTile = 62,
  width = 340,
}: {
  text: string
  start: number
  maxTile?: number
  width?: number
}) {
  const chars = text.toUpperCase().split('')
  const tile = Math.max(
    18,
    Math.min(maxTile, Math.floor((width - 3 * (chars.length - 1)) / chars.length)),
  )
  return (
    <span className="flex gap-[3px]" aria-hidden="true">
      {chars.map((char, index) => (
        <span
          key={index}
          className="wr-tile"
          style={{
            width: tile,
            height: Math.round(tile * 1.38),
            fontSize: Math.round(tile * 0.95),
            animationDelay: `${start + index * 50}ms`,
          }}
        >
          {char === ' ' ? '' : char}
        </span>
      ))}
    </span>
  )
}

// Two bars, the member's in amber and the pool's in muted bronze, scaled to the larger value.
function VersusBars({ you, pool }: { you: number; pool: number }) {
  const top = Math.max(Math.abs(you), Math.abs(pool), 1)
  const width = (value: number) => `${Math.max(4, Math.round((Math.abs(value) / top) * 100))}%`
  return (
    <div
      className="mt-2 grid grid-cols-[40px_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 text-xs"
      style={{ color: LABEL }}
      aria-hidden="true"
    >
      <span>You</span>
      <div className="h-2" style={{ width: width(you), background: AMBER }} />
      <span>Pool</span>
      <div className="h-2" style={{ width: width(pool), background: POOL_BAR }} />
    </div>
  )
}

const CHART_LEFT = 40
const CHART_WIDTH = 284

function chartX(index: number, count: number): number {
  return count > 1 ? CHART_LEFT + (index * CHART_WIDTH) / (count - 1) : CHART_LEFT + CHART_WIDTH / 2
}

function WeekAxis({ weeks, y }: { weeks: WrappedWeek[]; y: number }) {
  if (!weeks.length) return null
  return (
    <>
      <text x={CHART_LEFT - 6} y={y} fontSize="12" fill={LABEL}>
        Wk {weeks[0].weekNumber}
      </text>
      <text x={CHART_LEFT + CHART_WIDTH - 28} y={y} fontSize="12" fill={LABEL}>
        Wk {weeks[weeks.length - 1].weekNumber}
      </text>
    </>
  )
}

// A season total added up week by week, with the best run of weeks banded in amber.
function SeasonLine({
  weeks,
  values,
  run,
  label,
  start,
  compact = false,
}: {
  weeks: WrappedWeek[]
  values: number[]
  run?: Run
  label: string
  start: number
  compact?: boolean
}) {
  if (weeks.length < 2) return null
  const height = compact ? 86 : 170
  const bottom = height - (compact ? 14 : 28)
  const high = Math.max(...values, 1)
  const low = Math.min(0, ...values)
  const step = niceStep(high - low)
  const top = Math.max(step * Math.ceil(high / step), high)
  const y = (value: number) => 14 + ((top - value) / (top - low)) * (bottom - 14)
  const lines = compact
    ? []
    : Array.from({ length: Math.floor(top / step) }, (_, index) => (index + 1) * step)
  const points = values
    .map((value, index) => `${chartX(index, weeks.length).toFixed(1)},${y(value).toFixed(1)}`)
    .join(' ')
  const slot = CHART_WIDTH / Math.max(weeks.length - 1, 1)
  const bandLeft = run ? Math.max(34, chartX(run.first, weeks.length) - slot / 2) : 0
  const bandRight = run ? Math.min(330, chartX(run.last, weeks.length) + slot / 2) : 0
  const endX = chartX(weeks.length - 1, weeks.length)
  return (
    <svg viewBox={`0 0 330 ${height}`} width="100%" height={height} role="img" aria-label={label}>
      {run ? (
        <rect
          x={bandLeft}
          y="8"
          width={bandRight - bandLeft}
          height={bottom - 8}
          fill={AMBER}
          opacity=".1"
        />
      ) : null}
      {lines.map((value) => (
        <g key={value}>
          <text x="0" y={y(value) + 4} fontSize="13" fill={LABEL}>
            {compactNumber(value)}
          </text>
          <line x1="34" x2="330" y1={y(value)} y2={y(value)} stroke={RULE} />
        </g>
      ))}
      <polyline
        className="wr-draw"
        pathLength={100}
        strokeDasharray="100"
        points={points}
        fill="none"
        stroke={TEXT}
        strokeWidth="3"
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{ animationDelay: `${start}ms` }}
      />
      <circle
        className="wr-cuton"
        cx={endX}
        cy={y(values[values.length - 1])}
        r="6"
        fill={AMBER}
        style={{ animationDelay: `${start + 600}ms` }}
      />
      {compact ? null : (
        <>
          <WeekAxis weeks={weeks} y={height - 6} />
          {run && run.last > run.first ? (
            <text
              x={(bandLeft + bandRight) / 2}
              y={height - 6}
              fontSize="12"
              fontWeight="600"
              fill={AMBER}
              textAnchor="middle"
            >
              {runWeeksShort(weeks, run)}
            </text>
          ) : null}
        </>
      )}
    </svg>
  )
}

// Place in the standings by week, 1st at the top, with the final place marked in amber.
function RankChart({ weeks, compact = false }: { weeks: WrappedWeek[]; compact?: boolean }) {
  const ranked = weeks.filter((week) => week.seasonRank !== null)
  if (ranked.length < 2) return null
  const ranks = ranked.map((week) => week.seasonRank ?? 0)
  const best = Math.min(...ranks)
  const worst = Math.max(...ranks)
  const final = ranks[ranks.length - 1]
  const height = compact ? 86 : 180
  const bottom = compact ? 52 : 146
  const span = Math.max(worst - best, 1)
  const y = (rank: number) => 14 + ((rank - best) / span) * (bottom - 14)
  const middle = Math.round((best + worst) / 2)
  const labels = compact
    ? [...new Set([best, worst])]
    : [...new Set([best, middle, worst])].filter((rank, index, all) => {
        // Drop the middle label when it would crowd one of the others.
        return index === 0 || index === all.length - 1 || Math.abs(y(rank) - y(all[0])) > 24
      })
  const lowIndex = ranks.lastIndexOf(worst)
  let held = 0
  for (let index = ranks.length - 1; index >= 0 && ranks[index] === final; index--) held++
  const slot = CHART_WIDTH / Math.max(ranked.length - 1, 1)
  const heldLeft = chartX(ranked.length - held, ranked.length) - slot / 2
  const points = ranked
    .map(
      (week, index) =>
        `${chartX(index, ranked.length).toFixed(1)},${y(week.seasonRank ?? 0).toFixed(1)}`,
    )
    .join(' ')
  const lowX = chartX(lowIndex, ranked.length)
  const start = compact ? 400 : 500
  return (
    <svg
      viewBox={`0 0 330 ${height}`}
      width="100%"
      height={height}
      role="img"
      aria-label={`Place in the standings by week: ${ranked
        .map((week, index) => `Week ${week.weekNumber} ${ordinal(ranks[index])}`)
        .join(', ')}`}
    >
      {!compact && held >= 2 ? (
        <rect
          x={heldLeft}
          y="8"
          width={330 - heldLeft}
          height={bottom - 2}
          fill={AMBER}
          opacity=".1"
        />
      ) : null}
      {labels.map((rank) => (
        <g key={rank}>
          <text
            x="0"
            y={y(rank) + 4}
            fontSize="13"
            fontWeight={rank === final ? 600 : 400}
            fill={rank === final ? BODY : LABEL}
          >
            {ordinal(rank)}
          </text>
          {rank === final ? null : (
            <line x1="34" x2="330" y1={y(rank)} y2={y(rank)} stroke={RULE} />
          )}
        </g>
      ))}
      <line x1="34" x2="330" y1={y(final)} y2={y(final)} stroke={AMBER} strokeDasharray="3 4" />
      <polyline
        className="wr-draw"
        pathLength={100}
        strokeDasharray="100"
        points={points}
        fill="none"
        stroke={TEXT}
        strokeWidth="3"
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{ animationDelay: `${start}ms` }}
      />
      {!compact && worst > final ? (
        <>
          <circle cx={lowX} cy={y(worst)} r="5" fill="#121514" stroke={TEXT} strokeWidth="2.5" />
          <text
            x={Math.min(lowX + 10, 230)}
            y={y(worst) + (y(worst) > bottom - 10 ? -10 : 4)}
            fontSize="12"
            fill={BODY}
          >
            Started the climb
          </text>
        </>
      ) : null}
      <circle
        className="wr-cuton"
        cx={chartX(ranked.length - 1, ranked.length)}
        cy={y(final)}
        r="6"
        fill={AMBER}
        style={{ animationDelay: `${start + 600}ms` }}
      />
      {compact ? null : (
        <>
          <WeekAxis weeks={ranked} y={174} />
          {held >= 2 ? (
            <text
              x={(heldLeft + 330) / 2}
              y={174}
              fontSize="12"
              fontWeight="600"
              fill={AMBER}
              textAnchor="middle"
            >
              Held {ordinal(final)}
            </text>
          ) : null}
        </>
      )}
    </svg>
  )
}

// One column per week for the weekly margin, the best run in amber; they grow in turn.
function MarginColumns({ weeks, run }: { weeks: WrappedWeek[]; run: Run }) {
  const values = weeks.map((week) => week.marginScore)
  const high = Math.max(...values, 1)
  const low = Math.min(0, ...values)
  const y = (value: number) => 14 + ((high - value) / (high - low)) * 84
  const slot = CHART_WIDTH / Math.max(weeks.length, 1)
  const width = Math.min(slot * 0.75, 24)
  const labelled = new Set([0, weeks.length - 1])
  for (let index = run.first; index <= run.last; index++) labelled.add(index)
  return (
    <svg
      viewBox="0 0 330 120"
      width="100%"
      height="120"
      role="img"
      aria-label={`Margin each week: ${weeks
        .map((week) => `Week ${week.weekNumber} ${signed(week.marginScore)}`)
        .join(', ')}`}
    >
      <line x1={CHART_LEFT - 6} x2="330" y1={y(0)} y2={y(0)} stroke={RULE} />
      {weeks.map((week, index) => {
        const inRun = index >= run.first && index <= run.last
        const x = CHART_LEFT + index * slot + (slot - width) / 2
        const value = values[index]
        return (
          <g key={week.weekNumber}>
            <rect
              className={value < 0 ? 'wr-grow wr-grow-down' : 'wr-grow'}
              x={x}
              y={y(Math.max(value, 0))}
              width={width}
              height={Math.max(2, Math.abs(y(value) - y(0)))}
              rx="1"
              fill={inRun && value > 0 ? AMBER : '#8E948F'}
              style={{ animationDelay: `${900 + index * 33}ms` }}
            />
            {labelled.has(index) ? (
              <text
                x={x + width / 2}
                y="116"
                fontSize="11"
                fontWeight={inRun ? 600 : 400}
                fill={inRun ? AMBER : LABEL}
                textAnchor="middle"
              >
                {week.weekNumber}
              </text>
            ) : null}
          </g>
        )
      })}
      <text x="0" y={y(0) + 4} fontSize="11" fill={LABEL}>
        Wk
      </text>
    </svg>
  )
}

// Weekly bars for the member with a bronze tick for the pool's average that week.
function WeekBars({
  weeks,
  value,
  pool,
  label,
}: {
  weeks: WrappedWeek[]
  value: (week: WrappedWeek) => number
  pool: (week: WrappedWeek) => number
  label: string
}) {
  const values = weeks.map(value)
  const pools = weeks.map(pool)
  const high = Math.max(1, ...values, ...pools)
  const low = Math.min(0, ...values, ...pools)
  const y = (amount: number) => 14 + ((high - amount) / (high - low)) * 140
  const slot = CHART_WIDTH / Math.max(weeks.length, 1)
  return (
    <svg viewBox="0 0 330 180" width="100%" height="180" role="img" aria-label={label}>
      <text x="0" y="20" fontSize="12" fill={LABEL}>
        {Math.round(high).toLocaleString()}
      </text>
      <text x="0" y={y(0) + 4} fontSize="12" fill={LABEL}>
        0
      </text>
      <line x1={CHART_LEFT - 4} x2="330" y1={y(0)} y2={y(0)} stroke={RULE} />
      {weeks.map((week, index) => {
        const amount = values[index]
        const left = CHART_LEFT + index * slot
        return (
          <g key={week.weekNumber}>
            <rect
              x={left + slot * 0.18}
              width={slot * 0.64}
              y={y(Math.max(amount, 0))}
              height={Math.max(2, Math.abs(y(amount) - y(0)))}
              fill={amount < 0 ? LABEL : AMBER}
            />
            <line
              x1={left + slot * 0.05}
              x2={left + slot * 0.95}
              y1={y(pools[index])}
              y2={y(pools[index])}
              stroke={POOL_NUMBER}
              strokeWidth="2.5"
            />
          </g>
        )
      })}
      <WeekAxis weeks={weeks} y={176} />
    </svg>
  )
}

function KickoffSlide({ data }: SlideProps) {
  const firstName = data.memberName.split(' ')[0]
  return (
    <div className="flex flex-1 flex-col gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)_104px_minmax(0,1fr)] gap-1.5">
        <Panel className="p-2">
          <Label>Home</Label>
          <p className="truncate text-lg font-extrabold">{firstName.toUpperCase()}</p>
        </Panel>
        <Panel className="p-2 text-center">
          <Label>Week {data.lastWeekNumber}</Label>
          <p className="wr-led text-lg">FINAL</p>
        </Panel>
        <Panel className="p-2 text-right">
          <Label>Guest</Label>
          <p className="text-lg font-extrabold">POOL</p>
        </Panel>
      </div>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <Label>Stadium night · {data.season} season recap</Label>
        <h2 className="sr-only">{firstName}, your season, wrapped.</h2>
        <Flaps text={firstName} start={300} />
        <Flaps text="Wrapped" start={600} maxTile={44} />
        <p className="wr-label mt-2 text-sm">
          NFL Confidence Pool · Weeks 1–{data.lastWeekNumber} · {data.memberCount} players
        </p>
      </div>
    </div>
  )
}

function StandingSlide({ data }: SlideProps) {
  const played = new Set(data.weeks.map((week) => week.weekNumber))
  const allWeeks = Array.from({ length: data.lastWeekNumber }, (_, index) => index + 1)
  const showRank = goodStanding(data) && data.seasonRank !== null
  // A member outside the top half sees their best single-week finish here instead of their
  // final place, or their best week's points when no weekly finish was in the top half.
  const finish = bestFinish(data)
  const finishShows = finish !== null && inTopHalf(finish.weeklyRank, finish.fieldSize)
  const best = data.bestWeek
  let hero = data.totalPoints.toLocaleString()
  let caption = 'points this season'
  if (showRank) {
    hero = ordinal(data.seasonRank ?? 0).toUpperCase()
    caption = `of ${data.memberCount} players · top ${topPercent(data.seasonRank ?? 0, data.memberCount)}%`
  } else if (finish && finishShows) {
    hero = ordinal(finish.weeklyRank ?? 0).toUpperCase()
    caption = `of ${finish.fieldSize} in Week ${finish.weekNumber}`
  } else if (best) {
    hero = String(best.points)
    caption = `points in Week ${best.weekNumber}`
  }
  const decided = data.correctPicks + data.incorrectPicks
  const showedUp = data.highlights.find((highlight) => highlight.key === 'weeks_played')
  const showBulbs = data.lastWeekNumber > 0 && data.weeksPlayed * 4 >= data.lastWeekNumber * 3
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>
        {showRank ? 'Final standing' : best || finish ? 'Your best week' : 'Your season'}
      </Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <Panel className="relative overflow-hidden px-4 pt-4 pb-3">
          <p
            className={`wr-led leading-[0.9] ${hero.length > 4 ? 'text-[5.5rem]' : hero.length > 3 ? 'text-[6.5rem]' : 'text-[9rem]'}`}
          >
            {hero}
          </p>
          <p className="wr-label mt-1.5 text-xl">{caption}</p>
          <div className="wr-dots" aria-hidden="true" />
        </Panel>
        <div className="grid grid-cols-2 gap-1.5">
          <Panel className="p-2.5">
            <Label>Points</Label>
            <p className="text-3xl font-extrabold">{data.totalPoints.toLocaleString()}</p>
          </Panel>
          <Panel className="p-2.5">
            <Label>Record</Label>
            <p className="text-3xl font-extrabold">
              {record(data.correctPicks, data.incorrectPicks)}
            </p>
            {decided ? (
              <p className="text-xs" style={{ color: LABEL }}>
                {percent(data.correctPicks, decided)}% of picks right
              </p>
            ) : null}
          </Panel>
        </div>
        {showBulbs ? (
          <Panel className="p-2.5">
            <div className="flex justify-between gap-2">
              <Label>Weeks played</Label>
              <Label color={AMBER}>
                {data.weeksPlayed} of {data.lastWeekNumber}
                {showedUp ? ` · ${showedUp.tied ? 'tied ' : ''}${ordinal(showedUp.rank)}` : ''}
              </Label>
            </div>
            <div
              className="mt-2 grid gap-1"
              style={{ gridTemplateColumns: `repeat(${allWeeks.length}, minmax(0, 1fr))` }}
              role="img"
              aria-label={`${plural(data.weeksPlayed, 'week')} played of ${data.lastWeekNumber}`}
            >
              {allWeeks.map((week, index) => (
                <div
                  key={week}
                  className={`aspect-square rounded-full ${played.has(week) ? 'wr-bulb wr-bulb-on' : 'wr-bulb'}`}
                  style={{ animationDelay: `${333 + index * 33}ms` }}
                />
              ))}
            </div>
            {playedEveryWeek(data) ? (
              <div className="mt-2.5">
                <Badge>Played every week</Badge>
              </div>
            ) : null}
          </Panel>
        ) : null}
      </div>
    </div>
  )
}

function Tile({
  label,
  value,
  note,
  accent,
  size = 'text-2xl',
}: {
  label: string
  value: string
  note?: string
  accent?: boolean
  size?: string
}) {
  return (
    <Panel className="p-2.5">
      <Label>{label}</Label>
      <p
        className={`${size} leading-tight font-extrabold`}
        style={{ color: accent ? AMBER : TEXT }}
      >
        {value}
      </p>
      {note ? (
        <p className="mt-0.5 text-xs" style={{ color: LABEL }}>
          {note}
        </p>
      ) : null}
    </Panel>
  )
}

// Top half: the climb in the standings. Anyone else: points added up week by week, which only
// goes up, with the best 5-week run marked; their final place never shows.
function ClimbSlide({ data }: SlideProps) {
  const firstName = data.memberName.split(' ')[0]
  const ranked = data.weeks.filter((week) => week.seasonRank !== null)
  if (goodStanding(data) && ranked.length >= 2) {
    const ranks = ranked.map((week) => week.seasonRank ?? 0)
    const final = ranks[ranks.length - 1]
    const worst = Math.max(...ranks)
    const lowWeek = ranked[ranks.lastIndexOf(worst)].weekNumber
    const climbed = worst > final
    let held = 0
    for (let index = ranks.length - 1; index >= 0 && ranks[index] === final; index--) held++
    const topFive = ranks.filter((rank) => rank <= 5).length
    const holdText = held >= 2 ? `held ${ordinal(final)} for the last ${held} weeks` : ''
    return (
      <div className="flex flex-1 flex-col gap-3">
        <Label>Message board · the climb</Label>
        <div className="flex flex-1 flex-col justify-center gap-3">
          <h2 className="wr-headline text-[2.875rem] leading-[0.95]">
            {climbed
              ? `${firstName} climbs to ${ordinalWord(final)}`
              : `${firstName} finishes ${ordinalWord(final)}`}
          </h2>
          <p style={{ color: BODY }}>
            {climbed
              ? `You moved up ${plural(worst - final, 'spot')} from Week ${lowWeek}${holdText ? ` and ${holdText}` : ''}.`
              : holdText
                ? `You ${holdText}.`
                : `${ordinal(final)} of ${data.memberCount} after Week ${data.lastWeekNumber}.`}
          </p>
          <Panel className="px-2.5 pt-3 pb-2">
            <Label>Your rank in the pool, week by week</Label>
            <RankChart weeks={data.weeks} />
          </Panel>
          <div className="grid grid-cols-2 gap-1.5">
            {climbed ? (
              <Tile
                label="Spots gained"
                value={`+${worst - final}`}
                note={`from Week ${lowWeek}`}
                accent
              />
            ) : (
              <Tile label="Best place" value={ordinal(Math.min(...ranks))} accent />
            )}
            {topFive ? (
              <Tile label="Weeks in the top 5" value={`${topFive} of ${ranked.length}`} />
            ) : (
              <Tile label="Weeks played" value={`${data.weeksPlayed}`} />
            )}
          </div>
        </div>
      </div>
    )
  }
  const weeks = data.weeks
  const run = bestRun(weeks, (week) => week.points, 5)
  const best = data.bestWeek
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Message board · your season</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.875rem] leading-[0.95]">
          {runWeeks(weeks, run)} {run.last > run.first ? 'were' : 'was'} your best run
        </h2>
        <Panel className="px-2.5 pt-3 pb-2">
          <Label>
            Your points, added up week by week ·{' '}
            <span style={{ color: AMBER }}>{data.totalPoints.toLocaleString()}</span>
          </Label>
          <SeasonLine
            weeks={weeks}
            values={runningTotal(weeks.map((week) => week.points))}
            run={run}
            label={`Points added up by week, reaching ${data.totalPoints.toLocaleString()}`}
            start={500}
          />
        </Panel>
        <div className="grid grid-cols-2 gap-1.5">
          <Tile
            label={`Best ${run.last - run.first + 1}-week run`}
            value={`${run.total} pts`}
            note={runWeeks(weeks, run)}
            accent
          />
          {best ? (
            <Tile label="Best week" value={`${best.points} pts`} note={`Week ${best.weekNumber}`} />
          ) : null}
        </div>
      </div>
    </div>
  )
}

// The weeks the member outscored the pool's average, week by week.
function AboveAverageSlide({ data }: SlideProps) {
  const weeks = data.weeks
  const gaps = weeks.map((week) => week.points - week.poolAveragePoints)
  const best = weeks[gaps.indexOf(Math.max(...gaps))]
  const ahead = data.averagePoints > data.poolAveragePoints
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Scoreboard · you vs the pool average</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.75rem] leading-[0.95]">
          Above the pool average in {data.weeksAbovePoolAverage} of{' '}
          {plural(data.weeksPlayed, 'week')}
        </h2>
        <p style={{ color: BODY }}>Your points each week, against the pool's average that week.</p>
        <Panel className="px-2.5 pt-3 pb-2">
          <WeekBars
            weeks={weeks}
            value={(week) => week.points}
            pool={(week) => week.poolAveragePoints}
            label={weeks
              .map(
                (week) =>
                  `Week ${week.weekNumber}: you ${week.points}, pool ${Math.round(week.poolAveragePoints)}`,
              )
              .join('. ')}
          />
          <div className="flex gap-4 px-1 text-xs" style={{ color: LABEL }} aria-hidden="true">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5" style={{ background: AMBER }} />
              You
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3" style={{ background: POOL_NUMBER }} />
              Pool average
            </span>
          </div>
        </Panel>
        <div className="grid grid-cols-2 gap-1.5">
          <Tile
            label="Your average"
            value={`${Math.round(data.averagePoints)} pts`}
            note={`pool averaged ${Math.round(data.poolAveragePoints)}`}
            accent={ahead}
          />
          {best && best.points > best.poolAveragePoints ? (
            <Tile
              label="Best week over the pool"
              value={`+${Math.round(best.points - best.poolAveragePoints)}`}
              note={`Week ${best.weekNumber}`}
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

// The season margin added up week by week and each week's margin, with the best 3-week run in
// amber. A member whose season margin ended below zero sees points added up instead.
function SeasonInMotionSlide({ data }: SlideProps) {
  const weeks = data.weeks
  const byMargin = data.marginScoreTotal >= 0
  const value = byMargin
    ? (week: WrappedWeek) => week.marginScore
    : (week: WrappedWeek) => week.points
  const run = bestRun(weeks, value, 3)
  const best = weeks.reduce((top, week) => (value(week) > value(top) ? week : top), weeks[0])
  const total = byMargin ? data.marginScoreTotal : data.totalPoints
  const share = total > 0 && run.total > 0 ? Math.round((run.total / total) * 100) : null
  const span = weeksCount(run.last - run.first + 1)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Season in motion</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.875rem] leading-[0.95]">
          {runWeeks(weeks, run)} lit it up
        </h2>
        {byMargin ? <MarginExplainer /> : null}
        <Panel className="px-2.5 pt-3 pb-2">
          <Label>
            {byMargin ? 'Season margin' : 'Your points'}, added up week by week ·{' '}
            <span style={{ color: AMBER }}>
              {byMargin ? signed(total) : total.toLocaleString()}
            </span>
          </Label>
          <SeasonLine
            weeks={weeks}
            values={
              byMargin
                ? weeks.map((week) => week.cumulativeMarginScore)
                : runningTotal(weeks.map((week) => week.points))
            }
            run={run}
            label={`${byMargin ? 'Season margin' : 'Points'} added up by week, ending at ${
              byMargin ? signed(total) : total.toLocaleString()
            }`}
            start={300}
          />
        </Panel>
        {byMargin ? (
          <Panel className="px-2.5 pt-3 pb-1">
            <Label>Margin each week</Label>
            <MarginColumns weeks={weeks} run={run} />
          </Panel>
        ) : null}
        <p style={{ color: BODY }}>
          <b className="wr-led">{byMargin ? signed(run.total) : `${run.total} points`}</b> in {span}
          {share !== null && run.last > run.first ? `, ${share}% of your season` : ''}
          {best && run.last > run.first
            ? `, with Week ${best.weekNumber} the best of all at ${
                byMargin ? signed(best.marginScore) : `${best.points} points`
              }.`
            : '.'}
        </p>
      </div>
    </div>
  )
}

interface Quarter {
  name: string
  weeks: string
  you: number
  pool: number
}

function quarters(data: Wrapped): Quarter[] {
  const spans: [string, number, number][] = [
    ['Q1', 1, 4],
    ['Q2', 5, 8],
    ['Q3', 9, 12],
    ['Q4', 13, 18],
  ]
  return spans
    .filter(([, first]) => first <= data.lastWeekNumber)
    .map(([name, first, last]) => {
      const inside = data.weeks.filter((w) => w.weekNumber >= first && w.weekNumber <= last)
      const end = Math.min(last, data.lastWeekNumber)
      return {
        name,
        weeks: first === end ? `Wk ${first}` : `Wk ${first}–${end}`,
        you: inside.reduce((sum, week) => sum + week.marginScore, 0),
        pool: inside.reduce((sum, week) => sum + week.poolAverageMarginScore, 0),
      }
    })
}

function LineScoreSlide({ data }: SlideProps) {
  const rows = quarters(data)
  const bestGap = Math.max(...rows.map((row) => row.you - row.pool))
  const poolTotal = rows.reduce((sum, row) => sum + row.pool, 0)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Line score · margin by quarter of the season</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        {data.marginScoreTotal < 0 ? <MarginExplainer /> : null}
        <h2 className="sr-only">{signed(data.marginScoreTotal)}</h2>
        <Flaps text={signed(data.marginScoreTotal)} start={300} maxTile={52} />
        <Label color={AMBER}>
          {data.marginScoreRank && inTopHalf(data.marginScoreRank, data.memberCount)
            ? `${ordinal(data.marginScoreRank)} in the pool`
            : 'Margin score'}
        </Label>
        <p className="text-sm" style={{ color: BODY }}>
          Your margin score each quarter of the season, against the pool's average member.
        </p>
        <Panel className="overflow-x-auto p-2">
          <table className="w-full text-center text-sm">
            <caption className="sr-only">
              Margin score by quarter, you and the pool's average
            </caption>
            <thead>
              <tr>
                <td />
                {rows.map((row) => (
                  <th key={row.name} scope="col" className="px-1 pb-1">
                    <span
                      className="wr-label block text-sm"
                      style={{ color: row.you - row.pool === bestGap ? AMBER : TEXT }}
                    >
                      {row.name}
                    </span>
                    <span className="block text-xs font-normal" style={{ color: LABEL }}>
                      {row.weeks}
                    </span>
                  </th>
                ))}
                <th scope="col" className="wr-label px-1 pb-1 text-sm">
                  T
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th
                  scope="row"
                  className="wr-label pr-1 text-left text-xs"
                  style={{ color: LABEL }}
                >
                  You
                </th>
                {rows.map((row, index) => (
                  <td key={row.name} className="px-0.5 py-0.5">
                    <span
                      className="wr-tile h-9 w-full text-xs"
                      style={{
                        color: row.you - row.pool === bestGap ? AMBER : '#FFFFFF',
                        animationDelay: `${800 + index * 67}ms`,
                      }}
                    >
                      {signed(row.you)}
                    </span>
                  </td>
                ))}
                <td className="px-0.5 py-0.5">
                  <span
                    className="wr-tile h-9 w-full text-xs"
                    style={{ animationDelay: `${800 + rows.length * 67}ms` }}
                  >
                    {signed(data.marginScoreTotal)}
                  </span>
                </td>
              </tr>
              <tr>
                <th
                  scope="row"
                  className="wr-label pr-1 text-left text-xs"
                  style={{ color: LABEL }}
                >
                  Pool
                </th>
                {rows.map((row) => (
                  <td
                    key={row.name}
                    className="py-1 text-xs font-semibold"
                    style={{ color: POOL_NUMBER }}
                  >
                    {signed(row.pool)}
                  </td>
                ))}
                <td className="py-1 text-xs font-semibold" style={{ color: POOL_NUMBER }}>
                  {signed(poolTotal)}
                </td>
              </tr>
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  )
}

// Up to three stats where the member beat the pool's average member, strongest first.
function BeatThePoolSlide({ data }: SlideProps) {
  const stats = data.highlights.slice(0, 3)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Where you beat the pool</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <h2 className="sr-only">Where you beat the pool</h2>
        {stats.map((highlight, index) => (
          <div
            key={highlight.key}
            className="wr-panel wr-cuton px-3.5 py-3"
            style={{ animationDelay: `${333 + index * 100}ms` }}
          >
            <div className="flex items-end justify-between gap-3">
              <div>
                <Label>You</Label>
                <span className="wr-led text-4xl leading-none">{highlight.value}</span>
              </div>
              <div className="text-right">
                <Label>Pool avg</Label>
                <span className="text-xl font-semibold" style={{ color: POOL_NUMBER }}>
                  {highlight.poolValue}
                </span>
              </div>
            </div>
            <p className="mt-1 font-semibold">
              {`${highlight.title} · ${highlight.tied ? 'tied ' : ''}${ordinal(highlight.rank)} of ${highlight.fieldSize}`}
            </p>
            <VersusBars
              you={leadingNumber(highlight.value) ?? 0}
              pool={leadingNumber(highlight.poolValue) ?? 0}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

function ReplaySlide({ data }: SlideProps) {
  const top = data.lonelyHits[0]
  if (!top) return null
  const tiles = Math.min(top.gamePickers, 30)
  const sameSide = Math.min(top.pickers, tiles)
  // The member's own tile sits partway along the rows, where the circle finds it.
  const mine = Math.min(11, Math.max(tiles - 1, 0))
  const others = Array.from({ length: tiles }, (_, index) => index).filter((i) => i !== mine)
  const teammates = new Set(others.slice(0, Math.max(sameSide - 1, 0)))
  // The telestrator arrow runs from "That's you" up to the circled tile. Across is in
  // percent of the width, down is in pixels: rows are 34 px tall with 4 px gaps.
  const rows = Math.ceil(tiles / 6)
  const gridHeight = rows * 34 + (rows - 1) * 4
  const tileX = ((mine % 6) + 0.5) * (100 / 6)
  const tileBottom = Math.floor(mine / 6) * 38 + 34
  const labelY = gridHeight + 40
  const height = labelY + 12
  const takers = top.gamePickers - top.pickers
  const solo = data.soloHits ?? []
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Replay · Week {top.weekNumber} · picks in the pool</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <div className="relative" style={{ height }}>
          <div className="grid grid-cols-6 gap-1" aria-hidden="true">
            {Array.from({ length: tiles }, (_, index) => {
              const onTeam = index === mine || teammates.has(index)
              return (
                <span
                  key={index}
                  className="wr-tile wr-still relative h-[34px] text-xs"
                  style={{ color: onTeam ? AMBER : '#BFC3BF' }}
                >
                  {onTeam ? top.team : top.opponent}
                  {index === mine ? (
                    <svg
                      className="pointer-events-none absolute -inset-2 overflow-visible"
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                    >
                      <path
                        className="wr-draw"
                        pathLength={100}
                        strokeDasharray="100"
                        d="M50 2 A48 48 0 1 1 49.9 2"
                        fill="none"
                        stroke={AMBER}
                        strokeWidth="4"
                        vectorEffect="non-scaling-stroke"
                        style={{ animationDelay: '200ms' }}
                      />
                    </svg>
                  ) : null}
                </span>
              )
            })}
          </div>
          <svg
            className="pointer-events-none absolute inset-0 overflow-visible"
            width="100%"
            height={height}
            viewBox={`0 0 100 ${height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              className="wr-draw"
              pathLength={100}
              strokeDasharray="100"
              d={`M30 ${labelY} C${(30 + tileX) / 2} ${labelY} ${tileX} ${labelY - 10} ${tileX} ${tileBottom + 10}`}
              fill="none"
              stroke={AMBER}
              strokeWidth="4"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              style={{ animationDelay: '800ms', animationDuration: '300ms' }}
            />
            <path
              className="wr-draw"
              pathLength={100}
              strokeDasharray="100"
              d={`M${tileX - 2.5} ${tileBottom + 18} L${tileX} ${tileBottom + 9} L${tileX + 2.5} ${tileBottom + 18}`}
              fill="none"
              stroke={AMBER}
              strokeWidth="4"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              style={{ animationDelay: '1000ms', animationDuration: '150ms' }}
            />
          </svg>
          <p
            className="wr-label wr-cuton absolute left-0 text-sm"
            style={{ color: AMBER, top: labelY - 10, animationDelay: '1100ms' }}
          >
            That's you
          </p>
        </div>
        <h2 className="wr-headline text-[3.4rem] leading-[0.92]">
          {top.pickers === 1
            ? `Only you took ${top.team}`
            : `${top.pickers} of ${top.gamePickers} took ${top.team}`}
        </h2>
        <p style={{ color: BODY }}>
          {takers} {takers === 1 ? 'member' : 'members'} took {top.opponent}. You put{' '}
          {plural(top.confidence, 'point')} on {top.team}, and they won.
        </p>
        {solo.length ? (
          <Panel className="flex flex-col gap-1.5 p-3">
            <Label color={AMBER}>
              {solo.length === 1
                ? 'The only one in the pool who got it right'
                : `${solo.length} games only you got right`}
            </Label>
            {solo.map((hit) => (
              <p
                key={`${hit.weekNumber}-${hit.team}`}
                className="flex items-baseline justify-between gap-3 border-t pt-1.5"
                style={{ borderColor: RULE }}
              >
                <span className="font-semibold">
                  {hit.team} over {hit.opponent} · Week {hit.weekNumber}
                </span>
                <span className="wr-led shrink-0">+{hit.confidence}</span>
              </p>
            ))}
          </Panel>
        ) : null}
      </div>
    </div>
  )
}

function TeamPanel({
  team,
  role,
  stat,
  start,
  accent,
}: {
  team: string
  role: string
  stat: string
  start: number
  accent?: boolean
}) {
  return (
    <div className="wr-panel flex items-stretch overflow-hidden">
      <div className="w-2 shrink-0" style={{ background: TEAM_COLORS[team] ?? LABEL }} />
      <div className="flex items-center px-2.5 py-3">
        <Flaps text={team} start={start} maxTile={30} width={100} />
      </div>
      <div
        className="flex flex-1 flex-col justify-center border-l px-3 py-2.5"
        style={{ borderColor: RULE }}
      >
        <Label>{role}</Label>
        <p className="text-lg font-extrabold" style={{ color: accent ? AMBER : TEXT }}>
          <span className="sr-only">{team} </span>
          {stat}
        </p>
      </div>
    </div>
  )
}

function TeamsSlide({ data }: SlideProps) {
  const lines = teamLines(data)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Your teams</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <h2 className="sr-only">Your teams</h2>
        {lines.map((line, index) => (
          <TeamPanel
            key={line.role}
            team={line.team}
            role={line.role}
            stat={line.stat}
            start={200 + index * 150}
            accent={line.accent}
          />
        ))}
      </div>
    </div>
  )
}

type TeamSort = 'team' | 'picks' | 'for' | 'against' | 'overall' | 'pool' | 'points'

function hitRate(wins: number, losses: number): number | null {
  return wins + losses ? wins / (wins + losses) : null
}

const TEAM_COLUMNS: { key: TeamSort; label: string }[] = [
  { key: 'team', label: 'Team' },
  { key: 'for', label: 'For' },
  { key: 'against', label: 'Against' },
  { key: 'overall', label: 'Overall' },
  { key: 'pool', label: 'Pool' },
  { key: 'points', label: 'Pts' },
]

function teamSortValue(team: WrappedTeam, key: TeamSort): number | string {
  switch (key) {
    case 'team':
      return team.team
    case 'for':
      return hitRate(team.winsFor, team.lossesFor) ?? -1
    case 'against':
      return hitRate(team.winsAgainst, team.lossesAgainst) ?? -1
    case 'overall':
      return hitRate(team.winsFor + team.winsAgainst, team.lossesFor + team.lossesAgainst) ?? -1
    case 'pool':
      return team.poolHitRate ?? -1
    case 'points':
      return team.pickedFor ? team.pointsEarned - team.pointsLost : -Infinity
    default:
      return team.pickedFor + team.pickedAgainst
  }
}

// Every team the member picked for or against, with their overall record and the pool's
// average beside it. A tap on a column heading sorts by it; a second tap flips the order.
function TeamTableSlide({ data }: SlideProps) {
  const [sort, setSort] = useState<{ key: TeamSort; descending: boolean }>({
    key: 'picks',
    descending: true,
  })
  const teams = useMemo(
    () =>
      [...data.teams].sort((a: WrappedTeam, b: WrappedTeam) => {
        const x = teamSortValue(a, sort.key)
        const y = teamSortValue(b, sort.key)
        const order =
          typeof x === 'string' ? x.localeCompare(String(y)) : x === y ? 0 : x < Number(y) ? -1 : 1
        return (sort.descending ? -order : order) || a.team.localeCompare(b.team)
      }),
    [data.teams, sort],
  )
  const choose = (key: TeamSort) =>
    setSort((current) =>
      current.key === key
        ? { key, descending: !current.descending }
        : { key, descending: key !== 'team' },
    )
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Team by team</Label>
      <p style={{ color: BODY }}>
        How your picks went when you took each team, and when you picked against them. Tap a column
        to sort.
      </p>
      <div className="wr-panel max-h-[28rem] overflow-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            Your record picking for and against each team, with the pool's average
          </caption>
          <thead className="sticky top-0 bg-[#121514]" style={{ color: LABEL }}>
            <tr>
              {TEAM_COLUMNS.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  className={`px-1 py-1 ${column.key === 'team' ? '' : 'text-right'}`}
                  aria-sort={
                    sort.key === column.key
                      ? sort.descending
                        ? 'descending'
                        : 'ascending'
                      : undefined
                  }
                >
                  <button
                    type="button"
                    onClick={() => choose(column.key)}
                    className="wr-label min-h-11 px-1 text-xs"
                    style={{ color: sort.key === column.key ? AMBER : LABEL }}
                  >
                    {column.label}
                    {sort.key === column.key ? (sort.descending ? ' ↓' : ' ↑') : ''}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {teams.map((team) => {
              const wins = team.winsFor + team.winsAgainst
              const losses = team.lossesFor + team.lossesAgainst
              const mine = hitRate(wins, losses)
              const pool = team.poolHitRate ?? null
              return (
                <tr key={team.team} className="border-t" style={{ borderColor: RULE }}>
                  <th scope="row" className="px-2 py-2 font-semibold whitespace-nowrap">
                    <span
                      className="mr-1.5 inline-block h-3 w-1.5 align-middle"
                      style={{ background: TEAM_COLORS[team.team] ?? LABEL }}
                      aria-hidden="true"
                    />
                    {team.team}
                  </th>
                  <td className="px-2 py-2 text-right">
                    {team.pickedFor ? record(team.winsFor, team.lossesFor) : '–'}
                  </td>
                  <td className="px-2 py-2 text-right">
                    {team.pickedAgainst ? record(team.winsAgainst, team.lossesAgainst) : '–'}
                  </td>
                  <td className="px-2 py-2 text-right">
                    <span className="block font-semibold">{record(wins, losses)}</span>
                    {mine !== null ? (
                      <span
                        className="block text-xs"
                        style={{ color: pool !== null && mine > pool ? AMBER : LABEL }}
                      >
                        {Math.round(mine * 100)}%
                      </span>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-right" style={{ color: POOL_NUMBER }}>
                    {pool !== null ? `${Math.round(pool * 100)}%` : '–'}
                  </td>
                  <td className="px-2 py-2 text-right">
                    {team.pickedFor ? signed(team.pointsEarned - team.pointsLost) : '–'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs" style={{ color: LABEL }}>
        For and Against are your picks' wins and losses; Overall adds them up, with your hit rate in
        amber when it beat the pool's. Pool is how often everyone's picks in that team's games hit.
        Ties count as neither. Points are points earned minus points lost on picks of that team.
      </p>
    </div>
  )
}

function OnlyYouSlide({ data }: SlideProps) {
  const [first, ...rest] = data.uniqueStats
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Message board · only you</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        {first ? (
          <div>
            <h2 className="wr-headline text-5xl leading-[0.95]">{first.headline}</h2>
            <p className="mt-2 text-lg font-semibold" style={{ color: BODY }}>
              {first.detail}
            </p>
          </div>
        ) : (
          <h2 className="wr-headline text-4xl leading-none">
            Your picks lined up with somebody's every single time.
          </h2>
        )}
        {rest.slice(0, 3).map((stat, index) => (
          <div
            key={stat.key}
            className="wr-panel wr-cuton p-3.5"
            style={{ animationDelay: `${333 + index * 100}ms` }}
          >
            <p className="text-lg leading-tight font-semibold">{stat.headline}</p>
            <p className="mt-1 text-sm" style={{ color: BODY }}>
              {stat.detail}
            </p>
          </div>
        ))}
        <p className="wr-label text-sm" style={{ color: AMBER }}>
          Nobody else in the pool can say this.
        </p>
      </div>
    </div>
  )
}

function AwardsSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Pool awards</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <h2 className="wr-headline text-4xl leading-none">Who owned {data.season}</h2>
        {data.awards.map((award) => {
          const mine = award.memberId === data.memberId
          return (
            <div
              key={award.key}
              className="wr-panel wr-cuton p-3.5"
              style={{ animationDelay: '333ms' }}
            >
              <Label>{award.title}</Label>
              <p className={mine ? 'wr-led text-2xl' : 'text-2xl font-extrabold'}>
                {mine ? 'You!' : award.memberName}
              </p>
              <p className="text-sm" style={{ color: BODY }}>
                {award.value}
              </p>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ProfitSlide({ data }: SlideProps) {
  const profit = data.profit
  if (!profit) return null
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Payout window · you came out ahead</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <div
          className="wr-panel wr-cuton relative overflow-hidden px-4 py-4"
          style={{ animationDelay: '333ms' }}
        >
          <p className="wr-led text-7xl leading-none">+{dollars(profit.netCents)}</p>
          <div className="wr-dots" aria-hidden="true" />
        </div>
        <p className="text-lg font-semibold">
          {dollars(profit.winningsCents)} won in weekly pots, minus {dollars(profit.buyInsCents)} in
          buy-ins.
        </p>
        <div
          className="wr-panel wr-cuton flex flex-col gap-1.5 p-3"
          style={{ animationDelay: '333ms' }}
        >
          {profit.paidWeeks.map((week) => (
            <p
              key={`${week.weekNumber}-${week.place}`}
              className="flex justify-between border-t pt-1.5 first:border-t-0 first:pt-0"
              style={{ borderColor: RULE }}
            >
              <span className="font-semibold">
                Week {week.weekNumber} · {ordinal(week.place)}
              </span>
              <span>{dollars(week.cents)}</span>
            </p>
          ))}
        </div>
        <p className="text-xs" style={{ color: LABEL }}>
          Regular-season weekly pots only. The playoff pool isn't included.
        </p>
      </div>
    </div>
  )
}

const HEAD_FONT = '"Saira Condensed", "Arial Narrow", sans-serif'
const BODY_FONT = '"IBM Plex Sans", system-ui, sans-serif'
const LED_FONT = '"JetBrains Mono", ui-monospace, monospace'

// Draws the share card on a canvas and saves it as a PNG; no extra library needed.
function saveShareImage(data: Wrapped): boolean {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1350
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  ctx.fillStyle = PAGE
  ctx.fillRect(0, 0, 1080, 1350)
  ctx.fillStyle = '#121514'
  ctx.fillRect(72, 72, 936, 1206)
  ctx.strokeStyle = RULE
  ctx.lineWidth = 3
  ctx.strokeRect(72, 72, 936, 1206)
  ctx.fillStyle = LABEL
  ctx.font = `800 34px ${HEAD_FONT}`
  ctx.fillText(`${data.memberName.toUpperCase()} · ${data.season} SEASON WRAPPED`, 128, 160, 824)
  ctx.fillText('THE GAME BALL GOES TO', 128, 250, 824)
  ctx.fillStyle = TEXT
  ctx.font = `800 96px ${HEAD_FONT}`
  ctx.fillText(data.persona.title.toUpperCase(), 128, 350, 824)
  ctx.fillStyle = BODY
  ctx.font = `400 32px ${BODY_FONT}`
  ctx.fillText(data.persona.reason, 128, 410, 824)
  const rows: [string, string][] = cardStats(data).map((stat) => [stat.label, stat.value])
  if (goodStanding(data) && data.seasonRank)
    rows.splice(1, 0, ['Standing', `${ordinal(data.seasonRank)} of ${data.memberCount}`])
  let y = 520
  for (const [label, value] of rows) {
    ctx.fillStyle = RULE
    ctx.fillRect(128, y - 52, 824, 2)
    ctx.fillStyle = LABEL
    ctx.font = `800 32px ${HEAD_FONT}`
    ctx.textAlign = 'left'
    ctx.fillText(label.toUpperCase(), 128, y)
    ctx.fillStyle = label === 'Standing' ? AMBER : TEXT
    ctx.font = `800 40px ${LED_FONT}`
    ctx.textAlign = 'right'
    ctx.fillText(value, 952, y)
    y += 82
  }
  ctx.textAlign = 'left'
  canvas.toBlob((blob) => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `season-wrapped-${data.season}.png`
    link.click()
    URL.revokeObjectURL(url)
  }, 'image/png')
  return true
}

interface Reason {
  label: string
  value: string
  pool?: string
}

// Highlights that back each game ball title, strongest first.
const TITLE_STATS: Record<string, string[]> = {
  'The Front-Runner': ['average_points', 'margin_per_week', 'above_average_weeks'],
  'The Contrarian': ['upsets', 'minority'],
  'The Metronome': ['above_average_weeks', 'average_points'],
  'The Steady Climber': ['above_average_weeks', 'average_points'],
  'The Week Winner': ['best_week_gap', 'average_points'],
  'The Closer': ['top_three', 'ordering'],
  'The Grinder': ['weeks_played'],
}

// Three reasons the game ball is theirs: the highlights behind the title first, then the
// loneliest win, then other strong points. Every member gets three when the season has them.
function gameBallReasons(data: Wrapped): Reason[] {
  const preferred = TITLE_STATS[data.persona.title] ?? []
  const rank = (key: string) => {
    const at = preferred.indexOf(key)
    return at === -1 ? preferred.length : at
  }
  const highlights = [...data.highlights].sort((a, b) => rank(a.key) - rank(b.key))
  const reasons: Reason[] = highlights.map((highlight) => ({
    label: highlight.title,
    value: highlight.value,
    pool: highlight.poolValue,
  }))
  const lone = data.lonelyHits[0]
  if (lone) {
    const reason = {
      label: lone.pickers === 1 ? 'Lone call that hit' : 'Win against the room',
      value: `${lone.team} · Wk ${lone.weekNumber}`,
    }
    reasons.splice(data.persona.title === 'The Contrarian' ? 1 : reasons.length, 0, reason)
  }
  if (data.bestWeek)
    reasons.push({
      label: 'Best week',
      value: `Wk ${data.bestWeek.weekNumber} · ${data.bestWeek.points}`,
    })
  if (data.mostPickedTeam)
    reasons.push({
      label: 'Ride or die',
      value: `${data.mostPickedTeam.team} · ${plural(data.mostPickedTeam.pickedFor, 'pick')}`,
    })
  reasons.push({ label: 'Weeks played', value: String(data.weeksPlayed) })
  return reasons.slice(0, 3)
}

function GameBallSlide({ data }: SlideProps) {
  const words = data.persona.title.split(' ')
  const reasons = gameBallReasons(data)
  const [lead, ...rest] = words
  const restLongest = Math.max(1, ...rest.map((word) => word.length))
  const tile = Math.min(44, Math.floor((340 - 3 * (restLongest - 1)) / restLongest))
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Postgame · the game ball goes to</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <h2 className="sr-only">{data.persona.title}</h2>
        <Flaps text={lead} start={300} maxTile={rest.length ? 30 : tile} />
        {rest.map((word, index) => (
          <Flaps key={`${word}-${index}`} text={word} start={500 + index * 200} maxTile={tile} />
        ))}
        <p className="mt-1" style={{ color: BODY }}>
          {data.persona.reason}
        </p>
        <Panel className="flex flex-col gap-3 px-3.5 py-3">
          {reasons.map((reason, index) => {
            const you = leadingNumber(reason.value)
            const pool = reason.pool ? leadingNumber(reason.pool) : null
            return (
              <div
                key={reason.label}
                className={`wr-cuton ${index ? 'border-t pt-2.5' : ''}`}
                style={{ borderColor: RULE, animationDelay: `${1100 + index * 100}ms` }}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold">{reason.label}</span>
                  <span className="shrink-0 text-right">
                    <b className="wr-led text-xl">{reason.value}</b>
                    {reason.pool ? (
                      <span className="ml-1.5 text-sm" style={{ color: POOL_NUMBER }}>
                        pool avg {reason.pool}
                      </span>
                    ) : null}
                  </span>
                </div>
                {index === 0 && you !== null && pool !== null ? (
                  <VersusBars you={you} pool={pool} />
                ) : null}
              </div>
            )
          })}
        </Panel>
      </div>
    </div>
  )
}

interface CardStat {
  label: string
  value: string
  note?: string
  accent?: boolean
}

// The season card's tiles and the saved image's rows. A final place in the bottom half stays
// off both, like the standing page.
function cardStats(data: Wrapped): CardStat[] {
  const weeks = data.weeks
  const decided = data.correctPicks + data.incorrectPicks
  const stats: CardStat[] = [
    { label: 'Points', value: data.totalPoints.toLocaleString() },
    {
      label: 'Record',
      value: record(data.correctPicks, data.incorrectPicks),
      note: decided ? `${percent(data.correctPicks, decided)}% right` : undefined,
    },
    {
      label: 'Season margin',
      value: signed(data.marginScoreTotal),
      note:
        data.marginScoreRank && inTopHalf(data.marginScoreRank, data.memberCount)
          ? `${ordinal(data.marginScoreRank)} in the pool`
          : undefined,
      accent: true,
    },
  ]
  if (weeks.length)
    stats.push({
      label: 'Winning weeks',
      value: `${weeks.filter((week) => week.marginScore > 0).length} of ${weeks.length}`,
      note: 'margin above zero',
    })
  const best = data.bestWeek
  if (best)
    stats.push({
      label: 'Best week',
      value: `Wk ${best.weekNumber} · ${best.points}`,
      note: inTopHalf(best.weeklyRank, best.fieldSize)
        ? `${ordinal(best.weeklyRank ?? 0)} of ${best.fieldSize} that week`
        : `pool averaged ${Math.round(best.poolAveragePoints)}`,
    })
  if (weeks.length >= 2) {
    const marginRun = bestRun(weeks, (week) => week.marginScore, 3)
    const run = marginRun.total > 0 ? marginRun : bestRun(weeks, (week) => week.points, 3)
    stats.push({
      label: 'Hottest run',
      value: runWeeksShort(weeks, run),
      note: marginRun.total > 0 ? `${signed(run.total)} margin` : `${run.total} points`,
    })
  }
  const solo = data.soloHits ?? []
  if (solo.length)
    stats.push({
      label: 'Only you got right',
      value: plural(solo.length, 'game'),
      note: solo
        .slice(0, 3)
        .map((hit) => `${hit.team} Wk ${hit.weekNumber}`)
        .join(' · '),
      accent: true,
    })
  if (data.mostPickedTeam)
    stats.push({
      label: 'Ride or die',
      value: data.mostPickedTeam.team,
      note: plural(data.mostPickedTeam.pickedFor, 'pick'),
    })
  if (data.bestTeam && data.bestTeam.pointsEarned > 0)
    stats.push({
      label: 'Paid you most',
      value: data.bestTeam.team,
      note: `+${data.bestTeam.pointsEarned} points`,
    })
  return stats
}

function SeasonCardSlide({ data }: SlideProps) {
  const [saveFailed, setSaveFailed] = useState(false)
  const showRank = goodStanding(data) && data.seasonRank !== null
  const best = data.bestWeek
  return (
    <div className="flex flex-1 flex-col gap-2">
      <Label>Your season card</Label>
      <div className="flex flex-1 flex-col justify-center gap-2">
        <Panel className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0">
            <p className="wr-label truncate text-xl">{data.memberName}</p>
            <p className="text-sm" style={{ color: LABEL }}>
              {data.persona.title} · {data.season}
            </p>
            {playedEveryWeek(data) ? (
              <div className="mt-1.5">
                <Badge>Played every week</Badge>
              </div>
            ) : null}
          </div>
          {showRank ? (
            <div className="text-right">
              <p className="wr-led text-4xl leading-none">
                {ordinal(data.seasonRank ?? 0).toUpperCase()}
              </p>
              <p className="text-xs" style={{ color: LABEL }}>
                of {data.memberCount}
              </p>
            </div>
          ) : best ? (
            <div className="text-right">
              <p className="wr-led text-4xl leading-none">{best.points}</p>
              <p className="text-xs" style={{ color: LABEL }}>
                best week
              </p>
            </div>
          ) : null}
        </Panel>
        <div className="grid grid-cols-2 gap-1.5">
          {cardStats(data).map((stat) => (
            <Tile
              key={stat.label}
              label={stat.label}
              value={stat.value}
              note={stat.note}
              accent={stat.accent}
              size="text-xl"
            />
          ))}
        </div>
        {data.weeks.length >= 2 ? (
          <Panel className="px-2.5 pt-2 pb-0.5">
            <Label>{showRank ? 'Rank by week' : 'Points by week'}</Label>
            {showRank ? (
              <RankChart weeks={data.weeks} compact />
            ) : (
              <SeasonLine
                weeks={data.weeks}
                values={runningTotal(data.weeks.map((week) => week.points))}
                label={`Points added up by week, reaching ${data.totalPoints.toLocaleString()}`}
                start={400}
                compact
              />
            )}
          </Panel>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => setSaveFailed(!saveShareImage(data))}
        className="wr-label flex min-h-12 items-center justify-center gap-2 rounded border-2 border-black text-base"
        style={{ background: AMBER, color: '#111111' }}
      >
        <Download className="h-5 w-5" aria-hidden="true" />
        Save image
      </button>
      {saveFailed ? (
        <p role="alert" className="text-sm">
          This browser couldn't make the image. A screenshot of the card works too.
        </p>
      ) : null}
    </div>
  )
}

// A page that would spotlight a low final place or money lost stays out of that member's
// wrapped; every other page shows the member's real numbers, good and bad.
const SLIDES: {
  id: string
  title: string
  Component: (props: SlideProps) => React.ReactNode
  show?: (data: Wrapped) => boolean
}[] = [
  { id: 'intro', title: 'Kickoff', Component: KickoffSlide },
  { id: 'numbers', title: 'Standing', Component: StandingSlide },
  {
    id: 'climb',
    title: 'The climb',
    Component: ClimbSlide,
    show: (data) => data.weeks.length >= 2,
  },
  {
    id: 'above-average',
    title: 'Vs the average',
    Component: AboveAverageSlide,
    show: (data) => data.weeks.length >= 2 && data.weeksAbovePoolAverage > 0,
  },
  {
    id: 'motion',
    title: 'Season in motion',
    Component: SeasonInMotionSlide,
    show: (data) => data.weeks.length >= 2,
  },
  { id: 'margin', title: 'Line score', Component: LineScoreSlide },
  {
    id: 'beat-the-pool',
    title: 'Vs the pool',
    Component: BeatThePoolSlide,
    show: (data) => data.highlights.length > 0,
  },
  {
    id: 'bold',
    title: 'Replay',
    Component: ReplaySlide,
    show: (data) => data.lonelyHits.length > 0,
  },
  {
    id: 'your-teams',
    title: 'Your teams',
    Component: TeamsSlide,
    show: (data) => teamLines(data).length > 0,
  },
  {
    id: 'teams',
    title: 'Team by team',
    Component: TeamTableSlide,
    show: (data) => data.teams.length > 0,
  },
  {
    id: 'only-you',
    title: 'Only you',
    Component: OnlyYouSlide,
    show: (data) => data.uniqueStats.length > 0,
  },
  { id: 'awards', title: 'Awards', Component: AwardsSlide, show: (data) => data.awards.length > 0 },
  { id: 'profit', title: 'Payout', Component: ProfitSlide, show: (data) => Boolean(data.profit) },
  { id: 'game-ball', title: 'Game ball', Component: GameBallSlide },
  { id: 'card', title: 'Season card', Component: SeasonCardSlide },
]

// Adds the scoreboard fonts once, without holding up the page; the fallbacks show until they load.
function loadScoreboardFonts() {
  if (document.querySelector(`link[href="${FONT_HREF}"]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = FONT_HREF
  document.head.appendChild(link)
}

// The fold in is the longer of the two page moves; see WrappedPage.css.
const FOLD_MS = 540

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

// A tap or swipe on the page moves the show, except on controls and the team table.
const KEEPS_ITS_OWN_TAPS = 'a, button, input, select, textarea, table'

export function WrappedView({ data }: SlideProps) {
  const [index, setIndex] = useState(0)
  const slides = useMemo(() => SLIDES.filter((item) => !item.show || item.show(data)), [data])
  const [leaving, setLeaving] = useState<{ index: number; forward: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(loadScoreboardFonts, [])

  // A tap during a fold goes straight to the next page; taps are never queued.
  const go = (next: number) => {
    if (next < 0 || next >= slides.length || next === index) return
    window.clearTimeout(timer.current)
    if (prefersReducedMotion()) {
      setLeaving(null)
    } else {
      setLeaving({ index, forward: next > index })
      timer.current = window.setTimeout(() => setLeaving(null), FOLD_MS)
    }
    setIndex(next)
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element
    pointer.current = target.closest(KEEPS_ITS_OWN_TAPS)
      ? null
      : { x: event.clientX, y: event.clientY }
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointer.current
    pointer.current = null
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
      go(dx < 0 ? index + 1 : index - 1)
    } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const box = event.currentTarget.getBoundingClientRect()
      go(event.clientX - box.left < box.width * 0.3 ? index - 1 : index + 1)
    }
  }

  const current = slides[index]
  const shown = leaving ? [leaving.index, index] : [index]
  const isFirst = index === 0
  const isLast = index === slides.length - 1
  return (
    <section
      aria-roledescription="carousel"
      aria-label="Your season wrapped"
      className="mx-auto flex w-full max-w-md flex-col gap-3"
    >
      {data.isPreview ? (
        <p className="rounded-lg bg-warning-bg px-3 py-2 text-sm text-ink">
          Commissioner preview. Members can open theirs once the regular season is final.
        </p>
      ) : null}
      <div
        className="wr-stage relative h-[min(46rem,calc(100dvh-9rem))] min-h-[36rem] overflow-hidden rounded"
        style={{ touchAction: 'pan-y' }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        {shown.map((slideIndex) => {
          const slide = slides[slideIndex]
          const isCurrent = slideIndex === index
          let motion = ''
          if (leaving) {
            if (isCurrent) motion = leaving.forward ? 'wr-fold-in' : 'wr-fold-back-in'
            else motion = leaving.forward ? 'wr-fold-out' : 'wr-fold-back-out'
          }
          const { Component } = slide
          return (
            <div
              key={slide.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${slideIndex + 1} of ${slides.length}: ${slide.title}`}
              aria-hidden={isCurrent ? undefined : true}
              inert={!isCurrent}
              className={`wr-page ${motion} ${isCurrent ? 'wr-live' : ''} flex flex-col overflow-y-auto px-5 pt-[58px] pb-8`}
              style={{ zIndex: isCurrent ? 2 : 1 }}
            >
              <Component data={data} />
            </div>
          )
        })}
        <div
          className="absolute inset-x-0 top-0 z-10 flex h-11 items-center justify-between gap-3 border-b-2 border-black bg-[#050505] px-4"
          aria-hidden="true"
        >
          <div className="flex gap-1.5">
            {slides.map((item, itemIndex) => (
              <div
                key={item.id}
                className={`h-2.5 w-2.5 rounded-full ${itemIndex <= index ? 'wr-bulb-on' : 'wr-bulb-off'}`}
              />
            ))}
          </div>
          <span className="wr-label truncate text-xs" style={{ color: LABEL }}>
            {current.title}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => go(index - 1)}
          disabled={isFirst}
          className="flex min-h-11 items-center gap-1 px-4 font-semibold text-ink disabled:opacity-40 dark:text-night-ink"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          Back
        </button>
        <p className="text-sm text-ink-muted dark:text-night-muted" aria-live="polite">
          {index + 1} of {slides.length}
        </p>
        {isLast ? (
          <Link
            to="/"
            className="flex min-h-11 items-center gap-1 rounded border-2 border-black px-5 font-bold"
            style={{ background: AMBER, color: '#111111' }}
          >
            Done
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => go(index + 1)}
            className="flex min-h-11 items-center gap-1 rounded border-2 border-black px-5 font-bold"
            style={{ background: AMBER, color: '#111111' }}
          >
            Next
            <ChevronRight className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </div>
    </section>
  )
}

export function WrappedPage() {
  const query = useQuery({
    queryKey: ['wrapped', 'me'],
    queryFn: fetchMyWrapped,
    retry: false,
    staleTime: 10 * 60_000,
  })
  if (query.isPending) {
    return (
      <p className="flex items-center gap-2 text-ink-muted dark:text-night-muted" role="status">
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
        Wrapping up your season...
      </p>
    )
  }
  if (query.isError) {
    const message =
      query.error instanceof ApiError && (query.error.status === 403 || query.error.status === 404)
        ? query.error.message
        : "Your season wrapped couldn't load. Try again in a minute."
    return (
      <div className="mx-auto flex max-w-md flex-col gap-3">
        <p className="text-ink dark:text-night-ink">{message}</p>
        <Link to="/" className="font-semibold text-accent underline">
          Back to the league
        </Link>
      </div>
    )
  }
  return <WrappedView data={query.data} />
}
