import type { Report, CoverageStatus, ListeningProfile } from '../domain/report.ts'
import type { ListenerStats, Query } from '../domain/model.ts'
import { amount, count, sources, unit } from '../app/format.ts'

export function Quality({
  report,
  stats,
  query,
  privateData,
  coverage,
  profile,
}: {
  report: Report
  stats?: ListenerStats
  query: Query
  privateData: boolean
  coverage?: CoverageStatus
  profile?: ListeningProfile | null
}) {
  const gaps = report.months.filter((m) => m.coverage === 'unknown').length
  const partial = report.months.filter((m) => m.coverage === 'partial').length
  const estimated = report.estimatedCount
  const shown = profile ?? report
  const periods = report.aggregation === 'week' ? 'weeks' : report.aggregation === 'year' ? 'years' : 'months'
  return (
    <>
      <details className="quality">
        <summary><span>Data details</span></summary>
        <div>
          <section>
            <h4>{privateData ? 'Local history' : 'Synthetic data'}</h4>
            {coverage && <p>{coverage === 'unknown' ? 'Missing' : coverage === 'partial' ? 'Partial' : 'Observed'} coverage</p>}
            {profile && <p>This profile · {amount(profile.observedMs, 'duration')} h measured · {amount(profile.estimatedMs, 'duration')} h estimated · {count(profile.unknownDurationCount)} plays without duration</p>}
            <p>{query.view === 'personal' ? 'Filtered out' : 'Included'} · {count(report.byCategory.child)} bedtime · {count(report.byCategory.shared)} shared · {count(report.byCategory.excluded)} excluded by rule</p>
            <p>{amount(report.unknownTrackValue, query.metric)} {unit(query.metric)} with unknown tracks</p>
          </section>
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
              {query.timeZone}{!coverage && ' · ' + gaps + ' missing ' + periods + ' · ' + partial + ' partial ' + periods}. Gaps can indicate missing
              coverage or unavailable durations. A zero in the daily calendar requires confirmed coverage.
            </p>
            {report.days.length > 1 && <p>{report.days.filter(d => d.coverage === 'unknown').length} missing days · {report.days.filter(d => d.coverage === 'partial').length} partial days</p>}
            {(partial > 0 || gaps > 0) && report.months.length > 1 && <details>
              <summary>Coverage by period</summary>
              <ul className="coverage-list">
                {report.months.map(bin => <li key={bin.key}>{bin.key} · {bin.coverage}</li>)}
              </ul>
            </details>}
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
      {(query.metric === 'duration' || coverage || profile) && shown.unknownDurationCount > 0 &&
        shown.unknownDurationCount < shown.count &&
        <p className="duration-limit">Hours exclude plays without a duration.</p>}
    </>
  )
}
