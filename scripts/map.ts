import { prepare, mappingPath, raw, validateMapping } from './files.ts'
import { readFileSync } from 'node:fs'
try {
  prepare()
  const mapping = JSON.parse(readFileSync(mappingPath, 'utf8'))
  const unmapped = validateMapping(raw, mapping)
  console.log('Review ../listenome-private/accounts.json before import.', {
    accounts: mapping.accounts.length,
    listeners: mapping.listeners.length,
    unmapped,
  })
} catch {
  console.error(
    'Check sibling folders, listener IDs, timezones and account mapping. No changes to existing mappings.',
  )
  process.exitCode = 1
}
