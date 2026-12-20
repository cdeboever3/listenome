import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  CalendarDays,
  ChevronDown,
  Clock3,
  Disc3,
  GalleryVerticalEnd,
  FolderOpen,
  Music2,
  PanelsTopLeft,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { analyze } from '../analytics/report.ts'
import { Matrix, Timeline } from '../charts/Timeline.tsx'
import { Quality } from '../components/Quality.tsx'
import { Dates } from '../components/Dates.tsx'
import { Rankings, Spotlight } from '../components/Artists.tsx'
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
  atlas: boolean
  setAtlas: (value: boolean) => void
}
export function App({ data, privateData, status, open, reset, atlas, setAtlas }: Props) {
  const [query, setQuery] = useState(() => initialQuery(data))
  const dialog = useRef<HTMLDialogElement>(null)
  const [history, setHistory] = useState(false)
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
  const matrix = atlas ? !history : history
  const from = months[0]?.key
  const through = months.at(-1)?.key
  const nav = (
    <nav aria-label="Explore">
      <button aria-pressed={!history} onClick={() => setHistory(false)}>
        {atlas ? 'Collection' : 'Overview'}
      </button>
      <button aria-pressed={history} onClick={() => setHistory(true)}>
        {atlas ? 'Timeline' : 'History'}
      </button>
    </nav>
  )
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
          else change({ startDate, endDate: limits.endDate, artistId: null })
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
  const spotlight = <Spotlight {...shared} clear={clear} />
  return (
    <div className={atlas ? 'app atlas' : history ? 'app archive history' : 'app archive'}>
      <Dates
        key={query.startDate + query.endDate}
        dialog={dialog}
        min={limits.from}
        max={limits.through}
        from={from}
        through={through!}
        apply={(startDate, endDate) => change({ startDate, endDate, artistId: null })}
      />
      <header>
        <div className="brand">
          <img alt="" src="./mark.svg" />
          Listenome
        </div>
        {!atlas && nav}
        <div className="switch concepts" role="group" aria-label="Design concept">
          <button onClick={() => setAtlas(false)} aria-pressed={!atlas}>
            <PanelsTopLeft />
            Archive
          </button>
          <button onClick={() => setAtlas(true)} aria-pressed={atlas}>
            <GalleryVerticalEnd />
            Atlas
          </button>
        </div>
        <div className="person">
          <Choice
            label="Listener"
            options={people.map((p) => [p.id, p.name])}
            value={listener.id}
            onChange={(listenerId) => change({ listenerId })}
          >
            <b>
              {listener.name
                .split(' ')
                .map((word) => word[0])
                .join('')}
            </b>
          </Choice>
        </div>
      </header>
      <div className="layout">
        {atlas && (
          <aside>
            {nav}
            {controls}
          </aside>
        )}
        <main>
          <div className="intro">
            <div>
              <h1>
                {atlas ? (
                  history ? (
                    'Listening timeline'
                  ) : (
                    'Record collection'
                  )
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
                <strong data-testid="total">
                  {report.total === null ? 'Unavailable' : amount(report.total, query.metric) + ' ' + units}
                </strong>
                <span>{report.artists.length} artists</span>
                {from && through && (
                  <span>
                    {month(from)}
                    {through !== from && ' – ' + month(through)}
                  </span>
                )}
              </div>
            </div>
            {!atlas && controls}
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
          {!report.artists.length ? (
            <p className="empty">
              {report.count > 0 && metric === 'duration' && report.total === null
                ? 'No reliable listening time for this period. Select Plays to explore it.'
                : report.total === null
                  ? 'No coverage for this period.'
                  : 'No identified artists in this view.'}
            </p>
          ) : (
            <>
              {(atlas || matrix) && spotlight}
              {matrix ? (
                <Matrix {...shared} key={filterKey} />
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
                  <div className="details">
                    <Rankings
                      key={filterKey}
                      {...shared}
                      expanded={expanded}
                      expand={() => setExpanded(!expanded)}
                    />
                    {!atlas && spotlight}
                  </div>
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
    </div>
  )
}
