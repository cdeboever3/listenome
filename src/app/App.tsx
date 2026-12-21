import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  Clock3,
  Disc3,
  FolderOpen,
  Music2,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { analyze } from '../analytics/report.ts'
import { Bump, Matrix, Timeline } from '../charts/Timeline.tsx'
import type { ChartProps } from '../charts/Timeline.tsx'
import { Activity } from '../components/Activity.tsx'
import { Featured, featuredArtists } from '../components/Featured.tsx'
import { EntityProfile } from '../components/EntityProfile.tsx'
import { Quality } from '../components/Quality.tsx'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { Dates } from '../components/Dates.tsx'
import { ArtistFeature, Rankings, Spotlight } from '../components/Artists.tsx'
import type { History, Query } from '../domain/model.ts'
import { amount, count, day, month, palette, unit } from './format.ts'
import { range, updateQuery, periodKey, periodStart } from './query.ts'

import type { Aggregation } from '../domain/report.ts'
import { DAY_MS, parseCivilDate } from '../analytics/calendar.ts'
import { featuredLimit, useExplorer } from './explorer.ts'
import type { EntityKind, EntityRoute, HistoryChart } from './explorer.ts'
import './explorer.css'

type Option = readonly [string, string]
function Choice({
  label,
  value,
  options,
  onChange,
  children,
}: {
  label: string
  value: string
  options: readonly Option[]
  onChange: (value: string) => void
  children: ReactNode
}) {
  const name = options.find((o) => o[0] === value)?.[1]
  return (
    <label className="choice">
      {children}
      <span>{name}</span>
      {options.length > 1 && (
        <>
          <ChevronDown size={14} />
          <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
            {options.map(([id, text]) => (
              <option key={id} value={id}>
                {text}
              </option>
            ))}
          </select>
        </>
      )}
    </label>
  )
}

interface Props {
  data: History
  privateData: boolean
  status: string
  open?: (file?: File) => void
  reset: () => void
}
const charts: readonly [HistoryChart, string][] = [
  ['heatmap', 'Artist heatmap'],
  ['streamgraph', 'Streamgraph'],
  ['ranks', 'Artist ranks'],
  ['activity', 'Listening activity'],
]

export function App({ data, privateData, status, open, reset }: Props) {
  const { state, update, navigate, back } = useExplorer(data, privateData)
  const { query, entity, area, chart, aggregation, period } = state
  const history = area === 'history'
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const profileButton = useRef<HTMLButtonElement>(null)
  const origins = useRef<{ route: string | null; scroll: number; label: string | null }[]>([])
  const previousEntity = useRef<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const { listenerId, timeZone, startDate, endDate, metric, view, artistId } = query
  const people = data.listeners
  const listener = people.find((person) => person.id === listenerId)!
  const limits = useMemo(() => range(data, listenerId), [data, listenerId])
  const { periods } = limits
  const units = unit(metric)
  const catalog = useMemo(
    () => privateData ? data.artists.filter((artist) => !artist.ownerId || artist.ownerId === listenerId) : data.artists,
    [data, privateData, listenerId],
  )
  const color = useMemo(() => palette(catalog.map((artist) => artist.id)), [catalog])
  const report = useMemo(
    () => analyze(data, { listenerId, timeZone, startDate, endDate, metric, view, artistId: null }, aggregation),
    [data, listenerId, timeZone, startDate, endDate, metric, view, aggregation],
  )
  const selected = report.artists.find((artist) => artist.id === artistId) ?? null
  const featured = useMemo(
    () => featuredArtists(report.artists, state.featuredCount, state.included, state.excluded, artistId),
    [report.artists, state.featuredCount, state.included, state.excluded, artistId],
  )
  const featuredIds = useMemo(() => new Set(featured.map(({ id }) => id)), [featured])
  const searchCatalog = useMemo(() => {
    const ranked = new Set(report.artists.map(({ id }) => id))
    return [...report.artists, ...catalog.filter(({ id }) => !ranked.has(id))]
  }, [report.artists, catalog])
  const { months, byCategory } = report
  const activePeriod = period && months.some(({ key }) => key === period) ? period : null
  const filterKey = [listenerId, startDate, endDate, metric, view, aggregation].join('/')
  const from = limits.from + '-01'
  const allYears = startDate === from && endDate === limits.endDate
  const isArtist = entity?.kind === 'artist'
  const profileArtist = isArtist ? report.getArtistProfile(entity.id) : null
  const lifetime = useMemo(() => (
    isArtist && !allYears
      ? analyze(data, { listenerId, timeZone, startDate: from, endDate: limits.endDate, metric, view, artistId: null })
      : null
  ), [isArtist, allYears, data, listenerId, timeZone, from, limits.endDate, metric, view])

  const profileName = entity && (
    (entity.kind === 'artist' ? catalog : entity.kind === 'album' ? data.albums : data.tracks)
      .find(({ id }) => id === entity.id)?.name ?? 'Listening profile'
  )
  const profileKey = entity ? entity.kind + '/' + entity.id : null
  useLayoutEffect(() => {
    if (previousEntity.current === profileKey) return
    const origin = origins.current.at(-1)
    if (previousEntity.current && origin?.route === profileKey) {
      origins.current.pop()
      const target = origin.label
        ? document.querySelector<HTMLElement>('button[aria-label="' + CSS.escape(origin.label) + '"]')
        : !profileKey ? profileButton.current : null
      window.scrollTo(0, origin.scroll)
      const focus = target ?? heading.current
      focus?.focus({ preventScroll: true })
    } else {
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    }
    previousEntity.current = profileKey
  }, [profileKey])

  function change(changes: Partial<Query>, clearPeriod = false) {
    const next = updateQuery(data, query, changes)
    const listenerChanged = next.listenerId !== listenerId
    if (listenerChanged) {
      if (entity) navigate(area)
      setExpanded(false)
      update({ query: next, period: null, included: [], excluded: [] })
    } else update({ query: next, ...(clearPeriod ? { period: null } : {}) })
  }

  const select = (id: string) => change({ artistId: artistId === id ? null : id })
  const clear = () => change({ artistId: null })
  const openProfile = (route: EntityRoute) => {
    origins.current.push({
      route: profileKey,
      scroll: window.scrollY,
      label: document.activeElement?.getAttribute('aria-label') ?? null,
    })
    navigate(area, route)
  }
  const openArtist = (id: string) => openProfile({ kind: 'artist', id })
  const showAll = () => {
    if (history) update({ ranking: 'artist' })
    setExpanded(true)
    requestAnimationFrame(() => document.getElementById('rankings')?.scrollIntoView({ block: 'start' }))
  }
  const shared: ChartProps = {
    report, selected, metric, units, color, select, expand: showAll, featured,
    period: activePeriod,
    setPeriod: (key) => update({ period: key }),
    radius: state.smoothing ?? (months.length > 60 ? 3 : months.length > 12 ? 1 : 0),
    showOther: state.other,
    setShowOther: (other) => update({ other }),
    normalize: state.normalize,
    openProfile: openArtist,
  }

  const preset = endDate === limits.endDate && periods.some(([start]) => start === startDate)
  const lastDate = new Date(parseCivilDate(endDate) - DAY_MS).toISOString().slice(0, 10)
  const dateLabel = startDate.endsWith('-01') && endDate.endsWith('-01') ? month : day
  const rangeLabel = dateLabel(startDate) + (dateLabel(startDate) === dateLabel(lastDate) ? '' : ' – ' + dateLabel(lastDate))
  const spotlight = (
    <Spotlight {...shared} clear={clear} openProfile={openArtist} profileButton={profileButton} />
  )
  const showChart = !history || chart === 'streamgraph'
  const overviewSummary = !entity && !history
  const ranking = history ? state.ranking : 'artist'
  const rankings = (
    <Rankings
      key={filterKey + '/' + ranking}
      {...shared}
      kind={ranking}
      byShare={history && state.rankingValues === 'share'}
      expanded={expanded}
      expand={() => setExpanded(!expanded)}
      openProfile={openProfile}
    />
  )

  return (
    <div className="app">
      <Dates
        key={startDate + '/' + endDate + '/' + listenerId}
        dialog={dialog}
        min={from}
        max={limits.endDate}
        from={startDate}
        until={endDate}
        apply={(startDate, endDate) => change({ startDate, endDate, artistId: null }, true)}
      />
      <header>
        <div className="brand">
          <img alt="" src="./mark.svg" />
          Listenome
        </div>
        <nav aria-label="Explore">
          <button aria-pressed={!history && !entity} onClick={() => navigate('overview')}>Overview</button>
          <button aria-pressed={history && !entity} onClick={() => navigate('history')}>History</button>
        </nav>
        <div className="header-actions">
          <ThemeToggle />
          <div className="person">
            <Choice
              label="Listener"
              options={people.map((person) => [person.id, person.name])}
              value={listener.id}
              onChange={(listenerId) => change({ listenerId })}
            >
              <b>{listener.name.split(' ').map((word) => word[0]).join('')}</b>
            </Choice>
          </div>
        </div>
      </header>
      <main className="layout">
        {entity && (
          <button className="plain back" onClick={back}>
            <ArrowLeft /> Back to {origins.current.at(-1)?.route ? 'previous profile' : history ? 'History' : 'Overview'}
          </button>
        )}
        <div className="intro">
          <div>
            <h1 ref={heading} tabIndex={-1} className={entity ? 'profile-heading' : undefined}>
              {profileName ?? (history ? <>Artist <em>history</em></> : <>Listening <em>history</em></>)}
            </h1>
            <div className="summary" aria-live="polite">
              {!entity && (
                <>
                  <strong data-testid="total">
                    {report.total === null ? 'Unavailable' : amount(report.total, metric) + ' ' + units}
                  </strong>
                  <span>{count(report.artists.length)} artists</span>
                </>
              )}
              <span>{rangeLabel}</span>
            </div>
          </div>
          <div className="controls">
            <Choice
              label="Date range"
              options={[...periods, ...(preset ? [] : [['active', 'Custom'] as const]), ['custom', 'Choose dates…']]}
              value={preset ? startDate : 'active'}
              onChange={(startDate) => {
                if (startDate === 'custom' || startDate === 'active') dialog.current?.showModal()
                else change({ startDate, endDate: limits.endDate, artistId: null }, true)
              }}
            >
              <CalendarDays />
            </Choice>
            <Choice
              label="Attribution"
              options={[['personal', 'Personal'], ['complete', 'Complete']]}
              value={view}
              onChange={(value) => change({ view: value === 'personal' ? 'personal' : 'complete' })}
            >
              {view === 'personal' ? <UserRound /> : <UsersRound />}
            </Choice>
            <div className="switch metric" role="group" aria-label="Listening metric">
              <button aria-pressed={metric === 'count'} onClick={() => change({ metric: 'count' })}>
                <Music2 /> Plays
              </button>
              <button aria-pressed={metric === 'duration'} onClick={() => change({ metric: 'duration' })}>
                <Clock3 /> Hours
              </button>
            </div>
            {open && (
              privateData ? (
                <button className="choice open" onClick={reset}><FolderOpen /> Use demo</button>
              ) : (
                <label className="choice open">
                  <FolderOpen /> Open history
                  <input
                    type="file"
                    aria-label="Open local history"
                    accept=".gz"
                    onChange={(event) => {
                      open(event.currentTarget.files?.[0])
                      event.currentTarget.value = ''
                    }}
                  />
                </label>
              )
            )}
          </div>
        </div>
        {status && <p className="notice" role="status">{status}</p>}
        <Quality report={report} query={query} privateData={privateData} stats={data.diagnostics?.[listenerId]} />
        {isArtist ? (
          profileArtist ? (
            <section className="artist-profile" aria-label="Artist listening profile">
              <ArtistFeature
                artist={profileArtist}
                metric={metric}
                units={units}
                color={color}
                history={{ months, queryKey: filterKey, aggregation }}
                lifetimeShare={(lifetime ?? report).getArtistProfile(entity.id)?.share}
                fullHistory={allYears}
                openProfile={openProfile}
              />
            </section>
          ) : <p className="empty">No listening for this artist with the current filters.</p>
        ) : entity ? (
          <EntityProfile route={entity} report={report} metric={metric} openProfile={openProfile} />
        ) : (
          <>
            {history && (
              <>
                <div className="history-views">
                  <div className="switch" role="group" aria-label="History visualization">
                    {charts.map(([id, label]) => (
                      <button key={id} aria-pressed={chart === id} onClick={() => update({ chart: id })}>{label}</button>
                    ))}
                  </div>
                  {chart !== 'activity' && (
                    <div className="history-fields">
                      <label className="field">
                        Aggregation
                        <select value={aggregation} onChange={(event) => {
                          const next = event.target.value as Aggregation
                          const date = activePeriod ? periodStart(activePeriod) : null
                          update({ aggregation: next, period: date ? periodKey(date > startDate ? date : startDate, next) : null })
                        }}>
                          <option value="week">Weekly</option>
                          <option value="month">Monthly</option>
                          <option value="year">Yearly</option>
                        </select>
                      </label>
                      {chart === 'heatmap' && (
                        <label className="field">
                          Heatmap intensity
                          <select value={state.normalize ? 'peak' : 'absolute'} onChange={(event) => update({ normalize: event.target.value === 'peak' })}>
                            <option value="absolute">Absolute</option>
                            <option value="peak">Artist peak</option>
                          </select>
                        </label>
                      )}
                      {chart === 'streamgraph' && (
                        <label className="field">
                          Smoothing
                          <select
                            value={state.smoothing ?? 'auto'}
                            onChange={(event) => update({ smoothing: event.target.value === 'auto' ? null : Number(event.target.value) })}
                          >
                            <option value="auto">Automatic</option>
                            <option value="0">None</option>
                            <option value="1">3 periods</option>
                            <option value="2">5 periods</option>
                            <option value="3">7 periods</option>
                          </select>
                        </label>
                      )}
                    </div>
                  )}
                </div>
                {chart !== 'activity' && (
                  <Featured
                    key={listenerId}
                    catalog={searchCatalog}
                    featured={featuredIds}
                    included={state.included}
                    automatic={state.featuredCount}
                    setAutomatic={(featuredCount) => update({ featuredCount })}
                    toggle={(id, include) => update(include ? {
                      included: [...state.included.filter((value) => value !== id), id],
                      excluded: state.excluded.filter((value) => value !== id),
                    } : {
                      included: state.included.filter((value) => value !== id),
                      excluded: [...state.excluded.filter((value) => value !== id), id],
                    })}
                    reset={() => update({ included: [], excluded: [], featuredCount: 8 })}
                    atLimit={state.included.length >= featuredLimit}
                    customized={state.included.length > 0 || state.excluded.length > 0 || state.featuredCount !== 8}
                    openProfile={openArtist}
                    color={color}
                  />
                )}
              </>
            )}
            {history && chart === 'activity' ? (
              <Activity report={report} query={query} period={activePeriod} pin={(date) => {
                update({ period: periodKey(date >= startDate && date < endDate ? date : startDate, aggregation) })
              }} />
            ) : report.total === null || (!showChart && !featured.length) ? (
              <p className="empty">{report.total === null
                ? report.count && metric === 'duration'
                  ? 'No reliable listening time for this period. Select Plays to explore it.'
                  : 'No coverage for this period.'
                : report.artists.length ? 'Choose featured artists to populate this chart.' : 'No identified artists in this view.'}
              </p>
            ) : showChart ? <Timeline {...shared} key={filterKey} />
              : chart === 'heatmap' ? <Matrix {...shared} key={filterKey} />
              : <Bump {...shared} key={filterKey} />}
            {!entity && showChart && selected && (
              <div className="selection">
                <button onClick={clear}><X /> {selected.name}</button>
                <a href="#spotlight" onClick={(event) => {
                  event.preventDefault()
                  document.getElementById('spotlight')?.scrollIntoView()
                }}>View spotlight</a>
              </div>
            )}
            {overviewSummary ? (
              <div className="details">{rankings}{spotlight}</div>
            ) : (
              <>
                {chart !== 'activity' && <div className="history-spotlight">{spotlight}</div>}
                <div className="history-rankings">
                  <div className="history-fields">
                    <label className="field">
                      Ranking category
                      <select value={ranking} onChange={(event) => {
                        update({ ranking: event.target.value as EntityKind })
                        setExpanded(false)
                      }}>
                        <option value="artist">Artists</option>
                        <option value="album">Albums</option>
                        <option value="track">Tracks</option>
                      </select>
                    </label>
                    <label className="field">
                      Ranking values
                      <select value={state.rankingValues} onChange={(event) => update({ rankingValues: event.target.value === 'share' ? 'share' : 'value' })}>
                        <option value="value">Listening volume</option>
                        <option value="share">Share of listening</option>
                      </select>
                    </label>
                  </div>
                  {rankings}
                </div>
              </>
            )}
          </>
        )}
        <footer>
          <div><Disc3 /> {listener.timeZone} · {privateData ? 'Private, on this device' : 'Fictional listening history'}</div>
          <div>
            {query.view === 'personal' ? 'Filtered out' : 'Included'} (events) · {count(byCategory.child)}{' '}
            bedtime · {count(byCategory.shared)} shared · {count(byCategory.excluded)} other
          </div>
          <div>
            {amount(report.unknownTrackValue, metric)} {units} with unknown tracks
            {metric === 'duration' && report.unknownDurationCount > 0 &&
              ' · ' + count(report.unknownDurationCount) + ' unknown durations omitted'}
          </div>
        </footer>
      </main>
    </div>
  )
}
