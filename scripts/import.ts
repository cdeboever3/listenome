import { existsSync } from 'node:fs'
import { mappingPath, prepare } from './files.ts'
import { processData } from './process.ts'

if (!existsSync(mappingPath)) {
  console.error('Run npm run map and review ../listenome-private/accounts.json first.')
  process.exitCode = 1
} else {
  try {
    prepare()
    await processData()
  } catch (error) {
    // Do not echo JSON excerpts, private paths or row contents on parser or I/O failures.
    const message = error instanceof Error ? error.message : ''
    const known = [
      'Invalid listener',
      'Invalid account',
      'Missing account',
      'No listening rows for a mapped listener',
      'Oversize file',
      'Unsafe or duplicate ZIP entry',
      'Support conservation failed',
      'Analytical totals do not reconcile',
    ]
    console.error(
      known.includes(message)
        ? message
        : 'Import failed. Check the mapping, timezone, input files and free space.',
    )
    process.exitCode = 1
  }
}
