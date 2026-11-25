/** Resident activity summaries backed by the authorized Host projection. */
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import { EmptyState } from '@moonweaveai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { formatTime, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/**
 * Show reported task activity and cost history using Host calendar buckets.
 * @param props - exact resident activity projection and localized labels.
 * @returns available charts and the recent execution tracker.
 */
export function Activity({ profile, t, id }: {
  readonly profile: ResidentProfileView
  readonly t: ProfileTranslate
  readonly id: string
}): ReactNode {
  const { activity, spend } = profile
  const history = spend?.dailyHistory
  if (activity === undefined && history === undefined) return null
  const timeZone = spend?.historyTimeZone
  const dayFormat = new Intl.DateTimeFormat('sv-SE', timeZone === undefined ? undefined : { timeZone })
  const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
  const recent = activity?.recentRuns ?? []
  const days = history?.map(point => point.day) ?? [...new Set(recent.map(run => dayFormat.format(run.startedAt)))].sort()
  const counts = new Map<string, number>()
  for (const run of recent) {
    const day = dayFormat.format(run.startedAt)
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  const max = history === undefined ? 0 : Math.max(...history.map(point => point.costUsd), 0)
  const points = history?.map(({ costUsd }, index) => {
    const x = 100 * index / Math.max(history.length - 1, 1)
    const y = max === 0 ? 42 : 42 - costUsd / max * 40
    return `${x},${y}`
  }).join(' ')

  return <>
    <div className={css.activityGrid}>
      {activity !== undefined && <section aria-labelledby={`${id}-activity`}>
        <h3 id={`${id}-activity`} className={css.heading}>{t('runs.activity')}</h3>
        <p className={css.secondary}>{t(activity.truncated === true ? 'runs.truncated' : 'runs.window')}</p>
        {days.length === 0 ? <EmptyState compact title={t('runs.empty')} />
          : <ol className={css.heatmap}>
            {days.map((day) => {
              const count = counts.get(day) ?? 0
              const level = Math.min(4, count)
              const label = t('runs.dayCount', { day, count })
              return <li key={day} data-level={level} title={label}><span className={css.srOnly}>{label}</span></li>
            })}
          </ol>}
      </section>}
      {history !== undefined && points !== undefined && <section aria-labelledby={`${id}-spend-history`}>
        <h3 id={`${id}-spend-history`} className={css.heading}>{t('summary.costDaily')}</h3>
        <p className={css.secondary}>{t('summary.costHistory', { total: currency.format(spend?.last30DaysUsd ?? 0) })}</p>
        <svg viewBox="0 0 100 44" preserveAspectRatio="none" className={css.costChart} role="img" aria-label={t('summary.costDaily')}>
          <polygon points={`0,44 ${points} 100,44`} className={css.costArea} />
          <polyline points={points} className={css.costLine} vectorEffect="non-scaling-stroke" />
        </svg>
        <details className={css.chartReadings}>
          <summary>{t('summary.dailyReadings')}</summary>
          <dl>{history.map(point => <div key={point.day}><dt>{point.day}</dt><dd>{currency.format(point.costUsd)}</dd></div>)}</dl>
        </details>
      </section>}
    </div>
    {recent.length > 0 && <section className={css.runSection} aria-labelledby={`${id}-runs`}>
      <h3 id={`${id}-runs`} className={css.heading}>{t('runs.title')}</h3>
      <p className={css.secondary}>{t('runs.window')}</p>
      <ul className={css.runTracker}>{recent.map((run) => {
        const label = `${run.title} · ${t(`runs.phase.${run.phase}`)} · ${formatTime(run.startedAt)}`
        return <li key={run.id} data-phase={run.phase} title={label}><span className={css.srOnly}>{label}</span></li>
      })}</ul>
    </section>}
  </>
}
