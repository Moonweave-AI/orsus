/** Side-peek bodies for a task and a project milestone, read through the Planner's own Remote. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, EmptyState, IconPlanOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { useFormatLocale, type FormatLocale } from '../client/format-locale.ts'
import css from './PlannerPeek.module.css'
import {
  formatClock, formatDayTitle, milestoneKey, statusKey, type PlannerTranslate, dueDay, isDateOnly,
} from './model.ts'
import type { PlannerPort } from './port.ts'
import type { PlannerMilestone, PlannerTaskSummary } from './types.ts'

/** What both Planner peek bodies receive. */
export interface PlannerPeekProps {
  readonly id: PeekId
  readonly port: PlannerPort
  readonly t: PlannerTranslate
  readonly accessSignal?: AbortSignal
  readonly formatLocale?: FormatLocale | undefined
  /** Name the entity in the peek's heading. */
  readonly renamePeek: (id: PeekId, title: string) => void
  /** Preview a task linked from a milestone. */
  readonly openTaskPeek?: ((pageId: string) => void) | undefined
}

type Read<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'gone' }
  | { readonly status: 'ready'; readonly value: T }

/** Read one entity until the body unmounts or access ends; `attempt` rereads it. */
function useEntity<T>(
  read: (signal: AbortSignal) => Promise<Read<T>>, accessSignal: AbortSignal | undefined,
): readonly [Read<T>, () => void] {
  const [state, setState] = useState<Read<T>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    if (signal.aborted) return
    setState({ status: 'loading' })
    void latest.current(signal).then(
      (next) => { if (!signal.aborted) setState(next) },
      () => { if (!signal.aborted) setState({ status: 'failed' }) },
    )
    return () => { controller.abort() }
  }, [attempt, accessSignal])
  return [state, useCallback(() => { setAttempt(value => value + 1) }, [])]
}

function fromResult<T>(result: RemoteResult<T>): Read<T> {
  if (result.ok) return { status: 'ready', value: result.value }
  return { status: result.error.code === 'planner/not-found' ? 'gone' : 'failed' }
}

function Pending({ state, retry, t }: {
  readonly state: Exclude<Read<unknown>, { status: 'ready' }>
  readonly retry: () => void
  readonly t: PlannerTranslate
}): ReactNode {
  if (state.status === 'loading') return <p role="status" className={css.body}>{t('peek.loading')}</p>
  if (state.status === 'gone') {
    return <EmptyState compact icon={<IconPlanOutlineRegular size={20} />} title={t('peek.gone')} body={t('peek.goneBody')} />
  }
  return (
    <div className={css.body}>
      <p role="alert" className={css.failure}>{t('error.generic')}</p>
      <Button size="sm" variant="outline" onClick={retry}>{t('page.retry')}</Button>
    </div>
  )
}

/**
 * Show one task's status, due date, project and responsible person.
 * @param props - the previewed task and the Planner Remote.
 * @returns the task, or why it cannot be shown.
 */
export function PlannerTaskPeek(props: PlannerPeekProps): ReactNode {
  return <TaskBody key={props.id} {...props} />
}

function TaskBody({ id, port, t, accessSignal, formatLocale, renamePeek }: PlannerPeekProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const [state, retry] = useEntity<PlannerTaskSummary>(async (signal) => {
    const getTask = port.getTask?.bind(port)
    return getTask === undefined ? { status: 'gone' } : fromResult(await getTask(id, signal))
  }, accessSignal)
  const title = state.status === 'ready' ? state.value.title : undefined
  useEffect(() => { if (title !== undefined) renamePeek(id, title) }, [id, title, renamePeek])
  if (state.status !== 'ready') return <Pending state={state} retry={retry} t={t} />
  const task = state.value
  const status = statusKey(task.status)
  return (
    <section className={css.body} aria-labelledby="planner-peek-title">
      <h2 id="planner-peek-title">{task.title}</h2>
      <dl className={css.facts}>
        <dt>{t('peek.status')}</dt><dd>{status === undefined ? task.status : t(status)}</dd>
        <dt>{t('peek.due')}</dt><dd>{task.due === undefined ? t('peek.noDue')
          : isDateOnly(task.due) ? formatDayTitle(dueDay(task.due), locale) : formatInstant(task.due, locale)}</dd>
        {task.projectTitle !== undefined && <><dt>{t('peek.project')}</dt><dd>{task.projectTitle}</dd></>}
        {task.ownerName !== undefined && <><dt>{t('peek.owner')}</dt><dd>{task.ownerName}</dd></>}
      </dl>
    </section>
  )
}

/**
 * Show one milestone's date, progress and linked tasks.
 * @param props - the previewed milestone and the Planner Remote.
 * @returns the milestone, or why it cannot be shown.
 */
export function PlannerMilestonePeek(props: PlannerPeekProps): ReactNode {
  return <MilestoneBody key={props.id} {...props} />
}

function MilestoneBody({ id, port, t, accessSignal, formatLocale, renamePeek, openTaskPeek }: PlannerPeekProps): ReactNode {
  const locale = useFormatLocale(formatLocale)
  const [state, retry] = useEntity<PlannerMilestone>(async (signal) => {
    const result = await port.getView(signal)
    if (!result.ok) return { status: 'failed' }
    const found = result.value.milestones.find(milestone => milestoneKey(milestone) === id)
    return found === undefined ? { status: 'gone' } : { status: 'ready', value: found }
  }, accessSignal)
  const title = state.status === 'ready' ? state.value.title : undefined
  useEffect(() => { if (title !== undefined) renamePeek(id, title) }, [id, title, renamePeek])
  if (state.status !== 'ready') return <Pending state={state} retry={retry} t={t} />
  const milestone = state.value
  return (
    <section className={css.body} aria-labelledby="planner-peek-title">
      <h2 id="planner-peek-title">{milestone.title}</h2>
      <dl className={css.facts}>
        <dt>{t(milestone.basis === 'accepted' ? 'milestone.acceptedOn' : 'milestone.latestDue')}</dt>
        <dd>{formatDayTitle(dueDay(milestone.date), locale)}</dd>
        <dt>{t('peek.project')}</dt><dd>{milestone.projectTitle}</dd>
        <dt>{t('milestone.progress')}</dt><dd>{t('milestone.completed', { completed: milestone.completed, total: milestone.total })}</dd>
      </dl>
      {milestone.tasks.length > 0 && <>
        <h3>{t('milestone.tasks')}</h3>
        <ul className={css.tasks}>{milestone.tasks.map(task => <li key={task.id}>
          {openTaskPeek === undefined ? task.title : <button type="button" onClick={() => { openTaskPeek(task.id) }}>{task.title}</button>}
        </li>)}</ul>
      </>}
    </section>
  )
}

function formatInstant(instant: string, locale: string | undefined): string {
  const epoch = Date.parse(instant)
  return `${formatDayTitle(new Date(epoch), locale)} ${formatClock(epoch, locale)}`
}
