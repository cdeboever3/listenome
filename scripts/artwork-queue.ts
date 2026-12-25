// Lists covers worth fetching for discovery, most useful first. Offline. Fetching them needs separate approval.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { collection } from '../src/analytics/compare.ts'
import { discover, shortlist } from '../src/analytics/discovery.ts'
import { initialQuery } from '../src/app/query.ts'
import { output } from './files.ts'
import { openPrivate } from './private.ts'
import { save } from './save.ts'

type Entry = { release_group_mbid: string; title: string; credit: string; year: number | null; lead: number; shelf: number; reserve: number }
const { history, overlay, digest } = openPrivate()
const manifest = join(output, 'artwork', 'artwork.json')
const cached = new Set<string>()
if (existsSync(manifest)) {
  const { albums } = JSON.parse(readFileSync(manifest, 'utf8')) as { albums: Record<string, { releaseGroupMbid?: string; file?: string; approvedFront?: boolean }> }
  for (const [id, x] of Object.entries(albums)) if (x.file && x.approvedFront)
    for (const key of [x.releaseGroupMbid, overlay.album.get(id)?.key]) if (key) cached.add(key)
}
const queue = new Map<string, Entry>()
let shown = 0, ready = 0
const sides = history.listeners.map(l => collection(history, overlay, initialQuery(history, l)))
for (const a of sides) for (const b of sides) {
  if (a === b) continue
  const shelf = discover(a, b, overlay), keys = new Set(shelf.map(c => c.key))
  // The shelf comes first. Shortlisted artists wait, because a curator may still choose them.
  for (const [place, item] of [...shelf, ...shortlist(a, b, overlay).filter(c => !keys.has(c.key))].entries()) {
    const album = item.albums[0]?.fact
    if (!album) continue
    if (place < shelf.length) {
      shown++
      if (cached.has(album.group)) ready++
    }
    if (cached.has(album.group)) continue
    const entry = queue.get(album.group) ?? { release_group_mbid: album.group, title: album.title, credit: album.credit, year: album.year, lead: 0, shelf: 0, reserve: 0 }
    entry[place === 0 ? 'lead' : place < shelf.length ? 'shelf' : 'reserve']++
    queue.set(album.group, entry)
  }
}
const weight = (x: Entry) => x.lead * 10 + x.shelf * 3 + x.reserve * .1
const rows = [...queue.values()].sort((x, y) => weight(y) - weight(x) || (x.release_group_mbid < y.release_group_mbid ? -1 : 1))
save('discovery-artwork-queue.json', JSON.stringify({ source_history_sha256: digest, similarity: overlay.similarity?.version ?? null, albums: rows }, null, 1))
console.log(JSON.stringify({ shownAlbums: shown, alreadyCached: ready, leads: rows.filter(x => x.lead).length,
  shelf: rows.filter(x => !x.lead && x.shelf).length, reserve: rows.filter(x => !x.lead && !x.shelf).length }))
