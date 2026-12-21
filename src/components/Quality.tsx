import type { Report } from '../domain/report.ts'
import type { ListenerStats, Query } from '../domain/model.ts'
import { amount, count, sources } from '../app/format.ts'

export function Quality({
  report,
  stats,
  query,
  privateData,
}: {
  report: Report
  stats?: ListenerStats
  query: Query
  privateData: boolean
}) {
  const gaps = report.months.filter((m) => m.coverage === 'unknown').length
  const partial = report.months.filter((m) => m.coverage === 'partial').length
  const estimated = report.estimatedCount
  const periods = report.aggregation === 'week' ? 'weeks' : report.aggregation === 'year' ? 'years' : 'months'
  return (
    <details className="quality">
      <summary>
        {privateData ? 'Local history' : 'Synthetic data'}
        {gaps + partial > 0 && ' · Incomplete coverage'}
        {query.metric === 'duration' &&
          estimated > 0 &&
          ' · Includes ' + amount(report.estimatedMs, 'duration') + ' estimated hours'}
        {query.metric === 'duration' &&
          report.unknownDurationCount > 0 &&
          ' · ' + count(report.unknownDurationCount) + ' plays without time'}
        {' · '}
        <span>Data details</span>
      </summary>
      <div>
        <section>
          <h4>Current range</h4>
          <p>
            {count(report.rawCount)} observations before filters. {count(report.nonQualifyingCount)} events
            excluded from plays, including zero-duration playbacks and identified episodes.
          </p>
          <p>
            {count(report.observedCount)} measured plays ({amount(report.observedMs, 'duration')} h),{' '}
            {count(estimated)} estimated ({amount(report.estimatedMs, 'duration')} h),{' '}
            {count(report.unknownDurationCount)} without duration.
          </p>
          <p>
            Each scrobble counts as a full play. Time uses measured playback first, then a known length or a
            repeated duration. Missing time stays out of hours.
          </p>
        </section>
        <section>
          <h4>History &amp; coverage</h4>
          <p>
            {query.timeZone} · {gaps} missing {periods} · {partial} partial {periods}. Gaps can indicate missing
            coverage or unavailable durations. Underlines mark partial periods. A zero in the daily calendar requires confirmed coverage.
          </p>
          {stats?.sources.map((s, i) => (
            <p key={i}>
              {sources[s.provider]} · {count(s.rows)} observations ·{' '}
              {new Date(s.startMs).toISOString().slice(0, 10)} –{' '}
              {new Date(s.endMs).toISOString().slice(0, 10)} UTC
            </p>
          ))}
          {stats && (
            <p>
              All years · {count(stats.repeats)} repeats, {count(stats.spotifyOverlap)} overlapping plays and{' '}
              {count(stats.cross)} cross-service matches reconciled. {count(stats.ambiguous)} candidate pairs
              remain separate and may inflate totals.
            </p>
          )}
        </section>
      </div>
    </details>
  )
}
