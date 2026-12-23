import type { Query } from './model.ts'

export type InsightType = 'artist' | 'first' | 'return' | 'album' | 'repeat' | 'rotation'
  | 'phase' | 'rise' | 'anniversary' | 'seasonal'

export interface EvidenceWindow {
  listenerId: string
  startDate: string
  endDate: string // exclusive
  exampleDate?: string
  plays: number
  total: number
  activeDays: number
  listeningDays: number
  observedDays: number
  partialDays: number
  days: number
}

export interface Insight {
  type: InsightType
  anchor: string
  listenerIds: string[]
  view: Query['view']
  timeZone: string
  subject: { kind: 'artist' | 'album' | 'track'; id: string; name: string }
  artist: { id: string; name: string }
  windows: EvidenceWindow[]
  baseline?: EvidenceWindow
  followUp?: EvidenceWindow
  distinctTracks?: number
  elapsedDays?: number
  score: number
  // Open a profile on a day with evidence, even for a silent anchor.
  targetDate: string
}
