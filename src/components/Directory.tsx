import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import { count } from '../app/format.ts'

const fold = (s: string) => s.normalize('NFC').toLowerCase().trim()
export function useDirectory<T extends { name: string }>(entries: readonly T[], noun = 'artist', pageSize = 20) {
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const term = fold(search)
  const matches = useMemo(
    () => (term ? entries.filter((a) => fold(a.name).includes(term)) : entries),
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
            setSearch(e.target.value)
            setOffset(0)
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
            onClick={() => setOffset(pageOffset - pageSize)}
          >
            <ArrowLeft />
          </button>
          <button
            aria-label={'Next ' + noun + 's'}
            disabled={pageOffset + pageSize >= matches.length}
            onClick={() => setOffset(pageOffset + pageSize)}
          >
            <ArrowRight />
          </button>
        </>
      )}
    </div>
  )
  return { page, tools, search }
}
