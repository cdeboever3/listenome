import { useDirectory } from './Directory.tsx'
import { ArrowDown, ArrowRight, ArrowUp, X } from 'lucide-react'
import type { Ref } from 'react'
import type { Month, RankedArtist } from '../domain/report.ts'
import { amount, month, percent } from '../app/format.ts'
import type { ChartProps } from '../charts/Timeline.tsx'
import { ArtistHistory } from '../charts/ArtistHistory.tsx'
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
  color,
  metric,
  select,
  expanded,
  expand,
  units,
}: ChartProps & { expanded: boolean }) {
  const { page, tools } = useDirectory(report.artists)
  return (
    <section className="rankings" id="rankings">
      <div className="section-title">
        <h2>Top artists</h2>
        {report.artists.length > 8 && (
          <button className="plain" onClick={expand} aria-expanded={expanded}>
            {expanded ? (
              <>
                Show less <ArrowUp />
              </>
            ) : (
              <>
                Browse {report.artists.length} <ArrowDown />
              </>
            )}
          </button>
        )}
      </div>
      {expanded && tools}
      {(expanded ? page : report.artists.slice(0, 8)).map((row) => (
        <button
          className="rank"
          key={row.id}
          onClick={() => select(row.id)}
          aria-pressed={row === report.selected}
        >
          <small>{String(report.artists.indexOf(row) + 1).padStart(2, '0')}</small>
          <i style={{ background: color(row.id) }} />
          <strong className="clamp" title={row.name}>
            {row.name}
          </strong>
          <Sparkline row={row} color={color(row.id)} />
          <span>
            {amount(row.value, metric)} <span className="sr">{units}</span>
          </span>
          <small>{percent(row.share)}</small>
        </button>
      ))}
    </section>
  )
}

// Original sleeve illustration. Geometry is decoration and does not encode listening data.
function Sleeve({ artist, hue }: { artist: RankedArtist; hue: string }) {
  const seed = [...artist.id].reduce((n, c) => n + c.charCodeAt(0), 0)
  const sun = 54 + (seed % 96)
  return (
    <div className="sleeve" aria-hidden="true">
      <div className="vinyl" style={{ color: hue }} />
      <svg viewBox="0 0 200 200">
        <defs>
          <filter id="grain">
            <feTurbulence baseFrequency=".67" numOctaves="3" stitchTiles="stitch" />
          </filter>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor={hue} />
            <stop offset="1" stopColor="#ffda91" />
          </linearGradient>
        </defs>
        <rect width="200" height="200" fill="url(#sky)" />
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
          filter="url(#grain)"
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
  metric,
  units,
  color,
  clear,
  openProfile,
  profileButton,
}: Pick<ChartProps, 'report' | 'metric' | 'units' | 'color'> & {
  clear: () => void
  openProfile: (id: string) => void
  profileButton: Ref<HTMLButtonElement>
}) {
  const artist = report.selected ?? report.artists[0]
  if (!artist) return null
  return (
    <section className="spotlight" id="spotlight" aria-live="polite">
      <div className="section-title">
        <h2>Artist spotlight</h2>
        {report.selected && (
          <button className="plain" onClick={clear}>
            <X /> Clear selection
          </button>
        )}
      </div>
      <ArtistFeature artist={artist} metric={metric} units={units} color={color}>
        <button className="plain profile-link" ref={profileButton} onClick={() => openProfile(artist.id)}>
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
  children,
}: Pick<ChartProps, 'metric' | 'units' | 'color'> & {
  artist: RankedArtist
  history?: { months: Month[]; queryKey: string }
  children?: React.ReactNode
}) {
  const TrackHeading = history ? 'h2' : 'h4'
  return (
    <div className="feature">
      <Sleeve artist={artist} hue={color(artist.id)} />
      <div className="artist-summary">
        {!history && (
          <h3 className="clamp" title={artist.name}>
            {artist.name}
          </h3>
        )}
        <p>
          {amount(artist.value, metric)} {units} <span>·</span> {percent(artist.share)} of total
        </p>
        {!history && <Sparkline row={artist} color={color(artist.id)} />}
        <div className="facts">
          <span>
            First heard in range<b>{month(artist.firstDate)}</b>
          </span>
          {artist.peakMonth && (
            <span>
              Peak month<b>{month(artist.peakMonth.key)}</b>
            </span>
          )}
        </div>
        {children}
      </div>
      {history && (
        <ArtistHistory
          key={history.queryKey}
          artist={artist}
          months={history.months}
          metric={metric}
          color={color(artist.id)}
        />
      )}
      <div className="tracks">
        <TrackHeading>Top tracks</TrackHeading>
        {artist.tracks.slice(0, history ? 20 : 3).map((track) => (
          <div className="track" key={track.id}>
            <strong>{track.name}</strong>
            <span>{track.album}</span>
            <span>
              {amount(track.value, metric)} {units}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
