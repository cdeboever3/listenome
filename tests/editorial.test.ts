import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManualExport, OpenAIBatch, estimate, parseLine, prices } from '../scripts/editorial-backend.ts'
import type { CurationBackend, CurationResult } from '../scripts/editorial-backend.ts'
import {
  assemble, bindingsFor, demoRelease, directionIds, importAnswers, listReleases, loadJob, rollback, prepareDirections, prepareJob, publishJob, retrieveJob, retryJob, submitJob,
} from '../scripts/editorial.ts'
import { claims, evaluation, readable, score } from '../scripts/editorial-pilot.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import { resolvePick } from '../src/editorial/packet.ts'
import { checkCuration, matchesSource, outputSchema } from '../src/editorial/contract.ts'
import type { Curation, Packet, Pick } from '../src/editorial/contract.ts'

const answers = JSON.parse(readFileSync('tests/fixtures/demo-curation.json','utf8')) as Record<string, Curation>
const history = reconcile(generateLibrary()).history
const overlay = demoOverlay(history)
const directions = prepareDirections(history, overlay, 'test')
const first = directions.find(d => d.recipient === 'mira-ellis' && d.friend === 'rowan-vale')!
const answer = answers['mira-ellis < rowan-vale']
const model = 'gpt-6.2-sol'
const edit = (changes: Partial<Pick>, base = answer.picks[0]): Curation => ({ ...answer, picks: [{ ...base, ...changes }] })
const problems = (changes: Partial<Pick>, base?: Pick) => checkCuration(first.packet, edit(changes, base)).dropped[0]?.problems ?? []

test('the committed demo collection matches its handwritten source', () => {
  const { release, totals } = demoRelease(answers)
  assert.deepEqual(release, JSON.parse(readFileSync('src/data/demo-editorial.json','utf8')))
  assert.deepEqual([totals.accepted,totals.dropped,totals.rejected],[5,0,1])
  assert.equal(overlay.editorial?.release_id, release.release_id)
})
test('a birth year is never offered as the start of a career', () => {
  const key = Object.values(first.keys.candidates)[0].artist
  const year = (type: string | null) => {
    const artists = new Map([...overlay.context!.artists, [key, { type, area: null, begin: 1949, end: null, note: null }]])
    const packet = prepareDirections(history, { ...overlay, context: { ...overlay.context!, artists } }, 'test')
      .find(d => d.recipient === first.recipient && d.friend === first.friend)!.packet
    return packet.candidates[0].group_formed
  }
  assert.deepEqual([year('Person'), year(null), year('Group')], [null, null, 1949])
})
test('packets hold no names, identifiers, plays or dates of listening', () => {
  assert.equal(directions.length, history.listeners.length * (history.listeners.length - 1))
  const payload = new OpenAIBatch().encode(directions, model)
  for (const l of history.listeners) for (const text of [l.name, l.id, ...l.name.split(' ')])
    assert.ok(!new RegExp('\\b' + text + '\\b','i').test(payload), text)
  assert.doesNotMatch(payload, /\d{4}-\d{2}-\d{2}|\bplays?"|share"|[0-9a-f]{8}-[0-9a-f]{4}/)
  const allowed = new Set(['packet_version','recipient','candidates'])
  for (const d of directions) {
    assert.ok(Object.keys(d.packet).every(k => allowed.has(k)))
    assert.ok(d.packet.candidates.every(c => c.starts.length))
    assert.ok(!payload.includes(d.recipient) && !payload.includes(JSON.stringify(d.keys)))
  }
})
test('unsupported or overconfident writing is held back', () => {
  assert.deepEqual(problems({}), [])
  const text = answer.picks[0].description
  assert.match(problems({ description: text + ' Brian Eno produced it.' }).join(), /unsupported name/)
  assert.match(problems({ description: text + ' It sold 40,000 copies.' }).join(), /unsupported number/)
  assert.match(problems({ description: 'You have never heard Hollow Pier. Start here.' }).join(), /unrecorded listening/)
  assert.match(problems({ description: 'Fans of Night Ferry will love this. Start here.' }).join(), /generic/)
  assert.match(problems({ description: 'Too short.' }).join(), /length/)
  assert.match(problems({ headline: 'One two three four five six seven eight nine ten eleven twelve thirteen' }).join(), /headline/)
  assert.match(problems({ evidence_ids: ['c01-e1'] }).join(), /unknown evidence/)
  assert.match(problems({ start_id: 'c01-s1' }).join(), /another candidate/)
  assert.match(problems({ candidate_id: 'c99' }).join(), /unknown candidate/)
  assert.match(problems({ category: 'deeper' }).join(), /familiar/)
  assert.match(problems({ evidence_ids: [] }).join(), /documented relationship/)
  assert.match(problems({ claims: [{ text: 'A fact', basis: 'documented', evidence_ids: [] }] }).join(), /without evidence/)
  // The model may know these things. The packet doesn't, so nobody can check them.
  assert.match(problems({ description: text + ' They were influenced by Night Ferry.' }).join(), /undocumented/)
  assert.match(problems({ description: 'Based on your listening, start here. It rewards patience.' }).join(), /generic/)
  assert.match(problems({ description: 'You already play Hollow Pier. Start with the album.' }).join(), /claims the listener plays/)
  // One weak session credit cannot carry a connection, however good the prose.
  assert.match(problems({ candidate_id: 'c04', start_id: 'c04-s1', evidence_ids: ['c04-e1'], claims: [], headline: 'A cello between rooms',
    description: 'Lower Concourse shares a player with Sable Cinema. Start with a quiet one.' }).join(), /only weak/)
  assert.throws(() => checkCuration(first.packet, { picks: 'none' }), /Malformed/)
  const twice = checkCuration(first.packet, { ...answer, picks: [answer.picks[0], answer.picks[0]] })
  assert.deepEqual([twice.accepted.length, twice.dropped.length], [1,1])
})
test('album listening and decades need support from the packet', () => {
  const packet = structuredClone(first.packet), pier = packet.candidates.find(c => c.artist === 'Hollow Pier')!
  const album = pier.starts.find(x => x.kind === 'album')!
  const check = (description: string) => checkCuration(packet, edit({ start_id: album.id, description })).dropped[0]?.problems ?? []
  const played = 'Tessa Maro has been a member of both bands. Your friend keeps returning to Salt in the Hinges.'
  assert.equal(album.support, 'friend_export_names_album')
  assert.deepEqual(check(played), [])
  for (const support of ['album_contains_songs_friend_plays','our_suggestion'] as const) {
    album.support = support
    assert.match(check(played).join(), /friend plays an album/)
    assert.deepEqual(check('Tessa Maro has been a member of both bands. Start with Salt in the Hinges.'), [])
  }
  assert.deepEqual(check('A 2017 record with the lights low. It could pass for the 2010s in miniature.'), [])
  assert.match(check('A record with the lights low. It could pass for the 1970s.').join(), /unsupported number 1970/)
  // A digit inside a documented year is not support for that digit.
  assert.match(check('A record with the lights low. It has 7 sleepy songs.').join(), /unsupported number 7/)
})
test('a packet says how much a connection rests on and whose song it is', () => {
  const packet: Packet = structuredClone(first.packet), pier = packet.candidates.find(c => c.artist === 'Hollow Pier')!
  const reference = pier.evidence.find(e => e.basis === 'reference')!
  const none = { songs: null, main_artist: null, full_credit: null, example_albums: [] }
  assert.ok(JSON.stringify(reference.detail) === JSON.stringify(none))
  assert.ok(packet.candidates.every(c => c.starts.every(s => s.credited_to === null)))
  const check = () => checkCuration(packet, answer).dropped.find(x => x.pick.candidate_id === pier.id)?.problems ?? []
  assert.deepEqual(check(), [])
  assert.equal(reference.relationship, 'shared_member')
  reference.relationship = 'both_guests_on_another_artists_song'
  assert.match(check().join(), /two guests/)
  reference.relationship = 'guest_appearance'
  assert.deepEqual(check(), [])
  reference.detail!.example_albums = ['Paper Tides']
  const said = checkCuration(packet, edit({ description: 'Tessa Maro has been a member of both bands. Your friend plays Paper Tides.' })).dropped[0].problems
  assert.match(said.join(), /friend plays an album/)
})
test('background knowledge must be claimed, and may not invent a link', () => {
  const text = answer.picks[0].description + ' The album came out of the Porto scene in 1987.'
  const claim = (text: string) => ({ claims: [{ text, basis: 'background' as const, evidence_ids: [] }] })
  assert.match(problems({ description: text }).join(), /unsupported number 1987.*unsupported name Porto/)
  const checked = checkCuration(first.packet, edit({ description: text, ...claim('Hollow Pier recorded in Porto in 1987') }))
  assert.equal(checked.accepted.length, 1)
  assert.match(checked.notes.map(n => n.note).join(), /to verify: Hollow Pier recorded in Porto/)
  assert.match(problems(claim('Hollow Pier once shared a rehearsal room with Velvet Coast')).join(), /undocumented link with Velvet Coast/)
})
test('ordinary writing is not mistaken for invented names or references', () => {
  const text = answer.picks[0].description, pier = first.packet.candidates.find(c => c.artist === 'Hollow Pier')!
  const mixed = checkCuration(first.packet, edit({ evidence_ids: ['c02-e1', 'c02-s1', 'c02'] }))
  assert.deepEqual(mixed.dropped, [])
  assert.deepEqual(resolvePick(mixed.accepted[0], first.keys).evidence, [first.keys.candidates.c02.evidence['c02-e1']])
  assert.match(problems({ evidence_ids: ['c02-e1', 'c01-s1'] }).join(), /unknown evidence/)
  assert.deepEqual(problems({ description: 'It’s a record I’d hand you, with a Night Ferry-sized swell. Try “Undertow Waltz.” If you like it, hear how the two MCs trade lines.' }), [])
  const packet = structuredClone(first.packet)
  packet.candidates.find(c => c.id === pier.id)!.origin = 'Canada'
  const check = (extra: string) => checkCuration(packet, edit({ description: text + extra })).dropped[0]?.problems ?? []
  assert.deepEqual(check(' It is a very Canadian record.'), [])
  assert.match(check(' It is a very Belgian record.').join(), /unsupported name Belgian/)
})
test('a pilot covers the named directions and is never published', t => {
  const { root, backend, bindings } = setup(t)
  const only = directionIds(history, ['mira:rowan'])
  assert.deepEqual(only, [[first.recipient, first.friend]])
  assert.throws(() => directionIds(history, ['mira:nobody']), /one listener/)
  const wanted = prepareDirections(history, overlay, 'test', only)
  assert.deepEqual(wanted.map(d => d.id), [first.id])
  const job = prepareJob(root, wanted, bindings, backend, true)
  assert.notEqual(job.id, prepareJob(root, wanted, bindings, backend).id)
  assert.throws(() => publishJob(root, job.id), /never published/)
  assert.doesNotMatch(JSON.stringify(wanted[0].automatic), /\b(ME|FRIEND)\b|\b[Yy]ou has\b/)
})
test('the blinded page separates choices from writing and hides which method wrote what', () => {
  const { job } = demoRelease(answers), { html, key } = evaluation(job)
  assert.doesNotMatch(html, /curator|automatic|deterministic|https?:/i)
  assert.ok(html.indexOf(answer.picks[0].headline) > html.indexOf('id="two"'))
  assert.equal(Object.values(key.cards).filter(c => c.method === 'curator').length, 5)
  const shared = Object.values(key.choices).filter(c => c.methods.length === 2).length
  assert.ok(shared > 0)
  assert.equal(Object.keys(key.pairs).length, shared)
  const ratings = Object.fromEntries([
    ...Object.entries(key.cards).map(([id, c]) => ['writing-' + id, c.method === 'curator' ? '3' : '1']),
    ...Object.entries(key.pairs).map(([id, sides]) => ['pair-' + id, sides.A === 'curator' ? '0' : '1']),
    ...Object.keys(key.starts).map(id => ['start-' + id, '3'])])
  const result = JSON.parse(JSON.stringify(score(key, ratings))) as Record<string, Record<string, { rated: number; mean: number | null }>>
  assert.deepEqual([result.curator.writing.mean, result.automatic.writing.mean, result.curator.start.rated], [3, 1, 0])
  assert.deepEqual(result.preferredNoteForTheSameArtist, { automatic: 0, curator: shared, noDifference: 0 })
  const payload = new OpenAIBatch().encode(job.directions, model)
  const copy = readable({ ...job, bindings: { ...job.bindings, model }, attempts: [{ file: 'requests-1.jsonl', requests_sha256: 'x', ids: [], remote: { state: 'prepared' } }] }, payload)
  for (const c of job.directions[0].packet.candidates) for (const e of c.evidence) assert.ok(copy.includes(e.text))
  assert.match(claims(job), /documented/)
})
test('strict output lists every property as required', () => {
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return
    const o = node as Record<string, unknown>
    if (o.type === 'object') {
      assert.equal(o.additionalProperties, false)
      assert.deepEqual(o.required, Object.keys(o.properties as object))
    }
    Object.values(o).forEach(visit)
  }
  visit(outputSchema)
})
test('releases apply only to their own sources and rules', () => {
  const b = overlay.editorial!.bindings
  const now = { source_history_sha256: 'demo', generation_id: 'demo', snapshot_id: 'demo', catalog_fingerprint: 'demo', similarity_version: 'fictional-1' }
  assert.ok(matchesSource(overlay.editorial!, now))
  for (const key of Object.keys(now)) assert.ok(!matchesSource(overlay.editorial!, { ...now, [key]: 'other' }), key)
  for (const key of ['engine_version','prompt_version','packet_version','output_version'])
    assert.ok(!matchesSource({ ...overlay.editorial!, bindings: { ...b, [key]: 'other' } }, now), key)
})

class Scripted implements CurationBackend {
  readonly name = 'openai-batch'
  readonly sent: string[] = []
  readonly removed: string[] = []
  state = 'completed'
  respond: (id: string) => CurationResult | null = id => ({ id, value: { picks: [], rejected: [], overall_note: '' } })
  encode = new OpenAIBatch().encode.bind(null)
  async submit(payload: string, saved: { state: string; batch?: string }, save: (b: { state: string; batch: string }) => void) {
    if (saved.batch) return saved
    this.sent.push(payload)
    const batch = { ...saved, batch: 'batch-' + this.sent.length, state: 'in_progress' }
    save(batch)
    return batch
  }
  async poll(batch: { state: string }) { return { ...batch, state: this.state } }
  async retrieve() {
    return this.sent.at(-1)!.trim().split('\n').flatMap(line => this.respond((JSON.parse(line) as { custom_id: string }).custom_id) ?? [])
  }
  async remove(batch: { state: string; batch?: string }) { this.removed.push(batch.batch!); return batch }
}
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(),'listenome-editorial-'))
  t.after(() => rmSync(root, { recursive: true }))
  const backend = new Scripted(), wanted = [first, ...directions.filter(d => d !== first).slice(0,2)]
  return { root, backend, wanted, bindings: bindingsFor(overlay,'source',backend.name,model) }
}
const approval = (root: string, id: string) => loadJob(root,id).attempts.at(-1)!.requests_sha256

test('nothing is sent without approval of the exact file, and never twice', async t => {
  const { root, backend, wanted, bindings } = setup(t)
  const { id } = prepareJob(root, wanted, bindings, backend)
  await assert.rejects(submitJob(root,id,'',backend), /Approval/)
  await assert.rejects(submitJob(root,id,'0'.repeat(64),backend), /Approval/)
  const file = join(root,'jobs',id,'requests-1.jsonl'), digest = approval(root,id), original = readFileSync(file,'utf8')
  writeFileSync(file, original + ' ')
  await assert.rejects(submitJob(root,id,digest,backend), /Approval/)
  writeFileSync(file, original)
  assert.equal(backend.sent.length, 0)
  await submitJob(root,id,digest,backend)
  await submitJob(root,id,digest,backend)
  assert.deepEqual(backend.sent, [original])
  // Preparing again finds the batch already in progress.
  assert.equal(prepareJob(root,wanted,bindings,backend).attempts[0].remote.batch, 'batch-1')
  backend.state = 'in_progress'
  await assert.rejects(retrieveJob(root,id,backend), /still in_progress/)
})
test('partial failures keep good answers, retry the rest and reuse unchanged directions', async t => {
  const { root, backend, wanted, bindings } = setup(t)
  const { id } = prepareJob(root, wanted, bindings, backend)
  backend.respond = x => x === first.id ? { id: x, value: answer } : x === wanted[1].id ? { id: x, error: 'batch_expired' } : null
  await submitJob(root,id,approval(root,id),backend)
  const job = await retrieveJob(root,id,backend)
  assert.deepEqual(backend.removed, ['batch-1'])
  assert.deepEqual(wanted.map(d => job.results[d.id].error), [undefined,'batch_expired','missing_result'])
  const one = publishJob(root,id)
  assert.deepEqual([one.totals.curated,one.totals.failed],[1,2])
  retryJob(root,id,backend)
  backend.respond = x => ({ id: x, value: { picks: [], rejected: [], overall_note: '' } })
  await submitJob(root,id,approval(root,id),backend)
  assert.ok(!backend.sent[1].includes(first.id))
  await retrieveJob(root,id,backend)
  const two = publishJob(root,id)
  assert.deepEqual([two.totals.curated,two.totals.abstained,two.totals.failed],[1,2,0])
  const next = prepareJob(root, wanted, { ...bindings, source_history_sha256: 'newer' }, backend)
  assert.deepEqual([next.reused.length,next.attempts.length],[3,0])
  assert.equal(assemble(next).release.directions.length, 3)
  const changed = prepareJob(root, wanted, { ...bindings, prompt_version: 'curator-next' }, backend)
  assert.deepEqual([changed.reused.length,changed.attempts[0].ids.length],[0,3])
})
test('a failed run leaves the published release alone', async t => {
  const { root, backend, wanted, bindings } = setup(t)
  const good = prepareJob(root, wanted, bindings, backend)
  backend.respond = id => id === first.id ? { id, value: answer } : null
  await submitJob(root,good.id,approval(root,good.id),backend)
  await retrieveJob(root,good.id,backend)
  publishJob(root,good.id)
  const pointer = readFileSync(join(root,'current.json'),'utf8')
  const bad = prepareJob(root, wanted, { ...bindings, prompt_version: 'curator-next' }, backend)
  backend.respond = id => ({ id, value: edit({ evidence_ids: ['invented'] }) })
  await submitJob(root,bad.id,approval(root,bad.id),backend)
  await retrieveJob(root,bad.id,backend)
  assert.throws(() => publishJob(root,bad.id), /previous release/)
  assert.equal(readFileSync(join(root,'current.json'),'utf8'), pointer)
  assert.equal(readdirSync(join(root,'releases')).length, 1)
  assert.match(readFileSync(join(root,'jobs',bad.id,'review.md'),'utf8'), /Held back/)
})

test('answers from elsewhere pass the same checks, and an earlier release can return', t => {
  const { root, wanted } = setup(t)
  const backend = new ManualExport(), bindings = bindingsFor(overlay,'source',backend.name,'a person')
  const { id, attempts } = prepareJob(root, wanted, bindings, backend)
  const lines = readFileSync(join(root,'jobs',id,attempts[0].file),'utf8').trim().split('\n').map(x => JSON.parse(x) as { id: string; input: unknown })
  assert.deepEqual(lines[0].input, first.packet)
  assert.throws(() => importAnswers(root,id,JSON.stringify({ id: 'd-unknown', value: answer })), /unknown direction/)
  assert.throws(() => importAnswers(root,id,(JSON.stringify({ id: first.id, value: answer }) + '\n').repeat(2)), /same direction/)
  assert.throws(() => importAnswers(root,id,''), /No answers/)
  importAnswers(root,id,JSON.stringify({ id: first.id, value: answer }) + '\n' + JSON.stringify({ id: wanted[1].id, value: { picks: 7 } }))
  const one = publishJob(root,id)
  assert.deepEqual([one.totals.curated,one.totals.failed],[1,2])
  const again = prepareJob(root, wanted.slice(1), { ...bindings, prompt_version: 'curator-next' }, backend)
  importAnswers(root,again.id,JSON.stringify({ id: wanted[1].id, value: { picks: [], rejected: [], overall_note: '' } }))
  const two = publishJob(root,again.id)
  assert.deepEqual(listReleases(root).map(r => [r.release,r.current]).sort(), [[one.release.release_id,false],[two.release.release_id,true]].sort())
  assert.deepEqual(rollback(root,one.release.release_id), one.release)
  assert.equal(listReleases(root).find(r => r.current)!.release, one.release.release_id)
  assert.throws(() => rollback(root,'../../etc/passwd'), /Unknown release/)
  const file = join(root,'releases',two.release.release_id + '.json')
  writeFileSync(file, readFileSync(file,'utf8').replace('abstained','curated'))
  assert.throws(() => rollback(root,two.release.release_id), /modified/)
})
test('OpenAI batches upload once, continue after interruption, and clean up', async () => {
  const calls: string[] = []
  let broken = true
  const backend = new OpenAIBatch('test-key', async (url, init) => {
    const path = url.replace('https://api.openai.com/v1/','')
    calls.push((init.method ?? 'GET') + ' ' + path)
    assert.equal((init.headers as Record<string,string>).Authorization, 'Bearer test-key')
    if (path === 'batches' && broken) return new Response('private text', { status: 500 })
    if (path === 'files') return Response.json({ id: 'in' })
    if (path === 'batches') return Response.json({ id: 'b', status: 'validating' })
    if (path === 'batches/b') return Response.json({ status: 'expired', output_file_id: 'out', error_file_id: 'err' })
    if (path === 'files/out/content') return new Response(line('a','{"picks":[]}') + '\n')
    if (path === 'files/err/content') return new Response('{"custom_id":"z","response":null,"error":{"code":"batch_expired"}}\n')
    return Response.json({ deleted: true })
  })
  let saved = { state: 'prepared' }
  await assert.rejects(backend.submit('x', saved, b => { saved = b }), (e: Error) => /500/.test(e.message) && !/private/.test(e.message))
  broken = false
  const polled = await backend.poll(await backend.submit('x', saved, () => {}))
  assert.equal(calls.filter(c => c === 'POST files').length, 1)
  assert.deepEqual((await backend.retrieve(polled)).map(r => [r.id, r.error]), [['a',undefined],['z','batch_expired']])
  await backend.remove(polled)
  assert.deepEqual(calls.slice(-3), ['DELETE files/in','DELETE files/out','DELETE files/err'])
  await assert.rejects(new OpenAIBatch(undefined, () => assert.fail('no request expected')).poll(polled), /OPENAI_API_KEY/)
})
const line = (id: string, text: string, body = {}) => JSON.stringify({ custom_id: id, error: null, response: { status_code: 200,
  body: { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 5, output_tokens: 2 }, ...body } } })
test('refused, truncated and malformed answers become failures', () => {
  assert.deepEqual(parseLine(line('a','{"x":1}')), { id: 'a', value: { x: 1 }, tokens: { input: 5, output: 2 } })
  assert.equal(parseLine(line('a','{"x"')).error, 'invalid_json')
  assert.equal(parseLine(line('a','{}',{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } })).error, 'max_output_tokens')
  assert.equal(parseLine(line('a','{}',{ output: [{ type: 'message', content: [{ type: 'refusal' }] }] })).error, 'refusal')
  assert.equal(parseLine('{"custom_id":"a","response":{"status_code":429}}').error, 'status_429')
  assert.deepEqual([estimate('x'.repeat(3500) + '\n', model).requests, Math.round(estimate('x'.repeat(3500), model).inputTokens)], [1,1000])
  assert.throws(() => estimate('x','unknown'), /price/)
  // Claude counts more tokens for the same text, and the OpenAI file format accepts OpenAI models alone.
  assert.ok(estimate('x'.repeat(3500),'claude-sonnet-5-6').inputTokens > 1000)
  for (const name of Object.keys(prices).filter(x => prices[x].provider !== 'openai')) assert.throws(() => new OpenAIBatch().encode(directions, name), /does not offer/)
})
