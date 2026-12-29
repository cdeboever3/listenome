import { useLayoutEffect, useMemo, useRef } from 'react'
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
} from 'lucide-react'
import { analyze, firstObserved } from '../analytics/report.ts'
import { summarizePeriod } from '../analytics/temporal.ts'
import { Ranks, Matrix, Timeline } from '../charts/Timeline.tsx'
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
import { Compare } from '../components/Compare.tsx'
import { OnThisDay } from '../components/OnThisDay.tsx'
import { Temporal, TemporalNav, periodDateLabel } from '../components/Temporal.tsx'
import { ArchiveLink } from '../components/PeriodLinks.tsx'
import { GuidedTour } from '../components/GuidedTour.tsx'

import { historicalArtists, periodArtists, windowSize } from '../analytics/highlights.ts'
import { useWidth } from '../charts/plot.tsx'
import { DAY_MS, localDay, parseCivilDate, periodRange } from '../analytics/calendar.ts'
import { featuredCounts, featuredLimit, useExplorer } from './explorer.ts'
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
  ['streamgraph', 'Timeline'],
  ['heatmap', 'Artist heatmap'],
  ['ranks', 'Artist ranks'],
  ['activity', 'Listening activity'],
]

export function App({ data, privateData, status, open, reset }: Props) {
  const explorer = useExplorer(data, privateData)
  const { state, update, navigate, back, arrival } = explorer
  const { entity, area, chart, destination, membership } = state
  const { ref, width } = useWidth()
  const displayWidth = width < 520 ? 360 : width < 850 ? 768 : 1200
  const showChart = chart === 'streamgraph'
  const automatic = membership === 'highlights' || membership === 'peaks'
  const history = area === 'history'
  const compare = area === 'compare'
  const discovery = area === 'discovery'
  const memories = area === 'memories'
  const now = Date.now()
  const today = localDay(now)
  const query = useMemo(() => destination
    ? { ...state.query, ...periodRange(destination), artistId: null }
    : state.query, [state.query, destination])
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { listenerId, timeZone, startDate, endDate, metric, view, artistId } = query
  const aggregation = state.aggregation === 'auto'
    ? parseCivilDate(endDate) - parseCivilDate(startDate) <= 90 * DAY_MS ? 'week' : 'month'
    : state.aggregation
  const people = data.listeners
  const peers = people.filter(person => person.id !== listenerId)
  const peer = peers.find(p => p.id === state.comparison.peer) ?? peers[0]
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
      listenerId, timeZone, startDate, endDate: memories || compare || discovery ? startDate : endDate, metric, view, artistId: null,
    }, aggregation),
    [temporal, memories, compare, discovery, data, listenerId, timeZone, startDate, endDate, metric, view, aggregation],
  )
  const discoveries = useMemo(() => {
    if (!destination || destination.scale === 'day' || entity) return null
    return firstObserved(data, { ...query, startDate: limits.from + '-01', endDate: limits.endDate })
  }, [data, query, destination, entity, limits])
  const manual = useMemo(
    () => featuredArtists(report.artists, state.featuredCount, state.included, state.excluded),
    [report.artists, state.featuredCount, state.included, state.excluded],
  )
  const timeline = history && !destination && showChart
  const supportsSmoothing = automatic || (membership === 'fixed' && state.scale === 'stream')
  const size = supportsSmoothing ? windowSize(report, state.smoothing) : 1
  const featured = useMemo(() => {
    if (!timeline || membership === 'fixed') return manual
    if (membership === 'period') return periodArtists(report, state.top)
    return historicalArtists(report, displayWidth, membership === 'peaks')
  }, [timeline, membership, manual, report, state.top, displayWidth])
  const selected = (history ? featured : report.artists).find(artist => artist.id === artistId) ?? null
  const featuredIds = useMemo(() => new Set(manual.map(({ id }) => id)), [manual])
  const searchCatalog = useMemo(() => {
    const ranked = new Set(report.artists.map(({ id }) => id))
    return [...report.artists, ...catalog.filter(({ id }) => !ranked.has(id))]
  }, [report.artists, catalog])
  const { months } = report
  const filterKey = [listenerId, startDate, endDate, metric, view, aggregation].join('/')
  const from = limits.from + '-01'
  const allYears = startDate === from && endDate === limits.endDate
  const isArtist = entity?.kind === 'artist'
  const profileArtist = isArtist ? report.getArtistProfile(entity.id) : null
  const profile = profileArtist ?? (entity?.kind === 'album' ? report.getAlbumProfile(entity.id)
    : entity?.kind === 'track' ? report.getTrackProfile(entity.id) : null)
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
      if (entity) navigate(destination ? 'history' : 'library', null, destination)
      const comparison = { ...state.comparison, find: '', page: 0, expanded: '',
        automatic: false, peer: next.listenerId === peer?.id ? query.listenerId : peer?.id ?? '' }
      update({ query: next, comparison, search: '', offset: 0, pickerSearch: '', pickerOffset: 0, calendarMonth: null, included: [], excluded: [] })
    } else update({ query: next, ...(clearPeriod ? { calendarMonth: null, offset: 0 } : {}) })
  }

  const select = (id: string) => {
    change({ artistId: id })
    requestAnimationFrame(() => {
      const panel = document.getElementById('spotlight')
      if (!panel) return
      const box = panel.getBoundingClientRect()
      if (box.top < 0 || box.top > innerHeight - 200) panel.scrollIntoView({ block: 'start' })
    })
  }
  const clear = () => change({ artistId: null })
  const openProfile = (route: EntityRoute, opener?: HTMLElement) => navigate(area, route, destination, opener)
  const openArtist = (id: string, opener?: HTMLElement) => openProfile({ kind: 'artist', id }, opener)
  const shared: ChartProps = {
    report, selected, metric, units, color, select, featured,
    periodActions: { nav: explorer, startDate, endDate },
    membership, size, top: state.top,
    absolute: !automatic && state.scale === 'absolute',
    centered: membership === 'peaks' || (membership === 'fixed' && state.scale === 'stream'),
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
    <Spotlight {...shared} fallback={history ? featured[0] : report.artists[0]} clear={clear} openProfile={openArtist} openEntity={openProfile} />
  )
  const hasDetail = !!entity || !!destination || memories || compare || discovery
  const ranking = history ? 'artist' : state.ranking
  const rankings = (
    <Rankings key={filterKey + '/' + ranking}
      {...shared} kind={ranking} featuredOnly={history}
      timeline={timeline ? membership : 'fixed'}
      directory={history ? { search: state.tableSearch, offset: state.tableOffset, change: (tableSearch, tableOffset) => update({ tableSearch, tableOffset }) }
        : { search: state.search, offset: state.offset, change: (search, offset) => update({ search, offset }) }}
      openProfile={openProfile}
    />
  )
  const title = history ? 'History' : memories ? 'On This Day' : compare ? 'Compare' : discovery ? 'Discovery' : 'Library'
  const section = profileName ?? (destination ? periodName(destination.key) : history ? charts.find(([key]) => key === chart)?.[1] : null)
  useLayoutEffect(() => {
    document.title = [privateData ? null : section, title, 'Listenome'].filter(Boolean).join(' · ')
  }, [privateData, section, title])

  return (
    <div className="app" data-area={area}>
      {!destination && !memories && !compare && !discovery && <Dates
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
          <button aria-pressed={history} onClick={(event) => navigate('history', null, null, event.currentTarget)} data-nav-focus="nav-history">History</button>
          <button aria-pressed={area === 'library'} onClick={(event) => navigate('library', null, null, event.currentTarget)} data-nav-focus="nav-library">Library</button>
          <button aria-pressed={memories} onClick={(event) => navigate('memories', null, null, event.currentTarget)} data-nav-focus="nav-memories">On This Day</button>
          <button aria-pressed={compare} onClick={(event) => navigate('compare', null, null, event.currentTarget)} data-nav-focus="nav-compare">Compare</button>
          <button aria-pressed={discovery} onClick={event => navigate('discovery', null, null, event.currentTarget)} data-nav-focus="nav-discovery">Discovery</button>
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
      <main className="layout" ref={ref}>
        {(entity || destination) && <button className="plain back" onClick={back}><ArrowLeft /> Back</button>}
        {entity && <div className="temporal-nav"><nav className="breadcrumbs" aria-label="Breadcrumbs">
          <ArchiveLink nav={explorer} area="library" focusKey="crumb-library">Library</ArchiveLink>
          <span>/</span><span aria-current="page">{entity.kind} · {profileName}</span>
          {destination && <ArchiveLink nav={explorer} area="history" period={destination} focusKey="crumb-scope">In {periodName(destination.key)}</ArchiveLink>}
        </nav></div>}
        {destination && !entity && <TemporalNav period={destination} nav={explorer} />}
        <div className="intro">
          <div>
            <h1 ref={heading} tabIndex={-1} className={entity ? 'profile-heading' : undefined}>
              {profileName ?? (compare && peer ? <>{listener.name} <em>&amp; {peer.name}</em></> : destination ? periodName(destination.key) : memories ? <>On <em>This Day</em></> : title)}
            </h1>
            <div className="summary" aria-live="polite">
              {!hasDetail && (
                <>
                  <strong data-testid="total">
                    {report.total === null ? 'Unavailable' : amount(report.total, metric) + ' ' + units}
                  </strong>
                  <span>{count(report.artists.length)} {report.artists.length === 1 ? 'artist' : 'artists'}</span>
                </>
              )}
              <span>{destination ? destination.scale === 'day' ? timeZone : periodDateLabel(destination)
                : discovery ? 'Curated from personal listening across all years' : compare ? 'Compare · All available years for each listener' : memories ? 'A day and the music around it' : rangeLabel}</span>
            </div>
          </div>
          <div className="controls">
            {!destination && !memories && !compare && !discovery && <Choice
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
            {compare && peer && <Choice label="Compare with" value={peer.id} options={peers.map(p => [p.id, p.name])}
              onChange={peer => update({ comparison: { ...state.comparison, automatic: false, peer, find: '', page: 0, expanded: '' } })}>
              <UsersRound />
            </Choice>}
            {!discovery && <>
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
            </>}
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
        {!compare && !memories && !discovery && <Quality key={'quality:' + (entity?.id ?? destination?.key ?? area)} coverage={temporal?.coverage} profile={profile} report={report}
          query={query} privateData={privateData} stats={data.diagnostics?.[listenerId]} />}
        {compare || discovery ? (
          discovery || peer ? <Compare data={data} privateData={privateData} listener={listener} peer={discovery ? null : peer} query={query}
            state={state.comparison} change={changes => update({ comparison: { ...state.comparison, ...changes } })}
            open={(query, entity, opener, day) => explorer.visit({
              query, area: entity ? 'library' : 'history', entity, destination: day ? { scale: 'day', key: day } : null,
              included: [], excluded: [], offset: 0, pickerOffset: 0, pickerSearch: '', search: '', calendarMonth: null,
            }, opener)} /> : <p className="empty">Compare needs two listeners in the same history.</p>
        ) : temporal && destination ? (
          <Temporal key={destination.key} summary={temporal} period={destination} data={data} query={query} nav={explorer}
            discoveries={discoveries} />
        ) : memories ? (
          <OnThisDay showQuiet={state.showQuiet} setQuiet={(showQuiet) => update({ showQuiet })} data={data} query={query} date={state.monthDay ?? today.slice(5)} setDate={(monthDay) => update({ monthDay })} nav={explorer} now={now} />
        ) : isArtist ? (
          profileArtist ? (
            <section className="artist-profile" aria-label="Artist listening profile">
              <ArtistFeature
                artist={profileArtist}
                metric={metric}
                units={units}
                color={color}
                history={{ months, queryKey: filterKey, aggregation, actions: shared.periodActions }}
                lifetimeShare={(lifetime ?? report).getArtistProfile(entity.id)?.share}
                fullHistory={allYears}
                openProfile={openProfile}
              />
            </section>
          ) : <p className="empty">No listening for this artist with the current filters.</p>
        ) : entity ? (
          <EntityProfile route={entity} report={report} metric={metric} openProfile={openProfile} />
        ) : !history ? (
          <>
            <div className="switch" role="group" aria-label="Library category">
              {(['artist', 'album', 'track'] as EntityKind[]).map((kind) => (
                <button key={kind} data-nav-focus={'category:' + kind} aria-pressed={ranking === kind}
                  onClick={() => ranking !== kind && explorer.visit({ ranking: kind, search: '', offset: 0 })}>
                  {kind[0].toUpperCase() + kind.slice(1)}s
                </button>
              ))}
            </div>
            <div className={ranking === 'artist' ? 'details' : 'history-rankings'}>
              {rankings}{ranking === 'artist' && spotlight}
            </div>
          </>
        ) : (
          <>
            <div className="history-views">
              <div className="switch" role="group" aria-label="History visualization">
                {charts.map(([id, label]) => (
                  <button key={id} data-nav-focus={'chart:' + id} aria-pressed={chart === id} onClick={() => id !== chart && explorer.visit({ chart: id })}>{label}</button>
                ))}
              </div>
              {chart !== 'activity' && (
                <div className="history-fields">
                  <label className="field">
                    Aggregation
                    <select value={state.aggregation} onChange={event => update({ aggregation: event.target.value as typeof state.aggregation })}>
                      <option value="auto">Auto · {aggregation === 'week' ? 'Weekly' : 'Monthly'}</option>
                      <option value="week">Weekly</option>
                      <option value="month">Monthly</option>
                      <option value="quarter">Quarterly</option>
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
                  {showChart && <>
                    <label className="field">Artists
                      <select value={membership} onChange={event => update({ membership: event.target.value as typeof membership })}>
                        <option value="highlights">Historical highlights</option>
                        <option value="peaks">Peak share · preview</option>
                        <option value="period">Top artists per period</option>
                        <option value="fixed">Featured artists</option>
                      </select>
                    </label>
                    {membership === 'period' && <label className="field">Top
                      <select value={state.top} onChange={(event) => update({ top: Number(event.target.value) })}>
                        {featuredCounts.map(n => <option key={n}>{n}</option>)}
                      </select>
                    </label>}
                    {supportsSmoothing && aggregation !== 'year' && report.months.length > 2 && <label className="field">Smoothing
                      <select value={state.smoothing} onChange={event => update({ smoothing: event.target.value as typeof state.smoothing })}>
                        <option value="auto">Auto</option>
                        <option value="off">Off</option>
                        <option value="3">3 {aggregation}s</option>
                        <option value="6">6 {aggregation}s</option>
                      </select>
                    </label>}
                    {!automatic && <label className="field">Scale
                      <select value={membership === 'period' && state.scale === 'stream' ? 'normalized' : state.scale} onChange={event => update({ scale: event.target.value as typeof state.scale })}>
                        <option value="normalized">100% stacked</option>
                        <option value="absolute">Absolute</option>
                        {membership === 'fixed' && <option value="stream">Centered stream</option>}
                      </select>
                    </label>}
                  </>}
                </div>
              )}
            </div>
            {chart !== 'activity' && (!showChart || membership === 'fixed') && (
              <Featured
                key={listenerId}
                directory={{ search: state.pickerSearch, offset: state.pickerOffset, change: (pickerSearch, pickerOffset) => update({ pickerSearch, pickerOffset }) }}
                catalog={searchCatalog}
                featured={featuredIds}
                included={state.included}
                automatic={state.featuredCount}
                setAutomatic={(featuredCount) => update({ featuredCount, membership: 'fixed' })}
                toggle={(id, include) => update(include ? {
                  membership: 'fixed',
                  included: [...state.included.filter((value) => value !== id), id],
                  excluded: state.excluded.filter((value) => value !== id),
                } : {
                  membership: 'fixed',
                  included: state.included.filter((value) => value !== id),
                  excluded: [...state.excluded.filter((value) => value !== id), id],
                })}
                reset={() => update({ membership: 'fixed', included: [], excluded: [], featuredCount: 8 })}
                atLimit={state.included.length >= featuredLimit}
                customized={state.included.length > 0 || state.excluded.length > 0 || state.featuredCount !== 8}
                openProfile={openArtist}
                color={color}
              />
            )}
            {chart === 'activity' ? (
              <Activity key={filterKey} report={report} query={query}
                calendarMonth={state.calendarMonth} selectMonth={(calendarMonth) => update({ calendarMonth })}
                totalsScale={state.totalsScale} setTotalsScale={(totalsScale) => update({ totalsScale })} actions={shared.periodActions} />
            ) : report.total === null || (!showChart && !featured.length) ? (
              <p className="empty">{report.total === null
                ? report.count && metric === 'duration'
                  ? 'No reliable listening time for this period. Select Plays to explore it.'
                  : 'Listening unavailable for this period.'
                : report.artists.length ? 'Choose featured artists to populate this chart.' : 'No identified artists in this view.'}
              </p>
            ) : showChart ? <Timeline {...shared} key={filterKey + membership} />
              : chart === 'heatmap' ? <Matrix {...shared} key={filterKey} />
              : <Ranks {...shared} key={filterKey} />}
            {chart !== 'activity' && <div className="details">{rankings}{spotlight}</div>}
          </>
        )}
        <footer>
          <div><Disc3 /> {timeZone} · {privateData ? 'Private, on this device' : 'Fictional listening history'}</div>
          <GuidedTour id="temporal-v1" title="Tour temporal exploration" steps={[
            { title: 'From a chart to a calendar period', text: 'In History, hover or use arrow keys to inspect. Click a total, tap or press Enter to open the period. Artist bands open profiles. Select a ranking row to change the spotlight.' },
            { title: 'From a calendar to a diary', text: 'Select a day for its local listening diary. Breadcrumbs lead to larger periods, and Back returns to the chart or calendar you came from.' },
            { title: 'Revisit a date', text: 'On This Day compares a calendar date across the years. Choose a month and day, then open a year’s diary to see the listening in order.' },
          ]} />
        </footer>
      </main>
    </div>
  )
}
