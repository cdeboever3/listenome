import { useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  CalendarDays,
  ChevronDown,
  Clock3,
  Disc3,
  GalleryVerticalEnd,
  Layers,
  Music2,
  PanelsTopLeft,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { analyze } from '../analytics/report.ts'
import { Matrix, Timeline } from '../charts/Timeline.tsx'
import { Dates } from '../components/Dates.tsx'
import { Rankings, Spotlight } from '../components/Artists.tsx'
import type { Library, Query } from '../domain/model.ts'
import { amount, count, month, palette, sources, unit } from './format.ts'
import { initialQuery, periods, updateQuery } from './query.ts'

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

export function App({ data }: { data: Library }) {
  const [query, setQuery] = useState(() => initialQuery(data))
  const dialog = useRef<HTMLDialogElement>(null)
  const [atlas, setAtlas] = useState(false)
  const [history, setHistory] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const change = (changes: Partial<Query>) => setQuery((q) => updateQuery(data, q, changes))
  const people = data.listeners
  const listener = people.find((p) => p.id === query.listenerId)!
  const accounts = data.accounts.filter((a) => a.listenerId === listener.id)
  const provider = accounts.find((a) => a.id === query.accountId)!.provider
  const units = unit(query.metric, provider)
  const color = useMemo(() => palette(data.artists.map((a) => a.id)), [data])
  const report = useMemo(() => analyze(data, query), [data, query])
  const { months, byCategory } = report
  const gaps = months.filter((m) => m.coverage === 'unknown').length
  const partial = months.filter((m) => m.coverage === 'partial').length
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
  const preset = query.endDate === '2026-01-01' && periods.some(([start]) => start === query.startDate)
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
          else change({ startDate, endDate: '2026-01-01', artistId: null })
        }}
      >
        <CalendarDays />
      </Choice>
      <Choice
        label="Source"
        options={accounts.map((a) => [a.id, sources[a.provider]])}
        value={query.accountId}
        onChange={(accountId) => change({ accountId })}
      >
        <Layers />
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
          {provider === 'spotify' ? 'Plays' : 'Scrobbles'}
        </button>
        <button
          aria-pressed={query.metric === 'duration'}
          disabled={provider === 'lastfm'}
          onClick={() => change({ metric: 'duration' })}
        >
          <Clock3 />
          Hours
        </button>
      </div>
    </div>
  )
  const spotlight = <Spotlight {...shared} clear={clear} />
  return (
    <div className={atlas ? 'app atlas' : history ? 'app archive history' : 'app archive'}>
      <Dates
        key={query.startDate + query.endDate}
        dialog={dialog}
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
                <span className="synthetic">Synthetic data</span>
              </div>
            </div>
            {!atlas && controls}
          </div>
          {provider === 'lastfm' && (
            <p className="notice">Last.fm scrobbles have no observed duration. Hours are unavailable.</p>
          )}
          {(gaps > 0 || partial > 0) && (
            <p className="notice">
              Incomplete coverage · {gaps} missing months (gaps) · {partial} partial months. Underlines mark
              partial periods. Totals include recorded activity only.
            </p>
          )}
          {!report.artists.length ? (
            <p className="empty">
              {report.total === null ? 'No coverage for this period.' : 'No identified artists in this view.'}
            </p>
          ) : (
            <>
              {(atlas || matrix) && spotlight}
              {matrix ? (
                <Matrix {...shared} key={query.accountId + query.startDate + query.endDate} />
              ) : (
                <>
                  <Timeline {...shared} key={query.accountId + query.startDate + query.endDate} />
                  {report.selected && (
                    <div className="selection">
                      <button onClick={clear}>
                        <X /> {report.selected.name}
                      </button>
                      <a href="#spotlight">View spotlight</a>
                    </div>
                  )}
                  <div className="details">
                    <Rankings {...shared} expanded={expanded} expand={() => setExpanded(!expanded)} />
                    {!atlas && spotlight}
                  </div>
                </>
              )}
            </>
          )}
          <footer>
            <div>
              <Disc3 /> {sources[provider]} · {listener.timeZone} ·{' '}
              {accounts.length > 1 ? 'Overlapping sources shown separately' : 'One source'}
            </div>
            <div>
              {query.view === 'personal' ? 'Filtered out' : 'Included'} (events) · {count(byCategory.child)}{' '}
              bedtime · {count(byCategory.shared)} shared · {count(byCategory.excluded)} other
            </div>
            <div>
              {amount(report.unknownTrackValue, query.metric)} {units} with unknown tracks
              {query.metric === 'duration' &&
                report.unknownDurationCount > 0 &&
                ` · ${count(report.unknownDurationCount)} missing durations omitted`}
            </div>
          </footer>
        </main>
      </div>
    </div>
  )
}
