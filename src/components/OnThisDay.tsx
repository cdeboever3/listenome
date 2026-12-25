import { ArtworkContext, CoverStrip } from './Cover.tsx'
import type { CoverAlbum } from './Cover.tsx'
import { ArrowUpRight, ArrowLeft, ArrowRight, Shuffle } from 'lucide-react'
import { useContext, useMemo } from 'react'
import { civilKey, DAY_MS, localDay, parseCivilDate } from '../analytics/calendar.ts'
import { anniversaryOptions, memoriesOnDate } from '../analytics/temporal.ts'
import type { History, Query } from '../domain/model.ts'
import type { ArtworkProvider } from '../data/artwork.ts'
import type { ExplorerNavigation } from '../app/explorer.ts'
import { amount, count, day } from '../app/format.ts'
import { ArchiveLink } from './PeriodLinks.tsx'
import { coverageLabel, DataDetails } from './Quality.tsx'
import { listeningIndex } from '../analytics/listeningIndex.ts'
import { listeningInsights, selectedInsight } from '../analytics/insights.ts'
import { evidenceText, insightText, windowLabel } from '../app/insightText.ts'
import type { Insight } from '../domain/insight.ts'

const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const monthDayName = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
export const memoryDateName = (key: string) => monthDayName.format(parseCivilDate('2000-' + key))

type ListeningIndex = ReturnType<typeof listeningIndex>

/**
 * Resolve strictly observation-matched artwork for a memory:
 * - Album story: that exact album's cover if available.
 * - Track story: the played track's named album cover if available.
 * - Artist story / recurrence: up to 3 covered named albums actually played by that artist
 *   inside the memory's exact evidence window(s), never unrelated albums from other periods.
 */
function memoryArtwork(
  insight: Insight,
  index: ListeningIndex,
  trackAlbumById: ReadonlyMap<string, CoverAlbum>,
  provider: ArtworkProvider,
): CoverAlbum[] {
  const { subject, artist, windows } = insight
  if (subject.kind === 'album') {
    return provider.lookup(subject.id) ? [subject] : []
  }
  if (subject.kind === 'track') {
    const album = trackAlbumById.get(subject.id)
    return album && provider.lookup(album.id) ? [album] : []
  }
  const albumPlays = new Map<string, number>()
  for (const w of windows) {
    const from = Math.max(0, index.offset(w.startDate))
    const to = Math.min(index.days.length, index.offset(w.endDate))
    for (let i = from; i < to; i++) {
      const dayEntry = index.days[i]
      if (!dayEntry?.plays) continue
      for (const [track, plays] of dayEntry.tracks) {
        if (track.artistId !== artist.id) continue
        const albumName = index.catalog.albumNames.get(track.albumId)
        if (!albumName || albumName === 'Unknown album') continue
        if (!provider.lookup(track.albumId)) continue
        albumPlays.set(track.albumId, (albumPlays.get(track.albumId) ?? 0) + plays)
      }
    }
  }
  return [...albumPlays.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([id]) => ({ id, name: index.catalog.albumNames.get(id) ?? '' }))
}

type StoryProps = {
  insight: Insight
  nav: ExplorerNavigation
  artwork: readonly CoverAlbum[]
}

function Story({ insight, nav, artwork, context = false, related = false }: StoryProps & { context?: boolean; related?: boolean }) {
  const { subject, artist, targetDate, anchor, type, baseline } = insight
  const key = anchor + ':' + type
  const scope = context ? insight.windows[0] : undefined
  const period = context ? null : { scale: 'day' as const, key: targetDate }
  return <div className={context ? 'story nearby' : 'story'}>
    {!related && artwork.length > 0 && <CoverStrip albums={artwork} />}
    <div>
      {scope && <p className="window-label">{related ?
        <ArchiveLink nav={nav} area="library" scope={scope} entity={subject} focusKey={key}
          label={artist.name + ' · ' + windowLabel(scope)}>{windowLabel(scope)} ↗</ArchiveLink>
        : windowLabel(scope)}</p>}
      {!related && <h4><ArchiveLink nav={nav} area="library" scope={scope} period={period} entity={subject} focusKey={key}>
        {subject.name}
      </ArchiveLink>
      {subject.kind !== 'artist' && <small> by <ArchiveLink nav={nav} area="library" period={period}
        entity={{ kind: 'artist', id: artist.id }} focusKey={key + ':credit'}>{artist.name}</ArchiveLink></small>}</h4>}
      <p className="memory-note">{insightText(insight)}
        {type === 'return' && baseline && <> <ArchiveLink nav={nav} area="history"
          period={{ scale: 'day', key: baseline.startDate }} focusKey={key + ':previous'}>{day(baseline.startDate)}</ArchiveLink></>}
      </p>
    </div>
  </div>
}

function Recurrence({ insight, nav, artwork }: StoryProps) {
  const { subject, windows, baseline } = insight
  return <aside className="recurrence" aria-label="Across the years">
    <div className="recurrence-head">
      {artwork.length > 0 && <CoverStrip albums={artwork} className="recurrence-art" />}
      <div>
        <p className="window-label">{insight.type === 'seasonal' ? 'Around this date' : 'On this date'}</p>
        <h3><ArchiveLink nav={nav} area="library" scope={baseline}
          entity={subject} focusKey="recurring">{subject.name}</ArchiveLink></h3>
      </div>
    </div>
    <div>
      <p>{insightText(insight)}</p>
      <div className="memory-dates">
        {windows.map(({ exampleDate }) => exampleDate && <ArchiveLink key={exampleDate} nav={nav} area="history"
          period={{ scale: 'day', key: exampleDate }} focusKey={'recurring:' + exampleDate}
          label={'Open listening diary · ' + day(exampleDate)}>{insight.type === 'seasonal' ? day(exampleDate) : exampleDate.slice(0, 4)}</ArchiveLink>)}
      </div>
    </div>
  </aside>
}

type MemoryEntry = ReturnType<typeof memoriesOnDate>[number] & { lead?: Insight; extra?: Insight }

function MemoryDetails({ entries, recurrence }: { entries: MemoryEntry[]; recurrence?: Insight }) {
  return (
    <DataDetails>
      <section>
        <h4>Coverage for this date</h4>
        <p>Missing coverage means the history has no evidence for that day. Partial coverage means only part of the day can be verified. First and previous listens refer to the available history.</p>
        <ul className="coverage-list" aria-label="Coverage by date" tabIndex={0}>
          {entries.map(({ period, summary }) => (
            <li key={period.key}>{day(period.key)} · {summary
              ? coverageLabel(summary.coverage, summary.report.count) : 'Future date'}</li>
          ))}
        </ul>
      </section>
      <section>
        <h4>Story evidence</h4>
        <p>Shares use all recorded plays, including unidentified music.</p>
        <ul className="coverage-list" aria-label="Evidence by story" tabIndex={0}>
          {recurrence && <li>
            <p><strong>Across the years · {recurrence.subject.name}</strong></p>
            {recurrence.windows.map(w => <p key={w.startDate}>{evidenceText(w)}</p>)}
            {recurrence.baseline && <p>Full history · {evidenceText(recurrence.baseline)}</p>}
          </li>}
          {entries.flatMap(({ period, summary, lead, extra }) => {
            if (!summary || (!summary.report.count && !extra)) return []
            const { report } = summary
            return <li key={period.key}>
              <p><strong>{day(period.key)}</strong> · {amount(report.observedMs, 'duration')} h measured · {amount(report.estimatedMs, 'duration')} h estimated · {count(report.unknownDurationCount)} plays without duration</p>
              {[lead, extra].map(item => item && <div key={item.type}>
                <p>{item.subject.name} · {evidenceText(item.windows[0])}</p>
                {item.followUp && <p>Following days · {evidenceText(item.followUp)}</p>}
                {item.baseline && <p>{item.type === 'return' ? 'Since previous play' :
                  item.type === 'rise' ? 'Preceding period' : 'Full history'} · {evidenceText(item.baseline)}</p>}
              </div>)}
            </li>
          })}
        </ul>
      </section>
    </DataDetails>
  )
}

export function OnThisDay({ data, query, date, setDate, nav, now, showQuiet, setQuiet }: {
  data: History; query: Query; date: string; setDate: (date: string | null) => void
  showQuiet: boolean
  setQuiet: (value: boolean) => void
  nav: ExplorerNavigation; now: number
}) {
  const provider = useContext(ArtworkContext)
  const [month, dayNumber] = date.split('-')
  const maxDay = new Date(Date.UTC(2000, Number(month), 0)).getUTCDate()
  const memories = useMemo(() => memoriesOnDate(data, query, date, now), [data, query, date, now])
  const localDate = localDay(now, query.timeZone)
  const today = localDate.slice(5)
  const index = listeningIndex(data, query, localDate)
  const trackAlbumById = useMemo(() => {
    const albums = new Map(data.albums.map(a => [a.id, a.name]))
    const map = new Map<string, CoverAlbum>()
    for (const track of data.tracks) {
      const name = albums.get(track.albumId)
      if (name && name !== 'Unknown album') map.set(track.id, { id: track.albumId, name })
    }
    return map
  }, [data])
  const insights = useMemo(() => listeningInsights(index,
    memories.flatMap(m => m.summary ? [m.period.key] : [])), [index, memories])
  const recurrence = selectedInsight(insights.across)
  const anniversaries = anniversaryOptions(index.first, localDate, date)
  const surprises = anniversaries.length ? anniversaries : index.days
    .filter(d => d.plays && d.key < localDate && d.key.slice(5) !== date).map(d => d.key.slice(5))
  const shift = (delta: number) => setDate(civilKey(parseCivilDate('2000-' + date) + delta * DAY_MS).slice(5))
  const entries = memories.map(({ period, summary }) => {
    const choices = insights.years.find(y => y.anchor === period.key)
    return { period, summary, lead: choices && selectedInsight(choices.exact),
      extra: choices && selectedInsight(choices.context) }
  })
  const active = entries.filter(entry => entry.summary?.report.count || entry.extra)
  return (
    <section className="memories" aria-label="Historical listening memories">
      <MemoryDetails entries={entries} recurrence={recurrence} />
      <div className="memory-picker">
        <h2 aria-live="polite">{memoryDateName(date)} <em>through the years</em></h2>
        <div className="memory-fields">
          <button className="plain" aria-label="Previous date" onClick={() => shift(-1)}><ArrowLeft /></button>
          <label className="field">Month
            <select value={month} onChange={(event) => {
              const next = event.target.value
              const days = new Date(Date.UTC(2000, Number(next), 0)).getUTCDate()
              setDate(next + '-' + String(Math.min(days, Number(dayNumber))).padStart(2, '0'))
            }}>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={String(i + 1).padStart(2, '0')}>
                {monthName.format(Date.UTC(2000, i))}
              </option>)}
            </select>
          </label>
          <label className="field">Day
            <select value={dayNumber} onChange={(event) => setDate(month + '-' + event.target.value)}>
              {Array.from({ length: maxDay }, (_, i) => <option key={i} value={String(i + 1).padStart(2, '0')}>{i + 1}</option>)}
            </select>
          </label>
          <button className="plain" aria-label="Next date" onClick={() => shift(1)}><ArrowRight /></button>
          {!!surprises.length && <button className="plain" onClick={() => setDate(surprises[Math.floor(Math.random() * surprises.length)])}>
            <Shuffle /> Surprise me
          </button>}
          <button className="plain memory-today" disabled={date === today} onClick={() => setDate(null)}>Today</button>
        </div>
      </div>
      {date === '02-29' && <p className="caption">February 29 comparisons include leap years only.</p>}
      <div className="memory-options">
        <details><summary>How memories are chosen</summary>
          <p>We look for first recorded plays, returns, albums and repeats on the day. Dated notes show nearby listening, including days that followed.</p>
          <p>Stories use qualifying plays under your attribution filter, even in Hours. A phase requires at least six listening days and twice the artist’s share across your history. Around this date compares seven-day windows, clipped at the edges.</p>
        </details>
        {entries.length > active.length && <label className="quiet-toggle">
          <input type="checkbox" checked={showQuiet} onChange={e => setQuiet(e.target.checked)} />
          Show years without recorded plays
        </label>}
      </div>
      {recurrence && <Recurrence insight={recurrence} nav={nav}
        artwork={memoryArtwork(recurrence, index, trackAlbumById, provider)} />}
      {!active.length && !recurrence && (!showQuiet || !entries.length) &&
        <p className="empty">No recorded listening on this date or nearby highlights. Try another day.</p>}
      <div className="memory-years">
        {(showQuiet ? entries : active).map(({ period, summary, lead, extra }) => {
          const report = summary?.report
          const date = period.key
          return (
            <article className="memory-year" key={date}>
              <div className="memory-stamp">
                <h3>{date.slice(0, 4)}</h3>
                {summary && <>
                  <ArchiveLink nav={nav} area="history" period={period} focusKey={'memory:' + date}
                    label={'Open diary · ' + day(date)} className="period-link">Open diary <ArrowUpRight aria-hidden="true" /></ArchiveLink>
                  <ArchiveLink nav={nav} area="history" period={{ scale: 'month', key: date.slice(0, 7) }}
                    focusKey={'month:' + date} label={'Open month · ' + date.slice(0, 7)} className="period-link">Full month <ArrowUpRight aria-hidden="true" /></ArchiveLink>
                </>}
              </div>
              <div className="memory-music">
                <p className="day-caption">{memoryDateName(date.slice(5))} · {report?.count ? <>
                  <span className={query.metric === 'count' ? 'chosen-unit' : undefined}>{count(report.count)} {report.count === 1 ? 'play' : 'plays'}</span>
                  {report.count > report.unknownDurationCount && <> · <span className={query.metric === 'duration' ? 'chosen-unit' : undefined}>{amount(report.observedMs + report.estimatedMs, 'duration')} h</span></>}
                  {query.metric === 'duration' && report.count === report.unknownDurationCount && ' · Time unavailable'}
                  {!lead && ' · Unidentified listening'}
                </> : summary ? 'No plays recorded' : 'Future date'}</p>
                <div className="story-flow">
                  {lead && <Story insight={lead} nav={nav} artwork={memoryArtwork(lead, index, trackAlbumById, provider)} />}
                  {extra && <Story insight={extra} nav={nav} context related={lead?.artist.id === extra.artist.id}
                    artwork={memoryArtwork(extra, index, trackAlbumById, provider)} />}
                </div>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}
