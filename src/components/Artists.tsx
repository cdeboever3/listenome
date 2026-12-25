import { ArtworkContext, Cover } from './Cover.tsx'
import { useDirectory } from './Directory.tsx'
import { ArrowRight, ArrowUpRight, X } from 'lucide-react'
import { useContext, useMemo } from 'react'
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
  featuredOnly,
  timeline,
  featured,
  directory,
  units,
  kind,
  openProfile,
}: Pick<ChartProps, 'report' | 'selected' | 'color' | 'metric' | 'select' | 'featured' | 'units'> & {
  featuredOnly: boolean
  timeline: ChartProps['membership']
  directory: import('./Directory.tsx').DirectoryState
  kind: EntityKind
  openProfile: (route: EntityRoute, opener?: HTMLElement) => void
}) {
  const provider = useContext(ArtworkContext)
  const entries: (RankedArtist | RankedAlbum | RankedTrack)[] = kind === 'artist' ? report.artists : kind === 'album' ? report.albums : report.tracks
  const paged = featuredOnly && timeline !== 'fixed' && featured.length > 10
  const { page, tools } = useDirectory(featuredOnly ? featured : entries,
    featuredOnly ? 'displayed artist' : kind, featuredOnly ? 10 : 20, directory)
  const ranks = useMemo(() => new Map(entries.map((row, i) => [row.id, i + 1])), [entries])
  const galleryAlbums = useMemo(() => {
    if (kind !== 'album') return []
    return (page as RankedAlbum[])
      .filter(album => album.name !== 'Unknown album' && provider.lookup(album.id))
      .slice(0, 6)
  }, [kind, page, provider])
  return (
    <section className="rankings" id="rankings">
      <div className="section-title">
        <h2>{featuredOnly ? timeline === 'fixed' ? 'Featured artists' : 'Displayed artists' : 'Top ' + kind + 's'}</h2>
        <small>{units} · share</small>
      </div>
      {featuredOnly && timeline !== 'fixed' && <p className="ranking-hint">{featured.length} artists · Rank, {units} and share across the full selected range</p>}
      {(!featuredOnly || paged) && tools}
      {kind === 'artist' && <p className="ranking-hint">Select a row for the spotlight · ↗ opens the profile</p>}
      {galleryAlbums.length >= 2 && (
        <div className="album-gallery" aria-label="Album covers in view">
          {galleryAlbums.map((album) => (
            <button
              key={'gallery:' + album.id}
              className="album-card"
              onClick={(event) => openProfile({ kind: 'album', id: album.id }, event.currentTarget)}
            >
              <Cover album={album} />
              <strong className="clamp" title={album.name}>{album.name}</strong>
              <span className="clamp">{album.artistName}</span>
              <small>#{ranks.get(album.id)} · {amount(album.value, metric)} {units}</small>
            </button>
          ))}
        </div>
      )}
      {!entries.length && <p className="caption">No ranked {kind}s for these filters.</p>}
      {(featuredOnly && !paged ? featured : page).map((row) => {
        const artist = 'series' in row ? row : null
        const isAlbum = kind === 'album'
        const hasAlbumArt = isAlbum && row.name !== 'Unknown album' && !!provider.lookup(row.id)
        const hue = color('artistId' in row ? row.artistId : row.id)
        const open = (event: React.MouseEvent<HTMLButtonElement>) => openProfile({ kind, id: row.id }, event.currentTarget)
        const share = report.total ? percent(row.value / report.total) : '—'
        return (
          <div className="rank-entry" key={row.id}>
            <button
              className={'rank' + (artist ? '' : hasAlbumArt ? ' rank-entity rank-album-art' : ' rank-entity')}
              data-nav-focus={artist ? undefined : 'rank:' + row.id}
              onClick={artist ? () => select(row.id) : open}
              aria-pressed={artist ? row.id === selected?.id : undefined}
            >
              <small>{String(ranks.get(row.id)).padStart(2, '0')}</small>
              {hasAlbumArt ? <Cover album={{ id: row.id, name: row.name }} className="cover-row" /> : <i style={{ background: hue }} />}
              <span className="rank-name">
                <strong className="clamp" title={row.name}>{row.name}</strong>
                {'artistName' in row && <span className="clamp">{row.artistName}</span>}
              </span>
              {artist && <Sparkline row={artist} color={hue} />}
              <span className="rank-quantity">
                {amount(row.value, metric)} <span className="sr">{units}</span>
              </span>
              <small>{share}</small>
            </button>
            {artist && (
              <button className="profile-action" data-nav-focus={'profile:' + row.id} aria-label={'View ' + row.name + ' profile'} onClick={open}>
                <ArrowUpRight />
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}

export function Spotlight({
  report,
  selected,
  metric,
  units,
  color,
  fallback,
  clear,
  openProfile,
  openEntity,
}: Pick<ChartProps, 'report' | 'selected' | 'metric' | 'units' | 'color'> & {
  fallback?: RankedArtist
  clear: () => void
  openProfile: (id: string, opener?: HTMLElement) => void
  openEntity?: (route: EntityRoute, opener?: HTMLElement) => void
}) {
  const artist = selected ?? fallback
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
      <ArtistFeature
        artist={artist}
        metric={metric}
        units={units}
        color={color}
        aggregation={report.aggregation}
        openProfile={openEntity}
      >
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
  history?: { months: Month[]; queryKey: string; aggregation: Aggregation; actions: PeriodActions }
  lifetimeShare?: number | null
  aggregation?: Aggregation
  fullHistory?: boolean
  openProfile?: (route: EntityRoute, opener?: HTMLElement) => void
  children?: React.ReactNode
}) {
  const provider = useContext(ArtworkContext)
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

  const coveredAlbums = useMemo(
    () => artist.albums.filter(album => album.name !== 'Unknown album' && provider.lookup(album.id)),
    [artist.albums, provider],
  )
  const spotlightCovers = coveredAlbums.slice(0, 3)
  const leadCover = spotlightCovers[0]
  const profileShelfAlbums = useMemo(() => (history ? coveredAlbums.slice(0, 6) : []), [history, coveredAlbums])
  const profileShelfIds = useMemo(() => new Set(profileShelfAlbums.map(a => a.id)), [profileShelfAlbums])
  const profileRemainingAlbums = useMemo(
    () => (history ? artist.albums.slice(0, 12).filter(a => !profileShelfIds.has(a.id)) : []),
    [history, artist.albums, profileShelfIds],
  )
  const hasSleeve = !!leadCover

  return (
    <div className={hasSleeve ? 'feature' : 'feature feature-no-art'}>
      {hasSleeve && (
        <div className="sleeve">
          {openProfile ? (
            <button
              className="cover-button sleeve-lead"
              aria-label={'Open ' + leadCover.name + ' album profile'}
              onClick={(event) => openProfile({ kind: 'album', id: leadCover.id }, event.currentTarget)}
            >
              <Cover album={leadCover} />
            </button>
          ) : <Cover album={leadCover} />}
          {!history && spotlightCovers.length > 1 && (
            <div className={spotlightCovers.length === 2 ? 'sleeve-thumbs sleeve-thumbs-1' : 'sleeve-thumbs'} aria-label={'More top albums by ' + artist.name}>
              {spotlightCovers.slice(1).map((album) => (
                openProfile ? (
                  <button
                    key={album.id}
                    className="cover-button sleeve-thumb-btn"
                    title={album.name + ' · ' + amount(album.value, metric) + ' ' + units}
                    aria-label={'Open ' + album.name + ' album profile'}
                    onClick={(event) => openProfile({ kind: 'album', id: album.id }, event.currentTarget)}
                  >
                    <Cover album={album} />
                    {spotlightCovers.length === 2 && <span className="sleeve-thumb-meta"><strong className="clamp">{album.name}</strong><small>{amount(album.value, metric)} {units}</small></span>}
                  </button>
                ) : <Cover key={album.id} album={album} />
              ))}
            </div>
          )}
          <small>
            {spotlightCovers.length > 1 && !history
              ? 'Top albums · ' + leadCover.name + ' +' + (spotlightCovers.length - 1)
              : (leadCover.id === artist.albums[0]?.id ? 'Top album by ' + units + ' · ' : 'Album · ') + leadCover.name}
          </small>
        </div>
      )}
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
          actions={history.actions}
          metric={metric}
          color={color(artist.id)}
        />
      )}
      {history && (
        <div className="tracks artist-albums">
          <h2>Top albums</h2>
          {!artist.albums.length && <p className="caption">No albums with available {units}.</p>}
          {profileShelfAlbums.length > 0 && (
            <div className="album-shelf">
              {profileShelfAlbums.map((album) => (
                <button
                  className="album-card"
                  key={album.id}
                  data-nav-focus={'profile-album:' + album.id}
                  onClick={(event) => openProfile?.({ kind: 'album', id: album.id }, event.currentTarget)}
                >
                  <Cover album={album} />
                  <strong className="clamp" title={album.name}>{album.name}</strong>
                  <small>{amount(album.value, metric)} {units}</small>
                </button>
              ))}
            </div>
          )}
          {profileRemainingAlbums.map((album) => {
            const hasArt = album.name !== 'Unknown album' && !!provider.lookup(album.id)
            return (
              <button className="track track-album" key={album.id} data-nav-focus={'profile-album:' + album.id} onClick={(event) => openProfile?.({ kind: 'album', id: album.id }, event.currentTarget)}>
                <strong className="album-title">{hasArt && <Cover album={album} />}{album.name}</strong>
                <span>{amount(album.value, metric)} {units}</span>
              </button>
            )
          })}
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
