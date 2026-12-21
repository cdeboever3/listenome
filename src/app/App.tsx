import { useMemo, useRef, useState } from 'react'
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
import { Matrix, Timeline } from '../charts/Timeline.tsx'
import { Quality } from '../components/Quality.tsx'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { Dates } from '../components/Dates.tsx'
import { ArtistFeature, Rankings, Spotlight } from '../components/Artists.tsx'
import type { History, Query } from '../domain/model.ts'
import { amount, count, month, palette, unit } from './format.ts'
import { initialQuery, range, updateQuery } from './query.ts'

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
export function App({ data, privateData, status, open, reset }: Props) {
  const [query, setQuery] = useState(() => initialQuery(data))
  const dialog = useRef<HTMLDialogElement>(null)
  const [history, setHistory] = useState(false)
  const [historyChart, setHistoryChart] = useState<'heatmap' | 'streamgraph'>('heatmap')
  const [profileId, setProfileId] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const profileButton = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const change = (changes: Partial<Query>) => setQuery((q) => updateQuery(data, q, changes))
  const people = data.listeners
  const listener = people.find((p) => p.id === query.listenerId)!
  const limits = useMemo(() => range(data, listener.id), [data, listener.id])
  const { periods } = limits
  const units = unit(query.metric)
  const color = useMemo(() => {
    // Imported catalog order follows lifetime play rank per listener, independent of filters.
    const ids = privateData
      ? data.artists.filter((a) => a.ownerId === listener.id).map((a) => a.id)
      : data.artists.map((a) => a.id)
    return palette(ids)
  }, [data, privateData, listener.id])
  const { listenerId, timeZone, startDate, endDate, metric, view, artistId } = query
  // Focusing an artist should never rescan the listener's full history.
  const totals = useMemo(
    () => analyze(data, { listenerId, timeZone, startDate, endDate, metric, view, artistId: null }),
    [data, listenerId, timeZone, startDate, endDate, metric, view],
  )
  const report = useMemo(
    () => ({ ...totals, selected: totals.artists.find((a) => a.id === artistId) ?? null }),
    [totals, artistId],
  )
  const { months, byCategory } = report
  const filterKey = [listenerId, startDate, endDate, metric, view].join('/')
  const select = (id: string) => change({ artistId: query.artistId === id ? null : id })
  const clear = () => change({ artistId: null })
  const showAll = () => {
    setExpanded(true)
    requestAnimationFrame(() => document.getElementById('rankings')?.scrollIntoView({ block: 'start' }))
  }
  const shared = { report, metric: query.metric, color, select, units, expand: showAll }
  const showMatrix = history && historyChart === 'heatmap'
  const profileArtist = profileId ? report.artists.find((artist) => artist.id === profileId) : undefined
  const profileName = profileId ? data.artists.find((artist) => artist.id === profileId)?.name : undefined
  const from = months[0]?.key
  const through = months.at(-1)?.key

  function openProfile(id: string) {
    setProfileId(id)
    requestAnimationFrame(() => {
      window.scrollTo(0, 0)
      heading.current?.focus({ preventScroll: true })
    })
  }

  function closeProfile() {
    setProfileId(null)
    requestAnimationFrame(() => profileButton.current?.focus())
  }

  function navigate(toHistory: boolean) {
    setProfileId(null)
    setHistory(toHistory)
  }

  const preset = query.endDate === limits.endDate && periods.some(([start]) => start === query.startDate)
  const controls = (
    <div className="controls">
      <Choice
        label="Date range"
        options={[
          ...periods,
          ...(preset ? [] : [['active', 'Custom'] as const]),
          ['custom', 'Choose dates…'],
        ]}
        value={preset ? query.startDate : 'active'}
        onChange={(startDate) => {
          if (startDate === 'custom' || startDate === 'active') dialog.current?.showModal()
          else change({ startDate, endDate: limits.endDate, artistId: profileId ? artistId : null })
        }}
      >
        <CalendarDays />
      </Choice>
      <Choice
        label="Attribution"
        options={[
          ['personal', 'Personal'],
          ['complete', 'Complete'],
        ]}
        value={query.view}
        onChange={(view) => change({ view: view === 'personal' ? 'personal' : 'complete' })}
      >
        {query.view === 'personal' ? <UserRound /> : <UsersRound />}
      </Choice>
      <div className="switch metric" role="group" aria-label="Listening metric">
        <button aria-pressed={query.metric === 'count'} onClick={() => change({ metric: 'count' })}>
          <Music2 />
          Plays
        </button>
        <button aria-pressed={query.metric === 'duration'} onClick={() => change({ metric: 'duration' })}>
          <Clock3 />
          Hours
        </button>
      </div>
      {open &&
        (privateData ? (
          <button className="choice open" onClick={reset}>
            <FolderOpen />
            Use demo
          </button>
        ) : (
          <label className="choice open">
            <FolderOpen />
            Open history
            <input
              type="file"
              aria-label="Open local history"
              accept=".gz"
              onChange={(e) => {
                open(e.currentTarget.files?.[0])
                e.currentTarget.value = ''
              }}
            />
          </label>
        ))}
    </div>
  )
  const spotlight = (
    <Spotlight {...shared} clear={clear} openProfile={openProfile} profileButton={profileButton} />
  )
  return (
    <div className="app">
      <Dates
        key={query.startDate + query.endDate}
        dialog={dialog}
        min={limits.from}
        max={limits.through}
        from={from}
        through={through!}
        apply={(startDate, endDate) => change({ startDate, endDate, artistId: profileId ? artistId : null })}
      />
      <header>
        <div className="brand">
          <img alt="" src="./mark.svg" />
          Listenome
        </div>
        <nav aria-label="Explore">
          <button aria-pressed={!history && !profileId} onClick={() => navigate(false)}>
            Overview
          </button>
          <button aria-pressed={history && !profileId} onClick={() => navigate(true)}>
            History
          </button>
        </nav>
        <div className="header-actions">
          <ThemeToggle />
          <div className="person">
            <Choice
              label="Listener"
              options={people.map((p) => [p.id, p.name])}
              value={listener.id}
              onChange={(listenerId) => {
                setProfileId(null)
                change({ listenerId })
              }}
            >
              <b>
                {listener.name
                  .split(' ')
                  .map((word) => word[0])
                  .join('')}
              </b>
            </Choice>
          </div>
        </div>
      </header>
      <main className="layout">
        {profileId && (
          <button className="plain back" onClick={closeProfile}>
            <ArrowLeft /> Back to {history ? 'History' : 'Overview'}
          </button>
        )}
        <div className="intro">
          <div>
            <h1 ref={heading} tabIndex={-1} className={profileId ? 'profile-heading' : undefined}>
              {profileId ? (
                profileName
              ) : history ? (
                <>
                  Artist <em>history</em>
                </>
              ) : (
                <>
                  Listening <em>history</em>
                </>
              )}
            </h1>
            <div className="summary" aria-live="polite">
              {!profileId && (
                <>
                  <strong data-testid="total">
                    {report.total === null ? 'Unavailable' : amount(report.total, query.metric) + ' ' + units}
                  </strong>
                  <span>{report.artists.length} artists</span>
                </>
              )}
              {!profileArtist && from && through && (
                <span>
                  {month(from)}
                  {through !== from && ' – ' + month(through)}
                </span>
              )}
            </div>
          </div>
          {controls}
        </div>
        {status && (
          <p className="notice" role="status">
            {status}
          </p>
        )}
        <Quality
          report={report}
          query={query}
          privateData={privateData}
          stats={data.diagnostics?.[listenerId]}
        />
        {profileId ? (
          profileArtist ? (
            <section className="artist-profile" aria-label="Artist listening profile">
              <ArtistFeature
                artist={profileArtist}
                metric={metric}
                units={units}
                color={color}
                history={{ months, queryKey: filterKey }}
              />
            </section>
          ) : (
            <p className="empty">No listening for this artist with the current filters.</p>
          )
        ) : (
          <>
            {history && (
              <div className="history-views">
                <div className="switch" role="group" aria-label="History visualization">
                  <button
                    aria-pressed={historyChart === 'heatmap'}
                    onClick={() => setHistoryChart('heatmap')}
                  >
                    Artist heatmap
                  </button>
                  <button
                    aria-pressed={historyChart === 'streamgraph'}
                    onClick={() => setHistoryChart('streamgraph')}
                  >
                    Streamgraph
                  </button>
                </div>
              </div>
            )}
            {!report.artists.length && (showMatrix || report.total === null) ? (
              <p className="empty">
                {report.count > 0 && metric === 'duration' && report.total === null
                  ? 'No reliable listening time for this period. Select Plays to explore it.'
                  : report.total === null
                    ? 'No coverage for this period.'
                    : 'No identified artists in this view.'}
              </p>
            ) : (
              <>
                {showMatrix ? (
                  <>
                    <Matrix {...shared} key={filterKey} />
                    <div className="history-spotlight">{spotlight}</div>
                  </>
                ) : (
                  <>
                    <Timeline {...shared} key={filterKey} />
                    {report.selected && (
                      <div className="selection">
                        <button onClick={clear}>
                          <X /> {report.selected.name}
                        </button>
                        <a href="#spotlight">View spotlight</a>
                      </div>
                    )}
                    {!!report.artists.length && (
                      <div className="details">
                        <Rankings
                          key={filterKey}
                          {...shared}
                          expanded={expanded}
                          expand={() => setExpanded(!expanded)}
                        />
                        {spotlight}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
        <footer>
          <div>
            <Disc3 /> {listener.timeZone} ·{' '}
            {privateData ? 'Private, on this device' : 'Fictional listening history'}
          </div>
          <div>
            {query.view === 'personal' ? 'Filtered out' : 'Included'} (events) · {count(byCategory.child)}{' '}
            bedtime · {count(byCategory.shared)} shared · {count(byCategory.excluded)} other
          </div>
          <div>
            {amount(report.unknownTrackValue, query.metric)} {units} with unknown tracks
            {query.metric === 'duration' &&
              report.unknownDurationCount > 0 &&
              ` · ${count(report.unknownDurationCount)} unknown durations omitted`}
          </div>
        </footer>
      </main>
    </div>
  )
}
