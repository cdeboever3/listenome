import type { Library, Query } from '../domain/model.ts'

export const periods = [
  ['2015-01-01', 'All years'],
  ['2021-01-01', 'Last 5 years'],
  ['2023-01-01', 'Last 3 years'],
  ['2025-01-01', '2025'],
] as const
export function initialQuery(data: Library): Query {
  const listener = data.listeners[0]
  return {
    listenerId: listener.id,
    accountId: data.accounts.find((a) => a.listenerId === listener.id)!.id,
    timeZone: listener.timeZone,
    startDate: periods[0][0],
    endDate: '2026-01-01',
    metric: 'count',
    view: 'personal',
    artistId: null,
  }
}

export function updateQuery(data: Library, query: Query, changes: Partial<Query>): Query {
  const next = { ...query, ...changes }
  const listener = data.listeners.find((person) => person.id === next.listenerId)!
  const accounts = data.accounts.filter((a) => a.listenerId === listener.id)
  const account = accounts.find((a) => a.id === next.accountId) ?? accounts[0]
  if (account.id !== query.accountId) {
    next.accountId = account.id
    next.timeZone = listener.timeZone
    next.artistId = null
    if (account.provider === 'lastfm') next.metric = 'count'
  }
  return next
}
