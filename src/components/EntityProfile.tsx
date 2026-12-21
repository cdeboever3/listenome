import { ArrowUpRight } from 'lucide-react'
import { amount, count, day, percent, unit } from '../app/format.ts'
import type { EntityRoute } from '../app/explorer.ts'
import type { Query } from '../domain/model.ts'
import type { Report } from '../domain/report.ts'

export function EntityProfile({
  route, report, metric, openProfile,
}: { route: EntityRoute; report: Report; metric: Query['metric']; openProfile: (route: EntityRoute, opener?: HTMLElement) => void }) {
  const track = route.kind === 'track' ? report.getTrackProfile(route.id) : null
  const entity = route.kind === 'album' ? report.getAlbumProfile(route.id) : track
  if (!entity) return <p className="empty">No listening for this {route.kind} with the current filters.</p>
  const known = entity.observedMs + entity.estimatedMs
  const available = entity.count > entity.unknownDurationCount
  const measured = metric === 'count' || available
  const title = route.kind === 'album' ? 'Album listening profile' : 'Track listening profile'
  const related = route.kind === 'album' ? report.tracks.filter(({ albumId }) => albumId === entity.id).slice(0, 20) : []
  return (
    <section className="entity-profile" aria-label={title}>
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
      <p className="caption">
        {amount(entity.observedMs, 'duration')} h measured · {amount(entity.estimatedMs, 'duration')} h estimated
        {' · '}{count(entity.unknownDurationCount)} plays without duration
      </p>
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
