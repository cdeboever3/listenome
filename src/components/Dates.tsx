import { useState } from 'react'
import type { RefObject } from 'react'
import { DAY_MS, parseCivilDate } from '../analytics/calendar.ts'

interface Props {
  dialog: RefObject<HTMLDialogElement | null>
  min: string
  max: string
  from: string
  until: string
  apply: (startDate: string, endDate: string) => void
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function Dates({ dialog, min, max, from, until, apply }: Props) {
  const through = iso(parseCivilDate(until) - DAY_MS)
  const fullMonths = from.endsWith('-01') && until.endsWith('-01')
  const [precision, setPrecision] = useState(fullMonths ? 'month' : 'day')
  const [start, setStart] = useState(from)
  const [end, setEnd] = useState(through)
  const startValue = precision === 'month' ? start.slice(0, 7) : start
  const endValue = precision === 'month' ? end.slice(0, 7) : end
  const first = precision === 'month' ? startValue + '-01' : startValue
  const last = precision === 'month' ? endValue + '-01' : endValue
  const valid = parseCivilDate(first) <= parseCivilDate(last) && first >= min && last < max

  return (
    <dialog
      ref={dialog}
      aria-label="Choose dates"
      onClose={() => {
        setStart(from)
        setEnd(through)
        setPrecision(fullMonths ? 'month' : 'day')
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          const exclusive = new Date(parseCivilDate(last))
          if (precision === 'month') exclusive.setUTCMonth(exclusive.getUTCMonth() + 1)
          else exclusive.setUTCDate(exclusive.getUTCDate() + 1)
          dialog.current?.close()
          apply(first, iso(exclusive.getTime()))
        }}
      >
        <h2>Choose dates</h2>
        <label>
          Date precision
          <select
            value={precision}
            onChange={(event) => setPrecision(event.target.value)}
          >
            <option value="month">Months</option>
            <option value="day">Days</option>
          </select>
        </label>
        <label>
          From
          <input
            type={precision === 'month' ? 'month' : 'date'}
            value={startValue}
            min={precision === 'month' ? min.slice(0, 7) : min}
            required
            onChange={(event) => setStart(precision === 'month' ? event.target.value + '-01' : event.target.value)}
          />
        </label>
        <label>
          Through
          <input
            type={precision === 'month' ? 'month' : 'date'}
            value={endValue}
            min={startValue}
            max={precision === 'month' ? throughLimit(max).slice(0, 7) : throughLimit(max)}
            required
            onChange={(event) => {
              const value = event.target.value
              if (precision === 'day' || !value) setEnd(value)
              else {
                const monthEnd = new Date(parseCivilDate(value + '-01'))
                monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0)
                setEnd(iso(monthEnd.getTime()))
              }
            }}
          />
        </label>
        {!valid && <p role="alert">Choose an ordered range within the listener’s history.</p>}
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
const throughLimit = (exclusive: string) => iso(parseCivilDate(exclusive) - DAY_MS)
