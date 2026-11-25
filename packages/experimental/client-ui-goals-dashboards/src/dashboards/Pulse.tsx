/** Space pulse cards and their authorized source records. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { DashboardKey } from './locales.ts'
import { failureKey, taskStatusLabel, type DashboardTranslate } from './model.ts'
import type { DashboardsPort } from './port.ts'
import type { DashboardPulse } from './types.ts'
import css from './Dashboards.module.css'

const METRICS = ['tasks', 'spend', 'goals', 'signals'] as const

/** An owning product panel selected from a pulse metric. */
export type PulseMetric = typeof METRICS[number]

const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })

function metricText(pulse: DashboardPulse, metric: PulseMetric, t: DashboardTranslate): readonly [string, string | null] {
  switch (metric) {
    case 'tasks': return [`${pulse.tasks.completed} / ${pulse.tasks.total}`, t('pulse.open', { count: pulse.tasks.open })]
    case 'spend': return pulse.spend === null ? [t('pulse.unavailable'), null] : [
      usd.format(pulse.spend.spentUsd), t('pulse.budget', { budget: usd.format(pulse.spend.budgetUsd), count: pulse.spend.count }),
    ]
    case 'goals': return pulse.goals === null || pulse.goals.progress === null ? [t('pulse.unavailable'), null] : [
      t('pulse.percent', { percent: Math.round(pulse.goals.progress * 100) }),
      t('pulse.goalDetail', { count: pulse.goals.total, missing: pulse.goals.missingMeasurements, risks: pulse.goals.signalRisks }),
    ]
    case 'signals': return pulse.signals === null ? [t('pulse.unavailable'), null] : [
      `${pulse.signals.urgent} / ${pulse.signals.total}`, t('pulse.converted', { count: pulse.signals.converted }),
    ]
  }
}

function drillDetail(pulse: DashboardPulse, metric: PulseMetric, t: DashboardTranslate) {
  switch (metric) {
    case 'tasks': return pulse.tasks.rows.map(row => ({ ...row, value: taskStatusLabel(row.status, t) }))
    case 'spend': return pulse.spend?.rows.map(row => ({ ...row, value: `${usd.format(row.spentUsd)} / ${usd.format(row.budgetUsd)}` })) ?? []
    case 'goals': return pulse.goals?.rows.map(row => ({ ...row, value: t('pulse.percent', { percent: Math.round(row.progress * 100) }) })) ?? []
    case 'signals': return pulse.signals?.rows.map(row => ({ ...row, value: t('pulse.percent', { percent: Math.round(row.relevance * 100) }) })) ?? []
  }
}

/**
 * Display metrics from the Host and open their source records on demand.
 * @param props - pulse loader, translator, and current access signal.
 * @returns pulse cards and the selected drill-down.
 */
export function Pulse({ port, t, accessSignal, refresh, openPanel, subscribe }: {
  readonly port: DashboardsPort
  readonly t: DashboardTranslate
  readonly accessSignal: AbortSignal | undefined
  readonly refresh: number
  readonly subscribe: ((refresh: () => void) => () => void) | undefined
  readonly openPanel: ((metric: PulseMetric) => boolean) | undefined
}): ReactNode {
  const [detail, setDetail] = useState<PulseMetric>()
  const [pulse, setPulse] = useState<DashboardPulse>()
  const [failure, setFailure] = useState<DashboardKey>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const refreshNow = (): void => { setAttempt(value => value + 1) }
    const stop = subscribe?.(refreshNow)
    window.addEventListener('focus', refreshNow)
    return () => { window.removeEventListener('focus', refreshNow); stop?.() }
  }, [subscribe])
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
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
    return () => { controller.abort() }
  }, [port, accessSignal, attempt, refresh])

  const rows = pulse === undefined || detail === undefined ? [] : drillDetail(pulse, detail, t)
  return <section className={css.pulse} aria-label={t('pulse.title')}>
    <div className={css.pulseHead}><h2>{t('pulse.title')}</h2><span>{t('pulse.hint')}</span></div>
    {pulse === undefined ? failure === undefined ? <p role="status">{t('loading')}</p> : <div role="alert">
      <p>{t(failure)}</p><Button size="sm" variant="outline" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button>
    </div> : <div className={css.pulseGrid}>
      {METRICS.map((metric) => {
        const [value, comparison] = metricText(pulse, metric, t)
        return <button type="button" key={metric} className={css.pulseCard} onClick={() => { setDetail(metric) }}>
          <span>{t(`pulse.${metric}`)}</span><strong>{value}</strong>
          {comparison === null ? null : <span>{comparison}</span>}
        </button>
      })}
    </div>}
    {detail === undefined ? null : <Sheet open title={t(`pulse.${detail}`)} closeLabel={t('share.close')} onClose={() => { setDetail(undefined) }}>
      {rows.length === 0 ? <p>{t('pulse.noRecords')}</p> : <ul className={css.pulseRows}>
        {rows.map(row => <li key={row.id}><span>{row.title}</span><strong>{row.value}</strong></li>)}
      </ul>}
      {openPanel === undefined ? null : <Button size="sm" variant="outline" onClick={() => {
        if (openPanel(detail)) setDetail(undefined)
        else setFailure('pulse.panelUnavailable')
      }}>{t('pulse.openPanel')}</Button>}
      {failure === 'pulse.panelUnavailable' ? <p role="alert">{t(failure)}</p> : null}
    </Sheet>}
  </section>
}
