import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { fetchMyWrapped } from '@/api/wrapped'
import type { Wrapped, WrappedTeam, WrappedWeek } from '@/types/wrapped'
import './WrappedPage.css'

// Stadium night: one stadium scoreboard on every page. Tokens follow the design-lab handoff.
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

// "Week 3", "Weeks 3–4" or "Weeks 3, 7".
function weeksText(weeks: number[]): string {
  if (weeks.length === 1) return `Week ${weeks[0]}`
  const consecutive = weeks.every((week, index) => index === 0 || week === weeks[index - 1] + 1)
  return consecutive ? `Weeks ${weeks[0]}–${weeks[weeks.length - 1]}` : `Weeks ${weeks.join(', ')}`
}

// Reads the number at the start of a stat such as "14 weeks" or "+14".
function leadingNumber(text: string): number | null {
  const match = text.replace(/,/g, '').match(/-?\d+(\.\d+)?/)
  return match ? Number(match[0]) : null
}

// The wrapped shows only good news: these decide which stats count as good for a member.
function inTopHalf(rank: number | null, field: number): boolean {
  return rank !== null && rank <= Math.ceil(field / 2)
}

function goodStanding(data: Wrapped): boolean {
  return inTopHalf(data.seasonRank, data.memberCount)
}

function winningRecord(data: Wrapped): boolean {
  return data.correctPicks > data.incorrectPicks
}

function mostlyAbovePool(data: Wrapped): boolean {
  return data.weeksPlayed > 0 && data.weeksAbovePoolAverage * 2 >= data.weeksPlayed
}

function climbed(data: Wrapped): boolean {
  const ranks = data.weeks.map((week) => week.seasonRank).filter((rank) => rank !== null)
  return ranks.length > 1 && (ranks[ranks.length - 1] ?? 0) < Math.max(...ranks.map(Number))
}

function finishedWeeks(data: Wrapped): WrappedWeek[] {
  return data.weeks.filter((week) => week.weeklyRank !== null && week.fieldSize > 0)
}

function mostlyTopHalf(data: Wrapped): boolean {
  const finished = finishedWeeks(data)
  const topHalf = finished.filter((week) => inTopHalf(week.weeklyRank, week.fieldSize)).length
  return finished.length > 1 && topHalf * 2 >= finished.length
}

function poolMarginTotal(data: Wrapped): number {
  return data.weeks.reduce((sum, week) => sum + week.poolAverageMarginScore, 0)
}

function marginBeatPool(data: Wrapped): boolean {
  return data.marginScoreTotal > 0 && data.marginScoreTotal > poolMarginTotal(data)
}

interface DuelStat {
  key: string
  you: string
  pool: string
  label: string
  youValue: number
  poolValue: number
}

// Head-to-head stats against the average member, kept only where the member came out ahead.
function headToHead(data: Wrapped): DuelStat[] {
  const marginPerWeek = data.weeksPlayed ? data.marginScoreTotal / data.weeksPlayed : 0
  const poolMarginPerWeek = data.weeks.length ? poolMarginTotal(data) / data.weeks.length : 0
  const bigSwingRate = percent(data.bigSwingHits, data.bigSwingPicks)
  const poolBigSwingRate = Math.round(data.poolBigSwingHitRate * 100)
  const stats: DuelStat[] = [
    {
      key: 'points',
      you: String(Math.round(data.averagePoints)),
      pool: String(Math.round(data.poolAveragePoints)),
      label: 'Points a week',
      youValue: data.averagePoints,
      poolValue: data.poolAveragePoints,
    },
    {
      key: 'big-swings',
      you: `${bigSwingRate}%`,
      pool: `${poolBigSwingRate}%`,
      label: `Top 3 confidence picks that hit · ${data.bigSwingHits} of ${data.bigSwingPicks}`,
      youValue: bigSwingRate,
      poolValue: poolBigSwingRate,
    },
    {
      key: 'margin',
      you: signed(marginPerWeek),
      pool: signed(poolMarginPerWeek),
      label: 'Margin score a week',
      youValue: marginPerWeek,
      poolValue: poolMarginPerWeek,
    },
  ]
  return stats.filter((stat) => stat.youValue > stat.poolValue)
}

// Teams that went the member's way: a winning record picking them, or picking against them.
function goodTeams(data: Wrapped): WrappedTeam[] {
  return data.teams.filter(
    (team) =>
      (team.winsFor > team.lossesFor && team.pointsEarned > team.pointsLost) ||
      team.winsAgainst > team.lossesAgainst,
  )
}

function bestFade(data: Wrapped): WrappedTeam | null {
  const fades = data.teams
    .filter((team) => team.winsAgainst > team.lossesAgainst)
    .sort(
      (a, b) =>
        b.winsAgainst - a.winsAgainst ||
        a.lossesAgainst - b.lossesAgainst ||
        a.team.localeCompare(b.team),
    )
  return fades[0] ?? null
}

interface TeamLine {
  team: string
  role: string
  stat: string
  accent?: boolean
}

function teamLines(data: Wrapped): TeamLine[] {
  const lines: TeamLine[] = []
  const favorite = data.mostPickedTeam
  if (favorite && favorite.winsFor > favorite.lossesFor) {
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
  const fade = bestFade(data)
  if (fade) {
    lines.push({
      team: fade.team,
      role: 'Best team to pick against',
      stat: `${record(fade.winsAgainst, fade.lossesAgainst)} against them`,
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

function Duel({
  you,
  pool,
  label,
  youValue,
  poolValue,
  delay,
}: {
  you: string
  pool: string
  label: string
  youValue: number | null
  poolValue: number | null
  delay?: number
}) {
  return (
    <div
      className="wr-panel wr-cuton px-3.5 py-3"
      style={delay === undefined ? undefined : { animationDelay: `${delay}ms` }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="wr-led text-5xl leading-none">{you}</span>
        <span className="text-2xl font-semibold" style={{ color: POOL_NUMBER }}>
          {pool}
        </span>
      </div>
      <p className="mt-1 font-semibold">{label}</p>
      {youValue !== null && poolValue !== null ? (
        <VersusBars you={youValue} pool={poolValue} />
      ) : null}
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
  const best = data.bestWeek
  const showRank = goodStanding(data) && data.seasonRank !== null
  // A member outside the top half sees their best week here instead of their final place.
  const hero = showRank
    ? ordinal(data.seasonRank ?? 0).toUpperCase()
    : best
      ? String(best.points)
      : data.totalPoints.toLocaleString()
  const caption = showRank
    ? `of ${data.memberCount} players`
    : best
      ? `points in Week ${best.weekNumber}`
      : 'points this season'
  const showBulbs = data.lastWeekNumber > 0 && data.weeksPlayed * 4 >= data.lastWeekNumber * 3
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>{showRank ? 'Final standing' : best ? 'Your best week' : 'Your season'}</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <Panel className="relative overflow-hidden px-4 pt-4 pb-3">
          <p
            className={`wr-led leading-[0.9] ${hero.length > 3 ? 'text-[6.5rem]' : 'text-[9rem]'}`}
          >
            {hero}
          </p>
          <p className="wr-label mt-1.5 text-xl">{caption}</p>
          {!showRank && best && inTopHalf(best.weeklyRank, best.fieldSize) ? (
            <p className="mt-1" style={{ color: BODY }}>
              {ordinal(best.weeklyRank ?? 0)} of {best.fieldSize} that week.
            </p>
          ) : null}
          <div className="wr-dots" aria-hidden="true" />
        </Panel>
        <div className="grid grid-cols-2 gap-1.5">
          <Panel className="p-2.5">
            <Label>Points</Label>
            <p className="text-3xl font-extrabold">{data.totalPoints.toLocaleString()}</p>
          </Panel>
          {winningRecord(data) ? (
            <Panel className="p-2.5">
              <Label>Record</Label>
              <p className="text-3xl font-extrabold">
                {record(data.correctPicks, data.incorrectPicks)}
              </p>
            </Panel>
          ) : (
            <Panel className="p-2.5">
              <Label>Picks right</Label>
              <p className="text-3xl font-extrabold">{data.correctPicks}</p>
            </Panel>
          )}
        </div>
        {showBulbs ? (
          <Panel className="p-2.5">
            <div className="flex justify-between gap-2">
              <Label>Weeks played</Label>
              <Label color={AMBER}>
                {data.weeksPlayed} of {data.lastWeekNumber}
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
          </Panel>
        ) : null}
      </div>
    </div>
  )
}

// The season total building week by week, for members who were not mostly above the pool.
function SeasonClimbChart({ weeks }: { weeks: WrappedWeek[] }) {
  const totals = weeks.reduce<number[]>((sums, week) => {
    sums.push((sums[sums.length - 1] ?? 0) + week.points)
    return sums
  }, [])
  const top = Math.max(1, ...totals)
  const y = (amount: number) => 154 - (amount / top) * 140
  const path = totals
    .map(
      (total, index) =>
        `${index ? 'L' : 'M'}${chartX(index, totals.length).toFixed(1)} ${y(total).toFixed(1)}`,
    )
    .join(' ')
  return (
    <svg
      viewBox="0 0 330 180"
      width="100%"
      height="180"
      role="img"
      aria-label={weeks
        .map((week, index) => `Week ${week.weekNumber}: ${totals[index]} points in all`)
        .join(', ')}
    >
      <text x="0" y="20" fontSize="12" fill={LABEL}>
        {top.toLocaleString()}
      </text>
      <text x="0" y="158" fontSize="12" fill={LABEL}>
        0
      </text>
      <line x1={CHART_LEFT - 4} x2="330" y1="154" y2="154" stroke={RULE} />
      <path
        className="wr-draw"
        pathLength={100}
        strokeDasharray="100"
        d={path}
        fill="none"
        stroke={TEXT}
        strokeWidth="3"
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{ animationDelay: '500ms' }}
      />
      {totals.length ? (
        <circle
          cx={chartX(totals.length - 1, totals.length)}
          cy={y(totals[totals.length - 1])}
          r="6"
          fill={AMBER}
        />
      ) : null}
      <WeekAxis weeks={weeks} y={176} />
    </svg>
  )
}

function WeekByWeekSlide({ data }: SlideProps) {
  const versusPool = mostlyAbovePool(data)
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Scoreboard · week by week</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.75rem] leading-[0.95]">
          {versusPool
            ? `Above the pool in ${data.weeksAbovePoolAverage} of ${plural(data.weeksPlayed, 'week')}`
            : `${data.totalPoints.toLocaleString()} points, week by week`}
        </h2>
        <p style={{ color: BODY }}>
          {versusPool
            ? "Your points each week, against the pool's average that week."
            : 'Your season total, building one week at a time.'}
        </p>
        <Panel className="px-2.5 pt-3 pb-2">
          {versusPool ? (
            <>
              <WeekBars
                weeks={data.weeks}
                value={(week) => week.points}
                pool={(week) => week.poolAveragePoints}
                label={data.weeks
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
            </>
          ) : (
            <SeasonClimbChart weeks={data.weeks} />
          )}
        </Panel>
        {data.weeklyWins || data.topThreeWeeks ? (
          <div className="grid grid-cols-2 gap-1.5">
            {data.weeklyWins ? (
              <Panel className="p-2.5">
                <Label>Weekly wins</Label>
                <p className="text-2xl font-extrabold">{data.weeklyWins}</p>
              </Panel>
            ) : null}
            {data.topThreeWeeks ? (
              <Panel className="p-2.5">
                <Label>Top 3 weeks</Label>
                <p className="text-2xl font-extrabold">{data.topThreeWeeks}</p>
              </Panel>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function HeadToHeadSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Head to head · you and the average member</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <div className="wr-label flex justify-between text-sm">
          <span>You</span>
          <span style={{ color: LABEL }}>Pool avg</span>
        </div>
        {headToHead(data).map((stat, index) => (
          <Duel
            key={stat.key}
            you={stat.you}
            pool={stat.pool}
            label={stat.label}
            youValue={stat.youValue}
            poolValue={stat.poolValue}
            delay={333 + index * 100}
          />
        ))}
      </div>
    </div>
  )
}

function BeatThePoolSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Where you beat the pool</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        {data.highlights.length ? (
          <>
            <h2 className="wr-headline text-4xl leading-none">
              {data.highlights.length === 1
                ? 'One thing you did better than most.'
                : `${data.highlights.length} things you did better than most.`}
            </h2>
            {data.highlights.map((highlight, index) => (
              <div
                key={highlight.key}
                className="wr-panel wr-cuton px-3.5 py-3"
                style={{ animationDelay: `${333 + index * 100}ms` }}
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-lg leading-tight font-semibold">{highlight.title}</p>
                  <p className="wr-label shrink-0 text-sm" style={{ color: AMBER }}>
                    {highlight.tied ? 'Tied ' : ''}
                    {ordinal(highlight.rank)} of {highlight.fieldSize}
                  </p>
                </div>
                <p className="mt-1">
                  You <span className="wr-led text-xl">{highlight.value}</span> · Pool average{' '}
                  <span style={{ color: POOL_NUMBER }}>{highlight.poolValue}</span>
                </p>
                <VersusBars
                  you={leadingNumber(highlight.value) ?? 0}
                  pool={leadingNumber(highlight.poolValue) ?? 0}
                />
                <p className="mt-1.5 text-xs" style={{ color: LABEL }}>
                  {highlight.detail}
                </p>
              </div>
            ))}
          </>
        ) : (
          <h2 className="wr-headline text-4xl leading-none">
            Next season is yours. Play more weeks and this page fills up.
          </h2>
        )}
      </div>
    </div>
  )
}

function RankChart({ weeks }: { weeks: WrappedWeek[] }) {
  const ranked = weeks.filter((week) => week.seasonRank !== null)
  if (ranked.length < 2) return null
  const ranks = ranked.map((week) => week.seasonRank ?? 0)
  const best = Math.min(...ranks)
  const worst = Math.max(...ranks)
  const span = Math.max(worst - best, 1)
  const y = (rank: number) => 20 + ((rank - best) / span) * 116
  const final = ranks[ranks.length - 1]
  const lowWeeks = ranked.filter((week) => week.seasonRank === worst).map((w) => w.weekNumber)
  const lowIndex = ranks.indexOf(worst)
  const lowX = chartX(lowIndex, ranked.length)
  const path = ranked
    .map((week, index) => {
      const x = chartX(index, ranked.length).toFixed(1)
      return `${index ? 'L' : 'M'}${x} ${y(week.seasonRank ?? 0).toFixed(1)}`
    })
    .join(' ')
  const lowLabel = `${ordinal(worst)}, ${weeksText(lowWeeks)}`
  return (
    <svg
      viewBox="0 0 330 182"
      width="100%"
      height="182"
      role="img"
      aria-label={`Place in the standings by week: ${ranked
        .map((week) => `Week ${week.weekNumber} ${ordinal(week.seasonRank ?? 0)}`)
        .join(', ')}`}
    >
      {[best, worst].map((rank) => (
        <g key={rank}>
          <text x="0" y={y(rank) + 4} fontSize="13" fill={rank === final ? BODY : LABEL}>
            {ordinal(rank)}
          </text>
          <line x1="34" x2="330" y1={y(rank)} y2={y(rank)} stroke={RULE} />
        </g>
      ))}
      <line x1="34" x2="330" y1={y(final)} y2={y(final)} stroke={AMBER} strokeDasharray="3 4" />
      <path
        className="wr-draw"
        pathLength={100}
        strokeDasharray="100"
        d={path}
        fill="none"
        stroke={TEXT}
        strokeWidth="3"
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{ animationDelay: '500ms' }}
      />
      {worst !== best ? (
        <>
          <circle cx={lowX} cy={y(worst)} r="5" fill="#121514" stroke={TEXT} strokeWidth="2.5" />
          <text
            x={Math.min(Math.max(lowX - 10, 34), 214)}
            y={y(worst) + 24}
            fontSize="12"
            fill={BODY}
          >
            {lowLabel}
          </text>
        </>
      ) : null}
      <circle cx={chartX(ranked.length - 1, ranked.length)} cy={y(final)} r="6" fill={AMBER} />
      <WeekAxis weeks={ranked} y={178} />
    </svg>
  )
}

function ClimbSlide({ data }: SlideProps) {
  const ranks = data.weeks.filter((week) => week.seasonRank !== null)
  const worst = Math.max(...ranks.map((week) => week.seasonRank ?? 0), 1)
  const last = ranks.at(-1)?.seasonRank
  const best = data.bestWeek
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Message board · the climb</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.875rem] leading-[0.95]">
          {last && worst > last
            ? `From ${ordinal(worst)} to ${ordinal(last)}.`
            : last
              ? `${ordinal(last)} after Week ${data.lastWeekNumber}.`
              : 'Your season, week by week.'}
        </h2>
        <Panel className="px-2.5 pt-3 pb-2">
          <RankChart weeks={data.weeks} />
        </Panel>
        {best ? (
          <div className="grid grid-cols-2 gap-1.5">
            <Panel className="p-2.5">
              <Label>Best week</Label>
              <p className="text-xl font-extrabold">{best.points} pts</p>
              <p className="text-sm" style={{ color: LABEL }}>
                Week {best.weekNumber}
              </p>
            </Panel>
            {inTopHalf(best.weeklyRank, best.fieldSize) || best.points > best.poolAveragePoints ? (
              <Panel className="p-2.5">
                <Label>That week</Label>
                <p className="text-xl font-extrabold">
                  {inTopHalf(best.weeklyRank, best.fieldSize)
                    ? `${ordinal(best.weeklyRank ?? 0)} of ${best.fieldSize}`
                    : `+${Math.round(best.points - best.poolAveragePoints)} on the pool`}
                </p>
                <p className="text-sm" style={{ color: LABEL }}>
                  Pool averaged {Math.round(best.poolAveragePoints)}
                </p>
              </Panel>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

// Each week's finish as a share of the field: the top of the chart is 1st place.
function FinishSlide({ data }: SlideProps) {
  const finished = data.weeks.filter((week) => week.weeklyRank !== null && week.fieldSize > 0)
  const topHalf = finished.filter((week) => (week.weeklyRank ?? 0) <= week.fieldSize / 2).length
  const y = (week: WrappedWeek) =>
    16 + (((week.weeklyRank ?? 1) - 1) / Math.max(week.fieldSize - 1, 1)) * 132
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Weekly finish · where you landed each week</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <h2 className="wr-headline text-[2.75rem] leading-[0.95]">
          Top half in {topHalf} of {plural(finished.length, 'week')}
        </h2>
        <Panel className="px-2.5 pt-3 pb-2">
          <svg
            viewBox="0 0 330 180"
            width="100%"
            height="180"
            role="img"
            aria-label={finished
              .map(
                (week) =>
                  `Week ${week.weekNumber}: ${ordinal(week.weeklyRank ?? 0)} of ${week.fieldSize}`,
              )
              .join(', ')}
          >
            <text x="0" y="20" fontSize="12" fill={LABEL}>
              1st
            </text>
            <text x="0" y="86" fontSize="12" fill={LABEL}>
              Mid
            </text>
            <text x="0" y="152" fontSize="12" fill={LABEL}>
              Last
            </text>
            <line x1="34" x2="330" y1="82" y2="82" stroke={POOL_BAR} strokeDasharray="3 4" />
            {finished.map((week, index) => (
              <circle
                key={week.weekNumber}
                className="wr-cuton"
                cx={chartX(index, finished.length)}
                cy={y(week)}
                r={(week.weeklyRank ?? 99) <= 3 ? 7 : 5}
                fill={(week.weeklyRank ?? 99) <= 3 ? AMBER : TEXT}
                style={{ animationDelay: `${333 + index * 33}ms` }}
              />
            ))}
            <WeekAxis weeks={finished} y={176} />
          </svg>
          <div className="flex gap-4 px-1 text-xs" style={{ color: LABEL }} aria-hidden="true">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: AMBER }} />
              Top 3 that week
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3" style={{ background: POOL_BAR }} />
              Middle of the field
            </span>
          </div>
        </Panel>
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
        <h2 className="sr-only">{signed(data.marginScoreTotal)}</h2>
        <Flaps text={signed(data.marginScoreTotal)} start={300} maxTile={52} />
        <Label color={AMBER}>
          {data.marginScoreRank ? `${ordinal(data.marginScoreRank)} in the pool` : 'Margin score'}
        </Label>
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
        <Panel className="px-2.5 pt-3 pb-2">
          <WeekBars
            weeks={data.weeks}
            value={(week) => week.marginScore}
            pool={(week) => week.poolAverageMarginScore}
            label={data.weeks
              .map(
                (week) =>
                  `Week ${week.weekNumber}: you ${signed(week.marginScore)}, pool ${signed(week.poolAverageMarginScore)}`,
              )
              .join('. ')}
          />
        </Panel>
        <p className="text-sm" style={{ color: BODY }}>
          Each pick adds its final margin times your confidence when it hits, and takes the same
          away when it misses.
          {data.marginScoreRank ? ` ${ordinal(data.marginScoreRank)} in the pool.` : ''}
        </p>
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
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Replay · your loneliest call</Label>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <Label>
          Week {top.weekNumber} · {plural(top.gamePickers, 'pick')} on this game
        </Label>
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
        <p className="wr-label wr-cuton text-sm" style={{ color: AMBER, animationDelay: '1100ms' }}>
          That's you
        </p>
        <p className="wr-headline text-[3.4rem] leading-[0.92]">{top.team}</p>
        <p className="text-lg font-semibold">
          Week {top.weekNumber}.{' '}
          {top.pickers === 1
            ? `Only you, of ${top.gamePickers}, took them over ${top.opponent}.`
            : `${top.pickers} of ${top.gamePickers} took them over ${top.opponent}.`}{' '}
          They won.
        </p>
        {data.lonelyHits.length > 1 ? (
          <Panel className="flex flex-col gap-1.5 p-3">
            <Label>{plural(data.lonelyHitCount, 'win')} against the room</Label>
            {data.lonelyHits.map((hit) => (
              <p
                key={`${hit.weekNumber}-${hit.team}`}
                className="flex justify-between border-t pt-1.5 text-sm"
                style={{ borderColor: RULE }}
              >
                <span className="font-semibold">
                  {hit.team} · Week {hit.weekNumber}
                </span>
                <span style={{ color: LABEL }}>
                  {percent(hit.pickers, hit.gamePickers)}% of the pool
                </span>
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

function TeamsHeadlineSlide({ data }: SlideProps) {
  const lines = teamLines(data)
  const paid = data.bestTeam && data.bestTeam.pointsEarned > 0 ? data.bestTeam : null
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Your teams</Label>
      <div className="flex flex-1 flex-col justify-center gap-2.5">
        <h2 className="wr-headline text-[2.5rem] leading-none">
          {paid
            ? `${paid.team} paid you ${paid.pointsEarned} points.`
            : 'The teams that went your way.'}
        </h2>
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

function TeamTableSlide({ data }: SlideProps) {
  const [sortBy, setSortBy] = useState<'picks' | 'team'>('picks')
  const teams = useMemo(
    () =>
      goodTeams(data).sort((a: WrappedTeam, b: WrappedTeam) =>
        sortBy === 'team'
          ? a.team.localeCompare(b.team)
          : b.pickedFor + b.pickedAgainst - (a.pickedFor + a.pickedAgainst) ||
            a.team.localeCompare(b.team),
      ),
    [data, sortBy],
  )
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Team by team</Label>
      <p style={{ color: BODY }}>
        The teams that went your way, picking them or picking against them.
      </p>
      <div className="flex gap-2 text-sm">
        {(['picks', 'team'] as const).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setSortBy(key)}
            aria-pressed={sortBy === key}
            className="wr-label min-h-11 rounded border-2 border-black px-3 text-sm aria-pressed:bg-[#FFC566] aria-pressed:text-[#111111]"
            style={{ boxShadow: `inset 0 0 0 1px ${RULE}` }}
          >
            {key === 'picks' ? 'Most picked' : 'A to Z'}
          </button>
        ))}
      </div>
      <div className="wr-panel max-h-[26rem] overflow-y-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Your winning records picking for and against teams</caption>
          <thead className="wr-label sticky top-0 bg-[#121514]" style={{ color: LABEL }}>
            <tr>
              <th scope="col" className="px-3 py-2">
                Team
              </th>
              <th scope="col" className="px-3 py-2">
                Picked for
              </th>
              <th scope="col" className="px-3 py-2">
                Picked against
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Points
              </th>
            </tr>
          </thead>
          <tbody>
            {teams.map((team) => {
              const forWins = team.winsFor > team.lossesFor && team.pointsEarned > team.pointsLost
              return (
                <tr key={team.team} className="border-t" style={{ borderColor: RULE }}>
                  <th scope="row" className="px-3 py-2 font-semibold">
                    <span
                      className="mr-2 inline-block h-3 w-1.5 align-middle"
                      style={{ background: TEAM_COLORS[team.team] ?? LABEL }}
                      aria-hidden="true"
                    />
                    {team.team}
                  </th>
                  <td className="px-3 py-2">
                    {forWins ? record(team.winsFor, team.lossesFor) : '–'}
                  </td>
                  <td className="px-3 py-2">
                    {team.winsAgainst > team.lossesAgainst
                      ? record(team.winsAgainst, team.lossesAgainst)
                      : '–'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {forWins ? signed(team.pointsEarned - team.pointsLost) : '–'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs" style={{ color: LABEL }}>
        Only winning records are shown. Ties count as neither a win nor a loss. Points are points
        earned minus points lost on picks of that team.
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
        {data.awards.map((award, index) => {
          const mine = award.memberId === data.memberId
          return (
            <div
              key={award.key}
              className="wr-panel wr-cuton p-3.5"
              style={{ animationDelay: `${333 + index * 100}ms` }}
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
        <Panel className="relative overflow-hidden px-4 py-4">
          <p className="wr-led text-7xl leading-none">+{dollars(profit.netCents)}</p>
          <div className="wr-dots" aria-hidden="true" />
        </Panel>
        <p className="text-lg font-semibold">
          {dollars(profit.winningsCents)} won in weekly pots, minus {dollars(profit.buyInsCents)} in
          buy-ins.
        </p>
        <Panel className="flex flex-col gap-1.5 p-3">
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
        </Panel>
        <p className="text-xs" style={{ color: LABEL }}>
          Regular-season weekly pots only. The playoff pool isn't included.
        </p>
      </div>
    </div>
  )
}

// The share card carries good news only, like every page.
function shareRows(data: Wrapped): [string, string][] {
  const rows: [string, string][] = [['Points', data.totalPoints.toLocaleString()]]
  if (goodStanding(data) && data.seasonRank)
    rows.push(['Standing', `${ordinal(data.seasonRank)} of ${data.memberCount}`])
  if (winningRecord(data)) rows.push(['Record', record(data.correctPicks, data.incorrectPicks)])
  if (data.marginScoreTotal > 0) rows.push(['Margin score', signed(data.marginScoreTotal)])
  if (data.bestWeek)
    rows.push(['Best week', `Week ${data.bestWeek.weekNumber}, ${data.bestWeek.points}`])
  if (data.lonelyHits[0])
    rows.push([
      'Loneliest win',
      `${data.lonelyHits[0].team}, ${data.lonelyHits[0].pickers} of ${data.lonelyHits[0].gamePickers}`,
    ])
  const favorite = data.mostPickedTeam
  if (favorite && favorite.winsFor > favorite.lossesFor) rows.push(['Ride or die', favorite.team])
  return rows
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
  let y = 530
  for (const [label, value] of shareRows(data)) {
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
    y += 96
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

function GameBallSlide({ data }: SlideProps) {
  const [saveFailed, setSaveFailed] = useState(false)
  const words = data.persona.title.split(' ')
  const longest = Math.max(...words.map((word) => word.length))
  const tile = Math.min(44, Math.floor((340 - 3 * (longest - 1)) / longest))
  return (
    <div className="flex flex-1 flex-col gap-3">
      <Label>Postgame · the game ball goes to</Label>
      <div className="flex flex-1 flex-col justify-center gap-2">
        <h2 className="sr-only">{data.persona.title}</h2>
        {words.map((word, index) => (
          <Flaps key={`${word}-${index}`} text={word} start={300 + index * 200} maxTile={tile} />
        ))}
        <p className="mt-2" style={{ color: BODY }}>
          {data.persona.reason}
        </p>
        <div className="mt-3 grid grid-cols-3 gap-1.5 text-center">
          <Panel className="py-2.5">
            <Label>Points</Label>
            <p className="text-lg font-extrabold">{data.totalPoints.toLocaleString()}</p>
          </Panel>
          {goodStanding(data) && data.seasonRank ? (
            <Panel className="py-2.5">
              <Label>Standing</Label>
              <p className="wr-led text-lg">{ordinal(data.seasonRank).toUpperCase()}</p>
            </Panel>
          ) : data.bestWeek ? (
            <Panel className="py-2.5">
              <Label>Best week</Label>
              <p className="wr-led text-lg">{data.bestWeek.points}</p>
            </Panel>
          ) : null}
          {winningRecord(data) ? (
            <Panel className="py-2.5">
              <Label>Record</Label>
              <p className="text-lg font-extrabold">
                {record(data.correctPicks, data.incorrectPicks)}
              </p>
            </Panel>
          ) : (
            <Panel className="py-2.5">
              <Label>Picks right</Label>
              <p className="text-lg font-extrabold">{data.correctPicks}</p>
            </Panel>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={() => setSaveFailed(!saveShareImage(data))}
        className="wr-label flex min-h-12 items-center justify-center gap-2 rounded border-2 border-black text-base"
        style={{ background: AMBER, color: '#111111' }}
      >
        <Download className="h-5 w-5" aria-hidden="true" />
        Save image to share
      </button>
      {saveFailed ? (
        <p role="alert" className="text-sm">
          This browser couldn't make the image. A screenshot of the card works too.
        </p>
      ) : null}
    </div>
  )
}

// Each page appears only when it has good news for this member, so nobody's wrapped
// dwells on a low finish, a losing team or money lost.
const SLIDES: {
  id: string
  title: string
  Component: (props: SlideProps) => React.ReactNode
  show?: (data: Wrapped) => boolean
}[] = [
  { id: 'intro', title: 'Kickoff', Component: KickoffSlide },
  { id: 'numbers', title: 'Standing', Component: StandingSlide },
  { id: 'weekly', title: 'Week by week', Component: WeekByWeekSlide },
  {
    id: 'head-to-head',
    title: 'Head to head',
    Component: HeadToHeadSlide,
    show: (data) => headToHead(data).length > 0,
  },
  {
    id: 'beat-the-pool',
    title: 'Vs the pool',
    Component: BeatThePoolSlide,
    show: (data) => data.highlights.length > 0,
  },
  {
    id: 'climb',
    title: 'The climb',
    Component: ClimbSlide,
    show: (data) => climbed(data) || goodStanding(data),
  },
  { id: 'finish', title: 'Weekly finish', Component: FinishSlide, show: mostlyTopHalf },
  { id: 'margin', title: 'Line score', Component: LineScoreSlide, show: marginBeatPool },
  {
    id: 'bold',
    title: 'Replay',
    Component: ReplaySlide,
    show: (data) => data.lonelyHits.length > 0,
  },
  {
    id: 'heartbreak',
    title: 'Your teams',
    Component: TeamsHeadlineSlide,
    show: (data) => teamLines(data).length > 0,
  },
  {
    id: 'teams',
    title: 'Team by team',
    Component: TeamTableSlide,
    show: (data) => goodTeams(data).length > 0,
  },
  {
    id: 'only-you',
    title: 'Only you',
    Component: OnlyYouSlide,
    show: (data) => data.uniqueStats.length > 0,
  },
  { id: 'awards', title: 'Awards', Component: AwardsSlide, show: (data) => data.awards.length > 0 },
  { id: 'profit', title: 'Payout', Component: ProfitSlide, show: (data) => Boolean(data.profit) },
  { id: 'share', title: 'Game ball', Component: GameBallSlide },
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
