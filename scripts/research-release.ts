// Manual, local publication for one authorized context. No provider or network calls.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { discover } from '../src/analytics/discovery.ts'
import { songTitle } from '../src/app/discoveryText.ts'
import { copyProblems, releaseVersion } from '../src/editorial/contract.ts'
import type { CatalogRecord, Direction, Release, ReleasedPick, ResearchSource } from '../src/editorial/contract.ts'
import { supportFor } from '../src/editorial/packet.ts'
import { listeningEvidence, researchCandidate, researchVersion, shortText, validSources } from '../src/editorial/research.ts'
import { activate, bindingsFor, current, releaseId, sha256, write } from './editorial.ts'
import { output } from './files.ts'
import { catalog, privateContext, research } from './research.ts'
import type { ResearchContext } from './research.ts'

type Data = ResearchContext & { digest: string; records?: CatalogRecord[] }
export type Draft = {
  artist: string; group: string; familiar: string[]; friendSong: string | null; recipientSongs: string[]
  headline: string; description: string; category: ReleasedPick['category']; limitations: string; confidence: ReleasedPick['confidence']
  citations: string[]; rationale: string
}
type Sources = Record<string, ResearchSource & { group: string }>
export function contextFor(data: Data, model: string) {
  if (!shortText(model, 100)) throw Error('Missing researcher')
  return { version: researchVersion, recipient: data.recipient.query.listenerId, friend: data.friend?.query.listenerId ?? null,
    bindings: bindingsFor(data.overlay, data.digest, 'research', model) }
}

function checkPick({ recipient: a, friend: b, overlay, records }: Data, draft: Draft, sources: Sources): ReleasedPick {
  const { artist, group, category, familiar, headline, description, confidence, limitations, citations, friendSong, recipientSongs } = draft
  const record = records?.find(x => x.artist === artist && x.group === group)
  if (!b && overlay.provenance && !record) throw Error('No official group with this artist credit')
  const item = researchCandidate(a, b, overlay, artist, group, familiar, category, recipientSongs, record)
  if (!item) throw Error('Check artist, release group, category and familiar artists')
  const listening = listeningEvidence(a, b, artist, familiar, friendSong, recipientSongs)
  if (!listening) throw Error('Unsupported listening evidence')
  if (!shortText(headline, 110) || !shortText(description, 700) || !shortText(draft.rationale, 800) ||
    !shortText(limitations, 350) || !['high', 'medium', 'low'].includes(confidence)) throw Error('Invalid editorial fields')
  if (!Array.isArray(citations) || !citations.length || citations.length > 4 || new Set(citations).size !== citations.length)
    throw Error('Expected one to four distinct citations')
  const references = citations.map(id => {
    const x = sources[id]
    if (typeof id !== 'string' || !Object.hasOwn(sources, id) || !x || x.group !== group) throw Error('Unsupported source')
    const { title, url, summary, basis, accessed } = x
    return { title, url, summary, basis, accessed }
  })
  if (!validSources(references)) throw Error('Check citations and factual support')
  const album = item.albums[0], { title, year, credit } = album.fact
  const start = { kind: 'album' as const, key: group, title, support: b ? supportFor(album) : 'our_suggestion' as const }
  const problems = copyProblems(draft, {
    artist: item.artist.name, recipient_exposure: item.here ? 'familiar' : 'none_recorded', group_formed: null, origin: null,
    starts: [{ ...start, id: 'album', year, credited_to: credit }], evidence: [], discography: [],
  }, familiar.map(id => a.items.artist.get(id)!.name), [
    ...references.map(x => x.summary), ...(listening.song ? [songTitle(listening.song.name)] : []), ...listening.songs.map(x => songTitle(x.name)),
  ])
  if (problems.length) throw Error(problems.join(', '))
  return { artist, category, headline, description, start, familiar, confidence, limitations, evidence: [],
    claims: [], research: { version: researchVersion, sources: references, friendSong, recipientSongs, ...(record && { record }) } }
}

export function sessionFor(data: Data, model: string) {
  return { started: new Date().toISOString(), context: contextFor(data, model), automatic: !data.friend ? [] : discover(data.recipient, data.friend, data.overlay)
    .map(c => ({ key: c.key, artist: c.artist.name, start: c.albums[0]?.fact.title ?? c.songs[0]?.name })) }
}

export function validate(data: Data, session: ReturnType<typeof sessionFor>, drafts: Draft[], sources: Sources) {
  const ctx = session.context
  if (JSON.stringify(ctx) !== JSON.stringify(contextFor(data, ctx.bindings.model))) throw Error('Stale session or wrong context')
  if (!Array.isArray(drafts) || !drafts.length || drafts.length > 5 || new Set(drafts.map(d => d.artist)).size !== drafts.length)
    throw Error('Choose one to five distinct artists')
  if (!data.friend && data.overlay.provenance) {
    const records = catalog(data.overlay, { artists: drafts.map(d => d.artist), groups: drafts.map(d => d.group) })
    data = { ...data, records: records as CatalogRecord[] }
  }
  const picks = drafts.map((d, i) => {
    try { return checkPick(data, d, sources) }
    catch (e) { throw Error('Pick ' + (i + 1) + ' — ' + (e as Error).message, { cause: e }) }
  })
  const input_sha256 = sha256(JSON.stringify({ session, drafts, sources, picks }))
  const direction = { recipient: ctx.recipient, friend: ctx.friend, input_sha256, picks, status: 'curated' as const }
  return { direction, bindings: ctx.bindings }
}

export function coverQueue(data: Data, direction: Direction) {
  const albums = direction.picks.flatMap((pick, i) => {
    if (data.covers.has(pick.start.key)) return []
    const album = researchCandidate(data.recipient, data.friend, data.overlay, pick.artist, pick.start.key, pick.familiar,
      pick.category, pick.research!.recipientSongs, pick.research!.record)!.albums[0].fact
    return [{ credit: album.credit, title: album.title, release_group_mbid: album.group, lead: Number(!i), shelf: Number(!!i) }]
  })
  return { source_history_sha256: data.digest, input_sha256: direction.input_sha256, albums }
}

export function publishResearch(root: string, id: string, data: Data, approved?: string) {
  if (!/^[a-z0-9-]{1,48}$/.test(id)) throw Error('Invalid session')
  const path = join(root, 'research', id)
  const read = (file: string) => JSON.parse(readFileSync(join(path, file + '.json'), 'utf8'))
  const session = read('session'), drafts: Draft[] = read('draft'), sources = read('sources')
  const { direction, bindings } = validate(data, session, drafts, sources)
  if (!approved) {
    const queue = coverQueue(data, direction)
    const text = JSON.stringify(queue, null, 2)
    write(join(path, 'covers.json'), text)
    return { checked: drafts.length, digest: direction.input_sha256, missing: queue.albums.length, queue: sha256(text) }
  }
  if (direction.input_sha256 !== approved) throw Error('Draft changed. Check again')
  const previous = current(root)
  const retained = previous?.directions.filter(d => d.recipient !== direction.recipient || d.friend !== direction.friend) ?? []
  if (previous && retained.length) {
    const prior = previous.bindings
    if (previous.release_version !== releaseVersion || Object.entries(bindings).some(([k, value]) =>
      k !== 'model' && prior[k as keyof typeof prior] !== value)) throw Error('Cannot combine releases with different sources or rules')
    for (const d of retained) d.researcher ??= prior.model
  }
  const body: Omit<Release, 'release_id'> = { release_version: releaseVersion, generated_at_utc: new Date().toISOString(), bindings, directions: [...retained, { ...direction, researcher: bindings.model }] }
  const release = { ...body, release_id: releaseId(body) }
  const evidence = drafts.map(d => {
    const { song, songs } = listeningEvidence(data.recipient, data.friend, d.artist, d.familiar, d.friendSong, d.recipientSongs)!
    return { artist: !data.friend && !data.recipient.items.artist.has(d.artist)
      ? { matched: null } : research(data, { op: 'artist', key: d.artist, limit: 5 }),
      songs: [...(song ? [song] : []), ...songs].map(({ key, name, credit, plays }) => ({ key, name, credit, plays })),
      anchors: d.familiar.map(key => {
        const { name, plays } = data.recipient.items.artist.get(key)!
        return { key, name, plays }
      }) }
  })
  write(join(path, release.release_id + '.json'), JSON.stringify({ session, drafts, sources, evidence, release,
    previous: previous?.release_id ?? null, validation: { checked: drafts.length, digest: approved } }, null, 2))
  activate(root, release)
  return { published: drafts.length, release: release.release_id }
}

if (import.meta.main) {
  const [command, id, direction, value] = process.argv.slice(2)
  if (!['start', 'check', 'publish'].includes(command) || !id || !/^[a-z0-9-]{1,48}$/.test(id) || !direction ||
    (command !== 'check' && !value)) throw Error('Use start <session> <recipient[:friend]> <model>, check <session> <recipient[:friend]>, or publish <session> <recipient[:friend]> <digest>')
  const root = join(output, 'recommendations'), data = await privateContext(direction)
  if (command === 'start') {
    const path = join(root, 'research', id, 'session.json')
    if (existsSync(path)) throw Error('Session already exists')
    write(path, JSON.stringify(sessionFor(data, value), null, 2))
  } else console.log(publishResearch(root, id, data, command === 'publish' ? value : undefined))
}
