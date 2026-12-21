import { CircleHelp } from 'lucide-react'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import type { Query } from '../domain/model.ts'

export function ChartHelp({ title, metric, children }: { title: string; metric: Query['metric']; children: ReactNode }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div className="chart-help" data-open={open || undefined}>
      <button type="button" aria-label={'Chart help for ' + title} aria-controls={id} aria-expanded={open}
        onClick={() => setOpen(!open)}><CircleHelp aria-hidden="true" /> Chart help</button>
      <div id={id} className="chart-help-copy" hidden={!open}>
        {children}
        <p>{metric === 'count'
          ? 'Each qualifying listening event counts as one play under the current attribution filter.'
          : 'Hours include measured and estimated time. Plays without duration contribute no time.'}</p>
      </div>
    </div>
  )
}
