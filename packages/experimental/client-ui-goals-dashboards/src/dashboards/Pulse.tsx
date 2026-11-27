/** Space pulse cards and their authorized source records. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { DashboardKey } from './locales.ts'
import { failureKey, taskStatusLabel, type DashboardTranslate } from './model.ts'
import type { DashboardsPort } from './port.ts'
import type { DashboardPulse } from './types.ts'
import css from './Dashboards.module.css'

const METRICS = ['tasks', 'goals', 'automations', 'load'] as const

/** One pulse metric; its records open in the shell side peek. */
export type PulseMetric = typeof METRICS[number]

/**
 * Narrow a side-peek id to a metric.
 * @param value - candidate id.
 * @returns true when the value names a metric.
 */
export function isPulseMetric(value: string): value is PulseMetric {
  return METRICS.some(metric => metric === value)
}

function metricText(pulse: DashboardPulse, metric: PulseMetric, t: DashboardTranslate): readonly [string, string | null] {
  const unavailable = [t('pulse.unavailable'), null] as const
  switch (metric) {
    case 'tasks': return [`${pulse.tasks.completed} / ${pulse.tasks.total}`, t('pulse.open', { count: pulse.tasks.open })]
    case 'goals': return pulse.goals === null || pulse.goals.progress === null ? unavailable : [
      t('pulse.percent', { percent: Math.round(pulse.goals.progress * 100) }),
      t(pulse.goals.total === 1 ? 'pulse.goalDetail.one' : 'pulse.goalDetail',
        { count: pulse.goals.total, missing: pulse.goals.missingMeasurements }),
    ]
    case 'automations': {
      const health = pulse.automations
      if (health === null) return unavailable
      return [`${health.active} / ${health.total}`, health.finishedRuns === 0 ? t('pulse.noRuns')
        : t(health.finishedRuns === 1 ? 'pulse.success.one' : 'pulse.success',
          { percent: Math.round(health.succeededRuns / health.finishedRuns * 100), count: health.finishedRuns })]
    }
    case 'load': return pulse.load === null ? unavailable
      : [String(pulse.load.openTasks), t(pulse.load.agents === 1 ? 'pulse.agents.one' : 'pulse.agents', { count: pulse.load.agents })]
  }
}

function drillDetail(pulse: DashboardPulse, metric: PulseMetric, t: DashboardTranslate) {
  switch (metric) {
    case 'tasks': return pulse.tasks.rows.map(row => ({ ...row, value: taskStatusLabel(row.status, t) }))
    case 'goals': return pulse.goals?.rows.map(row => ({ ...row, value: t('pulse.percent', { percent: Math.round(row.progress * 100) }) })) ?? []
    case 'automations': return pulse.automations?.rows.map(row => ({
      ...row, value: t(row.enabled ? 'pulse.ruleOn' : 'pulse.ruleOff'),
    })) ?? []
    case 'load': return pulse.load?.rows.map(row => ({ ...row, value: t('pulse.assigned', { open: row.open, total: row.total }) })) ?? []
  }
}

/** Reading state of the pulse; a failed read withdraws earlier values. */
function usePulse(port: DashboardsPort, accessSignal: AbortSignal | undefined, refresh: number,
  subscribe: ((refresh: () => void) => () => void) | undefined) {
  const [pulse, setPulse] = useState<DashboardPulse>()
  const [failure, setFailure] = useState<DashboardKey>()
  const [attempt, setAttempt] = useState(0)
  const retry = (): void => { setAttempt(value => value + 1) }
  useEffect(() => {
    const refreshNow = (): void => { setAttempt(value => value + 1) }
    const stop = subscribe?.(refreshNow)
    window.addEventListener('focus', refreshNow)
    return () => { window.removeEventListener('focus', refreshNow); stop?.() }
  }, [subscribe])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    // Values read under another identity or authority are withdrawn at once.
    const withdraw = (): void => { setPulse(undefined); setFailure('error.unauthenticated') }
    accessSignal?.addEventListener('abort', withdraw, { once: true })
    void port.pulse?.(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        setPulse(result.value)
        setFailure(undefined)
      } else {
        setPulse(undefined)
        setFailure(failureKey(result.error))
      }
    }, () => {
      if (signal.aborted) return
      setPulse(undefined)
      setFailure('error.transport')
    })
    return () => { accessSignal?.removeEventListener('abort', withdraw); controller.abort() }
  }, [port, accessSignal, attempt, refresh])
  return { pulse, failure, retry }
}

function PulseFailure({ failure, retry, t }: {
  readonly failure: DashboardKey | undefined
  readonly retry: () => void
  readonly t: DashboardTranslate
}): ReactNode {
  return failure === undefined ? <p role="status">{t('loading')}</p> : <div role="alert">
    <p>{t(failure)}</p><Button size="sm" variant="outline" onClick={retry}>{t('retry')}</Button>
  </div>
}

/**
 * Display metrics from the Host and open their source records in the side peek.
 * @param props - pulse loader, translator, current access signal, and the peek command.
 * @returns pulse cards.
 */
export function Pulse({ port, t, accessSignal, refresh, openPeek, subscribe }: {
  readonly port: DashboardsPort
  readonly t: DashboardTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly refresh: number
  readonly subscribe: ((refresh: () => void) => () => void) | undefined
  readonly openPeek: ((metric: PulseMetric) => boolean) | undefined
}): ReactNode {
  const { pulse, failure, retry } = usePulse(port, accessSignal, refresh, subscribe)
  return <section className={css.pulse} aria-label={t('pulse.title')}>
    <div className={css.pulseHead}><h2>{t('pulse.title')}</h2><span>{t('pulse.hint')}</span></div>
    {pulse === undefined ? <PulseFailure failure={failure} retry={retry} t={t} /> : <div className={css.pulseGrid}>
      {METRICS.map((metric) => {
        const [value, comparison] = metricText(pulse, metric, t)
        return <button type="button" key={metric} className={css.pulseCard} disabled={openPeek === undefined}
          onClick={() => { openPeek?.(metric) }}>
          <span>{t(`pulse.${metric}`)}</span><strong>{value}</strong>
          {comparison === null ? null : <span>{comparison}</span>}
        </button>
      })}
    </div>}
  </section>
}

/**
 * The records behind one metric, as a side-peek body. It reads its own copy and withdraws it when access changes.
 * @param props - metric, pulse loader, translator, current access signal, and Space change subscription.
 * @returns the metric value and its source records.
 */
export function PulseRecords({ metric, port, t, accessSignal, subscribe }: {
  readonly metric: PulseMetric
  readonly port: DashboardsPort
  readonly t: DashboardTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly subscribe: ((refresh: () => void) => () => void) | undefined
}): ReactNode {
  const { pulse, failure, retry } = usePulse(port, accessSignal, 0, subscribe)
  if (pulse === undefined) return <PulseFailure failure={failure} retry={retry} t={t} />
  const rows = drillDetail(pulse, metric, t)
  return rows.length === 0 ? <p>{t('pulse.noRecords')}</p> : <ul className={css.pulseRows}>
    {rows.map(row => <li key={row.id}><span>{row.title}</span><strong>{row.value}</strong></li>)}
  </ul>
}
