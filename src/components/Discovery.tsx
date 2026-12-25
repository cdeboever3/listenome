import { Bookmark } from 'lucide-react'
import { useContext, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Interest, Side } from '../analytics/compare.ts'
import { candidates, discover, evidenceId } from '../analytics/discovery.ts'
import type { AlbumStart, Candidate, Category } from '../analytics/discovery.ts'
import { compareIds } from '../analytics/events.ts'
import { evidenceText, headline, reasons, songTitle } from '../app/discoveryText.ts'
import { count, percent } from '../app/format.ts'
import type { CompareState } from '../app/explorer.ts'
import type { Overlay } from '../data/harmonization.ts'
import type { History } from '../domain/model.ts'
import type { ReleasedPick } from '../editorial/contract.ts'
import { ArtworkContext, Cover } from './Cover.tsx'
import { useCovers } from './useCovers.ts'
import type { CoverAlbum } from './Cover.tsx'
import './discovery.css'

export const categories: Record<Category, string> = {
  connection: 'Musical connection', similar: 'Similar artist', deeper: 'Go deeper', genre: 'Shared genre', essential: 'A friend’s essential',
}
type Card = { item: Candidate; note?: ReleasedPick }
type Saved = { key: string; artist: string; start: string; from: string }
type Profile = (side: Side, item: Interest, type: 'artist' | 'recording' | 'album', label: string, id: string) => ReactNode

// Saved picks last until the page reloads. Private listening choices never enter browser storage.
const shelves = new WeakMap<History, Map<string, Saved>>()

function Sleeve({ cover, title, artist }: { cover?: CoverAlbum; title: string; artist: string }) {
  if (cover) return <figure className="find-sleeve"><Cover album={cover} />
    {cover.name !== title && <figcaption>{cover.name}</figcaption>}</figure>
  const tone = [...artist].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 5
  return <div className="find-sleeve find-type" data-tone={tone} aria-hidden="true"><strong>{title}</strong><span>{artist}</span></div>
}

export function Discovery({ a, b, data, overlay, left, right, state, change, profile, privateData }: {
  a: Side; b: Side; data: History; overlay: Overlay; left: string; right: string; state: CompareState
  change: (changes: Partial<CompareState>) => void; profile: Profile; privateData: boolean
}) {
  const [shelf] = useState(() => shelves.get(data) ?? shelves.set(data, new Map()).get(data)!)
  const [, refresh] = useState(0)
  const [showSaved, setShowSaved] = useState(false)
  const [status, setStatus] = useState('')
  const art = useContext(ArtworkContext)
  const albumCover = useCovers(data, overlay)
  function coverOf(item: Candidate, album?: AlbumStart) {
    const own = [...item.artist.sleeves.values()].filter(x => art.lookup(x.id)).sort((x, y) => y.plays - x.plays || compareIds(x.id, y.id))[0]
    return album && albumCover(album.fact.group) || own || item.albums.map(x => albumCover(x.fact.group)).find(Boolean) || albumCover(item.key)
  }
  const names = useMemo(() => {
    const index = new Map<string, string>()
    for (const side of [b, a]) for (const item of side.items.artist.values()) index.set(item.key, item.name)
    return index
  }, [a, b])
  const nameOf = (key: string) => names.get(key) ?? 'another artist'
  const automatic = useMemo<Card[]>(() => discover(a, b, overlay).map(item => ({ item })), [a, b, overlay])
  const direction = overlay.editorial?.directions.find(d => d.recipient === a.query.listenerId && d.friend === b.query.listenerId)
  const curated = useMemo<Card[]>(() => {
    if (!direction?.picks.length) return []
    // A note stays only while the current filters still support its artist.
    const pool = new Map(candidates(a, b, overlay).map(item => [item.key, item]))
    return direction.picks.flatMap(note => {
      const item = pool.get(note.artist)
      const found = new Set(item?.evidence.map(evidenceId))
      return item && note.evidence.every(id => found.has(id)) ? [{ item, note }] : []
    })
  }, [a, b, overlay, direction])
  const editorial = !!curated.length && !state.automatic
  const cards = editorial ? curated : automatic
  const saved = [...shelf.values()]

  function view({ item, note }: Card, lead: boolean) {
    const album = note?.start.kind === 'album' ? item.albums.find(x => x.fact.group === note.start.key) ?? item.albums[0] : item.albums[0]
    const song = note?.start.kind === 'song' ? b.items.recording.get(note.start.key) ?? item.songs[0] : item.songs[0]
    const id = item.key + ':' + b.query.listenerId
    const albumStart = album && <>{album.observed ? profile(b, album.observed, 'album', album.fact.title, 'album' + item.key) : <em>{album.fact.title}</em>}
      {album.fact.year && ' (' + album.fact.year + ')'}</>
    const songStart = song && <>the song {profile(b, song, 'recording', songTitle(song.name), 'song' + item.key)}</>
    const starts = (note?.start.kind === 'song' ? [songStart, albumStart] : [albumStart, songStart]).filter(Boolean)
    const start = note?.start.title ?? album?.fact.title ?? (song ? songTitle(song.name) : item.artist.name)
    const Title = lead ? 'h3' : 'h4'
    const anchors = note ? note.familiar.flatMap(key => a.items.artist.get(key) ?? [])
      : [...new Map(item.evidence.flatMap(e => 'anchor' in e && e.strength >= .15 ? [[e.anchor.key, e.anchor] as const] : [])).values()].slice(0, 3)
    const kept = shelf.has(id)
    return <article key={item.key} className={lead ? 'find find-lead' : 'find'} aria-label={item.artist.name}>
      <Sleeve cover={coverOf(item, album)} title={album?.fact.title ?? start} artist={item.artist.name} />
      <div className="find-copy">
        <small>{categories[note?.category ?? item.category]}</small>
        <Title>{note?.headline ?? headline(item, nameOf, right)}</Title>
        <p className="find-artist">{profile(b, item.artist, 'artist', item.artist.name, 'pick' + item.key)}</p>
        <p className="find-body">{note?.description ?? reasons(item, nameOf, left, right).join(' ')}</p>
        {!!starts.length && <p className="find-start"><b>Start with</b> {starts.map((x, i) => <span key={i}>{i > 0 && ', or '}{x}</span>)}</p>}
        {!!anchors.length && item.category !== 'essential' && <p className="find-familiar"><b>Already in {left}’s library</b>{' '}
          {anchors.map((x, i) => <span key={x.key}>{i > 0 && ' · '}{profile(a, x, 'artist', x.name, 'anchor' + item.key + x.key)}</span>)}</p>}
        <div className="find-actions">
          <button aria-pressed={kept} onClick={() => {
            if (kept) shelf.delete(id)
            else shelf.set(id, { key: id, artist: item.artist.name, start, from: right })
            setStatus(item.artist.name + (kept ? ' removed from' : ' added to') + ' your list')
            refresh(n => n + 1)
          }}><Bookmark aria-hidden="true" fill={kept ? 'currentColor' : 'none'} /> {kept ? 'Saved' : 'Save for later'}</button>
          <details><summary>Why this pick</summary><div>
            <p>{right} has {count(item.artist.plays)} plays ({percent(item.artist.plays / b.plays)}).
              {' '}{item.here ? left + ' has ' + count(item.here.plays) + '.' : 'No matched plays in ' + left + '’s history.'}</p>
            {!!item.evidence.length && <ul>{item.evidence.slice(0, 6).map(e => <li key={evidenceId(e)}>
              {evidenceText(e, item, nameOf, left, right)} <span>Strength {Math.round(e.strength * 100)}</span></li>)}</ul>}
            {album && !album.observed && <p>{album.fact.title} comes from the reference catalog. It contains {album.songs === 1 ? 'a song' : album.songs + ' songs'} {right} played.
              {' '}We don’t know which release {right} heard.</p>}
            {note && <>{note.claims.some(c => c.basis === 'interpretation') && <p>Descriptions of sound are the curator’s interpretation.</p>}
              {note.limitations && <p>{note.limitations}</p>}<p>Curator’s confidence is {note.confidence}.</p></>}
          </div></details>
        </div>
      </div>
    </article>
  }

  return <section className="finds" aria-labelledby="discover">
    <header>
      <div>
        <h2 id="discover" tabIndex={-1}>From <em>{right}’s</em> library</h2>
        <p>{cards.length ? 'Music worth borrowing, chosen for ' + left + '.' : 'There isn’t enough listening evidence for suggestions yet.'}</p>
      </div>
      <div className="find-tools">
        {!!curated.length && <div className="switch" role="group" aria-label="Kind of suggestions">
          <button aria-pressed={editorial} onClick={() => change({ automatic: false })}>Curated</button>
          <button aria-pressed={!editorial} onClick={() => change({ automatic: true })}>Automatic</button></div>}
        {!!saved.length && <button className="find-saved" aria-expanded={showSaved} onClick={() => setShowSaved(!showSaved)}>
          <Bookmark aria-hidden="true" /> Your list ({saved.length})</button>}
      </div>
    </header>
    <p className="find-status" role="status">{status}</p>
    {showSaved && !!saved.length && <div className="find-list">
      <ul>{saved.map(x => <li key={x.key}><strong>{x.artist}</strong> · {x.start} <span>from {x.from}</span></li>)}</ul>
      <button onClick={() => navigator.clipboard.writeText(saved.map(x => x.artist + ' – ' + x.start).join('\n'))
        .then(() => setStatus('List copied'), () => setStatus('Copying isn’t available here'))}>Copy list</button>
      <p>Your list lasts until this page reloads.</p>
    </div>}
    {!!cards.length && <>{view(cards[0], true)}
      <div className="find-grid">{cards.slice(1).map(card => view(card, false))}</div></>}
    <footer><details><summary>How these are chosen</summary>
      <p>Every artist comes from {right}’s own plays. We look for documented links in MusicBrainz, shared specific genre tags
        {overlay.similarity ? ', ListenBrainz listening sessions' : ''} and artists {left} has only started exploring. Broad tags such as rock or pop never count as similarity.</p>
      <p>{privateData ? 'Relationships from MusicBrainz, CC0. Genre tags CC BY-NC-SA 3.0.' : 'The demo’s artists, connections and notes are fictional.'}
        {editorial && (privateData ? ' Notes were written in advance by ' + overlay.editorial!.bindings.model + ' and checked against this evidence.'
          : ' These sample notes were written by hand to show the format.')}
        {' '}No plays recorded doesn’t mean never heard.</p></details></footer>
  </section>
}
