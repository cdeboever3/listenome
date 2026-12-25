import { ArtworkContext, Cover } from './Cover.tsx'
import { ArrowUpRight } from 'lucide-react'
import { useContext } from 'react'
import { amount, count, day, percent, unit } from '../app/format.ts'
import type { EntityRoute } from '../app/explorer.ts'
import type { Query } from '../domain/model.ts'
import type { Report } from '../domain/report.ts'

export function EntityProfile({
  route, report, metric, openProfile,
}: { route: EntityRoute; report: Report; metric: Query['metric']; openProfile: (route: EntityRoute, opener?: HTMLElement) => void }) {
  const provider = useContext(ArtworkContext)
  const track = route.kind === 'track' ? report.getTrackProfile(route.id) : null
  const entity = route.kind === 'album' ? report.getAlbumProfile(route.id) : track
  if (!entity) return <p className="empty">No listening for this {route.kind} with the current filters.</p>
  const known = entity.observedMs + entity.estimatedMs
  const available = entity.count > entity.unknownDurationCount
  const measured = metric === 'count' || available
  const title = route.kind === 'album' ? 'Album listening profile' : 'Track listening profile'
  const related = route.kind === 'album' ? report.tracks.filter(({ albumId }) => albumId === entity.id).slice(0, 20) : []
  const albumArt = route.kind === 'album'
    ? provider.lookup(entity.id)
    : track && track.album !== 'Unknown album' ? provider.lookup(track.albumId) : undefined
  return (
    <section className="entity-profile" aria-label={title}>
      <div className={route.kind === 'album' ? (albumArt ? 'entity-hero' : 'entity-hero entity-hero-fallback') : (albumArt ? 'entity-hero entity-hero-track' : undefined)}>
        {route.kind === 'album' && (
          <Cover album={entity} className={albumArt ? 'cover-hero' : 'cover-fallback'} />
        )}
        {track && albumArt && (
          <button className="cover-button" aria-label={'Open ' + track.album + ' album profile'}
            onClick={(event) => openProfile({ kind: 'album', id: track.albumId }, event.currentTarget)}>
            <Cover album={{ id: track.albumId, name: track.album }} className="cover-track" />
          </button>
        )}
        <div className="entity-hero-body">
          <div className="entity-profile-links">
            <button className="plain profile-link" data-nav-focus="related-artist" onClick={(event) => openProfile({ kind: 'artist', id: entity.artistId }, event.currentTarget)}>
              {entity.artistName} <ArrowUpRight />
            </button>
            {track && (
              <button className="plain profile-link" data-nav-focus="related-album" onClick={(event) => openProfile({ kind: 'album', id: track.albumId }, event.currentTarget)}>
                {track.album} <ArrowUpRight />
              </button>
            )}
          </div>
          <dl className="entity-facts">
            <div><dt>Qualifying plays</dt><dd>{count(entity.count)}</dd></div>
            <div><dt>Listening hours</dt><dd>{amount(available ? known : null, 'duration')}</dd></div>
            <div><dt>Share of {unit(metric)} in range</dt><dd>{percent(report.total && measured ? entity.value / report.total : null)}</dd></div>
            <div><dt>First observed</dt><dd>{day(entity.firstDate)}</dd></div>
            <div><dt>Most recent observed</dt><dd>{day(entity.lastDate)}</dd></div>
          </dl>
        </div>
      </div>
      {route.kind === 'album' && (
        <div className="tracks entity-tracks">
          <h2>Top tracks</h2>
          {!related.length && <p className="caption">No tracks with available {unit(metric)}.</p>}
          {related.map((track) => (
            <button className="track track-album" key={track.id} data-nav-focus={'related-track:' + track.id} onClick={(event) => openProfile({ kind: 'track', id: track.id }, event.currentTarget)}>
              <strong>{track.name}</strong>
              <span>{amount(track.value, metric)} {unit(metric)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
