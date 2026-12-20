export type Provider = 'spotify' | 'lastfm'
export type Listener = Readonly<{ id: string; name: string; timeZone: string }>
export type Account = Readonly<{ id: string; listenerId: string; provider: Provider }>
export type ImportBatch = Readonly<{
  id: string
  accountId: string
  format: 'spotify-extended' | 'spotify-standard' | 'lastfm-pages'
  version: string
  synthetic: boolean
  fingerprint?: string
  locations?: readonly string[]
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
export type Artist = Entity & Readonly<{ ownerId?: string }>
export type Album = Entity & Readonly<{ artistId: string }>
export type Recording = Entity & Readonly<{ artistId: string; durationMs?: number }>
export type Track = Entity & Readonly<{ albumId: string; recordingId: string; artistId: string }>
export type Duration =
  | { readonly kind: 'observed'; readonly ms: number }
  | { readonly kind: 'estimated'; readonly ms: number; readonly method: string }
  | { readonly kind: 'unknown' }
export type Observation = Readonly<{
  id: string
  importId: string
  original?: Original
  locator?: string
  identity?: 'identifier' | 'text' | 'ambiguous' | 'unmatched'
  accountId: string
  atMs: number
  precision: 'second' | 'minute'
  trackId: string | null
  duration: Duration
  context?: Readonly<{
    platform?: string
    reportedDateText?: string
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
  timeZone: string
  startDate: string
  endDate: string
  metric: 'count' | 'duration'
  view: 'personal' | 'complete'
  artistId: string | null
}

export type Original = Readonly<{
  timestamp: string
  artist?: string
  album?: string
  title?: string
  spotifyUri?: string
  episodeShow?: string
  artistMbid?: string
  albumMbid?: string
  recordingMbid?: string
  media?: 'episode' | 'music' | 'unknown'
}>
export type CanonicalEvent = Readonly<{
  id: string
  listenerId: string
  accountIds: readonly string[]
  observationIds: readonly string[]
  alternateTrackIds?: readonly string[]
  confidence?: 'high' | 'single'
  atMs: number
  trackId: string | null
  duration: Duration
  qualifies: boolean
  completion: 'assumed' | 'likely' | 'partial' | 'unknown'
  evidence: readonly ('repeat' | 'spotify-overlap' | 'cross-start' | 'cross-release')[]
}>
export type Catalog = Pick<Library, 'artists' | 'albums' | 'recordings' | 'tracks'>
export type History = Omit<Library, 'observations'> & {
  readonly events: readonly CanonicalEvent[]
  readonly diagnostics?: Readonly<Record<string, ListenerStats>>
}
export type ListenerStats = {
  raw: number
  repeats: number
  spotifyOverlap: number
  cross: number
  ambiguous: number
  canonical: number
  sources: { provider: Provider; rows: number; startMs: number; endMs: number }[]
}
