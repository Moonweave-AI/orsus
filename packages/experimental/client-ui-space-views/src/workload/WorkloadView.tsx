/** Saved workload view: people by hours against capacity, agents by daily budget and concurrency. */

import { useId, useMemo, type CSSProperties, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/cantilune-client-ui-space/client'
import { WORKLOAD_NS } from './locales.ts'
import {
  buildWorkload, formatQuantity, percent, workloadSettings,
  type AgentRow, type PersonRow, type WorkloadAgent, type WorkloadMeasure, type WorkloadPerson,
} from './model.ts'
import css from './WorkloadView.module.css'

export type { WorkloadAgent, WorkloadPerson } from './model.ts'

/** Props of the workload renderer. */
export type WorkloadViewProps = SpaceViewOwnerProps & PropsLocale<typeof WORKLOAD_NS> & {
  /**
   * Humans with planned hours in the window. The database page does not pass this yet, so the people list stays empty
   * until the host supplies it.
   */
  readonly people?: readonly WorkloadPerson[] | undefined
  /** Resident agents with budget and concurrency figures. The database page does not pass this yet. */
  readonly agents?: readonly WorkloadAgent[] | undefined
  /** Weeks the window spans, multiplying weekly capacity. Defaults to 1 for `week` and 4 for `month`. */
  readonly windowWeeks?: number | undefined
  /** True while the host loads the figures. */
  readonly loading?: boolean | undefined
  /** True when the host failed to load the figures. */
  readonly error?: boolean | undefined
  /** Reloads the figures. The error notice shows its retry button only when this is passed. */
  readonly onRetry?: (() => void) | undefined
}

type Translate = WorkloadViewProps['t']

const NONE: readonly never[] = []

/**
 * Draw a saved `workload` view. The host supplies the figures; the view reads only the saved capacity, window, and
 * member filter from `view.config`.
 * @param props - slot owner props, translator, host figures, and load state.
 * @returns the people and agent lists, or the invalid, loading, or error notice.
 */
export function WorkloadView({
  view, people = NONE, agents = NONE, windowWeeks, loading = false, error = false, onRetry, t,
}: WorkloadViewProps): ReactNode {
  const settings = useMemo(() => workloadSettings(view), [view])
  const model = useMemo(
    () => buildWorkload({ settings, people, agents, windowWeeks }),
    [settings, people, agents, windowWeeks],
  )
  const peopleId = useId()
  const agentsId = useId()
  let body: ReactNode
  let status: string
  if (model.problem !== null) {
    status = t('workload.invalid')
    body = null
  } else if (error) {
    status = ''
    body = (
      <div className={css.notice} role="alert">
        <span className={css.noticeText}>{t('workload.error')}</span>
        {onRetry === undefined ? null : <button type="button" className={css.retry} onClick={onRetry}>{t('workload.retry')}</button>}
      </div>
    )
  } else if (loading) {
    status = t('workload.loading')
    body = null
  } else {
    status = t('workload.summary', { people: model.people.length, agents: model.agents.length })
    body = (
      <>
        {model.showPeople
          ? (
            <section className={css.group} aria-labelledby={peopleId}>
              <h3 id={peopleId} className={css.heading}>{t('workload.people')}</h3>
              {model.people.length === 0
                ? <p className={css.empty}>{t('workload.peopleEmpty')}</p>
                : <ul className={css.list}>{model.people.map(row => <PersonItem key={row.id} row={row} t={t} />)}</ul>}
            </section>
          )
          : null}
        {model.showAgents
          ? (
            <section className={css.group} aria-labelledby={agentsId}>
              <h3 id={agentsId} className={css.heading}>{t('workload.agents')}</h3>
              {model.agents.length === 0
                ? <p className={css.empty}>{t('workload.agentsEmpty')}</p>
                : <ul className={css.list}>{model.agents.map(row => <AgentItem key={row.id} row={row} t={t} />)}</ul>}
            </section>
          )
          : null}
      </>
    )
  }
  return (
    <section className={css.workload} aria-label={t('workload.label')} aria-busy={loading && model.problem === null && !error}>
      <div className={css.toolbar}>
        <p className={css.status} role="status">{status}</p>
        {model.problem === null ? <span className={css.window}>{t(`workload.window.${model.window}`)}</span> : null}
      </div>
      {body}
    </section>
  )
}

function PersonItem({ row, t }: { readonly row: PersonRow; readonly t: Translate }): ReactNode {
  const { hours } = row
  const text = hours.limit === null
    ? t('workload.hoursNoCapacity', { planned: formatQuantity(hours.used) })
    : t('workload.hours', { planned: formatQuantity(hours.used), capacity: formatQuantity(hours.limit) })
  return (
    <li className={css.item} data-over={hours.over ? 'true' : 'false'}>
      <span className={css.name}>{row.name}</span>
      <Measure label={t('workload.hoursMeter', { name: row.name })} text={text} measure={hours} t={t} />
    </li>
  )
}

function AgentItem({ row, t }: { readonly row: AgentRow; readonly t: Translate }): ReactNode {
  const { budget, concurrency } = row
  const unit = row.unit
  const budgetText = budget.limit === null
    ? t('workload.budgetNoLimit', { used: formatQuantity(budget.used), unit })
    : t('workload.budgetValue', { used: formatQuantity(budget.used), limit: formatQuantity(budget.limit), unit })
  const loadText = concurrency.limit === null
    ? t('workload.concurrencyNoLimit', { running: formatQuantity(concurrency.used) })
    : t('workload.concurrencyValue', { running: formatQuantity(concurrency.used), max: formatQuantity(concurrency.limit) })
  return (
    <li className={css.item} data-over={row.over ? 'true' : 'false'}>
      <span className={css.name}>{row.name}</span>
      <Measure heading={t('workload.budget')} label={t('workload.budgetMeter', { name: row.name })} text={budgetText} measure={budget} t={t} />
      <Measure heading={t('workload.concurrency')} label={t('workload.concurrencyMeter', { name: row.name })} text={loadText} measure={concurrency} t={t} />
    </li>
  )
}

function Measure({ heading, label, text, measure, t }: {
  readonly heading?: string
  readonly label: string
  readonly text: string
  readonly measure: WorkloadMeasure
  readonly t: Translate
}): ReactNode {
  const { ratio } = measure
  const unbounded = ratio === Infinity
  const shown = ratio === null ? 0 : Math.min(percent(ratio), 100)
  const style: CSSProperties & Record<'--workload-fill', string> = {
    '--workload-fill': `${shown}%`,
  }
  return (
    <div className={css.measure} data-over={measure.over ? 'true' : 'false'}>
      {heading === undefined ? null : <span className={css.heading2}>{heading}</span>}
      <span className={css.value}>{text}</span>
      {ratio === null
        ? null
        : (
          <>
            <div
              className={css.meter}
              role="meter"
              aria-label={label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={shown}
              aria-valuetext={unbounded ? t('workload.over') : `${t('workload.percent', { percent: percent(ratio) })}, ${measure.over ? t('workload.over') : t('workload.within')}`}
              style={style}
            >
              <span className={css.fill} />
            </div>
            <span className={css.state}>
              {unbounded
                ? t('workload.over')
                : measure.over
                  ? t('workload.overPercent', { percent: percent(ratio) })
                  : t('workload.percent', { percent: percent(ratio) })}
            </span>
          </>
        )}
    </div>
  )
}
