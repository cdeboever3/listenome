// Private evaluation of a small curator run. `packets` writes a readable copy of what would be sent. `compare` writes a blinded page once
// answers exist. `score` joins the saved ratings with the hidden key and prints aggregates. Nothing here makes a request.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCuration, instructions } from '../src/editorial/contract.ts'
import type { Packet } from '../src/editorial/contract.ts'
import { effort, estimate, maxOutputTokens } from './editorial-backend.ts'
import { demoRelease, loadJob } from './editorial.ts'
import type { Automatic, Job, Prepared } from './editorial.ts'
import { output } from './files.ts'

type Method = 'automatic' | 'curator'
type Start = NonNullable<Automatic['start']>
type Card = { artist: string; headline: string; body: string; start: Start | null }
export type Key = { job: string
  /** Part one hides the writing. A choice can come from both lists. */
  choices: Record<string, { direction: number; methods: Method[] }>
  starts: Record<string, { direction: number; methods: Method[] }>
  cards: Record<string, { direction: number; method: Method; both: boolean }>
  pairs: Record<string, Record<'A' | 'B', Method>>
  lists: Record<string, Record<'A' | 'B', Method>> }
export type Ratings = Record<string, string>

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const escape = (text: string) => text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const startText = (s: Start | null) => !s ? 'No starting point' : (s.kind === 'song' ? 'The song “' + s.title + '”' : s.title + (s.year ? ' (' + s.year + ')' : '')) +
  (s.credited_to ? ', credited to ' + s.credited_to : '')

function lists(d: Prepared, job: Job): Record<Method, Card[]> {
  const value = job.results[d.id]?.value
  if (value === undefined) throw Error('A direction has no answer yet')
  const curator = checkCuration(d.packet, value).accepted.map(p => {
    const c = d.packet.candidates.find(x => x.id === p.candidate_id)!
    return { artist: c.artist, headline: p.headline, body: p.description, start: c.starts.find(s => s.id === p.start_id)! }
  })
  return { automatic: d.automatic, curator }
}

const scales = {
  fit: ['How well does this artist suit you?', ['Not at all', 'A little', 'Well', 'Very well']],
  known: ['Did you already know them?', ['No', 'By name', 'Yes']],
  start: ['Is this a good place to start?', ['No', 'Fair', 'Good', 'Can’t tell']],
  connection: ['Is the musical connection interesting?', ['No', 'Slightly', 'Yes', 'Very']],
  writing: ['How good is the explanation?', ['Poor', 'Fair', 'Good', 'Excellent']],
  accuracy: ['Is anything in it wrong?', ['Yes', 'I doubt something', 'Nothing I know of']],
  explore: ['Does it make you want to listen?', ['No', 'Maybe', 'Yes', 'Right now']],
  pair: ['Which note would you rather receive?', ['A', 'B', 'No difference']],
  list: ['Which list would you rather receive?', ['A', 'B', 'No difference']],
} as const
const ask = (id: string, scale: keyof typeof scales) => '<fieldset><legend>' + scales[scale][0] + '</legend>' + scales[scale][1].map((label, i) =>
  '<label><input type="radio" name="' + scale + '-' + id + '" value="' + i + '" required> ' + label + '</label>').join('') + '</fieldset>'

/** Two parts. Artists and starting points come first without any writing, so that good prose cannot sell a poor choice. */
export function evaluation(job: Job): { html: string; key: Key } {
  const key: Key = { job: job.id, choices: {}, starts: {}, cards: {}, pairs: {}, lists: {} }
  const one: string[] = [], two: string[] = []
  job.directions.forEach((d, direction) => {
    const both = lists(d, job), id = (kind: string, text: string) => hash([job.id, d.id, kind, text].join('\n')).slice(0, 8)
    const title = '<h2>Direction ' + (direction + 1) + '</h2>'
    const artists = [...new Set([...both.automatic, ...both.curator].map(c => c.artist))].sort((x, y) => id('choice', x) < id('choice', y) ? -1 : 1)
    const from = (match: (c: Card) => boolean) => (['automatic', 'curator'] as const).filter(m => both[m].some(match))
    one.push(title, ...artists.map(artist => {
      const choice = id('choice', artist)
      key.choices[choice] = { direction, methods: from(c => c.artist === artist) }
      const starts = [...new Set([...both.automatic, ...both.curator].filter(c => c.artist === artist).map(c => startText(c.start)))]
        .sort((x, y) => id('start', artist + x) < id('start', artist + y) ? -1 : 1)
      return '<article><h3>' + escape(artist) + '</h3>' + ask(choice, 'fit') + ask(choice, 'known') + starts.map(text => {
        const start = id('start', artist + text)
        key.starts[start] = { direction, methods: from(c => c.artist === artist && startText(c.start) === text) }
        return '<p class="start">' + escape(text) + '</p>' + ask(start, 'start')
      }).join('') + '</article>'
    }))
    const swap = Number.parseInt(id('side', ''), 16) % 2 === 1
    const sides: Record<'A' | 'B', Method> = swap ? { A: 'curator', B: 'automatic' } : { A: 'automatic', B: 'curator' }
    const list = String(direction)
    key.lists[list] = sides
    const shared = artists.filter(a => key.choices[id('choice', a)].methods.length === 2)
    const card = (side: 'A' | 'B', artist: string) => {
      const c = both[sides[side]].find(x => x.artist === artist)
      if (!c) return '<div></div>'
      const name = id('card' + side, artist)
      key.cards[name] = { direction, method: sides[side], both: shared.includes(artist) }
      return '<article><h3>' + escape(c.artist) + '</h3><h4>' + escape(c.headline) + '</h4><p>' + escape(c.body) + '</p><p class="start">Start with: ' + escape(startText(c.start)) + '</p>' +
        ask(name, 'connection') + ask(name, 'writing') + ask(name, 'accuracy') + ask(name, 'explore') + '</article>'
    }
    const only = (side: 'A' | 'B') => artists.filter(a => !shared.includes(a) && both[sides[side]].some(c => c.artist === a))
    const left = only('A'), right = only('B')
    two.push(title, '<div class="sides"><b>List A</b><b>List B</b>', ...shared.map(a => {
      const pair = id('pair', a)
      key.pairs[pair] = sides
      return card('A', a) + card('B', a) + '<div class="wide">' + ask(pair, 'pair') + '</div>'
    }), ...Array.from({ length: Math.max(left.length, right.length) }, (_, i) =>
      (left[i] ? card('A', left[i]) : '<div></div>') + (right[i] ? card('B', right[i]) : '<div></div>')),
    '</div>', both.automatic.length && both.curator.length ? '' : '<p>One list is empty. That can be a deliberate choice.</p>', ask(list, 'list'))
  })
  return { key, html: page(job.id, one.join(''), two.join('')) }
}

const page = (id: string, one: string, two: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Suggestion review</title><style>
:root{color-scheme:light dark;font:16px/1.5 system-ui}body{max-width:68rem;margin:auto;padding:1.5rem 1.5rem 6rem}
article{border:1px solid #8886;border-radius:8px;padding:1rem;margin:0 0 1rem}h3,h4{margin:.1rem 0}h4{font-weight:500}
fieldset{border:0;padding:0;margin:.6rem 0 0}legend{font-size:.85rem;opacity:.8}label{display:inline-block;margin:.15rem 1rem .15rem 0;padding:.2rem 0}
.start{font-style:italic;margin:.8rem 0 0}.sides{display:grid;grid-template-columns:1fr 1fr;gap:0 1rem}.sides article{margin-bottom:1rem}.wide{grid-column:1/-1;margin:-.4rem 0 1.4rem}
footer{position:fixed;inset:auto 0 0;padding:.7rem 1.5rem;background:Canvas;border-top:1px solid #8886;display:flex;gap:1rem;align-items:center;flex-wrap:wrap}
@media(max-width:700px){.sides{grid-template-columns:1fr}.sides>b,.sides>div:empty{display:none}}
</style>
<h1>Suggestion review</h1>
<p>Two methods chose from the same candidates. This page is private, makes no network requests and stores nothing in the browser. Save your ratings to a file before you close it. You can stop at any point and load the file later.</p>
<form id="form"><section id="one"><h2>Part one: the choices</h2><p>Judge the artist and the starting point alone. The notes come next.</p>${one}
<p><button type="button" id="next">Show the notes</button></p></section>
<section id="two" hidden><h2>Part two: the notes side by side</h2>
<p>Each list keeps its side within a direction, and the sides may swap between directions. The writing style may give a method away, so rate what is on the page rather than what you think wrote it.</p>${two}</section></form>
<footer><button type="button" id="save">Save ratings</button><label>Load ratings <input type="file" id="load" accept=".json"></label><span id="count" role="status"></span></footer>
<script>
const form=document.getElementById('form'),two=document.getElementById('two'),names=new Set([...form.elements].map(x=>x.name).filter(Boolean));let dirty=false
const values=()=>Object.fromEntries(new FormData(form));const count=()=>{document.getElementById('count').textContent=Object.keys(values()).length+' of '+names.size+' answered'}
form.onchange=()=>{dirty=true;count()};document.getElementById('next').onclick=()=>{two.hidden=false;two.scrollIntoView()}
document.getElementById('save').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({job:'${id}',ratings:values()})]));a.download='ratings-${id}.json';a.click();dirty=false}
document.getElementById('load').onchange=async e=>{try{const {job,ratings}=JSON.parse(await e.target.files[0].text());if(job!=='${id}')throw 0;for(const [k,v] of Object.entries(ratings))for(const x of document.getElementsByName(k))x.checked=x.value===v;if(Object.keys(ratings).some(k=>two.querySelector('[name="'+CSS.escape(k)+'"]')))two.hidden=false;count()}catch{document.getElementById('count').textContent='That file belongs to another review'}}
addEventListener('beforeunload',e=>{if(dirty)e.preventDefault()});count()
</script></html>`

/** Means run from 0 to the top of each scale. Unanswered questions and “can’t tell” are left out. */
export function score(key: Key, ratings: Ratings) {
  const get = (scale: keyof typeof scales, id: string) => {
    const value = ratings[scale + '-' + id]
    return value === undefined || scale === 'start' && value === '3' ? null : Number(value)
  }
  const measure = (scale: keyof typeof scales, ids: string[]) => {
    const values = ids.flatMap(id => get(scale, id) ?? [])
    return { rated: values.length, mean: values.length ? Math.round(values.reduce((n, x) => n + x, 0) / values.length * 100) / 100 : null }
  }
  const prefer = (scale: 'pair' | 'list', from: Record<string, Record<'A' | 'B', Method>>) => {
    const wins = { automatic: 0, curator: 0, noDifference: 0 }
    for (const [id, sides] of Object.entries(from)) {
      const value = get(scale, id)
      if (value !== null) wins[value === 2 ? 'noDifference' : sides[value ? 'B' : 'A']]++
    }
    return wins
  }
  const methods = (['automatic', 'curator'] as const).map(method => {
    const own = <T extends { methods: Method[] }>(from: Record<string, T>) => Object.keys(from).filter(id => from[id].methods.includes(method))
    const cards = Object.keys(key.cards).filter(id => key.cards[id].method === method)
    const alone = own(key.choices).filter(id => key.choices[id].methods.length === 1)
    return [method, { picks: cards.length, fit: measure('fit', own(key.choices)), fitChosenByThisMethodOnly: measure('fit', alone), alreadyKnown: measure('known', own(key.choices)),
      start: measure('start', own(key.starts)), connection: measure('connection', cards), writing: measure('writing', cards), accuracy: measure('accuracy', cards),
      saidWrong: cards.filter(id => get('accuracy', id) === 0).length, explore: measure('explore', cards),
      sameArtist: { writing: measure('writing', cards.filter(id => key.cards[id].both)), explore: measure('explore', cards.filter(id => key.cards[id].both)) } }]
  })
  return { ...Object.fromEntries(methods), preferredNoteForTheSameArtist: prefer('pair', key.pairs), preferredList: prefer('list', key.lists) }
}

/** Every factual or stylistic claim with its support. Opens after rating, because it names the curator's picks. */
export function claims(job: Job) {
  const lines = ['# Curator claims to check', '', 'Private. Open this after rating, because it reveals which notes the curator wrote.', '']
  job.directions.forEach((d, i) => {
    const checked = checkCuration(d.packet, job.results[d.id]?.value)
    lines.push('## Direction ' + (i + 1), '')
    for (const [pick, problems] of [...checked.accepted.map(p => [p, []] as const), ...checked.dropped.map(x => [x.pick, x.problems] as const)]) {
      const c = d.packet.candidates.find(x => x.id === pick.candidate_id)
      const support = new Map([...c?.evidence.map(e => [e.id, e.text] as const) ?? [], ...c?.starts.map(s => [s.id, s.title + ' (' + s.support + ')'] as const) ?? []])
      lines.push('### ' + (c?.artist ?? pick.candidate_id) + (problems.length ? ' (held back: ' + problems.join(', ') + ')' : ''), '', '> ' + pick.description, '',
        ...pick.claims.map(x => '- **' + x.basis + '** ' + x.text + (x.evidence_ids.length ? '\n  - ' + x.evidence_ids.map(id => support.get(id) ?? id + ' (catalog facts)').join('\n  - ') : '')),
        '- **limits** ' + pick.limitations, '')
    }
    lines.push(...checked.rejected.map(x => '- Rejected **' + d.packet.candidates.find(c => c.id === x.candidate_id)?.artist + '** (' + x.reason + '): ' + x.note), '')
  })
  return lines.join('\n')
}

/** The complete packets in a form a person can read. The exact bytes are in the request file beside it. */
export function readable(job: Job, payload: string) {
  const cost = estimate(payload, job.bindings.model)
  const usd = (n: number) => '$' + n.toFixed(2)
  const packet = (p: Packet) => ['**What the packet says about the listener**', '', '| ID | Artist | Level | Tags |', '| --- | --- | --- | --- |',
    ...p.recipient.familiar_artists.map(f => '| ' + [f.id, f.name, f.affinity, f.tags.join(', ')].map(x => x.replace(/\|/g, '/')).join(' | ') + ' |'), '',
    ...p.candidates.flatMap(c => ['### ' + c.id + ' ' + c.artist, '', [c.origin, c.group_formed && 'formed ' + c.group_formed, c.tags.join(', ')].filter(Boolean).join(' · '),
      '', 'Listener: ' + c.recipient_exposure + '. Friend: ' + c.friend_affinity + '. Suggested category: ' + c.suggested_category + '.', '',
      ...c.evidence.map(e => '- `' + e.id + '` **' + e.relationship + '**, ' + e.strength + '. ' + e.text +
        (e.detail && (e.detail.songs || e.detail.full_credit || e.detail.main_artist || e.detail.example_albums.length) ? ' *Scope: ' + [e.detail.songs && e.detail.songs + (e.detail.songs === 'one' ? ' song' : ' songs'), e.detail.main_artist && 'main artist ' + e.detail.main_artist,
          e.detail.full_credit && 'credited as ' + e.detail.full_credit, e.detail.example_albums.length && 'on ' + e.detail.example_albums.join('; ')].filter(Boolean).join(', ') + '.*' : '')),
      ...c.starts.map(s => '- `' + s.id + '` Start: ' + startText(s) + ' (' + s.support + ')'),
      ...c.discography.length ? ['- Records: ' + c.discography.map(x => x.title + ' (' + x.year + ')').join(', ')] : [], ''])]
  return ['# Curator pilot ' + job.id, '', 'Private. Nothing has been sent. The exact request is `' + job.attempts.at(-1)!.file + '` in this folder.', '',
    '| Setting | Value |', '| --- | --- |', '| Service | ' + job.bindings.backend + ' |', '| Model | ' + job.bindings.model + ' |', '| Reasoning effort | ' + effort + ' |',
    '| Output limit for each request | ' + maxOutputTokens.toLocaleString('en') + ' tokens, including hidden reasoning |', '| Requests | ' + cost.requests + ' |', '| Tools, web access, stored responses | None |',
    '| Input estimate | ' + cost.inputTokens.toLocaleString('en') + ' tokens |', '| Output estimate | ' + cost.outputTokens.toLocaleString('en') + ' tokens |',
    '| Cost | About ' + usd(cost.dollars) + ', at most ' + usd(cost.mostDollars) + ' |', '| SHA-256 to approve | `' + job.attempts.at(-1)!.requests_sha256 + '` |', '',
    '## Editorial instructions', '', ...instructions.split('\n').map(x => '> ' + x), '',
    ...job.directions.flatMap((d, i) => ['## Direction ' + (i + 1) + ', sent as `' + d.id + '`', '', ...packet(d.packet)])].join('\n')
}

if (import.meta.main) {
  const [command = '', id = '', file = ''] = process.argv.slice(2)
  const root = join(output, 'recommendations')
  const write = (path: string, text: string) => { writeFileSync(path, text, { mode: 0o600 }); console.log(path) }
  if (command === 'demo') {
    const answers = JSON.parse(readFileSync('tests/fixtures/demo-curation.json', 'utf8')) as Record<string, unknown>
    write(join(root, 'evaluation-example.html'), evaluation(demoRelease(answers).job).html)
  } else {
    const job = loadJob(root, id), folder = join(root, 'jobs', id)
    if (command === 'packets') write(join(folder, 'packets.md'), readable(job, readFileSync(join(folder, job.attempts.at(-1)!.file), 'utf8')))
    else if (command === 'compare') {
      const { html, key } = evaluation(job)
      write(join(folder, 'evaluation-key.json'), JSON.stringify(key))
      write(join(folder, 'claims.md'), claims(job))
      write(join(folder, 'evaluation.html'), html)
    } else if (command === 'score') {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { job: string; ratings: Ratings }
      if (saved.job !== id) throw Error('These ratings belong to another job')
      console.log(JSON.stringify(score(JSON.parse(readFileSync(join(folder, 'evaluation-key.json'), 'utf8')) as Key, saved.ratings), null, 1))
    } else throw Error('Use packets, compare, score or demo')
  }
}
