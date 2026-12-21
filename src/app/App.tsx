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
import { analyze, firstObserved } from '../analytics/report.ts'
import { summarizePeriod } from '../analytics/temporal.ts'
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
import { amount, count, day, month, palette, periodName, unit } from './format.ts'
import { range, updateQuery } from './query.ts'
import { OnThisDay, memoryDateName } from '../components/OnThisDay.tsx'
import { Temporal, TemporalNav, periodDateLabel } from '../components/Temporal.tsx'
import { ArchiveLink } from '../components/PeriodLinks.tsx'
import { GuidedTour } from '../components/GuidedTour.tsx'

import type { Aggregation } from '../domain/report.ts'
import { DAY_MS, localDay, parseCivilDate, periodOn, periodRange } from '../analytics/calendar.ts'
import { featuredLimit, useExplorer } from './explorer.ts'
import type { EntityKind, EntityRoute, HistoryChart } from './explorer.ts'
import './explorer.css'
import './temporal.css'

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
  const explorer = useExplorer(data, privateData)
  const { state, update, navigate, back, arrival } = explorer
  const { entity, area, chart, aggregation, period, destination } = state
  const history = area === 'history'
  const memories = area === 'memories'
  const now = Date.now()
  const today = localDay(now)
  const query = useMemo(() => destination
    ? { ...state.query, ...periodRange(destination), artistId: null }
    : state.query, [state.query, destination])
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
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
  const temporal = useMemo(
    () => destination && !entity ? summarizePeriod(data, query, destination, true) : null,
    [data, query, destination, entity],
  )
  const report = useMemo(
    () => temporal?.report ?? analyze(data, {
      listenerId, timeZone, startDate, endDate: memories ? startDate : endDate, metric, view, artistId: null,
    }, aggregation),
    [temporal, memories, data, listenerId, timeZone, startDate, endDate, metric, view, aggregation],
  )
  const discoveries = useMemo(() => {
    if (!destination || destination.scale === 'day' || entity) return null
    return firstObserved(data, { ...query, startDate: limits.from + '-01', endDate: limits.endDate })
  }, [data, query, destination, entity, limits])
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
  const pinned = period ? periodRange(period) : null
  const pinnedDate = pinned && pinned.endDate > startDate && pinned.startDate < endDate
    ? pinned.startDate < startDate ? startDate : pinned.startDate
    : null
  const pinKey = pinnedDate ? periodOn(pinnedDate, aggregation).key : null
  const activePeriod = pinKey && months.some(({ key }) => key === pinKey) ? pinKey : null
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
  useLayoutEffect(() => {
    if (!arrival) return
    const position = arrival.position
    const target = position?.key
      ? document.querySelector<HTMLElement>('[data-nav-focus="' + CSS.escape(position.key) + '"]')
      : position?.label ? document.querySelector<HTMLElement>('[aria-label="' + CSS.escape(position.label) + '"]') : null
    if (target) {
      let details = target.closest('details')
      while (details) {
        details.open = true
        details = details.parentElement?.closest('details') ?? null
      }
    }
    window.scrollTo(position?.x ?? 0, position?.y ?? 0)
    const focusTarget = target ?? heading.current
    focusTarget?.focus({ preventScroll: true })
  }, [arrival])

  function change(changes: Partial<Query>, clearPeriod = false) {
    const next = updateQuery(data, state.query, changes)
    if (next.listenerId !== listenerId) {
      if (entity) navigate(area, null, destination)
      setExpanded(false)
      update({ query: next, period: null, detailPin: null, calendarMonth: null, included: [], excluded: [] })
    } else update({ query: next, ...(clearPeriod ? { period: null, calendarMonth: null } : {}) })
  }

  const select = (id: string) => change({ artistId: artistId === id ? null : id })
  const clear = () => change({ artistId: null })
  const openProfile = (route: EntityRoute, opener?: HTMLElement) => navigate(area, route, destination, opener)
  const openArtist = (id: string, opener?: HTMLElement) => openProfile({ kind: 'artist', id }, opener)
  const showAll = () => {
    if (history) update({ ranking: 'artist' })
    setExpanded(true)
    requestAnimationFrame(() => document.getElementById('rankings')?.scrollIntoView({ block: 'start' }))
  }
  const shared: ChartProps = {
    report, selected, metric, units, color, select, expand: showAll, featured,
    period: activePeriod,
    setPeriod: (key) => update({ period: key ? { scale: aggregation, key } : null }),
    periodActions: { nav: explorer, startDate, endDate },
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
    <Spotlight {...shared} clear={clear} openProfile={openArtist} />
  )
  const showChart = !history || chart === 'streamgraph'
  const overviewSummary = !entity && !history && !memories
  const hasDetail = !!entity || !!destination || memories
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
      {!destination && !memories && <Dates
        key={startDate + '/' + endDate + '/' + listenerId}
        dialog={dialog}
        min={from}
        max={limits.endDate}
        from={startDate}
        until={endDate}
        apply={(startDate, endDate) => change({ startDate, endDate, artistId: null }, true)}
      />}
      <header>
        <div className="brand">
          <img alt="" src="./mark.svg" />
          Listenome
        </div>
        <nav aria-label="Explore">
          <button aria-pressed={area === 'overview' && !entity} onClick={(event) => navigate('overview', null, null, event.currentTarget)} data-nav-focus="nav-overview">Overview</button>
          <button aria-pressed={history && !hasDetail} onClick={(event) => navigate('history', null, null, event.currentTarget)} data-nav-focus="nav-history">History</button>
          <button aria-pressed={memories} onClick={(event) => navigate('memories', null, null, event.currentTarget)} data-nav-focus="nav-memories">On This Day</button>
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
        {hasDetail && (
          <button className="plain back" onClick={back}>
            <ArrowLeft /> {entity && arrival?.parentEntity ? 'Back to previous profile' :
              destination ? entity ? 'Back to period' : 'Back' : memories ? 'Back' :
              'Back to ' + (history ? 'History' : 'Overview')}
          </button>
        )}
        {destination && !entity && <TemporalNav period={destination} nav={explorer} />}
        <div className="intro">
          <div>
            <h1 ref={heading} tabIndex={-1} className={entity ? 'profile-heading' : undefined}>
              {profileName ?? (destination ? periodName(destination.key) : memories ? <>On <em>This Day</em></> :
                history ? <>Artist <em>history</em></> : <>Listening <em>history</em></>)}
            </h1>
            <div className="summary" aria-live="polite">
              {!hasDetail && (
                <>
                  <strong data-testid="total">
                    {report.total === null ? 'Unavailable' : amount(report.total, metric) + ' ' + units}
                  </strong>
                  <span>{count(report.artists.length)} artists</span>
                </>
              )}
              <span>{destination ? destination.scale === 'day' ? timeZone : periodDateLabel(destination)
                : memories ? 'Same date, across your listening history' : rangeLabel}</span>
            </div>
          </div>
          <div className="controls">
            {!destination && !memories && <Choice
              label="Date range"
              options={[...periods, ...(preset ? [] : [['active', 'Custom'] as const]), ['custom', 'Choose dates…']]}
              value={preset ? startDate : 'active'}
              onChange={(startDate) => {
                if (startDate === 'custom' || startDate === 'active') dialog.current?.showModal()
                else change({ startDate, endDate: limits.endDate, artistId: null }, true)
              }}
            >
              <CalendarDays />
            </Choice>}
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
        {!memories && !temporal && <Quality report={report} query={query} privateData={privateData} stats={data.diagnostics?.[listenerId]} />}
        {temporal && destination ? (
          <Temporal key={destination.key} summary={temporal} period={destination} data={data} query={query} nav={explorer}
            discoveries={discoveries} pin={state.detailPin} setPin={(detailPin) => update({ detailPin })} />
        ) : memories ? (
          <OnThisDay data={data} query={query} date={state.monthDay ?? today.slice(5)} setDate={(monthDay) => update({ monthDay })} nav={explorer} now={now} />
        ) : isArtist ? (
          profileArtist ? (
            <section className="artist-profile" aria-label="Artist listening profile">
              <ArtistFeature
                artist={profileArtist}
                metric={metric}
                units={units}
                color={color}
                history={{ months, queryKey: filterKey, aggregation, period: activePeriod, setPeriod: shared.setPeriod, actions: shared.periodActions }}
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
                          update({ aggregation: next, period: pinnedDate ? periodOn(pinnedDate, next) : null })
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
              <Activity key={filterKey} report={report} query={query} period={period} pin={(period) => update({ period })}
                calendarMonth={state.calendarMonth} selectMonth={(calendarMonth) => update({ calendarMonth })}
                totalsScale={state.totalsScale} setTotalsScale={(totalsScale) => update({ totalsScale })} actions={shared.periodActions} />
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
              <>
                <aside className="memory-entry">
                  <div><h2>On This Day</h2><p>{memoryDateName(today.slice(5))} in your listening history</p></div>
                  <ArchiveLink nav={explorer} area="memories" className="period-link" focusKey="overview-memories">Browse memories <span aria-hidden="true">↗</span></ArchiveLink>
                </aside>
                <div className="details">{rankings}{spotlight}</div>
              </>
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
          <div><Disc3 /> {timeZone} · {privateData ? 'Private, on this device' : 'Fictional listening history'}</div>
          {!memories && <div>
            {query.view === 'personal' ? 'Filtered out' : 'Included'} (events) · {count(byCategory.child)}{' '}
            bedtime · {count(byCategory.shared)} shared · {count(byCategory.excluded)} other
          </div>}
          {!memories && <div>
            {amount(report.unknownTrackValue, metric)} {units} with unknown tracks
            {metric === 'duration' && report.unknownDurationCount > 0 &&
              ' · ' + count(report.unknownDurationCount) + ' unknown durations omitted'}
          </div>}
          <GuidedTour id="temporal-v1" title="Tour temporal exploration" steps={[
            { title: 'From a chart to a calendar period', text: 'In Overview or History, move across a chart with the pointer or arrow keys. Click, tap or press Enter to pin. Open period takes you to the calendar summary.' },
            { title: 'From a calendar to a diary', text: 'Select a day for its local listening diary. Breadcrumbs lead to larger periods, and Back returns to the chart or calendar you came from.' },
            { title: 'Revisit a date', text: 'On This Day compares a calendar date across the years. Choose a month and day, then open a year’s diary to see the listening in order.' },
          ]} />
        </footer>
      </main>
    </div>
  )
}
