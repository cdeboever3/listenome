import { useState } from 'react'
import type { RefObject } from 'react'

interface Props {
  dialog: RefObject<HTMLDialogElement | null>
  from: string
  through: string
  apply: (startDate: string, endDate: string) => void
}

const validMonth = (month: string) => /^20(1[5-9]|2[0-5])-(0[1-9]|1[0-2])$/.test(month)

export function Dates({ dialog, from, through, apply }: Props) {
  const [start, setStart] = useState(from)
  const [end, setEnd] = useState(through)
  const valid = validMonth(start) && validMonth(end) && start <= end
  return (
    <dialog
      ref={dialog}
      aria-label="Choose dates"
      onClose={() => {
        setStart(from)
        setEnd(through)
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          const exclusive = new Date(end + '-01T00:00:00Z')
          exclusive.setUTCMonth(exclusive.getUTCMonth() + 1)
          dialog.current?.close()
          apply(start + '-01', exclusive.toISOString().slice(0, 10))
        }}
      >
        <h2>Choose dates</h2>
        <label>
          From
          <input
            type="month"
            value={start}
            min="2015-01"
            max="2025-12"
            required
            placeholder="YYYY-MM"
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label>
          Through
          <input
            type="month"
            value={end}
            min={start}
            max="2025-12"
            required
            placeholder="YYYY-MM"
            onChange={(event) => setEnd(event.target.value)}
          />
        </label>
        {!valid && <p role="alert">Choose months in order between January 2015 and December 2025.</p>}
        <div>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button type="submit" disabled={!valid}>
            Apply range
          </button>
        </div>
      </form>
    </dialog>
  )
}
