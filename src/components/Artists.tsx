import { useDirectory } from './Directory.tsx'
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, X } from 'lucide-react'
import { useId, useMemo } from 'react'
import type { Aggregation, Month, RankedAlbum, RankedArtist, RankedTrack } from '../domain/report.ts'
import { amount, count, day, month, percent, periodName } from '../app/format.ts'
import type { EntityKind, EntityRoute } from '../app/explorer.ts'
import type { ChartProps } from '../charts/Timeline.tsx'
import { ArtistHistory } from '../charts/ArtistHistory.tsx'
import type { PeriodActions } from './PeriodLinks.tsx'
import { area } from '../charts/plot.tsx'
import { smooth } from '../analytics/chart.ts'

function Sparkline({ row, color }: { row: RankedArtist; color: string }) {
  const values = smooth(row.series, row.series.length > 60 ? 3 : 0)
  const maximum = Math.max(...values.map((n) => n ?? 0), 1)
  return (
    <svg className="spark" viewBox="0 0 140 30" preserveAspectRatio="none" aria-hidden="true">
      <path
        fill={color}
        d={area(
          values.map((n) => (n === null ? null : [1 - n / maximum, 1])),
          140,
          29,
        )}
      />
    </svg>
  )
}

export function Rankings({
  report,
  selected,
  color,
  metric,
  select,
  expanded,
  expand,
  units,
  kind,
  byShare,
  openProfile,
}: Pick<ChartProps, 'report' | 'selected' | 'color' | 'metric' | 'select' | 'expand' | 'units'> & {
  expanded: boolean
  kind: EntityKind
  byShare: boolean
  openProfile: (route: EntityRoute, opener?: HTMLElement) => void
}) {
  const entries: (RankedArtist | RankedAlbum | RankedTrack)[] = kind === 'artist' ? report.artists : kind === 'album' ? report.albums : report.tracks
  const { page, tools } = useDirectory(entries, kind)
  const ranks = useMemo(() => new Map(entries.map((row, i) => [row.id, i + 1])), [entries])
  return (
    <section className="rankings" id="rankings">
      <div className="section-title">
        <h2>Top {kind}s</h2>
        {entries.length > 8 && (
          <button className="plain" onClick={expand} aria-expanded={expanded}>
            {expanded ? (
              <>Show less <ArrowUp /></>
            ) : (
              <>Browse {count(entries.length)} <ArrowDown /></>
            )}
          </button>
        )}
      </div>
      {expanded && tools}
      {!entries.length && <p className="caption">No ranked {kind}s for these filters.</p>}
      {(expanded ? page : entries.slice(0, 8)).map((row) => {
        const artist = 'series' in row ? row : null
        const hue = color('artistId' in row ? row.artistId : row.id)
        const open = (event: React.MouseEvent<HTMLButtonElement>) => openProfile({ kind, id: row.id }, event.currentTarget)
        const share = report.total ? percent(row.value / report.total) : '—'
        return (
          <div className="rank-entry" key={row.id}>
            <button
              className={'rank' + (artist ? '' : ' rank-entity')}
              data-nav-focus={artist ? undefined : 'rank:' + row.id}
              onClick={artist ? () => select(row.id) : open}
              aria-pressed={artist ? row.id === selected?.id : undefined}
            >
              <small>{String(ranks.get(row.id)).padStart(2, '0')}</small>
              <i style={{ background: hue }} />
              <span className="rank-name">
                <strong className="clamp" title={row.name}>{row.name}</strong>
                {'artistName' in row && <span className="clamp">{row.artistName}</span>}
              </span>
              {artist && <Sparkline row={artist} color={hue} />}
              <span className="rank-quantity">
                {byShare ? share : <>{amount(row.value, metric)} <span className="sr">{units}</span></>}
              </span>
              <small>{byShare ? <>{amount(row.value, metric)} <span className="sr">{units}</span></> : share}</small>
            </button>
            {artist && (
              <button className="profile-action" aria-label={'View ' + row.name + ' profile'} onClick={open}>
                <ArrowUpRight />
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}

// Original sleeve illustration. Geometry is decoration and does not encode listening data.
function Sleeve({ artist, hue }: { artist: RankedArtist; hue: string }) {
  const seed = [...artist.id].reduce((n, c) => n + c.charCodeAt(0), 0)
  const sun = 54 + (seed % 96)
  const sleeveId = useId()
  return (
    <div className="sleeve" aria-hidden="true">
      <div className="vinyl" style={{ color: hue }} />
      <svg viewBox="0 0 200 200">
        <defs>
          <filter id={sleeveId + '-grain'}>
            <feTurbulence baseFrequency=".67" numOctaves="3" stitchTiles="stitch" />
          </filter>
          <linearGradient id={sleeveId + '-sky'} x2="0" y2="1">
            <stop stopColor={hue} />
            <stop offset="1" stopColor="#ffda91" />
          </linearGradient>
        </defs>
        <rect width="200" height="200" fill={'url(#' + sleeveId + '-sky)'} />
        <circle cx={sun} cy="89" r="46" fill="#fff1c6" />
        <path d="M0 125L45 90 68 104 84 99 102 113 148 96 180 72 200 64V200H0" fill="#58323c" opacity=".6" />
        <path d="M0 87L38 103 65 114 83 116 114 132 137 128 181 99 200 94V200H0" fill="#152632" />
        <path d="M0 137L200 127V200H0" fill={hue} />
        {Array.from({ length: 30 }, (_, i) => {
          const y = 133 + i * 2.4
          const x = sun + Math.sin(seed * i) * 10
          return (
            <path
              key={i}
              stroke="#172532"
              strokeWidth={1 + i * 0.07}
              d={`M0 ${y + 4}L${x - 25 + i * 0.6} ${y} M${x + 24 - i * 0.5} ${y}L200 ${y - 6}`}
            />
          )
        })}
        <rect
          width="200"
          height="200"
          filter={'url(#' + sleeveId + '-grain)'}
          opacity=".32"
          style={{ mixBlendMode: 'overlay' }}
        />
        <text x="12" y="23" fill="#fff9ea" fontFamily="Newsreader" fontSize="17" fontStyle="italic">
          {artist.name.length > 19 ? artist.name.slice(0, 18) + '…' : artist.name}
        </text>
      </svg>
    </div>
  )
}

export function Spotlight({
  report,
  selected,
  metric,
  units,
  color,
  clear,
  openProfile,
}: Pick<ChartProps, 'report' | 'selected' | 'metric' | 'units' | 'color'> & {
  clear: () => void
  openProfile: (id: string, opener?: HTMLElement) => void
}) {
  const artist = selected ?? report.artists[0]
  if (!artist) return null
  return (
    <section className="spotlight" id="spotlight" aria-live="polite">
      <div className="section-title">
        <h2>Artist spotlight</h2>
        {selected && (
          <button className="plain" onClick={clear}>
            <X /> Clear selection
          </button>
        )}
      </div>
      <ArtistFeature artist={artist} metric={metric} units={units} color={color} aggregation={report.aggregation}>
        <button className="plain profile-link" data-nav-focus="spotlight-profile" onClick={(event) => openProfile(artist.id, event.currentTarget)}>
          View artist profile <ArrowRight />
        </button>
      </ArtistFeature>
    </section>
  )
}

export function ArtistFeature({
  artist,
  metric,
  units,
  color,
  history,
  lifetimeShare,
  aggregation = history?.aggregation ?? 'month',
  fullHistory,
  openProfile,
  children,
}: Pick<ChartProps, 'metric' | 'units' | 'color'> & {
  artist: RankedArtist
  history?: { months: Month[]; queryKey: string; aggregation: Aggregation; period: string | null; setPeriod: (key: string | null) => void; actions: PeriodActions }
  lifetimeShare?: number | null
  aggregation?: Aggregation
  fullHistory?: boolean
  openProfile?: (route: EntityRoute, opener?: HTMLElement) => void
  children?: React.ReactNode
}) {
  const TrackHeading = history ? 'h2' : 'h4'
  const known = artist.observedMs + artist.estimatedMs
  const hours = amount(artist.count === artist.unknownDurationCount ? null : known, 'duration')
  const peak = artist.peakMonth
  const otherPeaks = useMemo(() => history && peak ? history.months
    .flatMap(({ key }, i) => {
      const value = artist.series[i]
      return key !== peak.key && value !== null && value > 0 ? [{ key, value }] : []
    })
    .sort((left, right) => right.value - left.value || left.key.localeCompare(right.key))
    .slice(0, 2) : [], [artist, history, peak])
  return (
    <div className="feature">
      <Sleeve artist={artist} hue={color(artist.id)} />
      <div className="artist-summary">
        {!history && <h3 className="clamp" title={artist.name}>{artist.name}</h3>}
        <p>
          {history ? (
            <>{count(artist.count)} plays <span>·</span> {hours === 'Unavailable' ? 'Listening time unavailable' : hours + ' hours'}</>
          ) : (
            <>{amount(artist.value, metric)} {units} <span>·</span> {percent(artist.share)} of total</>
          )}
        </p>
        {!history && <Sparkline row={artist} color={color(artist.id)} />}
        <div className="facts">
          <span>
            First observed<b>{history ? day(artist.firstDate) : month(artist.firstDate)}</b>
          </span>
          {history && <span>Most recent observed<b>{day(artist.lastDate)}</b></span>}
          {peak && (
            <span>
              Peak {aggregation}
              <b>{periodName(peak.key)}{history && ' · ' + amount(peak.value, metric) + ' ' + units}</b>
            </span>
          )}
        </div>
        {history && (
          <div className="profile-coverage">
            <p>{!fullHistory && <>{percent(artist.share)} of selected-range {units} · </>}{percent(lifetimeShare ?? null)} of all-history {units}</p>
            {!!otherPeaks.length && (
              <p>Other top {aggregation}s · {otherPeaks.map(({ key, value }) =>
                periodName(key) + ' (' + amount(value, metric) + ' ' + units + ')',
              ).join(' · ')}</p>
            )}
            <p>
              {amount(artist.observedMs, 'duration')} h measured · {amount(artist.estimatedMs, 'duration')} h estimated
              {' · '}{count(artist.unknownDurationCount)} plays without duration
            </p>
          </div>
        )}
        {children}
      </div>
      {history && (
        <ArtistHistory
          key={history.queryKey}
          artist={artist}
          months={history.months}
          aggregation={history.aggregation}
          period={history.period}
          setPeriod={history.setPeriod}
          actions={history.actions}
          metric={metric}
          color={color(artist.id)}
        />
      )}
      {history && (
        <div className="tracks artist-albums">
          <h2>Top albums</h2>
          {!artist.albums.length && <p className="caption">No albums with available {units}.</p>}
          {artist.albums.slice(0, 12).map((album) => (
            <button className="track track-album" key={album.id} data-nav-focus={'profile-album:' + album.id} onClick={(event) => openProfile?.({ kind: 'album', id: album.id }, event.currentTarget)}>
              <strong>{album.name}</strong>
              <span>{amount(album.value, metric)} {units}</span>
            </button>
          ))}
        </div>
      )}
      <div className="tracks">
        <TrackHeading>Top tracks</TrackHeading>
        {!artist.tracks.length && <p className="caption">No tracks with available {units}.</p>}
        {artist.tracks.slice(0, history ? 20 : 3).map((track) => {
          const content = (
            <>
              <strong>{track.name}</strong>
              <span>{track.album}</span>
              <span>{amount(track.value, metric)} {units}</span>
            </>
          )
          return openProfile ? (
            <button className="track" key={track.id} data-nav-focus={'profile-track:' + track.id} onClick={(event) => openProfile({ kind: 'track', id: track.id }, event.currentTarget)}>
              {content}
            </button>
          ) : <div className="track" key={track.id}>{content}</div>
        })}
      </div>
    </div>
  )
}
