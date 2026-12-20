export type Provider = 'spotify' | 'lastfm'
export type Listener = Readonly<{ id: string; name: string; timeZone: string }>
export type Account = Readonly<{ id: string; listenerId: string; provider: Provider }>
export type ImportBatch = Readonly<{
  id: string
  accountId: string
  format: 'spotify-extended' | 'spotify-standard' | 'lastfm-pages'
  version: string
  synthetic: boolean
}>
export type Coverage = Readonly<{
  accountId: string
  startMs: number
  endMs: number
  status: 'observed' | 'uncertain'
}>
type Entity = Readonly<{
  id: string
  name: string
  identifiers?: Readonly<Partial<Record<Provider | 'musicbrainz', string>>>
}>
export type Artist = Entity
export type Album = Entity & Readonly<{ artistId: string }>
export type Recording = Entity & Readonly<{ artistId: string }>
export type Track = Entity & Readonly<{ albumId: string; recordingId: string; artistId: string }>
export type Duration =
  | { readonly kind: 'observed'; readonly ms: number }
  | { readonly kind: 'estimated'; readonly ms: number; readonly method: string }
  | { readonly kind: 'unknown' }
export type Observation = Readonly<{
  id: string
  importId: string
  accountId: string
  atMs: number
  precision: 'second' | 'minute'
  trackId: string | null
  duration: Duration
  context?: Readonly<{
    platform?: string
    shuffle?: boolean
    skipped?: boolean
    startReason?: string
    endReason?: string
  }>
}> &
  (
    | { readonly kind: 'playback'; readonly timestamp: 'end' }
    | { readonly kind: 'scrobble'; readonly timestamp: 'reported' }
  )
export type Category = 'personal' | 'shared' | 'child' | 'excluded'
export type Rule = Readonly<{
  id: string
  priority: number
  listenerId: string
  accountId?: string
  artistId?: string
  albumId?: string
  trackId?: string
  startDate?: string
  endDate?: string
  weekdays?: readonly number[]
  minutes?: readonly [number, number]
  category: Category
}>
export interface Library {
  readonly listeners: readonly Listener[]
  readonly accounts: readonly Account[]
  readonly imports: readonly ImportBatch[]
  readonly coverage: readonly Coverage[]
  readonly artists: readonly Artist[]
  readonly albums: readonly Album[]
  readonly recordings: readonly Recording[]
  readonly tracks: readonly Track[]
  readonly observations: readonly Observation[]
  readonly rules: readonly Rule[]
}
export interface Query {
  listenerId: string
  accountId: string
  timeZone: string
  startDate: string
  endDate: string
  metric: 'count' | 'duration'
  view: 'personal' | 'complete'
  artistId: string | null
}
