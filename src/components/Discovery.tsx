import { Bookmark } from 'lucide-react'
import { useContext, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { Interest, Side } from '../analytics/compare.ts'
import { candidates, discover, engineVersion, evidenceId } from '../analytics/discovery.ts'
import type { AlbumStart, Candidate, Category } from '../analytics/discovery.ts'
import { compareIds } from '../analytics/events.ts'
import { evidenceText, headline, reasons, songTitle } from '../app/discoveryText.ts'
import { count, percent } from '../app/format.ts'
import type { CompareState } from '../app/explorer.ts'
import type { Overlay } from '../data/harmonization.ts'
import { SavedList, savedFile, savedId } from '../data/saved.ts'
import type { SavedPick, SavedPlace } from '../data/saved.ts'
import type { History } from '../domain/model.ts'
import type { ReleasedPick } from '../editorial/contract.ts'
import { restoreResearch } from '../editorial/research.ts'
import { supportFor } from '../editorial/packet.ts'
import { ArtworkContext, Cover } from './Cover.tsx'
import { useCovers } from './useCovers.ts'
import type { CoverAlbum } from './Cover.tsx'
import './discovery.css'

export const categories: Record<Category, string> = {
  connection: 'Musical connection', similar: 'You might love', deeper: 'Go deeper', outside: 'Outside your usual rotation', essential: 'A friend’s essential',
}
type Card = { item: Candidate; note?: ReleasedPick }
type Profile = (side: Side, item: Interest, type: 'artist' | 'recording' | 'album', label: string, id: string) => ReactNode

// One list for each open history. Returning to this page keeps it without another read.
const lists = new WeakMap<History, SavedList>()
const places: Record<SavedPlace, string> = {
  file: 'This list is saved in your private Listenome folder on this Mac.', browser: 'This list stays in this browser.',
  page: 'This list lasts until the page reloads.',
}
const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
const level = (strength: number) => strength >= .4 ? 'strong' : strength >= .2 ? 'moderate' : 'slight'

function Sleeve({ cover, title, artist }: { cover?: CoverAlbum; title: string; artist: string }) {
  if (cover) return <figure className="find-sleeve"><Cover album={cover} />
    {cover.name !== title && <figcaption>{cover.name}</figcaption>}</figure>
  const tone = [...artist].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 5
  return <div className="find-sleeve find-type" data-tone={tone} aria-hidden="true"><strong>{title}</strong><span>{artist}</span></div>
}

export function Discovery({ a, b, data, overlay, left, right, state, change, profile, privateData }: {
  a: Side; b: Side | null; data: History; overlay: Overlay; left: string; right: string; state: CompareState
  change: (changes: Partial<CompareState>) => void; profile: Profile; privateData: boolean
}) {
  const personal = b === null
  const origin = b ?? a
  const [list] = useState(() => lists.get(data) ?? lists.set(data, new SavedList(privateData, import.meta.env.DEV ? savedFile : undefined)).get(data)!)
  const { picks: everyone, place, ready } = useSyncExternalStore(list.subscribe, list.get)
  const [showSaved, setShowSaved] = useState(false)
  const [status, setStatus] = useState('')
  const art = useContext(ArtworkContext)
  const albumCover = useCovers(data, overlay)
  function coverOf(item: Candidate, album?: AlbumStart) {
    const own = [...item.artist.sleeves.values()].filter(x => art.lookup(x.id)).sort((x, y) => y.plays - x.plays || compareIds(x.id, y.id))[0]
    return album && albumCover(album.fact.group, album.fact.title) || own || item.albums.map(x => albumCover(x.fact.group, x.fact.title)).find(Boolean) || albumCover(item.key)
  }
  const names = useMemo(() => {
    const index = new Map<string, string>()
    for (const side of [b ?? a, a]) for (const item of side.items.artist.values()) index.set(item.key, item.name)
    return index
  }, [a, b])
  const nameOf = (key: string) => names.get(key) ?? 'another artist'
  const automatic = useMemo<Card[]>(() => !b ? [] : discover(a, b, overlay).map(item => ({ item })), [a, b, overlay])
  const direction = overlay.editorial?.directions.find(d => d.recipient === a.query.listenerId && d.friend === (b?.query.listenerId ?? null))
  const model = direction?.researcher ?? overlay.editorial?.bindings.model
  const curated = useMemo<Card[]>(() => {
    if (direction?.status !== 'curated' || !direction.picks.length) return []
    // A note stays only while the current filters still support its artist.
    const pool = new Map(!b || direction.picks.every(p => p.research) ? [] : candidates(a, b, overlay).map(item => [item.key, item]))
    return direction.picks.flatMap(note => {
      const item = note.research ? restoreResearch(a, b, overlay, note) : pool.get(note.artist)
      const found = new Set(item?.evidence.map(evidenceId))
      return item && note.evidence.every(id => found.has(id)) ? [{ item, note }] : []
    })
  }, [a, b, overlay, direction])
  const editorial = !!curated.length && (personal || !state.automatic)
  const cards = editorial ? curated : automatic
  const saved = everyone.filter(x => x.recipient === a.query.listenerId)
  async function keep(pick: SavedPick, kept: boolean) {
    const done = await list.change(kept ? { remove: pick.id } : { save: pick })
    setStatus(done ? pick.artist.name + (kept ? ' removed from' : ' added to') + ' your list' : 'Your list couldn’t be updated')
  }

  function view({ item, note }: Card, lead: boolean) {
    const album = note?.start.kind === 'album' ? item.albums.find(x => x.fact.group === note.start.key) ?? item.albums[0] : item.albums[0]
    const song = note?.start.kind === 'song' ? origin.items.recording.get(note.start.key) ?? item.songs[0] : item.songs[0]
    const id = savedId(a.query.listenerId, b?.query.listenerId ?? null, item.key)
    const albumStart = album && <>{album.observed ? profile(origin, album.observed, 'album', album.fact.title, 'album' + item.key) : <em>{album.fact.title}</em>}
      {album.fact.year && ' (' + album.fact.year + ')'}{!album.observed && !album.songs && <span className="find-hint"> our suggestion</span>}</>
    const songStart = song && <>the song {profile(origin, song, 'recording', songTitle(song.name), 'song' + item.key)}</>
    const starts = (note?.start.kind === 'song' ? [songStart, albumStart] : [albumStart, songStart]).filter(Boolean)
    const start = note?.start.title ?? album?.fact.title ?? (song ? songTitle(song.name) : item.artist.name)
    const Title = lead ? 'h3' : 'h4'
    const anchors = note ? note.familiar.flatMap(key => a.items.artist.get(key) ?? [])
      : [...new Map(item.evidence.flatMap(e => 'anchor' in e && e.strength >= .15 ? [[e.anchor.key, e.anchor] as const] : [])).values()].slice(0, 3)
    const research = note?.research
    const friendSong = research?.friendSong && b?.items.recording.get(research.friendSong)
    const artistName = (key: string) => key === item.key ? item.artist.name : nameOf(key)
    const related = anchors.filter(x => x.key !== item.key)
    const kept = saved.some(x => x.id === id)
    const title = note?.headline ?? headline(item, nameOf, right)
    const body = note?.description ?? reasons(item, nameOf, left, right).join(' ')
    const pick = (): SavedPick => ({
      id, saved_at_utc: new Date().toISOString(), recipient: a.query.listenerId, friend: b?.query.listenerId ?? null, friend_name: personal ? '' : right,
      artist: { key: item.key, name: item.artist.name },
      start: note ? note.start : album ? { kind: 'album', key: album.fact.group, title: album.fact.title, support: supportFor(album) }
        : song ? { kind: 'song', key: song.key, title: songTitle(song.name), support: 'friend_plays_song' } : null,
      category: note?.category ?? item.category, headline: title, note: body,
      source: { kind: note ? 'curated' : 'automatic', release_id: note ? overlay.editorial!.release_id : null,
        model: note ? model! : null, prompt_version: note ? overlay.editorial!.bindings.prompt_version : null,
        engine_version: engineVersion, generation_id: overlay.provenance?.generation_id ?? null,
        snapshot_id: overlay.provenance?.snapshot_id ?? null, similarity_version: overlay.similarity?.version ?? null },
    })
    return <article key={item.key} className={lead ? 'find find-lead' : 'find'} aria-label={item.artist.name}>
      <Sleeve cover={research && album ? albumCover(album.fact.group, album.fact.title) : coverOf(item, album)} title={album?.fact.title ?? start} artist={item.artist.name} />
      <div className="find-copy">
        <small>{personal && item.category === 'outside' ? 'New territory' : categories[note?.category ?? item.category]}</small>
        <Title>{title}</Title>
        <p className="find-artist">{!item.artist.localId ? item.artist.name : profile(origin, item.artist, 'artist', item.artist.name, 'pick' + item.key)}
          {!!item.artist.labels.length && <span> · {item.artist.labels.slice(0, 2).join(', ')}</span>}</p>
        <p className="find-body">{body}</p>
        {!!starts.length && <p className="find-start"><b>Start with</b> {starts.map((x, i) => <span key={i}>{i > 0 && ', or '}{x}</span>)}</p>}
        {!!related.length && item.category !== 'essential' && <p className="find-familiar"><b>Already in {left}’s library</b>{' '}
          {related.map((x, i) => <span key={x.key}>{i > 0 && ' · '}{profile(a, x, 'artist', x.name, 'anchor' + item.key + x.key)}</span>)}</p>}
        <div className="find-actions">
          <button aria-pressed={kept} disabled={!ready} onClick={() => void keep(pick(), kept)}><Bookmark aria-hidden="true" fill={kept ? 'currentColor' : 'none'} /> {kept ? 'Saved' : 'Save for later'}</button>
          <details><summary>Why this pick</summary><div>
            {b && <p>{right} has {count(item.artist.plays)} plays ({percent(item.artist.plays / b.plays)}).
              {' '}{item.here ? left + ' has ' + count(item.here.plays) + '.' : 'No matched plays in ' + left + '’s history.'}</p>}
            {research && <>
              {friendSong && <p>{right} played “{songTitle(friendSong.name)}” {count(friendSong.plays)} {friendSong.plays === 1 ? 'time' : 'times'}.</p>}
              <p><b>{left}’s recorded plays</b></p>
              <ul>{anchors.map(x => <li key={x.key}>{x.name} · {count(x.plays)}</li>)}
                {research.recipientSongs.map(id => {
                  const track = a.items.recording.get(id)!
                  return <li key={id}>{track.credit} · {profile(a, track, 'recording', '“' + songTitle(track.name) + '”', 'track' + item.key + id)} · {count(track.plays)}</li>
                })}</ul>
            </>}
            {research && !!item.evidence.length && <b>Catalog evidence</b>}
            {!!item.evidence.length && <ul>{item.evidence.slice(0, 6).map(e => <li key={evidenceId(e)}>
              {evidenceText(e, item, artistName, left, right)} <span>({level(e.strength)})</span></li>)}</ul>}
            {item.evidence.some(e => e.kind === 'similarity') && <p>Session places are adjusted for popularity. They don’t show how often people play both artists or prove a musical relationship.</p>}
            {album && <p>{album.observed ? right + '’s export names ' + album.fact.title + '.'
              : album.songs ? album.fact.title + ' comes from the reference catalog. It contains ' + (album.songs === 1 ? 'a song ' : album.songs + ' songs ') + right +
                ' played. We don’t know which release ' + right + ' heard.'
              : album.fact.title + ' is our suggestion. We don’t know whether ' + right + ' played that release.'}</p>}
            {research && <div className="find-sources">
              <b>{!privateData && personal ? 'Fictional session notes' : 'Public sources'}</b>
              <ul>{research.sources.map(x => <li key={x.url}>
                {!privateData && personal ? x.title : <a href={x.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{x.title}</a>}
                <p>{x.basis === 'criticism' ? 'Review' : 'Source note'} · {x.summary}</p>
              </li>)}</ul>
              {(privateData || !personal) && <p>Links open external sites. The listening suggestion is the curator’s judgment.</p>}
            </div>}
            {note && <>{note.claims.some(c => c.basis === 'interpretation') && <p>Descriptions of sound are the curator’s interpretation.</p>}
              {note.claims.some(c => c.basis === 'background') && <p>Some history comes from the curator’s general knowledge. We haven’t checked it against the catalog.</p>}
              {note.limitations && <p>{note.limitations}</p>}<p>Curator’s confidence is {note.confidence}.</p></>}
          </div></details>
        </div>
      </div>
    </article>
  }

  return <section className={personal ? "finds personal-finds" : "finds"} aria-labelledby="discover">
    <header>
      <div>
        <h2 id="discover" tabIndex={-1}>{personal ? <>For <em>{left}</em></> : <>From <em>{right}’s</em> library</>}</h2>
        <p>{personal ? cards.length ? 'Records to try and details to listen for.' : 'There’s no curated collection for this listener yet.'
          : cards.length ? (editorial ? 'Curated' : 'Automatic') + ' picks for ' + left + '.' : 'There isn’t enough listening evidence for suggestions yet.'}</p>
      </div>
      <div className="find-tools">
        {!personal && !!curated.length && <div className="switch" role="group" aria-label="Kind of suggestions">
          <button aria-pressed={editorial} onClick={() => change({ automatic: false })}>Curated</button>
          <button aria-pressed={!editorial} onClick={() => change({ automatic: true })}>Automatic</button></div>}
        {!!saved.length && <button className="find-saved" aria-expanded={showSaved} onClick={() => setShowSaved(!showSaved)}>
          <Bookmark aria-hidden="true" /> Your list ({saved.length})</button>}
      </div>
    </header>
    <p className="find-status" role="status">{status}</p>
    {showSaved && !!saved.length && <div className="find-list">
      <ul>{saved.map(x => <li key={x.id}>
        <div><strong>{x.artist.name}</strong>{x.start && <> · {x.start.kind === 'album' ? <em>{x.start.title}</em> : '“' + x.start.title + '”'}</>}
          <details><summary>{x.headline}</summary><p>{x.note}</p>
            <p>{x.friend === null ? 'Personal Discovery' : (categories[x.category] ?? 'Saved pick') + ' from ' + x.friend_name + '’s library'}, saved {dates.format(new Date(x.saved_at_utc))}.
              {' '}{x.source.kind === 'curated' ? 'Curated note by ' + x.source.model + '.' : 'Automatic pick.'}</p></details></div>
        <button aria-label={'Remove ' + x.artist.name} onClick={() => void keep(x, true)}>Remove</button></li>)}</ul>
      <button onClick={() => navigator.clipboard.writeText(saved.map(x => x.artist.name + (x.start ? ' – ' + x.start.title : '')).join('\n'))
        .then(() => setStatus('List copied'), () => setStatus('Copying isn’t available here'))}>Copy list</button>
      <p>{places[place]}</p>
    </div>}
    {!!cards.length && <>{view(cards[0], true)}
      <div className="find-grid">{cards.slice(1).map(card => view(card, false))}</div></>}
    {(cards.length > 0 || !personal) && <footer><details><summary>How these are chosen</summary>
      {personal && <p>The curator followed leads from this listener’s history into the wider catalog. Picks use personal plays with verified and probable matches. Coverage can be incomplete.</p>}
      {!personal && editorial && cards[0]?.note?.research && <p>The curator explored both libraries and public music sources, including records outside the automatic list. These notes use personal listening with verified and probable matches.</p>}
      {!personal && <p>Every artist comes from {right}’s own plays. We look for documented links in MusicBrainz, shared specific genre tags
        {overlay.similarity ? ', ListenBrainz listening sessions' : ''} and artists {left} has only started exploring. Broad tags such as rock or pop never count as similarity.</p>}
      <p>{privateData ? 'Relationships from MusicBrainz, CC0. Genre tags CC BY-NC-SA 3.0.' : 'The demo’s artists, connections and notes are fictional.'}
        {editorial && (privateData ? ' Notes were written in advance by ' + model + ' and checked against this evidence.'
          : ' These sample notes were written by hand to show the format.')}
        {' '}No plays recorded doesn’t mean never heard.</p></details></footer>}
  </section>
}
