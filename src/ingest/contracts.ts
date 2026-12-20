import type { Account, Catalog, ImportBatch, Observation } from '../domain/model.ts'

export type InputDocument = { location: string; account: Account; bytes: Uint8Array }
export type ImportResult = {
  imports: ImportBatch[]
  observations: Observation[]
  rejected: Record<string, number>
  ignoredFiles: number
  duplicateFiles: number
  duplicateRows: number
}
export type Resolution = Catalog & {
  observations: Observation[]
  counts: Record<string, number>
}
