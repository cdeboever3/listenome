import { useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUpRight, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { albumsWithSharedSongs, collection, compareRows, computePairwiseCoverageContext, levels } from '../analytics/compare.ts'
import type { AlbumRow, Interest, Lens, Order, Side } from '../analytics/compare.ts'
import { compareIds } from '../analytics/events.ts'
import { amount, count, day, percent, sources } from '../app/format.ts'
import { initialQuery } from '../app/query.ts'
import type { CompareState, EntityRoute } from '../app/explorer.ts'
import type { History, Listener, Query } from '../domain/model.ts'
import { demoOverlay, developmentOverlay } from '../data/harmonization.ts'
import type { Overlay } from '../data/harmonization.ts'
import { ArtworkContext, Cover } from './Cover.tsx'
import { ChartHelp } from './ChartHelp.tsx'
import { Discovery } from './Discovery.tsx'
import { useCovers } from './useCovers.ts'
import { songTitle } from '../app/discoveryText.ts'
import './compare.css'

type Props = {
  data: History
  privateData: boolean
  listener: Listener
  peer: Listener | null
  query: Query
  state: CompareState
  change: (changes: Partial<CompareState>) => void
  open: (query: Query, route: EntityRoute | null, opener: HTMLElement, date?: string) => void
}
const cache = new WeakMap<History, Overlay>()
const titles = { artist: 'Artists', recording: 'Songs', album: 'Albums', genre: 'Genres' }
const pageSize = 9

export function Compare(props: Props) {
  const { data, privateData } = props
  const [overlay, setOverlay] = useState<Overlay | null | undefined>(() => cache.get(data) ?? (privateData ? (import.meta.env.DEV ? undefined : null) : demoOverlay(data)))
  useEffect(() => {
    if (overlay !== undefined) {
      if (overlay) cache.set(data, overlay)
      return
    }
    if (!import.meta.env.DEV) return
    let active = true
    developmentOverlay(data).then(value => {
      if (active) setOverlay(value)
    })
    return () => { active = false }
  }, [overlay, data])
  if (overlay === undefined) return <p role="status">{props.peer ? 'Matching the two libraries…' : 'Opening Discovery…'}</p>
  if (!overlay) return <p role="status">{props.peer ? 'Compare' : 'Discovery'} needs a prepared history with matching local catalog data.
    You can still explore each library or switch to the demo.</p>
  const { listener, peer, open } = props
  if (peer) return <Pair {...props} peer={peer} overlay={overlay} />
  const a = library(data, overlay, listener, 'count', 'personal', false)
  return <Discovery key={listener.id} {...props} a={a} b={null} overlay={overlay} left={listener.name} right={listener.name}
    profile={profileLink(open, 'count')} />
}

// Returning from a profile usually revisits the same two full histories.
const recent = new WeakMap<Overlay, Side[]>()
function library(data: History, overlay: Overlay, person: Listener, metric: Query['metric'], view: Query['view'], strict: boolean) {
  const sides = recent.get(overlay) ?? []
  const cached = sides.find(s => s.query.listenerId === person.id && s.query.metric === metric &&
    s.query.view === view && s.verifiedArtists === strict)
  if (cached) return cached
  const side = collection(data, overlay, { ...initialQuery(data, person), metric, view }, strict)
  recent.set(overlay, [side, ...sides.slice(0,1)])
  return side
}

function Sleeves({ item, fallback }: { item: Interest; fallback?: Interest }) {
  const art = useContext(ArtworkContext)
  for (const row of [item, fallback]) {
    if (!row) continue
    const album = [...row.sleeves.values()].filter(x => art.lookup(x.id))
      .sort((a,b) => b.plays - a.plays || compareIds(a.id,b.id))[0]
    if (album) return <Cover album={album} />
  }
  return null
}

function share(x?: Pick<Interest, 'share'>) {
  if (!x?.share) return '—'
  return x.share < .0001 ? '<0.01%' : (x.share * 100).toFixed(x.share < .01 ? 2 : 1) + '%'
}

function Stats({ side, name }: { side: Side; name: string }) {
  return <div>
    <strong>{name} · {side.providers.map(p => sources[p]).join(' + ')}</strong>
    <p>{count(side.plays)} plays across {count(side.activeDays)} active days
      {side.first && <> · {day(side.first)} – {day(side.last)}</>}</p>
    <p>Within the calendar range, {count(side.partialDays)} days have partial coverage,
      {' '}{count(side.unknownDays)} lack coverage and {count(side.quietDays)} are confirmed quiet.</p>
    <p>{amount(side.measured,'duration')} measured hours · {amount(side.estimated,'duration')} estimated hours · {count(side.missing)} plays without time</p>
    {levels.map(l => <p key={l}><b>{titles[l]}</b> · {percent(side.plays ? side.resolved[l] / side.plays : null)} of all plays matched.
      {' '}{Object.entries(side.coverage[l]).filter(([,n]) => n).map(([status,n]) =>
        count(n) + ' ' + (status === 'missing_source_album' ? 'without album' : status === 'credit' ? 'multi-artist' : status)).join(' · ')}</p>)}
    <p>{count(side.tagged)} plays with artist tags · {count(side.plays - side.tagged)} without genre data</p>
  </div>
}

type Profile = (side: Side, item: Interest, type: Lens, label: string, id: string) => ReactNode

/** Albums the reference catalog places around shared songs. Nothing here counts album playback. */
function SongAlbums({ rows, data, overlay, expanded, toggle, a, b, left, right, profile }: {
  rows: AlbumRow[]; data: History; overlay: Overlay; expanded: string; toggle: (key: string) => void
  a: Side; b: Side; left: string; right: string; profile: Profile
}) {
  const coverOf = useCovers(data, overlay)
  return <div className="song-albums">{rows.map(({ fact, songs }) => {
    const open = expanded === fact.group, cover = coverOf(fact.group)
    return <div className="pair-item" key={fact.group}>
      <button className="song-album" aria-expanded={open} onClick={() => toggle(fact.group)}>
        {cover ? <Cover album={cover} /> : <span className="cover-gap" aria-hidden="true">{fact.title.slice(0, 1)}</span>}
        <span><strong>{fact.title}</strong><small>{[fact.credit, fact.year].filter(Boolean).join(' · ')}</small></span>
        <span className="song-album-why"><b>{songs.length} {songs.length === 1 ? 'song' : 'songs'} in common</b>
          <small>{songs.slice(0, 3).map(x => songTitle(x.a.name)).join(', ')}{songs.length > 3 && ' and more'}</small></span>
      </button>
      {open && <div className="song-album-songs">
        <table><thead><tr><th scope="col">Song</th><th scope="col">{left}</th><th scope="col">{right}</th></tr></thead>
          <tbody>{songs.slice(0, 12).map(x => <tr key={x.key}>
            <th scope="row">{songTitle(x.a.name)}{x.others > 0 && <small>Also on {x.others} other {x.others === 1 ? 'album' : 'albums'}</small>}</th>
            <td>{profile(a, x.a, 'recording', count(x.a.plays), 'songa' + x.key)}</td>
            <td>{profile(b, x.b, 'recording', count(x.b.plays), 'songb' + x.key)}</td></tr>)}</tbody></table>
        <p>{songs.length > 12 && 'And ' + (songs.length - 12) + ' more. '}Plays belong to the songs. Your histories may not say which release was heard.</p>
      </div>}
    </div>
  })}</div>
}

function profileLink(open: Props['open'], metric: Query['metric']) {
  return function profile(side: Side, item: Interest, type: Lens, label: string, id: string) {
    const kind = type === 'genre' ? 'artist' : type === 'recording' ? 'track' : type
    return <button className="pair-link" data-nav-focus={id} onClick={event =>
      open({ ...side.query, metric: item.share ? metric : 'count' }, { kind, id: item.localId }, event.currentTarget)}>
      {label} <ArrowUpRight aria-hidden="true" /></button>
  }
}

function Pair({ data, listener, peer, query, state, change, open, overlay, privateData }: Props & { overlay: Overlay; peer: Listener }) {
  const { metric, view } = query
  const { strict, lens, find, order, expanded } = state
  const a = useMemo(() => library(data, overlay, listener, metric, view, strict),
    [data, overlay, listener, metric, view, strict])
  const b = useMemo(() => library(data, overlay, peer, metric, view, strict),
    [data, overlay, peer, metric, view, strict])
  const common = useMemo(() => computePairwiseCoverageContext(a,b), [a,b])
  const rows = useMemo(() => compareRows(a,b,lens,order), [a,b,lens,order])
  const term = find.trim().toLowerCase()
  const matches = useMemo(() => !term ? rows : rows.filter(row => [row.a,row.b].some(x =>
    x && (x.name + ' ' + x.credit).toLowerCase().includes(term))), [rows,term])
  const albums = !!a.namedPlays && !!b.namedPlays
  // Without album names on both sides, start from songs both listeners played.
  const inferred = lens === 'album' && !!overlay.context && (!albums || state.basis === 'songs')
  const songAlbums = useMemo(() => inferred ? albumsWithSharedSongs(a,b,overlay) : [], [inferred,a,b,overlay])
  const foundAlbums = useMemo(() => !term ? songAlbums : songAlbums.filter(({ fact, songs }) =>
    [fact.title, fact.credit, ...songs.map(x => x.a.name)].join(' ').toLowerCase().includes(term)), [songAlbums,term])
  const total = inferred ? foundAlbums.length : matches.length
  const page = Math.max(0, Math.min(state.page, Math.ceil(total/pageSize)-1))
  const offset = page * pageSize
  const visible = matches.slice(offset, offset + pageSize)
  const max = Math.max(...visible.flatMap(r => [r.a?.share ?? 0, r.b?.share ?? 0]))
  const hours = metric === 'duration'
  const left = listener.name, right = peer.name
  const reset = (changes: Partial<CompareState>) => change({ page: 0, expanded: '', ...changes })
  const firsts = useMemo(() => compareRows(a,b,'artist','shared')
    .filter(({a,b}) => a!.plays >= 5 && b!.plays >= 5).slice(0,4), [a,b])

  const profile = profileLink(open, metric)
  function evidence(side: Side, name: string, item?: Interest) {
    if (!item) return <div>{name} · No match recorded</div>
    const top = lens === 'genre' ? [...side.items.artist.values()].filter(x => x.share && x.labels.includes(item.key))
      .sort((x,y) => (y.share ?? 0)/y.labels.length - (x.share ?? 0)/x.labels.length || compareIds(x.key,y.key)).slice(0,3) : []
    return <div><strong>{name}</strong>
      <p>{hours ? amount(item.ms, metric) + ' hours' : count(Math.round(item.plays * 10) / 10) + (lens === 'genre' ? ' weighted plays' : ' plays')}
        {item.first && <> · {day(item.first)} – {day(item.last)}</>}</p>
      {lens === 'genre' ? top.map(x => <div key={x.key}>{profile(side,x,'artist',x.name,'genre'+side.query.listenerId+x.key)}</div>)
        : profile(side,item,lens,item.name,'evidence'+side.query.listenerId+item.key)}
    </div>
  }
  function bar(item: Interest | undefined, position: string) {
    return <span className={'pair-arm ' + position}><b>{share(item)}</b>
      <span>{item?.share && <i style={{ width: 100 * item.share / max + '%' }} />}</span></span>
  }
  return <div className="pair">
    <div className="pair-overview">
      <div aria-live="polite">In both libraries <strong>{count(common.artist)} {common.artist === 1 ? 'artist' : 'artists'}</strong> · <strong>{count(common.recording)} {common.recording === 1 ? 'song' : 'songs'}</strong>
        {albums && <> · <strong>{count(common.album)} {common.album === 1 ? 'album' : 'albums'}</strong></>}</div>
      <label><input type="checkbox" checked={strict} onChange={e => reset({ strict: e.target.checked })} /> Verified artists only</label>
      <button className="pair-jump" onClick={() => document.getElementById('discover')?.focus()}>From {right}’s library <ArrowDown /></button>
    </div>
    <details className="quality">
      <summary><span>Data details</span></summary>
      <div><Stats side={a} name={left} /><Stats side={b} name={right} /></div>
      <p>{common.overlap ? <>Active spans overlap from {day(common.overlap.first)} to {day(common.overlap.last)}. Coverage can have gaps.</>
        : 'No overlap in recorded active spans.'} Each library uses its own full history. Missing matches can reflect incomplete records or uncertain identities.</p>
      <p>Counts use individual artists, songs and named album groups. A song can cover several versions of one recording. Verified and probable matches count unless you restrict artists.
        The artist filter also affects genres and discovery. A profile opens one local version from the group.</p>
      <p>{privateData ? 'MusicBrainz community tags · CC BY-NC-SA 3.0. Relationships and album details · CC0.' : 'Fictional genre labels, relationships and album details.'} Each artist splits its listening equally among up to five genre labels.
        Untagged listening stays in the total. Artist labels may miss styles or vary across recordings.</p>
    </details>
    {hours && <p className="pair-note">Shares use available time, including estimates. Missing time can change the comparison.
      {' '}{left} · {count(a.missing)} plays without time, {amount(a.estimated,metric)} h estimated.
      {' '}{right} · {count(b.missing)} plays without time, {amount(b.estimated,metric)} h estimated.</p>}
    <div className="pair-layout">
      <section aria-label="Listening preferences">
        <h2>Side by side</h2>
        <div className="pair-tools">
          <div className="switch" role="group" aria-label="Compare music">
            {([...levels,'genre'] as Lens[]).map(l => <button key={l} aria-pressed={lens === l}
              onClick={() => reset({ lens: l, find: '' })}>{titles[l]}</button>)}
          </div>
          {!inferred && <label className="field"><select aria-label="Show preferences" value={order} onChange={e => reset({ order: e.target.value as Order })}>
            <option value="shared">Shared favorites</option>
            <option value="left">More from {left}</option>
            <option value="right">More from {right}</option>
            <option value="only">One library only</option>
          </select></label>}
          {lens === 'album' && albums && overlay.context && <div className="switch" role="group" aria-label="Album evidence">
            <button aria-pressed={!inferred} onClick={() => reset({ basis: 'played' })}>Played albums</button>
            <button aria-pressed={inferred} onClick={() => reset({ basis: 'songs' })}>From shared songs</button></div>}
        </div>
        <div className="pair-search">
          <label><Search /><input type="search" value={find} aria-label="Search comparison" placeholder={'Find ' + titles[lens].toLowerCase()}
            onChange={e => reset({ find: e.target.value })} /></label>
          <span>{inferred ? 'Songs in both libraries' : 'Share of ' + (hours ? 'available hours' : 'all plays')}</span>
        </div>
        {inferred ? <ChartHelp title="Albums from shared songs" metric={metric}>
          <p>These albums contain songs you both played. MusicBrainz tells us which album each song appears on.
            Neither history has to name the album, so we show no album plays and can’t say which edition either of you heard.</p>
          <p>Each song sits on its earliest studio album, or an EP if we find no album. It may also appear on others. Albums rank by the smaller of your two shares
            for each song, added together.</p>
        </ChartHelp> : <ChartHelp title="Side by side" metric={metric}>
          <p>Bars grow outward from zero on the same linear scale. The longest on each page sets the scale.
            Select a name by click, tap or Enter to compare totals and open profiles.</p>
          <p>Shared favorites rank by the smaller share. More from ranks by the difference in shares.
            A dash means no matched plays in that history. A match without time drops out of the hours ranking.</p>
          <p>Every share includes unmatched listening in its denominator. A song groups matched versions of the same recording, such as a single and its remaster. Live takes and remixes usually stay separate.
            Played albums need names in both histories. Genres divide each artist’s share equally among its tags.</p>
        </ChartHelp>}
        {!inferred && order !== 'shared' && <p className="pair-note">A dash means no match in the available history. Some listening may be missing.</p>}
        {lens === 'genre' && <p className="pair-note">Artist tags are incomplete. Without genre labels
          {' '}· {left} {percent(a.total ? 1 - (hours ? a.taggedMs : a.tagged)/a.total : null)}
          {' '}· {right} {percent(b.total ? 1 - (hours ? b.taggedMs : b.tagged)/b.total : null)}</p>}
        {inferred && <p className="pair-note">Albums with songs you both played. {albums ? '' : 'One or both histories don’t name albums, so we'}
          {albums ? 'We' : ''} looked up where each song was released.</p>}
        {inferred && foundAlbums.length ? <SongAlbums rows={foundAlbums.slice(offset, offset + pageSize)} data={data} overlay={overlay}
          expanded={expanded} toggle={key => change({ expanded: expanded === key ? '' : key })} a={a} b={b} left={left} right={right} profile={profile} />
        : visible.length ? <>
          <div className="pair-axis"><strong>{left}</strong><span>0 – {share({ share: max })}</span><strong>{right}</strong></div>
          {visible.map(row => {
            const item = (row.a ?? row.b)!
            return <div className="pair-item" key={row.key}>
              <button className="pair-row"
                aria-label={item.name + (item.credit ? ' · ' + item.credit : '') + ' · ' + left + ' ' +
                  (row.a ? share(row.a) : 'no match') + ' · ' + right + ' ' + (row.b ? share(row.b) : 'no match')}
                aria-expanded={expanded === row.key} onClick={() => change({ expanded: expanded === row.key ? '' : row.key })}>
                {bar(row.a, 'left')}
                <span className="pair-label"><Sleeves item={item} fallback={row.b} /><span>{item.name}{item.credit && <small>{item.credit}</small>}</span></span>
                {bar(row.b, 'right')}
              </button>
              {expanded === row.key && <div className="pair-evidence">{evidence(a,left,row.a)}{evidence(b,right,row.b)}</div>}
            </div>
          })}
        </> : <p className="pair-note" role="status">{lens === 'album' && !term && (inferred || !albums)
          ? 'No albums to compare yet. Try Songs instead.'
          : hours && (!a.total || !b.total) ? 'Time is unavailable for at least one listener. Try Plays.'
          : !a.plays || !b.plays ? 'Both histories need qualifying plays.' : 'No matches for these filters.'}</p>}
        {total > 0 && <div className="pair-pagination">
          <button aria-label="Previous results" disabled={!page} onClick={() => reset({ page: page-1 })}><ChevronLeft /></button>
          <span aria-live="polite">{offset+1}–{Math.min(offset+pageSize,total)} of {count(total)}</span>
          <button aria-label="Next results" disabled={offset+pageSize >= total} onClick={() => reset({ page: page+1 })}><ChevronRight /></button>
        </div>}
      </section>
      {!!firsts.length && <section className="pair-first" aria-label="First on record">
        <h2>First on record</h2>
        <p className="pair-note">The earliest recorded play in each library. Earlier listening may be missing.</p>
        {firsts.map(({ key, a: x, b: y }) => <div key={key}><strong>{x!.name}</strong>
          {([[a,left,x!],[b,right,y!]] as const).map(([side,name,item]) =>
            <button className="pair-link" key={side.query.listenerId} data-nav-focus={'first'+side.query.listenerId+key}
              onClick={e => open(side.query,null,e.currentTarget,item.first)}>{name} · {day(item.first)} <ArrowUpRight /></button>)}
        </div>)}
      </section>}
    </div>
    <Discovery key={listener.id + '|' + peer.id} a={a} b={b} data={data} overlay={overlay} left={left} right={right} state={state} change={change}
      profile={profile} privateData={privateData} />
  </div>
}
