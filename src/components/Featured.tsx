import { ArrowUpRight, SlidersHorizontal } from 'lucide-react'
import type { Artist } from '../domain/model.ts'
import type { RankedArtist } from '../domain/report.ts'
import { featuredCounts, featuredLimit } from '../app/explorer.ts'
import { useDirectory } from './Directory.tsx'

export function featuredArtists(
  artists: RankedArtist[],
  number: number,
  included: string[],
  excluded: string[],
) {
  const manual = new Set(included)
  const omitted = new Set(excluded)
  const automatic = artists.filter(artist => !omitted.has(artist.id)).slice(0, number)
  const shown = new Set(artists.filter(artist => manual.has(artist.id)))
  for (const artist of automatic) if (shown.size < featuredLimit) shown.add(artist)
  return artists.filter((artist) => shown.has(artist))
}

export function Featured({
  directory,
  catalog,
  featured,
  included,
  automatic,
  setAutomatic,
  toggle,
  reset,
  openProfile,
  color,
  atLimit,
  customized,
}: {
  directory: import('./Directory.tsx').DirectoryState
  catalog: readonly (Pick<Artist, 'id' | 'name'> & { value?: number })[]
  featured: ReadonlySet<string>
  included: string[]
  automatic: number
  setAutomatic: (number: number) => void
  toggle: (id: string, checked: boolean) => void
  reset: () => void
  openProfile: (id: string) => void
  color: (id: string) => string
  atLimit: boolean
  customized: boolean
}) {
  const { page, tools } = useDirectory(catalog, 'artist', 12, directory)
  return (
    <details className="feature-picker">
      <summary>
        <SlidersHorizontal aria-hidden="true" />
        <strong>Choose featured artists</strong>
        <span>{featured.size} featured</span>
      </summary>
      <p className="ranking-hint">Changes switch the timeline to Featured artists. Only artists with ranked listening can be added. Up to {featuredLimit} artists.</p>
      <div className="feature-picker-tools">
        <label className="field">
          Featured count
          <select value={automatic} onChange={(event) => setAutomatic(Number(event.target.value))}>
            {featuredCounts.map((value) => <option key={value} value={value}>{value} automatic</option>)}
          </select>
        </label>
        {customized && <button className="plain" onClick={reset}>Reset selection</button>}
        {tools}
      </div>
      <ul className="feature-results">
        {page.map(({ id, name, value }) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                aria-label={'Feature ' + name}
                checked={featured.has(id) || included.includes(id)}
                disabled={(atLimit || value === undefined) && !featured.has(id) && !included.includes(id)}
                onChange={(event) => toggle(id, event.target.checked)}
              />
              <i style={{ background: color(id) }} />
              <span>{name}{value === undefined && ' · Unranked'}</span>
            </label>
            <button className="profile-action" data-nav-focus={'picker:' + id} aria-label={'Open ' + name + ' profile'} onClick={() => openProfile(id)}>
              <ArrowUpRight />
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
