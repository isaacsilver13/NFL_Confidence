import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ApiError } from '@/api/client'
import { fetchMyWrapped } from '@/api/wrapped'
import type { Wrapped, WrappedTeam } from '@/types/wrapped'
import './WrappedPage.css'

// Broadcast look: TV score graphics in near-black navy, signal yellow and white.
const NAVY = '#0E1420'
const PANEL = '#1B2436'
const CREAM = '#FFFFFF'
const GOLD = '#FFD21F'
const CORAL = '#FF6B4A'
const FONT_HREF =
  'https://fonts.googleapis.com/css2?family=Barlow+Condensed:ital,wght@0,600;1,800&family=Barlow:wght@500;700&display=swap'

function ordinal(value: number): string {
  const tens = value % 100
  if (tens >= 11 && tens <= 13) return `${value}th`
  return `${value}${{ 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] ?? 'th'}`
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

function signed(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toLocaleString()}`
}

function record(wins: number, losses: number): string {
  return `${wins}-${losses}`
}

function percent(hits: number, picks: number): number {
  return picks ? Math.round((100 * hits) / picks) : 0
}

interface SlideProps {
  data: Wrapped
}

function Kicker({ children, color }: { children: React.ReactNode; color?: string }) {
  return (
    <p className="wr-label text-base" style={{ color: color ?? GOLD }}>
      {children}
    </p>
  )
}

function StatTile({ big, label }: { big: string; label: string }) {
  return (
    <div className="flex flex-col gap-1 p-4" style={{ background: PANEL, color: CREAM }}>
      <p className="wr-display text-4xl leading-none">{big}</p>
      <p className="text-sm leading-snug">{label}</p>
    </div>
  )
}

function IntroSlide({ data }: SlideProps) {
  return (
    <div className="flex h-full flex-col justify-center gap-4">
      <Kicker color={GOLD}>NFL Picks League · {data.season}</Kicker>
      <h2 className="wr-display text-5xl leading-[0.95] sm:text-6xl">
        {data.memberName.split(' ')[0]}, your season, wrapped.
      </h2>
      <p className="max-w-sm text-lg leading-snug">
        {plural(data.weeksPlayed, 'week')}. {data.correctPicks + data.incorrectPicks} picks decided.
        Every confidence point you put on the line, through Week {data.lastWeekNumber}.
      </p>
    </div>
  )
}

function NumbersSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-col gap-6">
      <Kicker>Your season in numbers</Kicker>
      <div>
        <p className="wr-display text-7xl leading-none">{data.totalPoints.toLocaleString()}</p>
        <p className="text-xl font-semibold">points through Week {data.lastWeekNumber}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <StatTile
          big={data.seasonRank ? ordinal(data.seasonRank) : 'Unranked'}
          label={`of ${data.memberCount} in the standings`}
        />
        <StatTile
          big={record(data.correctPicks, data.incorrectPicks)}
          label={`picks right, ${percent(data.correctPicks, data.correctPicks + data.incorrectPicks)}%`}
        />
        <StatTile
          big={String(Math.round(data.averagePoints))}
          label={`points a week, the pool averaged ${Math.round(data.poolAveragePoints)}`}
        />
        <StatTile
          big={String(data.topThreeWeeks)}
          label={`top 3 weeks, ${plural(data.weeklyWins, 'weekly win')}`}
        />
      </div>
      <p className="text-lg leading-snug font-semibold">
        You beat the pool's average score in {data.weeksAbovePoolAverage} of your{' '}
        {plural(data.weeksPlayed, 'week')}.
      </p>
    </div>
  )
}

function BeatThePoolSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-col gap-4">
      <Kicker color={GOLD}>Where you beat the pool</Kicker>
      {data.highlights.length ? (
        <>
          <h2 className="wr-display text-4xl leading-none">
            {data.highlights.length === 1
              ? 'One thing you did better than most.'
              : `${data.highlights.length} things you did better than most.`}
          </h2>
          <ul className="flex flex-col gap-3">
            {data.highlights.map((highlight) => (
              <li key={highlight.key} className="bg-[#1B2436] p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-lg leading-tight font-bold">{highlight.title}</p>
                  <p className="shrink-0 text-sm font-semibold" style={{ color: GOLD }}>
                    {highlight.tied ? 'Tied ' : ''}
                    {ordinal(highlight.rank)} of {highlight.fieldSize}
                  </p>
                </div>
                <p className="mt-1 text-base">
                  You <span className="font-extrabold">{highlight.value}</span> · Pool average{' '}
                  {highlight.poolValue}
                </p>
                <p className="mt-1 text-xs opacity-80">{highlight.detail}</p>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <h2 className="wr-display text-4xl leading-none">
          Next season is yours. Play more weeks and this page fills up.
        </h2>
      )}
    </div>
  )
}

function ClimbSlide({ data }: SlideProps) {
  const ranks = data.weeks.filter((week) => week.seasonRank !== null)
  const worst = Math.max(...ranks.map((week) => week.seasonRank ?? 0), 1)
  const last = ranks.at(-1)?.seasonRank
  const best = data.bestWeek
  return (
    <div className="flex flex-col gap-5">
      <Kicker color={GOLD}>Your climb</Kicker>
      <h2 className="wr-display text-4xl leading-none">
        {last && worst > last
          ? `From ${ordinal(worst)} to ${ordinal(last)}.`
          : last
            ? `${ordinal(last)} after Week ${data.lastWeekNumber}.`
            : 'Your season, week by week.'}
      </h2>
      <figure className="bg-[#1B2436] p-4">
        <figcaption className="mb-2 text-sm font-semibold opacity-80">
          Your place in the standings, week by week
        </figcaption>
        <div className="h-44" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={ranks} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
              <XAxis dataKey="weekNumber" stroke={CREAM} tickLine={false} fontSize={12} />
              <YAxis
                reversed
                allowDecimals={false}
                domain={[1, 'dataMax']}
                stroke={CREAM}
                tickLine={false}
                fontSize={12}
              />
              <Tooltip
                formatter={(value) => [`${ordinal(Number(value))}`, 'Place']}
                labelFormatter={(week) => `Week ${week}`}
              />
              <Line type="linear" dataKey="seasonRank" stroke={GOLD} strokeWidth={4} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="sr-only">
          {ranks
            .map((week) => `Week ${week.weekNumber}: ${ordinal(week.seasonRank ?? 0)}`)
            .join(', ')}
        </p>
      </figure>
      {best ? (
        <div className="flex flex-col gap-1 p-5" style={{ background: GOLD, color: NAVY }}>
          <p className="text-xs font-extrabold tracking-[0.08em] uppercase">Your best week</p>
          <p className="wr-display text-5xl leading-none">{best.points} pts</p>
          <p className="text-base leading-snug">
            Week {best.weekNumber}
            {best.weeklyRank ? `, ${ordinal(best.weeklyRank)} of ${best.fieldSize}` : ''}. The pool
            averaged {Math.round(best.poolAveragePoints)}.
          </p>
        </div>
      ) : null}
    </div>
  )
}

function MarginSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-col gap-5">
      <Kicker color={GOLD}>Your margin score</Kicker>
      <div>
        <p className="wr-display text-6xl leading-none">{signed(data.marginScoreTotal)}</p>
        <p className="mt-2 text-base leading-snug opacity-90">
          Each pick adds its final margin times your confidence when it hits, and takes the same
          away when it misses.
          {data.marginScoreRank ? ` ${ordinal(data.marginScoreRank)} in the pool.` : ''}
        </p>
      </div>
      <figure className="bg-[#1B2436] p-4">
        <figcaption className="mb-2 text-sm font-semibold opacity-80">
          Bars: each week. Line: running total. Dashes: the pool's weekly average.
        </figcaption>
        <div className="h-52" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data.weeks} margin={{ top: 8, right: 8, bottom: 0, left: -10 }}>
              <CartesianGrid stroke="rgba(255,255,255,0.12)" vertical={false} />
              <XAxis dataKey="weekNumber" stroke={CREAM} tickLine={false} fontSize={12} />
              <YAxis yAxisId="week" stroke={CREAM} tickLine={false} fontSize={12} />
              <YAxis yAxisId="total" orientation="right" hide />
              <ReferenceLine yAxisId="week" y={0} stroke={CREAM} />
              <Tooltip labelFormatter={(week) => `Week ${week}`} />
              <Bar yAxisId="week" dataKey="marginScore" name="This week" fill={GOLD} />
              <Line
                yAxisId="week"
                dataKey="poolAverageMarginScore"
                name="Pool average"
                stroke={CORAL}
                strokeDasharray="4 4"
                dot={false}
              />
              <Line
                yAxisId="total"
                dataKey="cumulativeMarginScore"
                name="Running total"
                stroke={CREAM}
                strokeWidth={3}
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="sr-only">
          {data.weeks
            .map((week) => `Week ${week.weekNumber}: ${signed(week.marginScore)}`)
            .join(', ')}
        </p>
      </figure>
      <div className="grid grid-cols-2 gap-3 text-sm">
        {data.bestMarginWeek ? (
          <p className="bg-[#1B2436] p-3">
            <span className="block font-bold">Best: Week {data.bestMarginWeek.weekNumber}</span>
            {signed(data.bestMarginWeek.marginScore)}
          </p>
        ) : null}
        {data.worstMarginWeek ? (
          <p className="bg-[#1B2436] p-3">
            <span className="block font-bold">Worst: Week {data.worstMarginWeek.weekNumber}</span>
            {signed(data.worstMarginWeek.marginScore)}
          </p>
        ) : null}
      </div>
    </div>
  )
}

function BoldSlide({ data }: SlideProps) {
  const top = data.lonelyHits[0]
  return (
    <div className="flex flex-col gap-5">
      <Kicker>Your loneliest call</Kicker>
      {top ? (
        <div>
          <p className="wr-display text-8xl leading-[0.85]">{top.team}</p>
          <p className="mt-3 text-xl leading-snug font-semibold">
            Week {top.weekNumber}.{' '}
            {top.pickers === 1
              ? `Only you, of ${top.gamePickers}, took them over ${top.opponent}.`
              : `${top.pickers} of ${top.gamePickers} took them over ${top.opponent}.`}{' '}
            They won.
          </p>
        </div>
      ) : (
        <p className="text-xl font-semibold">
          You went with the room all season. No wins that most of the pool picked against.
        </p>
      )}
      {data.lonelyHits.length > 1 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-extrabold tracking-[0.08em] uppercase">
            {plural(data.lonelyHitCount, 'win')} against the room
          </p>
          {data.lonelyHits.map((hit) => (
            <p
              key={`${hit.weekNumber}-${hit.team}`}
              className="flex justify-between border-t-2 pt-2 text-base"
              style={{ borderColor: 'rgba(255,255,255,0.2)' }}
            >
              <span className="font-extrabold">
                {hit.team} · Week {hit.weekNumber}
              </span>
              <span>{percent(hit.pickers, hit.gamePickers)}% of the pool</span>
            </p>
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-1 p-5" style={{ background: PANEL, color: CREAM }}>
        <p className="text-xs font-extrabold tracking-[0.08em] uppercase" style={{ color: GOLD }}>
          Big swings
        </p>
        <p className="wr-display text-4xl leading-none">
          {data.bigSwingHits} of {data.bigSwingPicks}
        </p>
        <p className="text-base leading-snug">
          Your top 3 confidence picks each week that hit. The pool hit{' '}
          {Math.round(data.poolBigSwingHitRate * 100)}% of theirs.
        </p>
      </div>
    </div>
  )
}

function TeamCard({
  label,
  team,
  line,
  color,
}: {
  label: string
  team: string
  line: string
  color: string
}) {
  return (
    <div className="flex flex-col gap-1 bg-[#1B2436] px-4 py-3">
      <p className="text-xs font-extrabold tracking-[0.08em] uppercase" style={{ color }}>
        {label}
      </p>
      <p className="wr-display text-2xl leading-tight">{team}</p>
      <p className="text-sm opacity-90">{line}</p>
    </div>
  )
}

function HeartbreakSlide({ data }: SlideProps) {
  const [worst, ...others] = data.biggestMisses
  return (
    <div className="flex flex-col gap-5">
      <Kicker color={CORAL}>The one that hurt</Kicker>
      {worst ? (
        <div>
          <h2 className="wr-display text-4xl leading-none">
            {worst.confidence} points on {worst.team}. Week {worst.weekNumber}. Gone.
          </h2>
          {others.length ? (
            <p className="mt-2 text-base opacity-90">
              Then{' '}
              {others
                .map((miss) => `${miss.confidence} on ${miss.team} in Week ${miss.weekNumber}`)
                .join(', and ')}
              .
            </p>
          ) : null}
        </div>
      ) : (
        <h2 className="wr-display text-4xl leading-none">Not a single miss. Really?</h2>
      )}
      <div className="flex flex-col gap-3">
        {data.mostPickedTeam ? (
          <TeamCard
            label="Ride or die"
            team={data.mostPickedTeam.team}
            line={`${plural(data.mostPickedTeam.pickedFor, 'pick')}, ${record(data.mostPickedTeam.winsFor, data.mostPickedTeam.lossesFor)}`}
            color={GOLD}
          />
        ) : null}
        {data.bestTeam ? (
          <TeamCard
            label="Paid you most"
            team={`${data.bestTeam.team} +${data.bestTeam.pointsEarned}`}
            line="Points earned picking them."
            color="#7BD389"
          />
        ) : null}
        {data.worstTeam && data.worstTeam.pointsLost > 0 ? (
          <TeamCard
            label="Burned you most"
            team={`${data.worstTeam.team} −${data.worstTeam.pointsLost}`}
            line="Points lost when they let you down."
            color={CORAL}
          />
        ) : null}
      </div>
    </div>
  )
}

function TeamsSlide({ data }: SlideProps) {
  const [sortBy, setSortBy] = useState<'picks' | 'team'>('picks')
  const teams = useMemo(
    () =>
      [...data.teams].sort((a: WrappedTeam, b: WrappedTeam) =>
        sortBy === 'team'
          ? a.team.localeCompare(b.team)
          : b.pickedFor + b.pickedAgainst - (a.pickedFor + a.pickedAgainst) ||
            a.team.localeCompare(b.team),
      ),
    [data.teams, sortBy],
  )
  return (
    <div className="flex flex-col gap-4">
      <Kicker color={GOLD}>Team by team</Kicker>
      <p className="text-base leading-snug">
        How your picks went when you took each team, and when you picked against them.
      </p>
      <div className="flex gap-2 text-sm">
        <button
          type="button"
          onClick={() => setSortBy('picks')}
          aria-pressed={sortBy === 'picks'}
          className="min-h-11 rounded-full border px-3 font-semibold aria-pressed:border-[#FFD21F] aria-pressed:bg-[#FFD21F] aria-pressed:text-[#0E1420]"
        >
          Most picked
        </button>
        <button
          type="button"
          onClick={() => setSortBy('team')}
          aria-pressed={sortBy === 'team'}
          className="min-h-11 rounded-full border px-3 font-semibold aria-pressed:border-[#FFD21F] aria-pressed:bg-[#FFD21F] aria-pressed:text-[#0E1420]"
        >
          A to Z
        </button>
      </div>
      <div className="max-h-[26rem] overflow-y-auto bg-[#1B2436]">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Your record picking for and against each team</caption>
          <thead className="wr-label sticky top-0 bg-[#0E1420] text-[#FFD21F]">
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
            {teams.map((team) => (
              <tr key={team.team} className="border-t border-white/10">
                <th scope="row" className="px-3 py-2 font-bold">
                  {team.team}
                </th>
                <td className="px-3 py-2">
                  {team.pickedFor ? record(team.winsFor, team.lossesFor) : '–'}
                </td>
                <td className="px-3 py-2">
                  {team.pickedAgainst ? record(team.winsAgainst, team.lossesAgainst) : '–'}
                </td>
                <td className="px-3 py-2 text-right">
                  {team.pickedFor ? signed(team.pointsEarned - team.pointsLost) : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs opacity-80">
        Records are your picks' wins and losses; ties count as neither. Points are points earned
        minus points lost on picks of that team.
      </p>
    </div>
  )
}

function OnlyYouSlide({ data }: SlideProps) {
  const [first, ...rest] = data.uniqueStats
  return (
    <div className="flex flex-col gap-5">
      <Kicker color={NAVY}>Only you</Kicker>
      {first ? (
        <div>
          <h2 className="wr-display text-5xl leading-[0.95]">{first.headline}</h2>
          <p className="mt-3 text-xl leading-snug font-semibold">{first.detail}</p>
        </div>
      ) : (
        <h2 className="wr-display text-4xl leading-none">
          Your picks lined up with somebody's every single time.
        </h2>
      )}
      {rest.length ? (
        <ul className="flex flex-col gap-3">
          {rest.slice(0, 3).map((stat) => (
            <li key={stat.key} className="p-4" style={{ background: NAVY, color: CREAM }}>
              <p className="text-lg leading-tight font-bold">{stat.headline}</p>
              <p className="mt-1 text-sm">{stat.detail}</p>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-sm">Nobody else in the pool can say this.</p>
    </div>
  )
}

function AwardsSlide({ data }: SlideProps) {
  return (
    <div className="flex flex-col gap-4">
      <Kicker>The pool's awards</Kicker>
      <h2 className="wr-display text-4xl leading-none">Who owned {data.season}</h2>
      <ul className="flex flex-col gap-3">
        {data.awards.map((award) => (
          <li
            key={award.key}
            className="p-4"
            style={{
              background: award.memberId === data.memberId ? GOLD : PANEL,
              color: award.memberId === data.memberId ? NAVY : CREAM,
            }}
          >
            <p className="text-xs font-extrabold tracking-[0.08em] uppercase">{award.title}</p>
            <p className="wr-display text-2xl leading-tight">
              {award.memberId === data.memberId ? 'You!' : award.memberName}
            </p>
            <p className="text-sm">{award.value}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString(undefined, {
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  })}`
}

function ProfitSlide({ data }: SlideProps) {
  const profit = data.profit
  if (!profit) return null
  return (
    <div className="flex flex-col gap-5">
      <Kicker color={NAVY}>You came out ahead</Kicker>
      <div>
        <p className="wr-display text-7xl leading-none">+{dollars(profit.netCents)}</p>
        <p className="mt-2 text-lg font-semibold">
          {dollars(profit.winningsCents)} won in weekly pots, minus {dollars(profit.buyInsCents)} in
          buy-ins.
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {profit.paidWeeks.map((week) => (
          <li
            key={`${week.weekNumber}-${week.place}`}
            className="flex justify-between border-t-2 pt-2 text-base"
            style={{ borderColor: NAVY }}
          >
            <span className="font-extrabold">
              Week {week.weekNumber} · {ordinal(week.place)}
            </span>
            <span>{dollars(week.cents)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs">Regular-season weekly pots only. The playoff pool isn't included.</p>
    </div>
  )
}

function shareRows(data: Wrapped): [string, string][] {
  const rows: [string, string][] = [
    ['Points', data.totalPoints.toLocaleString()],
    [
      'Standing',
      data.seasonRank ? `${ordinal(data.seasonRank)} of ${data.memberCount}` : 'Unranked',
    ],
    ['Record', record(data.correctPicks, data.incorrectPicks)],
    ['Margin score', signed(data.marginScoreTotal)],
  ]
  if (data.bestWeek)
    rows.push(['Best week', `Week ${data.bestWeek.weekNumber}, ${data.bestWeek.points}`])
  if (data.lonelyHits[0])
    rows.push([
      'Loneliest win',
      `${data.lonelyHits[0].team}, ${data.lonelyHits[0].pickers} of ${data.lonelyHits[0].gamePickers}`,
    ])
  if (data.mostPickedTeam) rows.push(['Ride or die', data.mostPickedTeam.team])
  return rows
}

const DISPLAY_FONT = '"Barlow Condensed", "Arial Narrow", sans-serif'
const BODY_FONT = 'Barlow, "Helvetica Neue", Arial, sans-serif'

// Draws the share card on a canvas and saves it as a PNG; no extra library needed.
function saveShareImage(data: Wrapped): boolean {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1350
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  ctx.fillStyle = NAVY
  ctx.fillRect(0, 0, 1080, 1350)
  // Slanted signal-yellow tag, like a score bug on a broadcast.
  ctx.fillStyle = GOLD
  ctx.beginPath()
  ctx.moveTo(96, 88)
  ctx.lineTo(760, 88)
  ctx.lineTo(736, 152)
  ctx.lineTo(72, 152)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = NAVY
  ctx.font = `italic 800 40px ${DISPLAY_FONT}`
  ctx.fillText(`${data.season} SEASON WRAPPED`, 112, 136, 600)
  ctx.fillStyle = CREAM
  ctx.fillRect(72, 200, 936, 1078)
  ctx.fillStyle = NAVY
  ctx.font = `600 34px ${DISPLAY_FONT}`
  ctx.fillText(`${data.memberName.toUpperCase()} · SCOUTING REPORT`, 128, 290, 824)
  ctx.font = `italic 800 112px ${DISPLAY_FONT}`
  ctx.fillText(data.persona.title.toUpperCase(), 128, 410, 824)
  ctx.font = `500 32px ${BODY_FONT}`
  ctx.fillText(data.persona.reason, 128, 470, 824)
  let y = 580
  for (const [label, value] of shareRows(data)) {
    ctx.fillStyle = 'rgba(14,20,32,0.2)'
    ctx.fillRect(128, y - 52, 824, 2)
    ctx.fillStyle = NAVY
    ctx.font = `500 34px ${BODY_FONT}`
    ctx.textAlign = 'left'
    ctx.fillText(label, 128, y)
    ctx.font = `italic 800 44px ${DISPLAY_FONT}`
    ctx.textAlign = 'right'
    ctx.fillText(value, 952, y)
    y += 92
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

function ShareSlide({ data }: SlideProps) {
  const [saveFailed, setSaveFailed] = useState(false)
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 p-6" style={{ background: CREAM, color: NAVY }}>
        <p className="text-xs font-extrabold tracking-[0.08em] uppercase">
          {data.memberName} · {data.season} season wrapped
        </p>
        <div>
          <p className="wr-label text-sm">Your pick'em personality</p>
          <p className="wr-display text-4xl leading-none">{data.persona.title}</p>
          <p className="mt-1 text-sm">{data.persona.reason}</p>
        </div>
        <dl className="flex flex-col gap-2">
          {shareRows(data).map(([label, value]) => (
            <div key={label} className="flex justify-between border-t border-black/15 pt-2">
              <dt>{label}</dt>
              <dd className="font-extrabold">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <button
        type="button"
        onClick={() => setSaveFailed(!saveShareImage(data))}
        className="wr-display flex min-h-12 items-center justify-center gap-2 text-xl"
        style={{ background: GOLD, color: NAVY }}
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

const SLIDES: {
  id: string
  title: string
  bg: string
  fg: string
  Component: (props: SlideProps) => React.ReactNode
}[] = [
  { id: 'intro', title: 'Intro', bg: NAVY, fg: CREAM, Component: IntroSlide },
  { id: 'numbers', title: 'Season in numbers', bg: NAVY, fg: CREAM, Component: NumbersSlide },
  {
    id: 'beat-the-pool',
    title: 'Where you beat the pool',
    bg: NAVY,
    fg: CREAM,
    Component: BeatThePoolSlide,
  },
  { id: 'climb', title: 'Your climb', bg: NAVY, fg: CREAM, Component: ClimbSlide },
  { id: 'margin', title: 'Margin score', bg: NAVY, fg: CREAM, Component: MarginSlide },
  { id: 'bold', title: 'Loneliest calls', bg: NAVY, fg: CREAM, Component: BoldSlide },
  {
    id: 'heartbreak',
    title: 'The one that hurt',
    bg: NAVY,
    fg: CREAM,
    Component: HeartbreakSlide,
  },
  { id: 'teams', title: 'Team by team', bg: NAVY, fg: CREAM, Component: TeamsSlide },
  { id: 'only-you', title: 'Only you', bg: GOLD, fg: NAVY, Component: OnlyYouSlide },
  { id: 'awards', title: "Pool's awards", bg: NAVY, fg: CREAM, Component: AwardsSlide },
  { id: 'profit', title: 'You came out ahead', bg: GOLD, fg: NAVY, Component: ProfitSlide },
  { id: 'share', title: 'Share card', bg: NAVY, fg: CREAM, Component: ShareSlide },
]

// Adds the Barlow fonts once, without holding up the page; the fallbacks show until they load.
function loadBroadcastFonts() {
  if (document.querySelector(`link[href="${FONT_HREF}"]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = FONT_HREF
  document.head.appendChild(link)
}

// Matches the wipe animation's length in WrappedPage.css.
const WIPE_MS = 650

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

// A tap or swipe on the slide moves the show, except on controls and the team table.
const KEEPS_ITS_OWN_TAPS = 'a, button, input, select, textarea, table'

export function WrappedView({ data }: SlideProps) {
  const [index, setIndex] = useState(0)
  // The profit slide only exists for members who came out ahead.
  const slides = useMemo(
    () => SLIDES.filter((item) => item.id !== 'profit' || data.profit),
    [data.profit],
  )
  const [leaving, setLeaving] = useState<{ index: number; forward: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(loadBroadcastFonts, [])

  const go = (next: number) => {
    if (next < 0 || next >= slides.length || next === index) return
    window.clearTimeout(timer.current)
    if (prefersReducedMotion()) {
      setLeaving(null)
    } else {
      setLeaving({ index, forward: next > index })
      timer.current = window.setTimeout(() => setLeaving(null), WIPE_MS)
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
        className="wr-stage relative h-[min(46rem,calc(100dvh-9rem))] min-h-[36rem] overflow-hidden"
        style={{ background: NAVY, touchAction: 'pan-y' }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        {shown.map((slideIndex) => {
          const slide = slides[slideIndex]
          const isCurrent = slideIndex === index
          let motion = 'wr-still'
          if (leaving) {
            if (isCurrent) motion = leaving.forward ? 'wr-wipe-in' : 'wr-under'
            else motion = leaving.forward ? 'wr-under' : 'wr-wipe-out'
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
              className={`${motion} absolute inset-0 flex flex-col overflow-y-auto px-6 pt-14 pb-8`}
              style={{
                background: slide.bg,
                color: slide.fg,
                zIndex: motion === 'wr-under' ? 1 : 2,
              }}
            >
              <div className={`flex flex-1 flex-col ${isCurrent ? 'wr-enter' : ''}`}>
                <Component data={data} />
              </div>
            </div>
          )
        })}
        <div className="absolute top-5 right-6 left-6 z-10 flex gap-1" aria-hidden="true">
          {slides.map((item, itemIndex) => (
            <div
              key={item.id}
              className="h-1.5 flex-1 -skew-x-[20deg]"
              style={{ background: current.fg, opacity: itemIndex <= index ? 1 : 0.25 }}
            />
          ))}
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
            className="flex min-h-11 items-center gap-1 px-5 font-bold"
            style={{ background: GOLD, color: NAVY }}
          >
            Done
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => go(index + 1)}
            className="flex min-h-11 items-center gap-1 px-5 font-bold"
            style={{ background: GOLD, color: NAVY }}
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
