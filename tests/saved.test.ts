import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeSaved, readChange, readSaved } from '../scripts/saved-picks.ts'
import { SavedList, applyChange, isSavedPick, savedId } from '../src/data/saved.ts'
import type { SavedPick } from '../src/data/saved.ts'
import { maxSavedChangeBytes } from '../src/data/local-history.ts'

const pick = (artist: string, changes: Partial<SavedPick> = {}): SavedPick => ({
  id: savedId('mira','rowan',artist), saved_at_utc: '2026-01-02T03:04:05.000Z', recipient: 'mira', friend: 'rowan', friend_name: 'Rowan',
  artist: { key: artist, name: artist }, start: { kind: 'album', key: 'g1', title: 'Harbor', support: 'our_suggestion' },
  category: 'connection', headline: 'A headline', note: 'Two sentences. Kept as written.',
  source: { kind: 'curated', release_id: 'abc', model: 'someone', prompt_version: 'p', engine_version: 'e', generation_id: 'g', snapshot_id: 's', similarity_version: null },
  ...changes })
function folder(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'listenome-saved-')))
  t.after(() => rmSync(root, { recursive: true }))
  return join(root,'saved-recommendations.json')
}

test('saved picks persist with their words and provenance, and can be removed', async t => {
  const path = folder(t)
  assert.deepEqual(await readSaved(path), [])
  await Promise.all([changeSaved(path,{ save: pick('one') }), changeSaved(path,{ save: pick('two') })])
  assert.deepEqual((await readSaved(path)).map(x => x.artist.key), ['two','one'])
  assert.deepEqual((await readSaved(path))[1], pick('one'))
  assert.equal(statSync(path).mode & 0o777, 0o600)
  await changeSaved(path,{ save: pick('one',{ headline: 'Newer' }) })
  assert.deepEqual((await readSaved(path)).map(x => x.headline), ['Newer','A headline'])
  assert.deepEqual((await changeSaved(path,{ remove: pick('one').id })).map(x => x.artist.key), ['two'])
  assert.deepEqual(readdirSync(join(path,'..')), ['saved-recommendations.json'])
})
test('damaged, newer or redirected files are never overwritten', async t => {
  const path = folder(t)
  for (const text of ['{', '{"version":2,"picks":[]}', '{"version":1,"picks":[{"id":"x"}]}']) {
    writeFileSync(path,text)
    await assert.rejects(changeSaved(path,{ save: pick('one') }))
    assert.equal(readFileSync(path,'utf8'), text)
  }
  rmSync(path)
  writeFileSync(path + '.other','{"version":1,"picks":[]}')
  symlinkSync(path + '.other', path)
  await assert.rejects(readSaved(path))
  rmSync(path)
  // One failure does not block the next change.
  assert.equal((await changeSaved(path,{ save: pick('one') })).length, 1)
})
test('only a complete record or a removal is accepted', async () => {
  const send = (text: string) => readChange((async function* () { await Promise.resolve(); yield Buffer.from(text) })() as never)
  assert.deepEqual(await send(JSON.stringify({ save: pick('one') })), { save: pick('one') })
  assert.deepEqual(await send('{"remove":"x"}'), { remove: 'x' })
  for (const bad of ['{}','[]','{"save":{}}','{"remove":5}', JSON.stringify({ save: pick('one'), remove: 'x' }), ' '.repeat(maxSavedChangeBytes + 1)])
    await assert.rejects(send(bad))
  assert.ok(!isSavedPick(pick('one',{ note: 'x'.repeat(5000) })) && !isSavedPick(null))
  assert.deepEqual(applyChange([pick('one')],{ remove: 'other' }), [pick('one')])
})
test('private choices without a private folder stay on the page', async () => {
  const list = new SavedList(true)
  await new Promise(done => setTimeout(done))
  assert.deepEqual(list.state, { picks: [], place: 'page', ready: true })
  assert.equal(await list.change({ save: pick('one') }), true)
  assert.equal(list.state.picks.length, 1)
})

test('personal and friend saves of the same artist survive independently with original release attribution', async t => {
  const path = folder(t)
  const original = pick('one')
  const personal = pick('one', { friend: null, friend_name: '', id: savedId('mira',null,'one'),
    headline: 'The personal note', source: { ...original.source, release_id: 'later' } })
  await changeSaved(path, { save: original })
  await changeSaved(path, { save: personal })
  assert.deepEqual(await readSaved(path), [personal, original])
  assert.deepEqual(await changeSaved(path, { remove: personal.id }), [original])
})
