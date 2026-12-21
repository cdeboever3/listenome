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
  focus: string | null,
) {
  const manual = new Set(included)
  const omitted = new Set(excluded)
  const additions = artists.filter((artist) => manual.has(artist.id))
  const automatic = artists
    .filter((artist) => !omitted.has(artist.id) && !manual.has(artist.id))
    .slice(0, Math.min(number, featuredLimit - additions.length))
  const focused = focus && !omitted.has(focus) ? artists.find((artist) => artist.id === focus) : undefined
  if (focused && !automatic.includes(focused) && !manual.has(focused.id)) {
    if (automatic.length) automatic[automatic.length - 1] = focused
    else if (additions.length < featuredLimit) automatic.push(focused)
  }
  const shown = new Set([...automatic, ...additions])
  return artists.filter((artist) => shown.has(artist))
}

export function Featured({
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
  catalog: readonly Pick<Artist, 'id' | 'name'>[]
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
  const { page, tools } = useDirectory(catalog, 'artist', 12)
  return (
    <details className="feature-picker">
      <summary>
        <SlidersHorizontal aria-hidden="true" />
        <strong>Choose featured artists</strong>
        <span>{featured.size} shown</span>
      </summary>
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
        {page.map(({ id, name }) => (
          <li key={id}>
            <label>
              <input
                type="checkbox"
                aria-label={'Feature ' + name}
                checked={featured.has(id) || included.includes(id)}
                disabled={atLimit && !featured.has(id) && !included.includes(id)}
                onChange={(event) => toggle(id, event.target.checked)}
              />
              <i style={{ background: color(id) }} />
              <span>{name}</span>
            </label>
            <button className="profile-action" aria-label={'Open ' + name + ' profile'} onClick={() => openProfile(id)}>
              <ArrowUpRight />
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
