import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { civilDays, periodRange } from '../analytics/calendar.ts'
import type { CalendarPeriod, ChartPeriod } from '../analytics/calendar.ts'
import type { Area, EntityRoute, ExplorerNavigation } from '../app/explorer.ts'
import { day, periodName } from '../app/format.ts'

export function ArchiveLink({
  nav, area, period = null, entity = null, children, className, label, focusKey, tabIndex,
}: {
  nav: ExplorerNavigation
  area: Area
  period?: CalendarPeriod | null
  entity?: EntityRoute | null
  children: ReactNode
  className?: string
  label?: string
  focusKey: string
  tabIndex?: number
}) {
  return (
    <a
      className={className}
      aria-label={label}
      tabIndex={tabIndex}
      data-nav-focus={focusKey}
      href={nav.href(area, entity, period)}
      onClick={(event) => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        nav.navigate(area, entity, period, event.currentTarget)
      }}
    >{children}</a>
  )
}

export type PeriodActions = {
  nav: ExplorerNavigation
  startDate: string
  endDate: string
}

export function OpenPeriod({ actions, period, context }: {
  actions: PeriodActions
  period: ChartPeriod | null
  context: string
}) {
  if (!period) return <p className="period-hint">Pin a period to open its summary.</p>
  const full = periodRange(period)
  const start = full.startDate < actions.startDate ? actions.startDate : full.startDate
  const end = full.endDate > actions.endDate ? actions.endDate : full.endDate
  const clipped = start !== full.startDate || end !== full.endDate
  return (
    <div className="period-action">
      {period.scale === 'week' ? (
        <details>
          <summary>Open period · Week of {day(full.startDate)}</summary>
          <ul>
            {civilDays(start, end).map((key) => (
              <li key={key}>
                <ArchiveLink nav={actions.nav} area="history" period={{ scale: 'day', key }} focusKey={context + ':' + key}>
                  {day(key)}
                </ArchiveLink>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <ArchiveLink nav={actions.nav} area="history" period={{ scale: period.scale, key: period.key }} focusKey={context} className="period-link">
          Open period · {periodName(period.key)} <ArrowUpRight aria-hidden="true" />
        </ArchiveLink>
      )}
      {clipped && period.scale !== 'week' && <span className="caption">Summary includes the full {period.scale}.</span>}
    </div>
  )
}
