import { useMemo, useState } from 'react'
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

const NAVY = '#0B1F3A'
const CREAM = '#F4F1EA'
const GOLD = '#F2C230'
const CORAL = '#FF8A5B'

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
    <p className="text-sm font-semibold tracking-[0.08em] uppercase" style={{ color }}>
      {children}
    </p>
  )
}

function StatTile({ big, label }: { big: string; label: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-2xl p-4" style={{ background: NAVY, color: CREAM }}>
      <p className="tracking-tight text-3xl leading-none font-bold">{big}</p>
      <p className="text-sm leading-snug">{label}</p>
    </div>
  )
}

function IntroSlide({ data }: SlideProps) {
  return (
    <div className="flex h-full flex-col justify-center gap-4">
      <Kicker color={GOLD}>NFL Picks League · {data.season}</Kicker>
      <h2 className="tracking-tight text-5xl leading-[0.95] font-bold sm:text-6xl">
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
        <p className="tracking-tight text-7xl leading-none font-bold">
          {data.totalPoints.toLocaleString()}
        </p>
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
          <h2 className="text-4xl leading-none font-bold tracking-tight">
            {data.highlights.length === 1
              ? 'One thing you did better than most.'
              : `${data.highlights.length} things you did better than most.`}
          </h2>
          <ul className="flex flex-col gap-3">
            {data.highlights.map((highlight) => (
              <li key={highlight.key} className="rounded-2xl bg-white/10 p-4">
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
        <h2 className="text-4xl leading-none font-bold tracking-tight">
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
      <h2 className="tracking-tight text-4xl leading-none font-bold">
        {last && worst > last
          ? `From ${ordinal(worst)} to ${ordinal(last)}.`
          : last
            ? `${ordinal(last)} after Week ${data.lastWeekNumber}.`
            : 'Your season, week by week.'}
      </h2>
      <figure className="rounded-2xl bg-white/10 p-4">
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
              <Line type="monotone" dataKey="seasonRank" stroke={CREAM} strokeWidth={3} dot />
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
        <div
          className="flex flex-col gap-1 rounded-2xl p-5"
          style={{ background: GOLD, color: NAVY }}
        >
          <p className="text-xs font-extrabold tracking-[0.08em] uppercase">Your best week</p>
          <p className="tracking-tight text-5xl leading-none font-bold">{best.points} pts</p>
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
        <p className="tracking-tight text-6xl leading-none font-bold">
          {signed(data.marginScoreTotal)}
        </p>
        <p className="mt-2 text-base leading-snug opacity-90">
          Each pick adds its final margin times your confidence when it hits, and takes the same
          away when it misses.
          {data.marginScoreRank ? ` ${ordinal(data.marginScoreRank)} in the pool.` : ''}
        </p>
      </div>
      <figure className="rounded-2xl bg-white/10 p-4">
        <figcaption className="mb-2 text-sm font-semibold opacity-80">
          Bars: each week. Line: running total. Dashes: the pool's weekly average.
        </figcaption>
        <div className="h-52" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data.weeks} margin={{ top: 8, right: 8, bottom: 0, left: -10 }}>
              <CartesianGrid stroke="rgba(244,241,234,0.15)" vertical={false} />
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
          <p className="rounded-2xl bg-white/10 p-3">
            <span className="block font-bold">Best: Week {data.bestMarginWeek.weekNumber}</span>
            {signed(data.bestMarginWeek.marginScore)}
          </p>
        ) : null}
        {data.worstMarginWeek ? (
          <p className="rounded-2xl bg-white/10 p-3">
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
          <p className="tracking-tight text-8xl leading-[0.85] font-bold">{top.team}</p>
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
              style={{ borderColor: NAVY }}
            >
              <span className="font-extrabold">
                {hit.team} · Week {hit.weekNumber}
              </span>
              <span>{percent(hit.pickers, hit.gamePickers)}% of the pool</span>
            </p>
          ))}
        </div>
      ) : null}
      <div
        className="flex flex-col gap-1 rounded-2xl p-5"
        style={{ background: NAVY, color: CREAM }}
      >
        <p className="text-xs font-extrabold tracking-[0.08em] uppercase" style={{ color: CORAL }}>
          Big swings
        </p>
        <p className="tracking-tight text-4xl leading-none font-bold">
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
    <div className="flex flex-col gap-1 rounded-2xl bg-white/10 px-4 py-3">
      <p className="text-xs font-extrabold tracking-[0.08em] uppercase" style={{ color }}>
        {label}
      </p>
      <p className="tracking-tight text-2xl leading-tight font-bold">{team}</p>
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
          <h2 className="tracking-tight text-4xl leading-none font-bold">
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
        <h2 className="tracking-tight text-4xl leading-none font-bold">
          Not a single miss. Really?
        </h2>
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
          className="min-h-11 rounded-full border px-3 font-semibold aria-pressed:bg-white aria-pressed:text-[#123A63]"
        >
          Most picked
        </button>
        <button
          type="button"
          onClick={() => setSortBy('team')}
          aria-pressed={sortBy === 'team'}
          className="min-h-11 rounded-full border px-3 font-semibold aria-pressed:bg-white aria-pressed:text-[#123A63]"
        >
          A to Z
        </button>
      </div>
      <div className="max-h-[26rem] overflow-y-auto rounded-2xl bg-white/10">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Your record picking for and against each team</caption>
          <thead className="sticky top-0 bg-[#123A63]">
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
          <h2 className="text-5xl leading-[0.95] font-bold tracking-tight">{first.headline}</h2>
          <p className="mt-3 text-xl leading-snug font-semibold">{first.detail}</p>
        </div>
      ) : (
        <h2 className="text-4xl leading-none font-bold tracking-tight">
          Your picks lined up with somebody's every single time.
        </h2>
      )}
      {rest.length ? (
        <ul className="flex flex-col gap-3">
          {rest.slice(0, 3).map((stat) => (
            <li
              key={stat.key}
              className="rounded-2xl p-4"
              style={{ background: NAVY, color: CREAM }}
            >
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
      <h2 className="tracking-tight text-4xl leading-none font-bold">Who owned {data.season}</h2>
      <ul className="flex flex-col gap-3">
        {data.awards.map((award) => (
          <li
            key={award.key}
            className="rounded-2xl p-4"
            style={{
              background: award.memberId === data.memberId ? GOLD : NAVY,
              color: award.memberId === data.memberId ? NAVY : CREAM,
            }}
          >
            <p className="text-xs font-extrabold tracking-[0.08em] uppercase">{award.title}</p>
            <p className="tracking-tight text-2xl leading-tight font-bold">
              {award.memberId === data.memberId ? 'You!' : award.memberName}
            </p>
            <p className="text-sm">{award.value}</p>
          </li>
        ))}
      </ul>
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

// Draws the share card on a canvas and saves it as a PNG; no extra library needed.
function saveShareImage(data: Wrapped): boolean {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1350
  const ctx = canvas.getContext('2d')
  if (!ctx) return false
  ctx.fillStyle = NAVY
  ctx.fillRect(0, 0, 1080, 1350)
  ctx.fillStyle = CREAM
  ctx.beginPath()
  ctx.roundRect(72, 72, 936, 1206, 48)
  ctx.fill()
  ctx.fillStyle = NAVY
  ctx.font = '800 34px Inter, sans-serif'
  ctx.fillText(`${data.memberName.toUpperCase()} · ${data.season} SEASON WRAPPED`, 128, 170, 824)
  ctx.font = '500 32px Inter, sans-serif'
  ctx.fillText("Pick'em personality", 128, 260)
  ctx.font = '700 84px Inter, system-ui, sans-serif'
  ctx.fillText(data.persona.title, 128, 350, 824)
  ctx.font = '400 32px Inter, sans-serif'
  ctx.fillText(data.persona.reason, 128, 410, 824)
  let y = 520
  for (const [label, value] of shareRows(data)) {
    ctx.fillStyle = 'rgba(11,31,58,0.2)'
    ctx.fillRect(128, y - 52, 824, 2)
    ctx.fillStyle = NAVY
    ctx.font = '400 36px Inter, sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(label, 128, y)
    ctx.font = '800 36px Inter, sans-serif'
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

function ShareSlide({ data }: SlideProps) {
  const [saveFailed, setSaveFailed] = useState(false)
  return (
    <div className="flex flex-col gap-5">
      <div
        className="flex flex-col gap-3 rounded-3xl p-6"
        style={{ background: CREAM, color: NAVY }}
      >
        <p className="text-xs font-extrabold tracking-[0.08em] uppercase">
          {data.memberName} · {data.season} season wrapped
        </p>
        <div>
          <p className="text-sm">Your pick'em personality</p>
          <p className="tracking-tight text-4xl leading-none font-bold">{data.persona.title}</p>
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
        className="flex min-h-12 items-center justify-center gap-2 rounded-full font-extrabold"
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
  { id: 'numbers', title: 'Season in numbers', bg: GOLD, fg: NAVY, Component: NumbersSlide },
  {
    id: 'beat-the-pool',
    title: 'Where you beat the pool',
    bg: '#123A63',
    fg: CREAM,
    Component: BeatThePoolSlide,
  },
  { id: 'climb', title: 'Your climb', bg: '#123A63', fg: CREAM, Component: ClimbSlide },
  { id: 'margin', title: 'Margin score', bg: '#1E4D3A', fg: CREAM, Component: MarginSlide },
  { id: 'bold', title: 'Loneliest calls', bg: CORAL, fg: NAVY, Component: BoldSlide },
  {
    id: 'heartbreak',
    title: 'The one that hurt',
    bg: '#2A1B3D',
    fg: CREAM,
    Component: HeartbreakSlide,
  },
  { id: 'teams', title: 'Team by team', bg: '#123A63', fg: CREAM, Component: TeamsSlide },
  { id: 'only-you', title: 'Only you', bg: '#7BD389', fg: NAVY, Component: OnlyYouSlide },
  { id: 'awards', title: "Pool's awards", bg: GOLD, fg: NAVY, Component: AwardsSlide },
  { id: 'share', title: 'Share card', bg: NAVY, fg: CREAM, Component: ShareSlide },
]

export function WrappedView({ data }: SlideProps) {
  const [index, setIndex] = useState(0)
  const slide = SLIDES[index]
  const { Component } = slide
  const isFirst = index === 0
  const isLast = index === SLIDES.length - 1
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
        className="flex min-h-[44rem] flex-col gap-6 overflow-hidden rounded-3xl px-6 pt-6 pb-8 font-sans"
        style={{ background: slide.bg, color: slide.fg }}
      >
        <div className="flex gap-1.5" aria-hidden="true">
          {SLIDES.map((item, itemIndex) => (
            <div
              key={item.id}
              className="h-1 flex-1 rounded-full"
              style={{ background: slide.fg, opacity: itemIndex <= index ? 1 : 0.3 }}
            />
          ))}
        </div>
        <div
          role="group"
          aria-roledescription="slide"
          aria-label={`${index + 1} of ${SLIDES.length}: ${slide.title}`}
          className="flex flex-1 flex-col"
        >
          <Component data={data} />
        </div>
      </div>
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setIndex(index - 1)}
          disabled={isFirst}
          className="flex min-h-11 items-center gap-1 rounded-full px-4 font-semibold text-ink disabled:opacity-40 dark:text-night-ink"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          Back
        </button>
        <p className="text-sm text-ink-muted dark:text-night-muted" aria-live="polite">
          {index + 1} of {SLIDES.length}
        </p>
        {isLast ? (
          <Link
            to="/"
            className="flex min-h-11 items-center gap-1 rounded-full bg-primary px-4 font-semibold text-white"
          >
            Done
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => setIndex(index + 1)}
            className="flex min-h-11 items-center gap-1 rounded-full bg-primary px-4 font-semibold text-white"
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
