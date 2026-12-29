// Offline curator: prepare and inspect packets, then submit, retrieve, check and publish after approval.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { collection } from '../src/analytics/compare.ts'
import type { Side } from '../src/analytics/compare.ts'
import { discover } from '../src/analytics/discovery.ts'
import { reconcile } from '../src/analytics/reconcile.ts'
import { headline, reasons, songTitle } from '../src/app/discoveryText.ts'
import { initialQuery } from '../src/app/query.ts'
import { demoOverlay } from '../src/data/harmonization.ts'
import type { Overlay } from '../src/data/harmonization.ts'
import { generateLibrary } from '../src/data/synthetic.ts'
import { checkCuration, currentRules, releaseVersion } from '../src/editorial/contract.ts'
import type { Bindings, Direction, Packet, Release, Support } from '../src/editorial/contract.ts'
import { buildPacket, resolvePick, supportFor } from '../src/editorial/packet.ts'
import type { PacketKeys } from '../src/editorial/packet.ts'
import type { History } from '../src/domain/model.ts'
import { ManualExport, OpenAIBatch, estimate, finished, parseAnswers, prices, proposedModel } from './editorial-backend.ts'
import type { CurationBackend, CurationResult, RemoteBatch } from './editorial-backend.ts'
import { output } from './files.ts'
import { demoPersonal } from './demo-personal.ts'
import { openPrivate } from './private.ts'

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
export type Prepared = {
  id: string; recipient: string; friend: string; input_sha256: string; packet: Packet; keys: PacketKeys
  /** The automatic picks for the same pool, kept for comparison in the review file. */
  automatic: Automatic[]
}
export type Automatic = { artist: string; category: string; headline: string; body: string
  start: { kind: 'song' | 'album'; title: string; year: number | null; credited_to: string | null; support: Support } | null }
type Attempt = { file: string; requests_sha256: string; ids: string[]; remote: RemoteBatch; saved?: boolean }
export type Job = {
  id: string; created_at_utc: string; bindings: Bindings; reused: Direction[]; directions: Prepared[]; attempts: Attempt[]
  results: Record<string, CurationResult>
  /** A few directions for evaluation. Never published, because a release describes every direction. */
  pilot?: boolean
}

export function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID()
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  renameSync(temporary, path)
}
const jobPath = (root: string, id: string) => {
  if (!/^[0-9a-f]{16}$/.test(id)) throw Error('Unknown job')
  return join(root, 'jobs', id)
}
const saveJob = (root: string, job: Job) => write(join(jobPath(root, job.id), 'job.json'), JSON.stringify(job, null, 1))
export const loadJob = (root: string, id: string) => JSON.parse(readFileSync(join(jobPath(root, id), 'job.json'), 'utf8')) as Job

/** One packet for each ordered pair, using every listener's full history. */
export function prepareDirections(history: History, overlay: Overlay, salt: string, only?: [string, string][]): Prepared[] {
  const sides = history.listeners.map(l => collection(history, overlay, initialQuery(history, l)))
  return sides.flatMap(a => sides.flatMap(b => a === b || only && !only.some(([me, friend]) => me === a.query.listenerId && friend === b.query.listenerId)
    ? [] : [prepareDirection(a, b, overlay, salt)]))
}
/** “mira:rowan” means Mira receives from Rowan. A prefix is enough when it fits one listener. */
export function listenerId(history: History, text: string) {
  const found = history.listeners.filter(l => text && l.name.toLowerCase().startsWith(text.toLowerCase()))
  if (found.length !== 1) throw Error('Choose one listener unambiguously')
  return found[0].id
}
export function directionIds(history: History, wanted: string[]): [string, string][] {
  return wanted.map(x => {
    const [me, friend, extra] = x.split(':')
    if (extra !== undefined) throw Error('Choose recipient:friend')
    return [listenerId(history, me), listenerId(history, friend)]
  })
}
export function prepareDirection(a: Side, b: Side, overlay: Overlay, salt: string): Prepared {
  const recipient = a.query.listenerId, friend = b.query.listenerId
  const { packet, keys } = buildPacket(a, b, overlay)
  const name = (key: string) => a.items.artist.get(key)?.name ?? b.items.artist.get(key)?.name ?? 'another artist'
  return {
    id: 'd-' + sha256([salt, recipient, friend].join('\n')).slice(0, 16), recipient, friend,
    input_sha256: sha256(JSON.stringify([packet, keys])), packet, keys,
    automatic: discover(a, b, overlay).map(c => {
      const album = c.albums[0], song = c.songs[0]
      return { artist: c.artist.name, category: c.category, headline: address(headline(c, name, 'FRIEND')), body: address(reasons(c, name, 'ME', 'FRIEND').join(' ')),
        start: album ? { kind: 'album' as const, title: album.fact.title, year: album.fact.year, credited_to: album.fact.credit === c.artist.name ? null : album.fact.credit, support: supportFor(album) }
          : song ? { kind: 'song' as const, title: songTitle(song.name), year: null, credited_to: null, support: 'friend_plays_song' as const } : null }
    }),
  }
}
/** The app names both people. Here the automatic text speaks to “you”, as the curator does. */
const address = (text: string) => text.replace(/\bME’s/g, 'your').replace(/\bME has\b/g, 'you have').replace(/\bME plays\b/g, 'you play').replace(/\bME\b/g, 'you')
  .replace(/\bFRIEND\b/g, 'your friend').replace(/(^|[.!?] )(you)/g, (_, stop: string, word: string) => stop + word[0].toUpperCase() + word.slice(1))
export function bindingsFor(overlay: Overlay, source: string, backend: string, model: string): Bindings {
  const p = overlay.provenance
  return { source_history_sha256: source, generation_id: p?.generation_id ?? 'demo', snapshot_id: p?.snapshot_id ?? 'demo',
    catalog_fingerprint: p?.catalog_fingerprint ?? 'demo', similarity_version: overlay.similarity?.version ?? null, ...currentRules, backend, model }
}

export function current(root: string): Release | null {
  const path = join(root, 'current.json')
  if (!existsSync(path)) return null
  const { release_id, sha256: digest } = JSON.parse(readFileSync(path, 'utf8')) as { release_id: string; sha256: string }
  const { release, bytes } = retained(root, release_id)
  if (sha256(bytes) !== digest) throw Error('The published release was modified')
  return release
}
/** A release names itself by its own content, so an altered file no longer matches its name. */
function retained(root: string, id: string) {
  if (!/^[0-9a-f]{16}$/.test(id)) throw Error('Unknown release')
  const bytes = readFileSync(join(root, 'releases', id + '.json'))
  const { release_id, ...body } = JSON.parse(bytes.toString()) as Release
  if (release_id !== id || releaseId(body) !== id) throw Error('This release was modified')
  return { release: { ...body, release_id } as Release, bytes }
}
export const releaseId = (body: Omit<Release, 'release_id'>) => sha256(JSON.stringify(body)).slice(0, 16)
const point = (root: string, id: string, bytes: string | Buffer) => write(join(root, 'current.json'), JSON.stringify({ release_id: id, sha256: sha256(bytes) }))

/** Every kept release, newest first. Older ones may describe an earlier history and stay hidden in the app. */
export function listReleases(root: string) {
  const folder = join(root, 'releases'), now = current(root)?.release_id
  return (existsSync(folder) ? readdirSync(folder) : []).filter(f => /^[0-9a-f]{16}\.json$/.test(f)).map(f => {
    const { release } = retained(root, f.slice(0, 16))
    return { release: release.release_id, generated: release.generated_at_utc, model: release.bindings.model, prompt: release.bindings.prompt_version,
      directions: release.directions.length, picks: release.directions.reduce((n, d) => n + d.picks.length, 0), current: release.release_id === now }
  }).sort((a, b) => a.generated < b.generated ? 1 : -1)
}
/** Point back at a kept release. The release being replaced stays on disk. */
export function rollback(root: string, id: string) {
  const { release, bytes } = retained(root, id)
  point(root, id, bytes)
  return release
}

/** A dry run. Writes the exact request file and sends nothing. */
export function prepareJob(root: string, prepared: Prepared[], bindings: Bindings, backend: CurationBackend, pilot = false): Job {
  const old = pilot ? null : current(root)
  const rules = ['engine_version', 'packet_version', 'prompt_version', 'output_version', 'backend', 'model'] as const
  const reusable = old && rules.every(k => old.bindings[k] === bindings[k]) ? old.directions : []
  const reused = prepared.flatMap(d => reusable.find(r => r.input_sha256 === d.input_sha256 && r.recipient === d.recipient && r.friend === d.friend) ?? [])
  const id = sha256(JSON.stringify([bindings, prepared.map(d => [d.id, d.input_sha256]), ...pilot ? ['pilot'] : []])).slice(0, 16)
  // Preparing the same inputs again must not forget a batch that was already sent.
  if (existsSync(join(jobPath(root, id), 'job.json'))) return loadJob(root, id)
  const job: Job = { id, created_at_utc: new Date().toISOString(), bindings, reused, directions: prepared, attempts: [], results: {}, ...(pilot && { pilot }) }
  for (const d of prepared) write(join(jobPath(root, id), 'packets', d.id + '.json'), JSON.stringify(d.packet, null, 2))
  return addAttempt(root, job, backend)
}

const pending = (job: Job) => job.directions.filter(d => job.results[d.id]?.value === undefined && !job.reused.some(r => r.input_sha256 === d.input_sha256))
function addAttempt(root: string, job: Job, backend: CurationBackend) {
  const wanted = pending(job)
  if (wanted.length) {
    const payload = backend.encode(wanted.map(({ id, packet }) => ({ id, packet })), job.bindings.model)
    const file = 'requests-' + (job.attempts.length + 1) + '.jsonl'
    write(join(jobPath(root, job.id), file), payload)
    job.attempts.push({ file, requests_sha256: sha256(payload), ids: wanted.map(d => d.id), remote: { state: 'prepared' } })
  }
  saveJob(root, job)
  return job
}
/** Collect requests that failed or expired into a new file, which needs its own approval. */
export function retryJob(root: string, id: string, backend: CurationBackend) {
  const job = loadJob(root, id)
  if (job.attempts.some(a => !a.saved)) throw Error('Finish the current batch first')
  return addAttempt(root, job, backend)
}

export async function submitJob(root: string, id: string, approved: string, backend: CurationBackend) {
  const job = loadJob(root, id), attempt = job.attempts.at(-1)
  if (!attempt || attempt.saved) throw Error('Nothing is waiting to be sent')
  if (backend.name !== job.bindings.backend) throw Error('This job was prepared for another service')
  const payload = readFileSync(join(jobPath(root, id), attempt.file), 'utf8')
  if (approved !== attempt.requests_sha256 || sha256(payload) !== approved) throw Error('Approval does not match the request file')
  attempt.remote = await backend.submit(payload, attempt.remote, remote => {
    attempt.remote = remote
    saveJob(root, job)
  })
  return attempt.remote.state
}

export async function pollJob(root: string, id: string, backend: CurationBackend) {
  const job = loadJob(root, id), attempt = job.attempts.at(-1)
  if (!attempt?.remote.batch) throw Error('This job was not sent')
  if (!attempt.saved) {
    attempt.remote = await backend.poll(attempt.remote)
    saveJob(root, job)
  }
  return attempt.remote.state
}

/** Save every answer first, then delete the remote files. Safe to repeat. */
export async function retrieveJob(root: string, id: string, backend: CurationBackend) {
  const state = await pollJob(root, id, backend)
  const job = loadJob(root, id), attempt = job.attempts.at(-1)!
  if (!finished(state)) throw Error('The batch is still ' + state)
  if (!attempt.saved) {
    const expected = new Set(attempt.ids)
    const results = new Map((await backend.retrieve(attempt.remote)).filter(r => expected.has(r.id)).map(r => [r.id, r]))
    for (const direction of attempt.ids) job.results[direction] = results.get(direction) ?? { id: direction, error: 'missing_result' }
    attempt.saved = true
    saveJob(root, job)
  }
  attempt.remote = await backend.remove(attempt.remote)
  saveJob(root, job)
  return job
}

/** Take answers from a person, a local model or another service. They pass the same checks as any other. */
export function importAnswers(root: string, id: string, text: string) {
  const job = loadJob(root, id), attempt = job.attempts.at(-1)
  if (job.bindings.backend !== 'manual') throw Error('Only manual jobs accept imported answers')
  if (!attempt || attempt.saved) throw Error('Nothing is waiting for answers')
  const expected = new Set(attempt.ids), results = new Map<string, CurationResult>()
  for (const result of parseAnswers(text)) {
    if (!expected.has(result.id)) throw Error('An answer names an unknown direction')
    if (results.has(result.id)) throw Error('Two answers name the same direction')
    results.set(result.id, result)
  }
  if (!results.size) throw Error('No answers found')
  for (const direction of attempt.ids) job.results[direction] = results.get(direction) ?? { id: direction, error: 'missing_result' }
  attempt.saved = true
  attempt.remote = { state: 'imported' }
  saveJob(root, job)
  return job
}

const cell = (text: string) => text.replace(/\|/g, '/').replace(/\s+/g, ' ')
/** Check each answer against its packet. Problems drop a pick or a direction, never the whole job. */
export function assemble(job: Job, now = new Date().toISOString()) {
  const directions = [...job.reused]
  const failed: string[] = []
  const review = ['# Curator review', '', 'Private. Compares the curator with the automatic picks on the same candidates.', '']
  const totals = { curated: 0, abstained: 0, reused: job.reused.length, failed: 0, accepted: 0, dropped: 0, rejected: 0 }
  for (const d of job.directions) {
    const result = job.results[d.id]
    if (!result) continue
    review.push('## ' + d.id, '')
    let checked
    try {
      if (result.value === undefined) throw Error(result.error ?? 'missing_result')
      checked = checkCuration(d.packet, result.value)
    } catch (error) {
      failed.push(d.id)
      review.push('No usable answer. ' + (error as Error).message, '')
      continue
    }
    // An answer whose every pick failed the checks is a failure. Choosing nothing is a valid decision.
    const abstained = !checked.accepted.length && !checked.dropped.length
    if (!checked.accepted.length && !abstained) failed.push(d.id)
    else directions.push({ recipient: d.recipient, friend: d.friend, input_sha256: d.input_sha256,
      status: abstained ? 'abstained' : 'curated', picks: checked.accepted.map(p => resolvePick(p, d.keys)) })
    totals.accepted += checked.accepted.length
    totals.dropped += checked.dropped.length
    totals.rejected += checked.rejected.length
    const artist = (id: string) => d.packet.candidates.find(c => c.id === id)?.artist ?? id
    const chosen = new Set(checked.accepted.map(p => artist(p.candidate_id)))
    review.push('Automatic: ' + d.automatic.map(x => x.artist + (chosen.has(x.artist) ? ' (kept)' : '')).join(', '), '',
      '| Pick | Headline | Confidence | Why chosen | Limits |', '| --- | --- | --- | --- | --- |',
      ...checked.accepted.map(p => '| ' + [artist(p.candidate_id), p.headline, p.confidence, p.rationale, p.limitations].map(cell).join(' | ') + ' |'), '',
      ...checked.dropped.map(x => '- Held back **' + artist(x.pick.candidate_id) + '**: ' + x.problems.join(', ') + '. Draft: “' + cell(x.pick.description) + '”'),
      ...checked.rejected.map(x => '- Rejected **' + artist(x.candidate_id) + '** (' + x.reason + '): ' + cell(x.note)),
      ...checked.notes.map(x => '- Check **' + artist(x.candidate) + '**: ' + x.note), '')
  }
  totals.failed = failed.length
  totals.curated = directions.filter(d => d.status === 'curated').length
  totals.abstained = directions.filter(d => d.status === 'abstained').length
  const body: Omit<Release, 'release_id'> = { release_version: releaseVersion, generated_at_utc: now, bindings: job.bindings, directions }
  const release: Release = { ...body, release_id: releaseId(body) }
  return { release, review: review.join('\n'), totals }
}

/** The pointer moves last. Until then the app keeps reading the previous release. */
export function publishJob(root: string, id: string) {
  const job = loadJob(root, id)
  if (job.pilot) throw Error('A pilot is for evaluation and is never published')
  const { release, review, totals } = assemble(job)
  write(join(jobPath(root, id), 'review.md'), review)
  if (!release.directions.length) throw Error('No direction passed the checks. The previous release stays in place')
  activate(root, release)
  return { release, totals }
}

export function activate(root: string, release: Release) {
  const text = JSON.stringify(release)
  write(join(root, 'releases', release.release_id + '.json'), text)
  point(root, release.release_id, text)
}

/** Fictional collection for the demo, made from handwritten answers through the same checks. */
export function demoRelease(answers: Record<string, unknown>) {
  const history = reconcile(generateLibrary()).history
  const overlay = { ...demoOverlay(history), editorial: undefined }
  const job: Job = { id: '0'.repeat(16), created_at_utc: '', reused: [], attempts: [], results: {},
    bindings: bindingsFor(overlay, 'demo', 'fixture', 'handwritten'), directions: [] }
  for (const d of prepareDirections(history, overlay, 'demo')) {
    const value = answers[d.recipient + ' < ' + d.friend]
    if (!value) continue
    job.directions.push(d)
    job.results[d.id] = { id: d.id, value }
  }
  const { release, totals } = assemble(job, '2026-01-01T00:00:00.000Z')
  const picks = demoPersonal()
  const { directions, release_version, generated_at_utc, bindings } = release
  directions.push({ recipient: 'mira-ellis', friend: null, status: 'curated', input_sha256: sha256(JSON.stringify(picks)), picks })
  release.release_id = releaseId({ release_version, generated_at_utc, bindings, directions })
  return { job, release, totals }
}

/** Counts and costs only. */
function report(root: string, job: Job) {
  const attempt = job.attempts.at(-1)
  const payload = attempt && !attempt.saved ? readFileSync(join(jobPath(root, job.id), attempt.file), 'utf8') : ''
  const sizes = job.directions.map(d => d.packet.candidates.length)
  return { job: job.id, directions: job.directions.length, reused: job.reused.length, candidatesPerDirection: [Math.min(...sizes), Math.max(...sizes)],
    state: attempt?.remote.state ?? 'nothing to send', approve: payload && attempt!.requests_sha256, bytes: Buffer.byteLength(payload),
    ...(payload && { cost: Object.fromEntries(Object.keys(prices).map(model => [model, estimate(payload, model)])) }) }
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { only: { type: 'string', multiple: true }, model: { type: 'string', default: proposedModel }, approve: { type: 'string', default: '' }, backend: { type: 'string', default: 'openai-batch' } } })
  const [command = 'prepare', id = ''] = positionals
  const root = join(output, 'recommendations')
  const kind = id && command !== 'rollback' ? loadJob(root, id).bindings.backend : values.backend
  if (kind !== 'manual' && kind !== 'openai-batch') throw Error('Use the manual or openai-batch backend')
  const backend = kind === 'manual' ? new ManualExport() : new OpenAIBatch(process.env.OPENAI_API_KEY)
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 1))
  if (command === 'prepare') {
    const { history, overlay, digest } = openPrivate()
    const only = values.only && directionIds(history, values.only)
    print(report(root, prepareJob(root, prepareDirections(history, overlay, digest, only), bindingsFor(overlay, digest, backend.name, values.model), backend, !!only)))
  } else if (command === 'retry') print(report(root, retryJob(root, id, backend)))
  else if (command === 'submit') print({ state: await submitJob(root, id, values.approve, backend) })
  else if (command === 'status') print({ state: await pollJob(root, id, backend) })
  else if (command === 'retrieve') {
    const results = Object.values((await retrieveJob(root, id, backend)).results)
    print({ answers: results.filter(r => r.value !== undefined).length, failures: results.filter(r => r.error).length })
  } else if (command === 'import') {
    const [, , file] = positionals
    if (!file) throw Error('Name the answer file')
    print({ answers: Object.values(importAnswers(root, id, readFileSync(file, 'utf8')).results).filter(r => r.value !== undefined).length })
  } else if (command === 'publish') print(publishJob(root, id).totals)
  else if (command === 'automatic') {
    const old = current(root)
    if (old) {
      const { release_id, ...body } = old
      const empty = { ...body, generated_at_utc: new Date().toISOString(), directions: [] }
      activate(root, { ...empty, release_id: releaseId(empty) })
      print({ previous: release_id, automatic: true })
    }
  } else if (command === 'releases') print(listReleases(root))
  else if (command === 'rollback') print({ current: rollback(root, id).release_id })
  else if (command === 'demo') {
    const answers = JSON.parse(readFileSync('tests/fixtures/demo-curation.json', 'utf8')) as Record<string, unknown>
    const { release, totals } = demoRelease(answers)
    writeFileSync('src/data/demo-editorial.json', JSON.stringify(release, null, 1) + '\n')
    print(totals)
  } else throw Error('Use prepare, submit, status, retrieve, import, retry, publish, releases, automatic, rollback or demo')
}
