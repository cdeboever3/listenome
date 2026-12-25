import type { Candidate, Evidence } from '../analytics/discovery.ts'
import type { Link } from '../data/context.ts'

type Names = (key: string) => string
const quote = (title: string | null) => title ? '“' + songTitle(title) + '”' : null

/** Drop storefront edition suffixes such as “ - 2016 Remaster”. */
export const songTitle = (name: string) =>
  name.replace(/\s+-\s+[^-]*\b(remaster(ed)?|single version|album version|mono|stereo)\b[^-]*$/i, '').trim() || name

/** One documented relationship in plain words. Uses only what the reference catalog records. */
export function linkText(link: Link, name: Names): string {
  const from = name(link.from), to = name(link.to), who = link.via ? link.via + ' of ' + from : from
  const song = quote(link.examples[1]), other = quote(link.examples[0])
  const roles = link.roles ? ' (' + link.roles.replace('drums (drum set)', 'drums') + ')' : ''
  switch (link.kind) {
    case 'member': return from + ' has been a member of ' + to + '.'
    case 'alias': return from + ' performs as ' + to + '.'
    case 'renamed': return from + ' became ' + to + '.'
    case 'subgroup': return from + ' is a subgroup of ' + to + '.'
    case 'founder': return from + ' founded ' + to + '.'
    case 'project': return from + ' is a collaborator in ' + to + '.'
    case 'support': return from + ' has been a supporting musician for ' + to + '.'
    case 'shared-member': return link.via + ' has been a member of both ' + from + ' and ' + to + '.'
    case 'together': return from + ' and ' + to + ' share credit on ' + (other ?? 'a recording') +
      (link.songs[0] > 1 ? ' and other songs.' : '.')
    case 'produced': return who + ' has producer credits with ' + to + (song ? ', including ' + song : '') + '.'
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
  if (e.kind === 'similarity') return 'ListenBrainz listeners often play ' + c.artist.name + ' and ' + e.anchor.name + ' in the same session.'
  if (e.kind === 'style') return 'MusicBrainz contributors tag both ' + c.artist.name + ' and ' + e.anchor.name + ' as ' + list(e.tags) + '.'
  if (e.kind === 'genre') return me + ' and ' + friend + ' both return to other artists tagged ' + e.genre + '.'
  return me + ' has played ' + songs(e.songs[0]) + ' by ' + c.artist.name + '. ' + friend + ' has played ' + e.songs[1] + '.'
}

export function headline(c: Candidate, name: Names, friend: string): string {
  const e = c.category === 'essential' ? undefined : c.evidence[0]
  if (!e) return 'One of ' + friend + '’s essentials'
  if (e.kind === 'similarity') return 'Often played alongside ' + e.anchor.name
  if (e.kind === 'style') return e.tags[0][0].toUpperCase() + e.tags[0].slice(1) + ', like ' + e.anchor.name
  if (e.kind === 'genre') return 'More ' + e.genre + ' to explore'
  if (e.kind === 'depth') return 'There’s more ' + c.artist.name + ' to hear'
  const { link } = e, anchor = name(e.anchor.key)
  const theirs = link.from === c.key
  switch (link.kind) {
    case 'member': return theirs ? 'From the lineup of ' + anchor : 'A band that included ' + anchor
    case 'alias': return 'Another name for ' + anchor
    case 'shared-member': return link.via + ' connects this to ' + anchor
    case 'together': return 'On record with ' + anchor
    case 'produced': return theirs ? 'The producer’s chair behind ' + anchor : 'Produced with ' + (link.via ?? anchor)
    case 'wrote': return 'Songwriting shared with ' + anchor
    case 'played': return 'In the studio with ' + anchor
    case 'remixed': return 'A remix away from ' + anchor
    case 'shared-produced': case 'shared-wrote': case 'shared-played': return link.via + ' worked with both'
    default: return 'A branch of ' + anchor + '’s story'
  }
}

export function reasons(c: Candidate, name: Names, me: string, friend: string): string[] {
  if (c.category === 'essential') return [
    c.artist.name + (c.rank === 1 ? ' is ' + friend + '’s most-played artist.' : ' ranks number ' + c.rank + ' among ' + friend + '’s most-played artists.'),
    'We found no strong musical link to ' + me + '’s library. This one is here because ' + friend + ' plays it so often.',
  ]
  const lines = [evidenceText(c.evidence[0], c, name, me, friend)]
  // Add a second reason only when it brings a different kind of evidence or another familiar artist.
  const first = c.evidence[0]
  const next = c.evidence.slice(1).find(e => e.strength >= .15 && (e.kind !== first.kind ||
    ('anchor' in e && 'anchor' in first && e.anchor.key !== first.anchor.key)))
  if (next) lines.push(evidenceText(next, c, name, me, friend))
  return lines
}

export const list = (items: readonly string[]) => items.length < 2 ? items.join('') :
  items.slice(0, -1).join(', ') + ' and ' + items.at(-1)
const songs = (n: number) => n + (n === 1 ? ' song' : ' songs')
