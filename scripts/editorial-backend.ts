// Optional batch services for the offline curator. The web app never imports this file.
import { instructions, outputSchema } from '../src/editorial/contract.ts'
import type { Packet } from '../src/editorial/contract.ts'

export type CurationRequest = { id: string; packet: Packet }
export type CurationResult = { id: string; value?: unknown; error?: string; tokens?: { input: number; output: number } }
/** Remote references are saved after every step, so an interrupted run can continue without sending twice. */
export type RemoteBatch = { input?: string; batch?: string; state: string; output?: string | null; errors?: string | null; deleted?: string[] }
export interface CurationBackend {
  readonly name: string
  /** The exact bytes that would leave this Mac. */
  encode(requests: CurationRequest[], model: string): string
  submit(payload: string, saved: RemoteBatch, save: (batch: RemoteBatch) => void): Promise<RemoteBatch>
  poll(batch: RemoteBatch): Promise<RemoteBatch>
  /** Every finished answer, plus a short code for each failure. */
  retrieve(batch: RemoteBatch): Promise<CurationResult[]>
  remove(batch: RemoteBatch): Promise<RemoteBatch>
}
export const finished = (state: string) => ['completed', 'expired', 'cancelled', 'failed'].includes(state)

// US dollars per million tokens through the Batch API, read from OpenAI's price list on 2026-12-25.
export const prices: Record<string, { input: number; output: number }> = {
  'gpt-6.3-astra': { input: 4, output: 20 }, 'gpt-6.2-sol': { input: 1, output: 5 },
  'gpt-6.1-terra': { input: .5, output: 2.5 }, 'gpt-6-luna': { input: .05, output: .25 },
}
export const proposedModel = 'gpt-6.2-sol'
// Hidden reasoning is billed as output, so the limit covers both.
export const maxOutputTokens = 16_000
const expectedOutputTokens = 9_000

/** A planning estimate. Characters divided by 3.5 slightly overstates English JSON. The provider's count is final. */
export function estimate(payload: string, model: string) {
  const requests = payload.split('\n').filter(Boolean).length
  const price = prices[model]
  if (!price) throw Error('No price recorded for this model')
  const input = Math.ceil(payload.length / 3.5)
  const dollars = (output: number) => (input * price.input + output * price.output) / 1e6
  return { requests, inputTokens: input, outputTokens: requests * expectedOutputTokens, outputLimit: requests * maxOutputTokens,
    dollars: dollars(requests * expectedOutputTokens), mostDollars: dollars(requests * maxOutputTokens) }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Line = {
  custom_id?: string; error?: { code?: string } | null
  response?: { status_code: number; body?: {
    status?: string; incomplete_details?: { reason?: string } | null
    output?: { type: string; content?: { type: string; text?: string }[] }[]
    usage?: { input_tokens?: number; output_tokens?: number }
  } } | null
}

export function parseLine(text: string): CurationResult {
  const line = JSON.parse(text) as Line
  const id = String(line.custom_id ?? '')
  const body = line.response?.body
  const tokens = body?.usage && { input: body.usage.input_tokens ?? 0, output: body.usage.output_tokens ?? 0 }
  const fail = (error: string) => ({ id, error, ...(tokens && { tokens }) })
  if (line.error) return fail(line.error.code ?? 'request_failed')
  if (line.response?.status_code !== 200 || !body) return fail('status_' + (line.response?.status_code ?? 'missing'))
  if (body.status !== 'completed') return fail(body.incomplete_details?.reason ?? body.status ?? 'incomplete')
  const parts = (body.output ?? []).filter(x => x.type === 'message').flatMap(x => x.content ?? [])
  if (parts.some(p => p.type === 'refusal')) return fail('refusal')
  try {
    return { id, value: JSON.parse(parts.filter(p => p.type === 'output_text').map(p => p.text).join('')), ...(tokens && { tokens }) }
  } catch {
    return fail('invalid_json')
  }
}

export class OpenAIBatch implements CurationBackend {
  readonly name = 'openai-batch'
  readonly #key: string | undefined
  readonly #fetch: Fetch
  constructor(key?: string, get: Fetch = fetch) {
    this.#key = key
    this.#fetch = get
  }

  encode(requests: CurationRequest[], model: string) {
    return requests.map(({ id, packet }) => JSON.stringify({
      custom_id: id, method: 'POST', url: '/v1/responses',
      body: {
        model, instructions, input: JSON.stringify(packet), store: false, max_output_tokens: maxOutputTokens,
        text: { format: { type: 'json_schema', name: 'curation', strict: true, schema: outputSchema } },
      },
    }) + '\n').join('')
  }

  async #call(path: string, init: RequestInit = {}) {
    if (!this.#key) throw Error('Set OPENAI_API_KEY first')
    const response = await this.#fetch('https://api.openai.com/v1/' + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(120_000), headers: { ...init.headers as Record<string, string>, Authorization: 'Bearer ' + this.#key },
    })
    // Error bodies can repeat request content, so report the status alone.
    if (!response.ok) throw Error('OpenAI returned status ' + response.status)
    return response
  }

  async submit(payload: string, saved: RemoteBatch, save: (batch: RemoteBatch) => void) {
    let batch = saved
    if (batch.batch) return batch
    if (!batch.input) {
      const form = new FormData()
      form.set('purpose', 'batch')
      form.set('file', new Blob([payload], { type: 'application/jsonl' }), 'curation.jsonl')
      const file = await (await this.#call('files', { method: 'POST', body: form })).json() as { id: string }
      batch = { ...batch, input: file.id, state: 'uploaded' }
      save(batch)
    }
    const made = await (await this.#call('batches', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input_file_id: batch.input, endpoint: '/v1/responses', completion_window: '24h' }),
    })).json() as { id: string; status: string }
    batch = { ...batch, batch: made.id, state: made.status }
    save(batch)
    return batch
  }

  async poll(batch: RemoteBatch) {
    const now = await (await this.#call('batches/' + batch.batch)).json() as
      { status: string; output_file_id?: string | null; error_file_id?: string | null }
    return { ...batch, state: now.status, output: now.output_file_id ?? null, errors: now.error_file_id ?? null }
  }

  async retrieve(batch: RemoteBatch) {
    const results: CurationResult[] = []
    for (const file of [batch.output, batch.errors]) {
      if (!file) continue
      const text = await (await this.#call('files/' + file + '/content')).text()
      results.push(...text.split('\n').filter(x => x.trim()).map(parseLine))
    }
    return results
  }

  async remove(batch: RemoteBatch) {
    const deleted = new Set(batch.deleted)
    for (const file of [batch.input, batch.output, batch.errors]) {
      if (!file || deleted.has(file)) continue
      await this.#call('files/' + file, { method: 'DELETE' })
      deleted.add(file)
    }
    return { ...batch, deleted: [...deleted] }
  }
}
