import type { Candidate, Evidence } from '../analytics/discovery.ts'
import type { Link } from '../data/context.ts'

type Names = (key: string) => string
const quote = (title: string | null) => title ? '“' + songTitle(title) + '”' : null

/** Drop storefront edition suffixes such as “ - 2016 Remaster”. */
export const songTitle = (name: string) =>
  name.replace(/\s+-\s+[^-]*\b(remaster(ed)?|single version|album version|mono|stereo)\b[^-]*$/i, '').trim() || name

const stay = (begin?: number | null, end?: number | null) =>
  begin && end ? ' (' + (begin === end ? begin : begin + '–' + end) + ')' : begin ? ' (from ' + begin + ')' : end ? ' (until ' + end + ')' : ''

/** One documented relationship in plain words. Uses only what the reference catalog records. */
export function linkText(link: Link, name: Names): string {
  const from = name(link.from), to = name(link.to), who = link.via ? link.via + ' of ' + from : from
  const song = quote(link.examples[1]), other = quote(link.examples[0])
  const roles = link.roles && link.songs[1] <= 1 ? ' (' + link.roles.replace('drums (drum set)', 'drums') + ')' : ''
  switch (link.kind) {
    case 'member': return from + ' has been a member of ' + to + '.'
    case 'alias': return from + ' performs as ' + to + '.'
    case 'renamed': return from + ' became ' + to + '.'
    case 'subgroup': return from + ' is a subgroup of ' + to + '.'
    case 'founder': return from + ' founded ' + to + '.'
    case 'project': return from + ' is a collaborator in ' + to + '.'
    case 'support': return from + ' has been a supporting musician for ' + to + '.'
    case 'shared-member': {
      const [a, b, c, d] = link.detail?.years ?? []
      return link.via + ' has been a member of both ' + from + stay(a, b) + ' and ' + to + stay(c, d) + '.'
    }
    case 'together': return from + ' and ' + to + ' share credit on ' + (other ?? 'a recording') +
      (link.songs[0] > 1 ? ' and other songs.' : '.')
    case 'featured': return (other ?? 'A song') + ' by ' + from + ' features ' + to + '.' +
      (link.songs[0] > 1 ? ' They share credit on other songs too.' : '')
    case 'guests': return from + ' and ' + to + ' both appear on ' + (other ?? 'a song') + (link.detail?.main ? ' by ' + link.detail.main : '') + '.'
    case 'produced': return who + ' has producer credits with ' + to + (song ? ', including ' + song : '') + '.'
    case 'covered': return to + ' recorded ' + (song ? song + ', written by ' : 'a song written by ') + who + '.'
    case 'wrote': return who + ' has a writing credit on ' + (song ? song + ', recorded by ' + to : 'a song recorded by ' + to) + '.'
    case 'played': return who + ' appears on ' + (song ? song + ' by ' + to : 'a recording by ' + to) + roles + '.'
    case 'remixed': return who + ' remixed ' + (song ? song + ' by ' : '') + to + '.'
  }
  const work = { 'shared-produced': 'produced', 'shared-wrote': 'helped write', 'shared-played': 'played on' }[link.kind]
  return link.via + ' ' + work + ' songs by both ' + from + ' and ' + to +
    (other && song ? ', including ' + other + ' and ' + song : '') + '.'
}

export function evidenceText(e: Evidence, c: Candidate, name: Names, me: string, friend: string): string {
  if (e.kind === 'link') return linkText(e.link, name)
  if (e.kind === 'similarity') return proximity(c.artist.name, [e])
  if (e.kind === 'style') return 'MusicBrainz contributors tag both ' + c.artist.name + ' and ' + e.anchor.name + ' as ' + list(e.tags) + '.'
  return me + ' has played ' + songs(e.songs[0]) + ' by ' + c.artist.name + '. ' + friend + ' has played ' + e.songs[1] + '.'
}

export function headline(c: Candidate, name: Names, friend: string): string {
  const e = c.category === 'essential' ? undefined : c.evidence[0]
  if (!e) return 'One of ' + friend + '’s essentials'
  if (e.kind === 'similarity') {
    const [x = e.anchor, y] = neighbors(c).map(n => n.anchor)
    return y ? 'Between ' + x.name + ' and ' + y.name : 'A neighbor of ' + x.name
  }
  if (e.kind === 'style') return e.tags[0][0].toUpperCase() + e.tags[0].slice(1) + ', like ' + e.anchor.name
  if (e.kind === 'depth') {
    const album = c.albums.find(x => !x.known && x.songs > 1)
    return album ? 'Past the ' + c.artist.name + ' you know, toward ' + album.fact.title : 'There’s more ' + c.artist.name + ' to hear'
  }
  const { link } = e, anchor = name(e.anchor.key)
  const theirs = link.from === c.key
  switch (link.kind) {
    case 'member': return theirs ? 'From the lineup of ' + anchor : 'A band that included ' + anchor
    case 'alias': return 'Another name for ' + anchor
    case 'shared-member': return link.via + ' connects this to ' + anchor
    case 'together': return 'On record with ' + anchor
    case 'featured': return theirs ? 'With a guest spot from ' + anchor : 'A guest of ' + anchor
    case 'guests': return 'Crossed paths with ' + anchor + ' on one song'
    case 'produced': return theirs ? 'The producer’s chair behind ' + anchor : 'Produced with ' + (link.via ?? anchor)
    case 'covered': return theirs ? 'The songwriter behind an ' + anchor + ' recording' : 'Singing a song by ' + anchor
    case 'wrote': return 'Songwriting shared with ' + anchor
    case 'played': return 'In the studio with ' + anchor
    case 'remixed': return 'A remix away from ' + anchor
    case 'shared-produced': case 'shared-wrote': case 'shared-played': return link.via + ' worked with both'
    default: return 'A branch of ' + anchor + '’s story'
  }
}

/** Familiar artists that sit closest to the candidate in public listening. */
const neighbors = (c: Candidate) => {
  const all = c.evidence.flatMap(e => e.kind === 'similarity' && e.strength >= .15 ? [e] : [])
  const close = all.filter(isClose)
  return (close.length ? close : all).slice(0, 3)
}
type Near = Extract<Evidence, { kind: 'similarity' }>
const isClose = (e: Near) => e.neighbor.rank <= 30
/** The data gives places in a popularity-adjusted list. It never says how often anyone plays both artists. */
const proximity = (artist: string, near: Near[]) => 'Public ListenBrainz sessions place ' + artist +
  (near.every(isClose) ? ' close to ' : ' in the wider neighborhood of ') + list(near.map(e => e.anchor.name)) + '.'

export function reasons(c: Candidate, name: Names, me: string, friend: string): string[] {
  if (c.category === 'essential') return [
    c.artist.name + (c.rank === 1 ? ' is ' + friend + '’s most-played artist.' : ' ranks number ' + c.rank + ' among ' + friend + '’s most-played artists.'),
    'We found no strong musical link to ' + me + '’s library. This one is here because ' + friend + ' plays it so often.',
  ]
  const first = c.evidence[0], near = neighbors(c)
  const nearby = near.length ? proximity(c.artist.name, near) : null
  const lines = [first.kind === 'similarity' && nearby ? nearby : evidenceText(first, c, name, me, friend)]
  // Add a second reason only when it brings a different kind of evidence.
  const next = c.evidence.find(e => e.strength >= .15 && e.kind !== first.kind)
  if (next) lines.push(next.kind === 'similarity' && nearby ? nearby : evidenceText(next, c, name, me, friend))
  if (c.category === 'outside') lines.push('It sits outside the styles ' + me + ' plays most.')
  if (c.category === 'deeper') {
    const fresh = c.albums.filter(x => !x.known && x.songs > 1).slice(0, 2)
    if (fresh.length) lines.push(friend + ' plays several songs from ' + list(fresh.map(x => x.fact.title)) + ', where ' + me + ' has none on record.')
  }
  return lines
}

export const list = (items: readonly string[]) => items.length < 2 ? items.join('') :
  items.slice(0, -1).join(', ') + ' and ' + items.at(-1)
const songs = (n: number) => n + (n === 1 ? ' song' : ' songs')
