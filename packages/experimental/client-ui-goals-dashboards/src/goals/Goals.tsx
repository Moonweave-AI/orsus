/** Goals page: a filtered list of goal cards with key results, check-ins, and the actions of the `goal` kind. */
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Button, ConfirmDialog, EmptyState, FilterChips, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular, IconGoalOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, Input, PageFrame, SkeletonRows,
  Tag, Toast,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { GoalFields, GoalHealth } from './entity.ts'
import type { GoalsKey } from './locales.ts'
import { daysLeft, goalFraction, goalHealth, isLive, keyResultFraction, type GoalCardHealth, type GoalsTranslate } from './model.ts'
import css from './Goals.module.css'

/** One goal as the page reads it: the entity fields with the entity id. */
export type GoalRow = GoalFields & { readonly id: string }

/** What the page reads from the workspace store. */
export type GoalsView =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly goals: readonly GoalRow[] }

/** Result of one action as the page needs it. */
export type GoalOutcome =
  | { readonly ok: true; readonly undo?: () => Promise<GoalOutcome> }
  | { readonly ok: false; readonly key: GoalsKey }

/** Services the registration injects. */
export interface GoalsInjected {
  /** Run a goal action and report its outcome. */
  readonly run: (action: string, input: JsonValue) => Promise<GoalOutcome>
  /** Reload the kind after a failed read. */
  readonly reload: () => void
  /** Display name of a person id. */
  readonly nameOf: (person: string) => string
  /** Epoch milliseconds of the current time. */
  readonly now: () => number
}

/** Props of the page; `useView` is bound by the renderer from the `view` source of the `hooks` compartment. */
export interface GoalsProps extends GoalsInjected {
  readonly t: GoalsTranslate
  readonly useView: SnapshotSelectorHook<GoalsView>
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

const FILTERS = ['all', 'on', 'risk', 'off', 'done'] as const
type Filter = typeof FILTERS[number]
const HEALTHS: readonly GoalHealth[] = ['on', 'risk', 'off']
const TONE = { on: 'success', risk: 'warning', off: 'danger', done: 'info' } as const satisfies Record<GoalCardHealth, string>

/* v8 ignore next -- a built stylesheet defines every class. */
const cls = (name: string | undefined): string => name ?? ''

type Act = (action: string, input: JsonValue, text: GoalsKey) => Promise<boolean>

/**
 * Render the Goals page.
 * @param props - view, injected services, and the translator.
 * @returns the page in its loading, error, empty, or data state.
 */
export function Goals({ t, useView, run, reload, nameOf, now }: GoalsProps): ReactNode {
  const view = useView(current => current)
  const [filter, setFilter] = useState<Filter>('all')
  const [adding, setAdding] = useState(false)
  const [failure, setFailure] = useState<GoalsKey | null>(null)
  const [undo, setUndo] = useState<{ readonly text: GoalsKey; readonly run: () => Promise<GoalOutcome> } | null>(null)
  const [asking, setAsking] = useState<GoalRow | null>(null)
  const busy = useRef(false)

  /** Run one action; show its failure or offer its undo. */
  const act: Act = async (action, input, text) => {
    if (busy.current) return false
    busy.current = true
    setFailure(null)
    try {
      const outcome = await run(action, input)
      if (!outcome.ok) {
        setFailure(outcome.key)
        return false
      }
      setUndo(outcome.undo === undefined ? null : { text, run: outcome.undo })
      return true
    } finally {
      busy.current = false
    }
  }
  const back = async (reverse: () => Promise<GoalOutcome>): Promise<void> => {
    setUndo(null)
    const outcome = await reverse()
    if (!outcome.ok) setFailure(outcome.key)
  }

  if (view.status === 'loading') return <PageFrame title={t('panel')}><SkeletonRows rows={3} label={t('loading')} /></PageFrame>
  if (view.status === 'error') {
    return <PageFrame title={t('panel')}>
      <div className={css.notice} role="alert">{t('error.load')}<Button variant="outline" size="sm" onClick={reload}>{t('retry')}</Button></div>
    </PageFrame>
  }
  const live = view.goals.filter(isLive)
  const archived = view.goals.filter(goal => goal.archived === true && goal.trashedAt === undefined)
  const shown = live.filter(goal => filter === 'all' || goalHealth(goal) === filter)
  const create = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = (data.get('title') as string).trim()
    const end = (data.get('end') as string)
    if (title === '') return
    if (await act('createGoal', { title, ...end === '' ? {} : { end } }, 'done.created')) setAdding(false)
  }
  return (
    <PageFrame title={t('panel')} className={cls(css.page)} subtitle={t(live.length === 1 ? 'subtitle.one' : 'subtitle', { count: live.length })}
      actions={<Button variant="primary" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setAdding(true) }}>{t('newGoal')}</Button>}>
      {adding ? <form className={css.create} onSubmit={(event) => { void create(event) }}>
        <label>{t('goalTitle')}<Input name="title" maxLength={120} required placeholder={t('goalTitle.placeholder')} data-autofocus /></label>
        <label>{t('endDate')}<Input name="end" type="date" /></label>
        <div className={css.row}>
          <Button type="button" variant="ghost" onClick={() => { setAdding(false) }}>{t('cancel')}</Button>
          <Button type="submit" variant="primary">{t('create')}</Button>
        </div>
      </form> : null}
      {failure === null ? null : <p className={css.warning} role="alert">{t(failure)}</p>}
      {live.length === 0 ? null : <FilterChips className={css.filters} ariaLabel={t('filter.label')} value={[filter]}
        onChange={(next) => { setFilter(FILTERS.find(item => item === next[0]) ?? 'all') }}
        options={FILTERS.map(item => ({ id: item, label: t(`filter.${item}`), count: item === 'all' ? live.length : live.filter(goal => goalHealth(goal) === item).length }))} />}
      {shown.length === 0 ? <EmptyState className={cls(css.empty)} icon={<IconGoalOutlineRegular size={20} />}
        title={t(filter === 'all' ? 'empty' : 'emptyFiltered')}
        action={filter === 'all' ? <Button size="sm" variant="primary" onClick={() => { setAdding(true) }}>{t('newGoal')}</Button>
          : <Button size="sm" variant="outline" onClick={() => { setFilter('all') }}>{t('clearFilter')}</Button>} />
        : <ul className={css.list}>{shown.map(goal =>
          <GoalCard key={goal.id} goal={goal} t={t} act={act} nameOf={nameOf} now={now()} onDelete={setAsking} />)}</ul>}
      {archived.length === 0 ? null : <details className={css.archived}>
        <summary>{t('archived.group', { count: archived.length })}</summary>
        <ul className={css.list}>{archived.map(goal => <li key={goal.id} className={css.card}>
          <span className={css.title}>{goal.title}</span>
          <Button size="sm" variant="outline" icon={<IconArchiveOffOutlineRegular size={14} />}
            onClick={() => { void act('archiveGoal', { id: goal.id, archived: false }, 'done.updated') }}>{t('restore')}</Button>
        </li>)}</ul>
      </details>}
      {undo === null ? null : <Toast tone="success" text={t(undo.text)} holdMs={8000}
        actions={[{ label: t('undo'), onClick: () => { void back(undo.run) } }]} onDone={() => { setUndo(null) }} />}
      {asking === null ? null : <ConfirmDialog title={t('delete')} confirmLabel={t('delete')} cancelLabel={t('cancel')} closeLabel={t('cancel')}
        onClose={() => { setAsking(null) }}
        onConfirm={() => { const goal = asking; setAsking(null); void act('deleteGoal', { id: goal.id }, 'done.deleted') }}>
        {t('delete.body', { title: asking.title })}
      </ConfirmDialog>}
    </PageFrame>
  )
}

interface CardProps {
  readonly goal: GoalRow
  readonly t: GoalsTranslate
  readonly act: Act
  readonly nameOf: (person: string) => string
  readonly now: number
  readonly onDelete: (goal: GoalRow) => void
}

function GoalCard({ goal, t, act, nameOf, now, onDelete }: CardProps): ReactNode {
  const health = goalHealth(goal)
  const percent = Math.round(goalFraction(goal) * 100)
  const days = daysLeft(goal.endsAt, now)
  const [adding, setAdding] = useState(false)
  const addResult = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const input = {
      goal: goal.id, name: (data.get('name') as string).trim(), start: Number(data.get('start')), target: Number(data.get('target')),
      unit: (data.get('unit') as string).trim(),
    }
    if (await act('createKeyResult', input, 'done.updated')) setAdding(false)
  }
  const post = async (form: HTMLFormElement, draft: boolean): Promise<void> => {
    const data = new FormData(form)
    const text = (data.get('text') as string).trim()
    if (text === '') return
    if (await act('checkIn', { goal: goal.id, health: (data.get('health') as string), text, draft }, 'done.updated')) form.reset()
  }
  const key = (kr: string, patch: JsonValue): Promise<boolean> => act('updateKeyResult', { goal: goal.id, kr, patch }, 'done.updated')
  return (
    <li className={css.card} data-health={health}>
      <details>
        <summary className={css.summary}>
          <span className={css.title}>{goal.title}</span>
          <Tag tone={TONE[health]}>{t(`health.${health}`)}</Tag>
          <span className={css.percent}>{t('progress', { percent })}</span>
          <progress className={css.bar} value={percent} max={100} aria-label={t('progress.label', { title: goal.title })} />
        </summary>
        <div className={css.body}>
          <p className={css.meta}>
            {goal.owner === null ? t('owner.none') : t('owner.label', { name: nameOf(goal.owner) })}{' · '}
            {days < 0 ? t('ended') : t(days === 1 ? 'daysLeft.one' : 'daysLeft', { days })}
          </p>
          {goal.desc === undefined ? null : <p>{goal.desc}</p>}
          <h3 className={css.heading}>{t('results')}</h3>
          {goal.krs.length === 0 ? <p className={css.meta}>{t('progress.none')}</p> : <ul className={css.results}>
            {goal.krs.map((kr, at) => <li key={kr.id} className={css.result}>
              <span className={css.title}>{kr.name}</span>
              {kr.auto === true ? <Tag tone="neutral">{t('result.auto')}</Tag> : null}
              <span className={css.meta}>{kr.start} → {kr.target}{kr.unit}</span>
              <Input type="number" step="any" className={cls(css.value)} aria-label={t('result.current', { name: kr.name })}
                defaultValue={kr.current} disabled={kr.auto === true}
                onBlur={(event) => {
                  const next = event.currentTarget.valueAsNumber
                  if (Number.isFinite(next) && next !== kr.current) void key(kr.id, { current: next })
                }} />
              <span className={css.percent}>{t('progress', { percent: Math.round(keyResultFraction(kr) * 100) })}</span>
              <Button size="sm" variant="ghost" aria-label={t('result.moveUp', { name: kr.name })} disabled={at === 0}
                icon={<IconChevronUpOutlineRegular size={14} />}
                onClick={() => { void act('moveKeyResult', { goal: goal.id, kr: kr.id, by: -1 }, 'done.updated') }} />
              <Button size="sm" variant="ghost" aria-label={t('result.moveDown', { name: kr.name })} disabled={at === goal.krs.length - 1}
                icon={<IconChevronDownOutlineRegular size={14} />}
                onClick={() => { void act('moveKeyResult', { goal: goal.id, kr: kr.id, by: 1 }, 'done.updated') }} />
              <Button size="sm" variant="ghost" aria-label={t('result.delete', { name: kr.name })} icon={<IconTrashOutlineRegular size={14} />}
                onClick={() => { void act('deleteKeyResult', { goal: goal.id, kr: kr.id }, 'done.updated') }} />
            </li>)}
          </ul>}
          {adding ? <form className={css.create} onSubmit={(event) => { void addResult(event) }}>
            <label>{t('result.name')}<Input name="name" maxLength={80} required data-autofocus /></label>
            <div className={css.row}>
              <label>{t('result.start')}<Input name="start" type="number" step="any" defaultValue={0} required /></label>
              <label>{t('result.target')}<Input name="target" type="number" step="any" required /></label>
              <label>{t('result.unit')}<Input name="unit" maxLength={6} /></label>
            </div>
            <div className={css.row}>
              <Button type="button" variant="ghost" onClick={() => { setAdding(false) }}>{t('cancel')}</Button>
              <Button type="submit" variant="primary">{t('save')}</Button>
            </div>
          </form> : <Button size="sm" variant="outline" icon={<IconPlusOutlineRegular size={14} />} onClick={() => { setAdding(true) }}>{t('result.add')}</Button>}
          <h3 className={css.heading}>{t('checkIns')}</h3>
          <form className={css.create} onSubmit={(event) => { event.preventDefault(); void post(event.currentTarget, false) }}>
            <label>{t('checkIn.text')}<Input name="text" maxLength={1000} /></label>
            <label>{t('checkIn.health')}
              <select name="health" defaultValue={goal.confidence ?? 'on'}>{HEALTHS.map(item => <option key={item} value={item}>{t(`health.${item}`)}</option>)}</select>
            </label>
            <div className={css.row}>
              <Button type="button" variant="ghost" onClick={(event) => { void post(event.currentTarget.form as HTMLFormElement, true) }}>
                {t('checkIn.saveDraft')}</Button>
              <Button type="submit" variant="primary">{t('checkIn.post')}</Button>
            </div>
          </form>
          {goal.checkins.length === 0 ? <p className={css.meta}>{t('checkIns.empty')}</p> : <ul className={css.results}>
            {goal.checkins.map(item => <li key={item.id} className={css.result}>
              <Tag tone={item.draft === true ? 'warning' : TONE[item.health]}>{item.draft === true ? t('checkIn.draft') : t(`health.${item.health}`)}</Tag>
              <span className={css.meta}>{nameOf(item.who)}</span>
              <span className={css.title}>{item.text}</span>
              {item.draft === true ? <Button size="sm" variant="primary"
                onClick={() => { void act('publishCheckIn', { goal: goal.id, checkin: item.id }, 'done.updated') }}>{t('checkIn.publish')}</Button> : null}
              <Button size="sm" variant="ghost"
                onClick={() => { void act(item.draft === true ? 'discardCheckIn' : 'deleteCheckIn', { goal: goal.id, checkin: item.id }, 'done.updated') }}>
                {t(item.draft === true ? 'checkIn.discard' : 'checkIn.delete')}</Button>
            </li>)}
          </ul>}
          <div className={css.row}>
            <Button size="sm" variant="outline" icon={<IconArchiveOutlineRegular size={14} />}
              onClick={() => { void act('archiveGoal', { id: goal.id }, 'done.archived') }}>{t('archive')}</Button>
            <Button size="sm" variant="ghost" icon={<IconTrashOutlineRegular size={14} />} onClick={() => { onDelete(goal) }}>{t('delete')}</Button>
          </div>
        </div>
      </details>
    </li>
  )
}
