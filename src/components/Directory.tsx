import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, Search } from 'lucide-react'
import type { RankedArtist } from '../domain/report.ts'
import { count } from '../app/format.ts'

const pageSize = 20
const fold = (s: string) => s.normalize('NFC').toLowerCase().trim()
export function useDirectory(artists: RankedArtist[]) {
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const term = fold(search)
  const matches = useMemo(
    () => (term ? artists.filter((a) => fold(a.name).includes(term)) : artists),
    [term, artists],
  )
  const page = useMemo(() => matches.slice(offset, offset + pageSize), [matches, offset])
  const tools = (
    <div className="directory">
      <label>
        <Search />
        <input
          aria-label="Find artist"
          type="search"
          placeholder="Find artist"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setOffset(0)
          }}
        />
      </label>
      <span role="status">
        {page.length
          ? offset + 1 + '–' + (offset + page.length) + ' of ' + count(matches.length)
          : 'No matches'}
      </span>
      {matches.length > pageSize && (
        <>
          <button
            aria-label="Previous artists"
            disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            <ArrowLeft />
          </button>
          <button
            aria-label="Next artists"
            disabled={offset + pageSize >= matches.length}
            onClick={() => setOffset(offset + pageSize)}
          >
            <ArrowRight />
          </button>
        </>
      )}
    </div>
  )
  return { page, tools, search }
}
