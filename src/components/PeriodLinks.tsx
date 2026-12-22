import type { ReactNode } from 'react'
import type { CalendarPeriod } from '../analytics/calendar.ts'
import type { Area, EntityRoute, ExplorerNavigation } from '../app/explorer.ts'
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
