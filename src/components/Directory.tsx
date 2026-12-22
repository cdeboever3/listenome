import { useMemo } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { count } from '../app/format.ts'

const fold = (s: string) => s.normalize('NFC').toLowerCase().trim()
export type DirectoryState = { search: string; offset: number; change: (search: string, offset: number) => void }
export function useDirectory<T extends { name: string }>(entries: readonly T[], noun: string, pageSize: number, directory: DirectoryState) {
  const { search, offset, change } = directory
  const term = fold(search)
  const matches = useMemo(
    () => (term ? entries.filter((a) => fold(a.name).includes(term) ||
      ('artistName' in a && typeof a.artistName === 'string' && fold(a.artistName).includes(term))) : entries),
    [term, entries],
  )
  const pageOffset = Math.min(offset, Math.max(0, Math.floor((matches.length - 1) / pageSize) * pageSize))
  const page = useMemo(() => matches.slice(pageOffset, pageOffset + pageSize), [matches, pageOffset, pageSize])
  const tools = (
    <div className="directory">
      <label>
        <Search />
        <input
          aria-label={'Find ' + noun}
          type="search"
          placeholder={'Find ' + noun}
          value={search}
          onChange={(e) => {
            change(e.target.value, 0)
          }}
        />
      </label>
      <span role="status">
        {page.length
          ? pageOffset + 1 + '–' + (pageOffset + page.length) + ' of ' + count(matches.length)
          : 'No matches'}
      </span>
      {matches.length > pageSize && (
        <>
          <button
            aria-label={'Previous ' + noun + 's'}
            disabled={!pageOffset}
            onClick={() => change(search, pageOffset - pageSize)}
          >
            <ArrowLeft />
          </button>
          <button
            aria-label={'Next ' + noun + 's'}
            disabled={pageOffset + pageSize >= matches.length}
            onClick={() => change(search, pageOffset + pageSize)}
          >
            <ArrowRight />
          </button>
        </>
      )}
    </div>
  )
  return { page, tools, search }
}
