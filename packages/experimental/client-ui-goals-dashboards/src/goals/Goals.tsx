/** Goals page with native disclosure navigation, typed progress, and accessible measurement history. */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Button, IconChevronRightOutlineRegular, IconGoalOutlineRegular, IconPlusOutlineRegular, Input, Modal, Pill, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import { failureKey, ownerId, sparkline, targetValue, type GoalsTranslate } from './model.ts'
import type { GoalsKey } from './locales.ts'
import type { GoalsPort } from './port.ts'
import type { GoalsKeyResult, GoalsNode, GoalsView } from './types.ts'
import css from './Goals.module.css'

const FILTERS = ['all', 'mine', 'agent', 'unavailable'] as const
type GoalFilter = typeof FILTERS[number]

type Dialog =
  | { readonly kind: 'objective' }
  | { readonly kind: 'result'; readonly objectiveId: string }
  | { readonly kind: 'checkIn'; readonly result: GoalsKeyResult }

function filterTree(nodes: readonly GoalsNode[], filter: GoalFilter, viewer: string | undefined): GoalsNode[] {
  if (filter === 'all') return [...nodes]
  return nodes.flatMap((node) => {
    const matches = filter === 'mine' ? node.owner.kind === 'human' && node.owner.principal === viewer
      : filter === 'agent' ? node.owner.kind === 'agent' : node.keyResults.some(result => result.state !== 'ok')
    const children = filterTree(node.children, filter, viewer)
    return matches || children.length > 0 ? [{ ...node, children }] : []
  })
}

/** Port injected by the registration owner. */
export interface GoalsInjected {
  readonly port: GoalsPort
}

/** Goals component's injected port and localized copy. */
export interface GoalsProps extends GoalsInjected {
  /** Root objectives above which off-screen objectives skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  readonly t: GoalsTranslate
  /** Aborted when the member or their current permissions change. */
  readonly accessSignal?: AbortSignal
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly failure: GoalsKey; readonly busy: boolean }
  | { readonly status: 'ready'; readonly view: GoalsView; readonly busy: boolean; readonly failure?: GoalsKey }

/**
 * Display the objective tree. Failed reloads retain the previous view and expose Retry.
 * Obsolete requests are aborted and cannot replace newer data or report an obsolete failure.
 * @param props - read-only Remote port and translator.
 * @returns localized Goals page.
 */
export function Goals({ port, t, longListThreshold, accessSignal }: GoalsProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [filter, setFilter] = useState<GoalFilter>('all')
  const [expanded, setExpanded] = useState(true)
  const [disclosure, setDisclosure] = useState(0)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<GoalsKey | null>(null)
  const mutation = useRef<AbortController | null>(null)
  useEffect(() => () => mutation.current?.abort(), [port, accessSignal])
  const open = (next: Dialog): void => {
    setError(null)
    setDialog(next)
  }
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (dialog === null || saving || accessSignal?.aborted === true) return
    const data = new FormData(event.currentTarget)
    const str = (field: string): string => String(data.get(field) ?? '').trim()
    const controller = new AbortController()
    mutation.current = controller
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setSaving(true)
    setError(null)
    try {
      const result = await (dialog.kind === 'objective'
        ? port.createObjective?.({ title: str('title'),
          startsAt: new Date(`${str('startDate')}T00:00:00`).getTime(),
          endsAt: new Date(`${str('endDate')}T23:59:59.999`).getTime(),
        }, signal)
        : dialog.kind === 'result' ? port.addKeyResult?.({
          objectiveId: dialog.objectiveId, title: str('title'), start: Number(str('start')), goal: Number(str('goal')),
        }, signal) : port.checkIn?.({ resultId: dialog.result.id, value: Number(str('value')) }, signal))
      if (signal.aborted) return
      if (result === undefined || !result.ok) {
        setError(result === undefined ? 'error.generic' : failureKey(result.error))
        return
      }
      setDialog(null)
      setFilter('all')
      setAttempt(value => value + 1)
    } catch {
      if (!signal.aborted) setError('error.generic')
    } finally {
      if (mutation.current === controller) {
        mutation.current = null
        setSaving(false)
      }
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setLoad(current => current.status === 'loading' ? current : { ...current, busy: true })
    const fail = (failure: GoalsKey): void => {
      if (signal.aborted) return
      setLoad(current => current.status === 'ready' && failure === 'error.generic'
        ? { ...current, busy: false, failure }
        : { status: 'failed', busy: false, failure })
    }
    void port.getTree(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setLoad({ status: 'ready', view: result.value, busy: false })
      else fail(failureKey(result.error))
    }, () => { fail('error.generic') })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal])
  const reload = (): void => { setAttempt(value => value + 1) }
  if (load.status === 'loading') {
    return <div className={css.page}><h1>{t('panel')}</h1><div className={css.loading} role="status" aria-label={t('loading')}>
      <span /><span /><span />
    </div></div>
  }
  const roots = load.status === 'ready' ? filterTree(load.view.roots, filter, load.view.viewer) : []
  const canCreate = load.status === 'ready' && load.view.canCreate === true && port.createObjective !== undefined
  const edit = load.status !== 'ready' || load.view.canCreate !== true ? undefined : {
    viewer: load.view.viewer,
    onAdd: port.addKeyResult === undefined ? undefined : (objectiveId: string) => { open({ kind: 'result', objectiveId }) },
    onMeasure: port.checkIn === undefined ? undefined : (result: GoalsKeyResult) => { open({ kind: 'checkIn', result }) },
  }
  return (
    <article className={css.page}>
      <header className={css.heading}>
        <h1>{t('panel')}</h1>
        <div className={css.headerActions}>
          <Button variant="ghost" size="sm" onClick={reload} disabled={load.busy}>{t('refresh')}</Button>
          {!canCreate ? null : <Button variant="primary" size="sm" onClick={() => { open({ kind: 'objective' }) }}>
            <IconPlusOutlineRegular size={14} />{t('newObjective')}</Button>}
        </div>
      </header>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
        </div>
      )}
      {load.status !== 'ready' ? null : (
        <>
          {load.view.northStar === undefined ? null : (
            <section className={css.northStar}>
              <h2>{load.view.northStar.title}</h2><p>{load.view.northStar.statement}</p>
            </section>
          )}
          {load.view.roots.length > 0 ? <div className={css.filters} role="group" aria-label={t('filter.label')}>
            {FILTERS.filter(item => item !== 'mine' || load.view.viewer !== undefined).map(item => (
              <Pill key={item} active={item === filter} aria-pressed={item === filter} onClick={() => { setFilter(item) }}>
                {t(`filter.${item}`)}</Pill>
            ))}
            <Button size="sm" variant="ghost" onClick={() => { setExpanded(value => !value); setDisclosure(value => value + 1) }}>
              {t(expanded ? 'collapseAll' : 'expandAll')}</Button>
          </div> : null}
          {roots.length === 0 ? <div className={css.empty}><IconGoalOutlineRegular size={20} /><p>{t(filter === 'all' ? 'empty' : 'emptyFiltered')}</p>
            {filter !== 'all' ? <Button size="sm" variant="outline" onClick={() => { setFilter('all') }}>{t('clearFilter')}</Button>
              : !canCreate ? null : <Button size="sm" variant="primary" onClick={() => { open({ kind: 'objective' }) }}>{t('newObjective')}</Button>}</div> : (
            <ul key={disclosure} className={css.tree} aria-label={t('tree')} data-long={longAttribute(roots.length, threshold)}>
              {roots.map(node => <Objective key={node.id} node={node} t={t} expanded={expanded} edit={edit} />)}
            </ul>
          )}
        </>
      )}
      <Modal open={dialog !== null} title={t(dialog?.kind === 'result' ? 'newResult' : dialog?.kind === 'checkIn' ? 'checkIn' : 'newObjective')}
        closeLabel={t('cancel')} onClose={() => { if (!saving) setDialog(null) }}>
        {dialog === null ? null : <form className={css.editForm} onSubmit={(event) => { void submit(event) }}>
          {dialog.kind === 'checkIn' ? <label>{dialog.result.title}
            {dialog.result.target.kind === 'boolean' ? <select name="value" defaultValue={String(dialog.result.current)}>
              <option value="0">{t('value.false')}</option><option value="1">{t('value.true')}</option>
            </select> : <Input name="value" type="number" step="any" required defaultValue={dialog.result.current} />}</label>
            : <label>{t('titleField')}<Input name="title" maxLength={200} required /></label>}
          {dialog.kind === 'objective' ? <div><label>{t('startDate')}<Input name="startDate" type="date" required /></label>
            <label>{t('endDate')}<Input name="endDate" type="date" required /></label></div> : null}
          {dialog.kind === 'result' ? <div><label>{t('startValue')}<Input name="start" type="number" step="any" required /></label>
            <label>{t('goalValue')}<Input name="goal" type="number" step="any" required /></label></div> : null}
          {error === null ? null : <p className={css.warning} role="alert">{t(error)}</p>}
          <footer><Button type="button" variant="ghost" disabled={saving} onClick={() => { setDialog(null) }}>{t('cancel')}</Button>
            <Button type="submit" variant="primary" disabled={saving}>{t('save')}</Button></footer>
        </form>}
      </Modal>
    </article>
  )
}

type GoalEditing = {
  readonly viewer: string | undefined
  readonly onAdd: ((objectiveId: string) => void) | undefined
  readonly onMeasure: ((result: GoalsKeyResult) => void) | undefined
}

function Objective({ node, t, expanded, edit }: {
  readonly node: GoalsNode
  readonly t: GoalsTranslate
  readonly expanded: boolean
  readonly edit: GoalEditing | undefined
}): ReactNode {
  const add = node.owner.kind === 'human' && node.owner.principal === edit?.viewer &&
    (node.state === 'active' || node.state === 'draft') ? edit?.onAdd : undefined
  const id = ownerId(node.owner)
  const owner = t(`owner.${node.owner.kind}`, { id })
  return (
    <li className={css.node}>
      <details open={expanded}>
        <summary className={css.summary}>
          <span className={css.title}><IconChevronRightOutlineRegular size={14} />{node.title}</span>
          <span className={css.owner}><span className={css.avatar} aria-hidden="true">{id.slice(0, 2).toUpperCase()}</span>{owner}</span>
          <Tag tone={node.state === 'achieved' ? 'success' : node.state === 'active' ? 'info' : 'neutral'}>{t(`state.${node.state}`)}</Tag>
          <Progress title={node.title} value={node.progress} t={t} />
        </summary>
        <div className={css.body}>
          {node.keyResults.length === 0 ? <p>{t('noResults')}</p> : (
            <ul className={css.results}>
              {node.keyResults.map(result => <KeyResult key={result.id} result={result} t={t} onMeasure={edit?.onMeasure} />)}
            </ul>
          )}
          {add === undefined ? null : <Button size="sm" variant="outline" onClick={() => { add(node.id) }}>
            <IconPlusOutlineRegular size={14} />{t('newResult')}</Button>}
          {node.children.length === 0 ? null : (
            <ul className={css.tree}>
              {node.children.map(child => <Objective key={child.id} node={child} t={t} expanded={expanded} edit={edit} />)}
            </ul>
          )}
        </div>
      </details>
    </li>
  )
}

function Progress({ title, value, t }: { readonly title: string; readonly value: number; readonly t: GoalsTranslate }): ReactNode {
  return (
    <div className={css.progress}>
      <progress aria-label={title} value={value} max={1} />
      <span>{t('progress', { percent: Math.round(value * 100) })}</span>
    </div>
  )
}

function KeyResult({ result, t, onMeasure }: {
  readonly result: GoalsKeyResult
  readonly t: GoalsTranslate
  readonly onMeasure: GoalEditing['onMeasure']
}): ReactNode {
  const segments = sparkline(result.history)
  return (
    <li className={css.result}>
      <div className={css.resultHeader}>
        <div><h3>{result.title}</h3><p>{t(`target.${result.target.kind}`)} · {targetValue(result, t)}</p></div>
        <Progress title={result.title} value={result.progress} t={t} />
      </div>
      {result.state !== 'source-missing' ? null : <p className={css.warning}>{t('measurement.source-missing')}</p>}
      {segments.length === 0 ? null : (
        <svg className={css.sparkline} viewBox="0 0 100 24" aria-hidden="true">
          {segments.map((points, index) => (
            <g key={index}>
              <polyline points={points} fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
              {points.split(' ').map((point, pointIndex) => {
                const [cx, cy] = point.split(',')
                return <circle key={pointIndex} cx={cx} cy={cy} r="1" fill="currentColor" />
              })}
            </g>
          ))}
        </svg>
      )}
      {onMeasure === undefined || result.checkIn !== true ? null : <Button size="sm" variant="outline" onClick={() => { onMeasure(result) }}>
        {t('checkIn')}</Button>}
      <details className={css.history}>
        <summary>{t('history', { title: result.title })}</summary>
        {result.history.length === 0 ? <p>{t('history.empty')}</p> : (
          <ol className={css.samples}>
            {result.history.map((point, index) => (
              <li key={index}>
                {t('history.sample', {
                  at: new Date(point.at).toLocaleString(), value: point.value, state: t(`measurement.${point.state}`),
                })}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  )
}
