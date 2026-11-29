/** Goals page with native disclosure navigation, typed progress, and accessible measurement history. */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Avatar, AvatarStack, Button, Checkbox, ConfirmDialog, Dialog, EmptyState, FilterChips, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular, IconGoalOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, Input, PageFrame, SkeletonRows, StatTile, Tag, Toast, Tooltip } from '@moonweaveai/dsh-client-ui-primitives'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import { failureKey, ownerId, targetValue, type GoalsTranslate } from './model.ts'
import type { GoalsKey } from './locales.ts'
import type { GoalsPort } from './port.ts'
import type {
  GoalsCheckIn, GoalsFirstKeyResult, GoalsKeyResult, GoalsMember, GoalsMemberRef, GoalsNode, GoalsProject, GoalsUpdateRequest, GoalsView,
} from './types.ts'
import css from './Goals.module.css'

const STATES = ['draft', 'active', 'achieved', 'dropped'] as const
const CONFIDENCES = ['on-track', 'at-risk', 'off-track'] as const
const DAY_MS = 86_400_000
/** Longest description the objective service stores, in characters. */
const DESCRIPTION_MAX = 2000

const FILTERS = ['all', ...CONFIDENCES, 'mine', 'agent', 'unavailable'] as const
type GoalFilter = typeof FILTERS[number]

type Dialog =
  | { readonly kind: 'objective' }
  | { readonly kind: 'result'; readonly objectiveId: string }
  | { readonly kind: 'checkIn'; readonly result: GoalsKeyResult }
  | { readonly kind: 'edit'; readonly node: GoalsNode }
  | { readonly kind: 'remove'; readonly node: GoalsNode }
  | { readonly kind: 'removeResult'; readonly result: GoalsKeyResult }
  | { readonly kind: 'moveResult'; readonly result: GoalsKeyResult; readonly direction: 'up' | 'down' }
  | { readonly kind: 'restore'; readonly node: GoalsNode }
  | { readonly kind: 'archive'; readonly node: GoalsNode }
  | { readonly kind: 'post'; readonly node: GoalsNode }
  | { readonly kind: 'publishCheckIn'; readonly id: string }
  | { readonly kind: 'removeCheckIn'; readonly id: string }

/** Actions that run from a card and report a failure on the page instead of in a form. */
const PAGE_ACTIONS: readonly Dialog['kind'][] = ['restore', 'archive', 'publishCheckIn', 'removeCheckIn', 'moveResult']

function filterTree(nodes: readonly GoalsNode[], filter: GoalFilter, viewer: string | undefined): GoalsNode[] {
  if (filter === 'all') return [...nodes]
  return nodes.flatMap((node) => {
    const matches = filter === 'mine' ? node.owner.kind === 'human' && node.owner.principal === viewer
      : filter === 'agent' ? node.owner.kind === 'agent'
        : filter === 'unavailable' ? node.keyResults.some(result => result.state !== 'ok') : node.confidence === filter
    const children = filterTree(node.children, filter, viewer)
    return matches || children.length > 0 ? [{ ...node, children }] : []
  })
}

/** Port injected by the registration owner. */
export interface GoalsInjected {
  readonly port: GoalsPort
  /** BCP 47 tag of the active product locale for dates; the environment default when absent. */
  readonly locale?: string | undefined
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
export function Goals({ port, t, locale, longListThreshold, accessSignal }: GoalsProps): ReactNode {
  const formId = useId()
  const threshold = resolveLongListThreshold(longListThreshold)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [filter, setFilter] = useState<GoalFilter>('all')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [undo, setUndo] = useState<GoalsNode | null>(null)
  const [restoreError, setRestoreError] = useState<GoalsKey | null>(null)
  const [nextEdit, setNextEdit] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [addingResult, setAddingResult] = useState(false)
  const [resultError, setResultError] = useState<GoalsKey | null>(null)
  const [error, setError] = useState<GoalsKey | null>(null)
  /** Owner picked in the open goal form; null until changed. */
  const [pickedOwner, setPickedOwner] = useState<string | null>(null)
  const mutation = useRef<AbortController | null>(null)
  useEffect(() => () => mutation.current?.abort(), [port, accessSignal])
  const open = (next: Dialog): void => {
    setError(null)
    setPickedOwner(null)
    setResultError(null)
    setAddingResult(next.kind === 'edit')
    setDialog(next)
  }
  const submit = async (data?: FormData, choice = dialog): Promise<void> => {
    if (choice === null || mutation.current !== null || accessSignal?.aborted === true) return
    const str = (field: string): string => {
      const value = data?.get(field)
      return typeof value === 'string' ? value.trim() : ''
    }
    const members = (): readonly GoalsMemberRef[] | undefined => data?.has(PARTICIPANTS_OFFERED) === true
      ? data.getAll('participant').map(value => parseMemberKey(value as string)) : undefined
    const linked = (): readonly string[] | undefined => data?.has(PROJECTS_OFFERED) === true
      ? data.getAll('project').map(value => value as string) : undefined
    const controller = new AbortController()
    mutation.current = controller
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setSaving(true)
    setError(null)
    setRestoreError(null)
    const inlineResult = choice.kind === 'result' && dialog?.kind === 'edit'
    const report = PAGE_ACTIONS.includes(choice.kind) ? setRestoreError : inlineResult ? setResultError : setError
    if (inlineResult) setResultError(null)
    try {
      const result = await sendGoalMutation(port, choice, str, members(), linked(), signal)
      if (signal.aborted) return
      /* v8 ignore next -- every offered control has its port command, so a missing one is not reachable here. */
      if (result === undefined || !result.ok) {
        report(result === undefined ? 'error.generic' : failureKey(result.error))
        return
      }
      if (inlineResult) setAddingResult(false)
      else if (!PAGE_ACTIONS.includes(choice.kind)) setDialog(null)
      if (choice.kind === 'objective' && 'id' in result.value && str('firstTitle') === '') setNextEdit(result.value.id)
      if (choice.kind === 'archive') setUndo(choice.node)
      if (choice.kind === 'restore') setUndo(null)
      setFilter('all')
      setAttempt(value => value + 1)
    } catch {
      if (!signal.aborted) report('error.generic')
    } finally {
      mutation.current = null
      setSaving(false)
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
  useEffect(() => {
    if (nextEdit === null || load.status !== 'ready' || load.busy) return
    const created = load.view.roots.find(node => node.id === nextEdit)
    if (created === undefined) return
    setNextEdit(null)
    if (created.owner.kind === 'human' && created.owner.principal === load.view.viewer && port.updateObjective !== undefined) {
      setAddingResult(true)
      setDialog({ kind: 'edit', node: created })
    }
  }, [load, nextEdit, port.updateObjective])
  const reload = (): void => { setAttempt(value => value + 1) }
  if (load.status === 'loading') {
    /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
    return <PageFrame title={t('panel')} className={css.page ?? ''}><SkeletonRows rows={3} label={t('loading')} /></PageFrame>
  }
  const edited = dialog?.kind === 'edit' && load.status === 'ready'
    ? findObjective(load.view.roots, dialog.node.id) : undefined
  const roots = load.status === 'ready' ? filterTree(load.view.roots, filter, load.view.viewer) : []
  const canCreate = load.status === 'ready' && load.view.canCreate === true && port.createObjective !== undefined
  const edit = load.status !== 'ready' || load.view.canCreate !== true ? undefined : {
    viewer: load.view.viewer,
    onEdit: port.updateObjective === undefined ? undefined : (node: GoalsNode) => { open({ kind: 'edit', node }) },
    onRemove: port.removeObjective === undefined ? undefined : (node: GoalsNode) => { open({ kind: 'remove', node }) },
    onArchive: port.setArchived === undefined ? undefined : (node: GoalsNode) => { void submit(undefined, { kind: 'archive', node }) },
    onPost: port.postCheckIn === undefined ? undefined : (node: GoalsNode) => { open({ kind: 'post', node }) },
    onPublish: port.publishCheckIn === undefined ? undefined : (id: string) => { void submit(undefined, { kind: 'publishCheckIn', id }) },
    onDeleteCheckIn: port.removeCheckIn === undefined ? undefined : (id: string) => { void submit(undefined, { kind: 'removeCheckIn', id }) },
    onRestore: port.setArchived === undefined ? undefined : (node: GoalsNode) => { void submit(undefined, { kind: 'restore', node }) },
    onAdd: port.addKeyResult === undefined ? undefined : (objectiveId: string) => { open({ kind: 'result', objectiveId }) },
    onRemoveResult: port.removeKeyResult === undefined ? undefined : (result: GoalsKeyResult) => { open({ kind: 'removeResult', result }) },
    onMoveResult: port.moveKeyResult === undefined ? undefined
      : (result: GoalsKeyResult, direction: 'up' | 'down') => { void submit(undefined, { kind: 'moveResult', result, direction }) },
    onMeasure: port.checkIn === undefined ? undefined : (result: GoalsKeyResult) => { open({ kind: 'checkIn', result }) },
  }
  return (
    <PageFrame title={t('panel')}
      /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
      className={css.page ?? ''}
      subtitle={load.status === 'ready' ? t(load.view.roots.length === 1 ? 'subtitle.one' : 'subtitle', { count: load.view.roots.length }) : null}
      actions={<div className={css.headerActions}>
        <Button variant="ghost" size="sm" onClick={reload} disabled={load.busy}>{t('refresh')}</Button>
        {!canCreate ? null : <Button variant="primary" onClick={() => { open({ kind: 'objective' }) }} icon={<IconPlusOutlineRegular size={14} />}>
          {t('newObjective')}</Button>}
      </div>}>
      {load.failure === undefined ? null : (
        <div className={css.notice}>
          <p role="alert">{t(load.failure)}</p>
          <Button variant="outline" size="sm" onClick={reload} disabled={load.busy}>{t('retry')}</Button>
        </div>
      )}
      {load.status !== 'ready' ? null : (
        <>
          {load.view.roots.length === 0 ? null : <GoalsSummary summary={load.view.summary} t={t} />}
          {load.view.roots.length > 0 ? <FilterChips className={css.filters} ariaLabel={t('filter.label')} value={[filter]}
            onChange={(next) => { setFilter(FILTERS.find(item => item === next[0]) ?? 'all') }}
            options={FILTERS.filter(item => item !== 'mine' || load.view.viewer !== undefined).map(item => ({
              id: item, label: t(`filter.${item}`), count: filterTree(load.view.roots, item, load.view.viewer).length,
            }))} /> : null}
          {roots.length === 0 ? <EmptyState
            /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
            className={css.empty ?? ''} icon={<IconGoalOutlineRegular size={20} />}
            title={t(filter === 'all' ? 'empty' : 'emptyFiltered')}
            action={filter !== 'all' ? <Button size="sm" variant="outline" onClick={() => { setFilter('all') }}>{t('clearFilter')}</Button>
              : !canCreate ? null : <Button size="sm" variant="primary" onClick={() => { open({ kind: 'objective' }) }}>{t('newObjective')}</Button>} /> : (
            <ul className={css.tree} aria-label={t('tree')} data-long={longAttribute(roots.length, threshold)}>
              {roots.map(node => <Objective key={node.id} node={node} t={t} locale={locale} edit={edit} />)}
            </ul>
          )}
          {load.view.archived.length === 0 ? null : <details className={css.archived}>
            <summary>{t('archived.group', { count: load.view.archived.length })}</summary>
            <ul className={css.archivedList}>
              {load.view.archived.map(node => <li key={node.id}>
                <span>{node.title}</span>
                {edit?.onRestore === undefined ? null : <Button size="sm" variant="outline" icon={<IconArchiveOffOutlineRegular size={14} />}
                  disabled={saving} onClick={() => { edit.onRestore?.(node) }}>{t('restoreObjective')}</Button>}
              </li>)}
            </ul>
          </details>}
        </>
      )}
      {restoreError === null ? null : <p role="alert" className={css.warning}>{t(restoreError)}</p>}
      {undo === null ? null : <Toast tone="success" text={t('archiveObjective.done')} holdMs={8000}
        actions={[{ label: t('undo'), onClick: () => { void submit(undefined, { kind: 'restore', node: undo }) } }]}
        onDone={() => { setUndo(null) }} />}
      {dialog === null ? null : dialog.kind === 'remove' || dialog.kind === 'removeResult' ? (
        <ConfirmDialog title={t(dialogTitle(dialog))} confirmLabel={t(dialogTitle(dialog))} cancelLabel={t('cancel')}
          closeLabel={t('cancel')} onClose={() => { if (!saving) setDialog(null) }}
          onConfirm={() => { if (!saving) void submit() }}>
          {dialog.kind === 'remove' ? t('removeObjectiveBody', { title: dialog.node.title })
            : t('removeResultBody', { title: dialog.result.title })}
        </ConfirmDialog>
      ) : (
        <Dialog title={t(dialogTitle(dialog))} closeLabel={t('cancel')} size={dialog.kind === 'objective' || dialog.kind === 'edit' ? 'lg' : 'md'}
          {...(dialog.kind === 'objective' ? { description: t('newDescription') }
            : dialog.kind === 'checkIn' ? { description: dialog.result.title }
              : dialog.kind === 'post' ? { description: dialog.node.title } : {})}
          onSubmit={() => { (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit() }}
          footer={<>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => { setDialog(null) }}>{t('cancel')}</Button>
            <Button type="submit" form={formId} variant="primary" disabled={saving}>{t('save')}</Button>
          </>} onClose={() => { if (!saving) setDialog(null) }}>
          <><form id={formId} key={dialog.kind} className={css.editForm}
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault()
              void submit(new FormData(event.currentTarget))
            }}>
            {dialog.kind === 'checkIn' ? <label>{t('checkInValue')}
              {dialog.result.target.kind === 'boolean' ? <select name="value" defaultValue={String(dialog.result.current)}>
                <option value="0">{t('value.false')}</option><option value="1">{t('value.true')}</option>
              </select> : <Input name="value" type="number" step="any" required defaultValue={dialog.result.current} data-autofocus />}</label>
              : dialog.kind === 'post' ? <CheckInFields node={dialog.node} t={t} />
                : <label>{t('titleField')}<Input name="title" maxLength={200} required data-autofocus
                  defaultValue={dialog.kind === 'edit' ? dialog.node.title : undefined} /></label>}
            {dialog.kind === 'objective' || dialog.kind === 'edit' ? <label>{t('descriptionField')}
              <textarea name="description" rows={3} maxLength={DESCRIPTION_MAX} placeholder={t('descriptionPlaceholder')}
                defaultValue={dialog.kind === 'edit' ? dialog.node.description : undefined} /></label> : null}
            {dialog.kind === 'checkIn' ? <label>{t('checkInNote')}<Input name="note" maxLength={1000} /></label> : null}
            {(dialog.kind === 'objective' || dialog.kind === 'edit') && load.status === 'ready'
            && load.view.ownerChoices !== undefined && load.view.ownerChoices.length > 0 ? (
                <label>{t('ownerField')}<select name="ownerId" defaultValue={dialog.kind === 'edit' && dialog.node.owner.kind === 'human'
                  ? dialog.node.owner.principal : load.view.viewer} onChange={(event) => { setPickedOwner(event.target.value) }}>
                  {load.view.ownerChoices.map(owner => <option key={owner.id} value={owner.id}>{owner.name}</option>)}
                </select></label>
              ) : null}
            {(dialog.kind === 'objective' || dialog.kind === 'edit') && load.status === 'ready'
            && load.view.participantChoices !== undefined ? (
                <ParticipantFields choices={load.view.participantChoices} node={dialog.kind === 'edit' ? dialog.node : undefined}
                  owner={formOwner(pickedOwner, dialog.kind === 'edit' ? dialog.node : undefined, load.view.viewer)} t={t} />
              ) : null}
            {(dialog.kind === 'objective' || dialog.kind === 'edit') && load.status === 'ready'
            && load.view.projectChoices !== undefined ? (
                <ProjectFields choices={load.view.projectChoices} node={dialog.kind === 'edit' ? dialog.node : undefined} t={t} />
              ) : null}
            {dialog.kind === 'objective' || dialog.kind === 'edit' ? <div className={css.objectiveMetadata}>
              <PeriodFields period={dialog.kind === 'edit' ? dialog.node.period : undefined} t={t} />
              {dialog.kind === 'edit' ? <label>{t('confidenceField')}<select name="confidence" defaultValue={dialog.node.confidence ?? ''}>
                <option value="">{t('confidence.none')}</option>
                {CONFIDENCES.map(confidence => <option key={confidence} value={confidence}>{t(`filter.${confidence}`)}</option>)}
              </select></label> : null}
            </div> : null}
            {dialog.kind === 'edit' ? <label>{t('stateField')}<select name="state" defaultValue={dialog.node.state}>
              {STATES.map(state => <option key={state} value={state}>{t(`state.${state}`)}</option>)}
            </select></label> : null}
            {dialog.kind === 'result' ? <ResultSourceFields t={t} /> : null}
            {dialog.kind === 'objective' ? <fieldset className={css.firstResult}>
              <legend>{t('firstResult')}</legend>
              <p>{t('firstResult.hint')}</p>
              <label>{t('resultTitle')}<Input name="firstTitle" maxLength={200} /></label>
              <ResultSourceFields t={t} required={false} />
            </fieldset> : null}
            {error === null ? null : <p className={css.warning} role="alert">{t(error)}</p>}
          </form>
          {dialog.kind === 'edit' && edited !== undefined ? <section className={css.editResults}>
            <h3>{t('results')}</h3>
            {edited.keyResults.length === 0 ? <p>{t('noResults')}</p> : <ul className={css.results}>
              {edited.keyResults.map((result, index) => <KeyResult key={result.id} result={result} t={t}
                onMeasure={edit?.onMeasure} onRemove={edit?.onRemoveResult} locale={locale}
                onMove={edit?.onMoveResult} first={index === 0} last={index === edited.keyResults.length - 1} />)}
            </ul>}
            {edit?.onAdd === undefined ? null : addingResult ? <form className={css.editForm} onSubmit={(event) => {
              event.preventDefault()
              void submit(new FormData(event.currentTarget), { kind: 'result', objectiveId: edited.id })
            }}>
              <label>{t('resultTitle')}<Input name="title" maxLength={200} required /></label>
              <ResultSourceFields t={t} />
              {resultError === null ? null : <p className={css.warning} role="alert">{t(resultError)}</p>}
              <div className={css.resultActions}>
                <Button disabled={saving} onClick={() => { setAddingResult(false); setResultError(null) }}>{t('cancel')}</Button>
                <Button type="submit" variant="outline" disabled={saving} icon={<IconPlusOutlineRegular size={14} />}>{t('newResult')}</Button>
              </div>
            </form> : <Button variant="outline" icon={<IconPlusOutlineRegular size={14} />} disabled={saving}
              onClick={() => { setAddingResult(true) }}>{t('newResult')}</Button>}
          </section> : null}
          </>
        </Dialog>
      )}
    </PageFrame>
  )
}

function dialogTitle(dialog: Dialog | null): GoalsKey {
  switch (dialog?.kind) {
    case 'post': return 'checkIns.post'
    case 'result': return 'newResult'
    case 'checkIn': return 'checkIn'
    case 'edit': return 'editObjective'
    case 'remove': return 'removeObjective'
    case 'removeResult': return 'removeResult'
    case 'moveResult': return 'moveResultUp'
    default: return 'newObjective'
  }
}

function sendGoalMutation(port: GoalsPort, dialog: Dialog, field: (name: string) => string,
  participants: readonly GoalsMemberRef[] | undefined, projectIds: readonly string[] | undefined, signal: AbortSignal) {
  const ownerId = field('ownerId')
  const confidence = CONFIDENCES.find(value => value === field('confidence'))
  switch (dialog.kind) {
    case 'objective': {
      const firstTitle = field('firstTitle')
      const description = field('description')
      return port.createObjective?.({
        title: field('title'),
        ...(description === '' ? {} : { description }),
        ...(firstTitle === '' ? {} : { keyResult: resultFields(field, firstTitle) }),
        startsAt: new Date(`${field('startDate')}T00:00:00`).getTime(),
        endsAt: new Date(`${field('endDate')}T23:59:59.999`).getTime(),
        ...(ownerId === '' ? {} : { ownerId }),
        confidence: 'on-track',
        ...(participants === undefined || participants.length === 0 ? {} : { participants }),
        ...(projectIds === undefined || projectIds.length === 0 ? {} : { projectIds }),
      }, signal)
    }
    case 'result': return port.addKeyResult?.({ objectiveId: dialog.objectiveId, ...resultFields(field, field('title')) }, signal)
    case 'post': {
      const confidence = CONFIDENCES.find(value => value === field('confidence')) ?? 'on-track'
      return port.postCheckIn?.({ objectiveId: dialog.node.id, text: field('text'), confidence }, signal)
    }
    case 'publishCheckIn': return port.publishCheckIn?.({ checkInId: dialog.id }, signal)
    case 'removeCheckIn': return port.removeCheckIn?.({ checkInId: dialog.id }, signal)
    case 'archive': return port.setArchived?.({ objectiveId: dialog.node.id, archived: true }, signal)
    case 'checkIn': {
      const note = field('note')
      return port.checkIn?.({ resultId: dialog.result.id, value: Number(field('value')), ...(note === '' ? {} : { note }) }, signal)
    }
    case 'edit': {
      const state = STATES.find(value => value === field('state'))
      const update: GoalsUpdateRequest = {
        objectiveId: dialog.node.id, title: field('title'), ...(state === undefined ? {} : { state }),
        ...(field('description') === (dialog.node.description ?? '') ? {} : { description: field('description') === '' ? null : field('description') }),
        ...(dialog.node.period !== undefined && field('startDate') === inputDate(new Date(dialog.node.period.startsAt)) ? {}
          : { startsAt: new Date(`${field('startDate')}T00:00:00`).getTime() }),
        ...(dialog.node.period !== undefined && field('endDate') === inputDate(new Date(dialog.node.period.endsAt)) ? {}
          : { endsAt: new Date(`${field('endDate')}T23:59:59.999`).getTime() }),
        ...(ownerId === '' || (dialog.node.owner.kind === 'human' && dialog.node.owner.principal === ownerId) ? {} : { ownerId }),
        confidence: confidence ?? null,
        ...(participants === undefined || sameMembers(participants, dialog.node.participants ?? []) ? {} : { participants }),
        ...(projectIds === undefined || sameIds(projectIds, (dialog.node.projects ?? []).map(project => project.id)) ? {} : { projectIds }),
      }
      return port.updateObjective?.(update, signal)
    }
    case 'removeResult': return port.removeKeyResult?.({ resultId: dialog.result.id }, signal)
    case 'moveResult': return port.moveKeyResult?.({ resultId: dialog.result.id, direction: dialog.direction }, signal)
    case 'remove': return port.removeObjective?.({ objectiveId: dialog.node.id }, signal)
    case 'restore': return port.setArchived?.({ objectiveId: dialog.node.id, archived: false }, signal)
  }
}

/** The key result fields of a form, from its title and the measurement source fields. */
function resultFields(field: (name: string) => string, title: string): GoalsFirstKeyResult {
  if (field('source') === 'shared-task-rate') return { title, source: 'shared-task-rate' }
  return { title, start: Number(field('start')), goal: Number(field('goal')), unit: field('unit') }
}

type GoalEditing = {
  readonly viewer: string | undefined
  readonly onArchive: ((node: GoalsNode) => void) | undefined
  readonly onPost: ((node: GoalsNode) => void) | undefined
  readonly onPublish: ((id: string) => void) | undefined
  readonly onDeleteCheckIn: ((id: string) => void) | undefined
  readonly onRestore: ((node: GoalsNode) => void) | undefined
  readonly onEdit: ((node: GoalsNode) => void) | undefined
  readonly onRemove: ((node: GoalsNode) => void) | undefined
  readonly onAdd: ((objectiveId: string) => void) | undefined
  readonly onRemoveResult: ((result: GoalsKeyResult) => void) | undefined
  readonly onMeasure: ((result: GoalsKeyResult) => void) | undefined
  readonly onMoveResult: ((result: GoalsKeyResult, direction: 'up' | 'down') => void) | undefined
}

function Objective({ node, t, locale, edit }: {
  readonly node: GoalsNode
  readonly t: GoalsTranslate
  readonly locale: string | undefined
  readonly edit: GoalEditing | undefined
}): ReactNode {
  const owns = node.owner.kind === 'human' && node.owner.principal === edit?.viewer &&
    (node.state === 'active' || node.state === 'draft')
  const add = owns ? edit.onAdd : undefined
  const update = owns ? edit.onEdit : undefined
  const remove = owns ? edit.onRemove : undefined
  const archive = owns ? edit.onArchive : undefined
  const id = ownerId(node.owner)
  const owner = node.ownerName ?? t(`owner.${node.owner.kind}`, { id })
  return (
    <li className={css.node} data-confidence={node.confidence}>
      <details open>
        <summary className={css.summary}>
          <IconChevronRightOutlineRegular size={14} className={css.chevron} />
          <span className={css.objectiveMain}>
            <span className={css.title}>{node.title}</span>
            <CardMeta node={node} owner={owner} locale={locale} t={t} />
          </span>
          {node.confidence === undefined ? <Tag tone={node.state === 'achieved' ? 'success' : node.state === 'active' ? 'info' : 'neutral'}>{t(`state.${node.state}`)}</Tag>
            : <Tag tone={node.confidence === 'on-track' ? 'success' : node.confidence === 'at-risk' ? 'warning' : 'danger'}>{t(`filter.${node.confidence}`)}</Tag>}
          <Progress title={node.title} value={node.progress} t={t} />
        </summary>
        <div className={css.body}>
          {node.description === undefined ? null : <p className={css.description}>{node.description}</p>}
          {node.keyResults.length === 0 ? <p>{t('noResults')}</p> : (
            <ul className={css.results}>
              {node.keyResults.map((result, index) => (
                <KeyResult
                  key={result.id}
                  result={result}
                  t={t}
                  locale={locale}
                  onMeasure={edit?.onMeasure}
                  onRemove={edit?.onRemoveResult}
                  onMove={edit?.onMoveResult}
                  first={index === 0}
                  last={index === node.keyResults.length - 1}
                />
              ))}
            </ul>
          )}
          <p className={css.weighted}>{node.keyResults.length === 0 ? t('progress.none') : t('progress.weighted', { count: node.keyResults.length })}</p>
          <CheckIns node={node} t={t} locale={locale} edit={edit} />
          {add === undefined && update === undefined && remove === undefined && archive === undefined ? null
            : <div className={css.objectiveActions}>
              {add === undefined ? null : <Button size="sm" variant="ghost"
              /* v8 ignore next -- the CSS-module class is always defined in a built stylesheet. */
                className={css.addResult ?? ''}
                icon={<IconPlusOutlineRegular size={14} />} onClick={() => { add(node.id) }}>{t('newResult')}</Button>}
              {update === undefined ? null : <Button size="sm" variant="ghost" onClick={() => { update(node) }}>{t('editObjective')}</Button>}
              {archive === undefined ? null : <Tooltip label={t('archiveObjective')} portal>
                <Button size="sm" variant="ghost" aria-label={t('archiveObjective')} icon={<IconArchiveOutlineRegular size={14} />}
                  onClick={() => { archive(node) }} />
              </Tooltip>}
              {remove === undefined ? null : <Tooltip label={t('removeObjective')} portal>
                <Button size="sm" variant="ghost" aria-label={t('removeObjective')} icon={<IconTrashOutlineRegular size={14} />}
                  onClick={() => { remove(node) }} />
              </Tooltip>}
            </div>}
          {node.children.length === 0 ? null : (
            <ul className={css.tree}>
              {node.children.map(child => <Objective key={child.id} node={child} t={t} locale={locale} edit={edit} />)}
            </ul>
          )}
        </div>
      </details>
    </li>
  )
}

/** Check-ins shown before the earlier ones are collapsed. */
const SHOWN_CHECK_INS = 1

function CheckIns({ node, t, locale, edit }: {
  readonly node: GoalsNode
  readonly t: GoalsTranslate
  readonly locale: string | undefined
  readonly edit: GoalEditing | undefined
}): ReactNode {
  const [all, setAll] = useState(false)
  const post = node.canCheckIn === true ? edit?.onPost : undefined
  if (node.checkIns.length === 0 && post === undefined) return null
  const row = (checkIn: GoalsCheckIn): ReactNode => (
    <li key={checkIn.id} className={css.checkIn} data-draft={checkIn.draft === true ? 'true' : undefined}>
      <div className={css.checkInHead}>
        <Avatar kind={checkIn.author.kind} name={checkIn.author.name} size={20} />
        <span>{checkIn.author.kind === 'agent' ? t('checkIn.agent', { name: checkIn.author.name }) : checkIn.author.name}</span>
        {checkIn.draft === true ? <Tag tone="warning">{t('checkIn.draft')}</Tag>
          : <Tag tone={checkIn.confidence === 'on-track' ? 'success' : checkIn.confidence === 'at-risk' ? 'warning' : 'danger'}>
            {t(`filter.${checkIn.confidence}`)}</Tag>}
        <span className={css.checkInTime}>{new Date(checkIn.at).toLocaleString(locale)}</span>
      </div>
      <p>{checkIn.text}</p>
      {checkIn.publishable === true || checkIn.removable === true ? <div className={css.checkInActions}>
        {checkIn.publishable === true && edit?.onPublish !== undefined
          ? <Button size="sm" variant="primary" onClick={() => { edit.onPublish?.(checkIn.id) }}>{t('checkIn.publish')}</Button> : null}
        {checkIn.removable === true && edit?.onDeleteCheckIn !== undefined
          ? <Button size="sm" variant="ghost" onClick={() => { edit.onDeleteCheckIn?.(checkIn.id) }}>
            {t(checkIn.draft === true ? 'checkIn.discard' : 'checkIn.delete')}</Button> : null}
      </div> : null}
    </li>
  )
  const earlier = node.checkIns.slice(SHOWN_CHECK_INS)
  return (
    <section className={css.checkIns} aria-label={t('checkIns')}>
      <div className={css.checkInsHead}>
        <h3>{t('checkIns')}</h3>
        {post === undefined ? null : <Button size="sm" variant="outline" onClick={() => { post(node) }}>{t('checkIns.post')}</Button>}
      </div>
      {node.checkIns.length === 0 ? <p>{t('checkIns.empty')}</p> : <ul className={css.checkInList}>
        {node.checkIns.slice(0, SHOWN_CHECK_INS).map(row)}
        {all ? earlier.map(row) : null}
      </ul>}
      {earlier.length === 0 ? null : <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => { setAll(value => !value) }}>
        {all ? t('checkIns.hide') : t('checkIns.older', { count: earlier.length })}</Button>}
    </section>
  )
}

/** Confidence and text of a new check-in; confidence starts at the objective's current assessment. */
function CheckInFields({ node, t }: { readonly node: GoalsNode; readonly t: GoalsTranslate }): ReactNode {
  return <>
    <label>{t('checkIn.text')}<textarea name="text" rows={4} maxLength={1000} required data-autofocus /></label>
    <label>{t('checkIn.confidence')}<select name="confidence" defaultValue={node.confidence ?? 'on-track'}>
      {CONFIDENCES.map(confidence => <option key={confidence} value={confidence}>{t(`filter.${confidence}`)}</option>)}
    </select></label>
  </>
}

const PARTICIPANTS_OFFERED = 'participantsOffered'
const PROJECTS_OFFERED = 'projectsOffered'
/** Contributor avatars shown on a card before the overflow count. */
const SHOWN_CONTRIBUTORS = 5

function memberKey(member: GoalsMemberRef): string {
  return `${member.kind}:${member.id}`
}

function parseMemberKey(key: string): GoalsMemberRef {
  const split = key.indexOf(':')
  return { kind: key.slice(0, split) === 'agent' ? 'agent' : 'human', id: key.slice(split + 1) }
}

function sameMembers(a: readonly GoalsMemberRef[], b: readonly GoalsMemberRef[]): boolean {
  const keys = new Set(b.map(memberKey))
  return a.length === b.length && a.every(member => keys.has(memberKey(member)))
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const keys = new Set(b)
  return a.length === b.length && a.every(id => keys.has(id))
}

function CardMeta({ node, owner, locale, t }: {
  readonly node: GoalsNode
  readonly owner: string
  readonly locale: string | undefined
  readonly t: GoalsTranslate
}): ReactNode {
  const contributors = (node.participants ?? []).map(member => ({
    kind: member.kind, name: member.former === true ? t('participants.former', { name: member.name }) : member.name,
  }))
  const days = node.period === undefined ? 0 : Math.ceil((node.period.endsAt - Date.now()) / DAY_MS)
  return (
    <span className={css.owner}>
      <span className={css.metaGroup}><span className={css.metaLabel}>{t('card.owner')}</span>
        <Avatar kind={node.owner.kind === 'agent' ? 'agent' : 'human'} name={owner} size={20} /><span>{owner}</span></span>
      {contributors.length === 0 ? null : <span className={css.metaGroup}><span className={css.metaLabel}>{t('card.contributors')}</span>
        <AvatarStack people={contributors} size={20} max={SHOWN_CONTRIBUTORS} /><span className={css.count}>{contributors.length}</span>
      </span>}
      {node.period === undefined ? null : <>
        <span>{new Date(node.period.startsAt).toLocaleDateString(locale)} – {new Date(node.period.endsAt).toLocaleDateString(locale)}</span>
        <span className={days <= 0 ? css.warning : undefined}>{days <= 0 ? t('card.ended') : t(days === 1 ? 'card.daysLeft.one' : 'card.daysLeft', { days })}</span>
      </>}
      {node.projects === undefined ? null : <span className={css.metaGroup}><span className={css.metaLabel}>{t('card.projects')}</span>
        {node.projects.map(project => <Tag key={project.id} tone="neutral">{project.title}{project.summary === undefined ? null : <>
          {' · '}{project.summary.status === 'archived' ? t('project.archived') : t('project.progress', { done: project.summary.done, total: project.summary.total })}
          {project.summary.leadName === undefined ? null : <> · {t('project.lead', { name: project.summary.leadName })}</>}</>}</Tag>)}</span>}
    </span>
  )
}

/** Member who owns the goal if the open form is saved now. */
function formOwner(picked: string | null, node: GoalsNode | undefined, viewer: string | undefined): GoalsMemberRef {
  // Only a goal the viewing person owns opens for editing, so the owner is always a person.
  return { kind: 'human', id: picked ?? (node === undefined ? viewer ?? '' : ownerId(node.owner)) }
}

/** Contributor checkboxes. The owner is not offered, and the objective service drops it from a saved list. */
function ParticipantFields({ choices, node, owner, t }: {
  readonly choices: readonly GoalsMember[]
  readonly node: GoalsNode | undefined
  readonly owner: GoalsMemberRef
  readonly t: GoalsTranslate
}): ReactNode {
  const listed = new Set(choices.map(memberKey))
  const stored = node?.participants ?? []
  const rows = [
    ...choices.filter(choice => memberKey(choice) !== memberKey(owner)),
    ...stored.filter(member => !listed.has(memberKey(member))),
  ]
  const [selected, setSelected] = useState(() => new Set(stored.map(memberKey)))
  const label = (member: GoalsMember): string => {
    const name = member.kind === 'agent' ? t('participants.agent', { name: member.name }) : member.name
    return listed.has(memberKey(member)) ? name : t('participants.former', { name })
  }
  return (
    <fieldset className={css.participants}>
      <legend>{t('participantsField')}</legend>
      <input type="hidden" name={PARTICIPANTS_OFFERED} value="yes" />
      {[...selected].map(key => <input key={key} type="hidden" name="participant" value={key} />)}
      {rows.length === 0 ? <p>{t('participants.none')}</p> : rows.map((member) => {
        const key = memberKey(member)
        return <Checkbox key={key} label={label(member)} checked={selected.has(key)} onChange={(checked) => {
          setSelected((current) => {
            const next = new Set(current)
            if (checked) next.add(key)
            else next.delete(key)
            return next
          })
        }} />
      })}
    </fieldset>
  )
}

/** Project checkboxes. Linked projects the viewer cannot read are not offered and stay linked. */
function ProjectFields({ choices, node, t }: {
  readonly choices: readonly GoalsProject[]
  readonly node: GoalsNode | undefined
  readonly t: GoalsTranslate
}): ReactNode {
  const [selected, setSelected] = useState(() => new Set((node?.projects ?? []).map(project => project.id)))
  return (
    <fieldset className={css.participants}>
      <legend>{t('projectsField')}</legend>
      <input type="hidden" name={PROJECTS_OFFERED} value="yes" />
      {[...selected].map(id => <input key={id} type="hidden" name="project" value={id} />)}
      {choices.length === 0 ? <p>{t('projects.none')}</p> : choices.map(project => (
        <Checkbox key={project.id} label={project.title} checked={selected.has(project.id)} onChange={(checked) => {
          setSelected((current) => {
            const next = new Set(current)
            if (checked) next.add(project.id)
            else next.delete(project.id)
            return next
          })
        }} />
      ))}
    </fieldset>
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

function KeyResult({ result, t, locale, onMeasure, onRemove, onMove, first, last }: {
  readonly result: GoalsKeyResult
  readonly t: GoalsTranslate
  readonly locale: string | undefined
  readonly onMeasure: GoalEditing['onMeasure']
  readonly onRemove: GoalEditing['onRemoveResult']
  readonly onMove: GoalEditing['onMoveResult']
  /** Whether this is the first of its objective's key results. */
  readonly first: boolean
  /** Whether this is the last of its objective's key results. */
  readonly last: boolean
}): ReactNode {
  return (
    <li className={css.result}>
      <div className={css.resultHeader}>
        <h3>{result.title}</h3>
        <p>{targetValue(result, t)}{result.measurementSource === undefined ? null : <> · {t(`source.${result.measurementSource}`)}</>}
          {' · '}{t('weight', { weight: result.weight })}</p>
      </div>
      <div className={css.resultMetrics}>
        <Progress title={result.title} value={result.progress} t={t} />
        {onMeasure === undefined || result.checkIn !== true ? null : <Tooltip label={t('checkIn')} portal>
          <Button size="sm" aria-label={t('checkIn')} icon={<IconCheckOutlineRegular size={14} />} onClick={() => { onMeasure(result) }} />
        </Tooltip>}
        {onMove === undefined || result.movable !== true ? null : (
          <>
            <Tooltip label={t('moveResultUp')} portal>
              <Button size="sm" aria-label={t('moveResultUp')} disabled={first} icon={<IconChevronUpOutlineRegular size={14} />}
                onClick={() => { onMove(result, 'up') }} />
            </Tooltip>
            <Tooltip label={t('moveResultDown')} portal>
              <Button size="sm" aria-label={t('moveResultDown')} disabled={last} icon={<IconChevronDownOutlineRegular size={14} />}
                onClick={() => { onMove(result, 'down') }} />
            </Tooltip>
          </>
        )}
        {onRemove === undefined || result.removable !== true ? null : <Tooltip label={t('removeResult')} portal>
          <Button size="sm" aria-label={t('removeResult')} icon={<IconTrashOutlineRegular size={14} />} onClick={() => { onRemove(result) }} />
        </Tooltip>}
      </div>
      <p className={css.updated}>{result.updatedBy.by === 'binding'
        ? t('updatedBy.binding', { at: new Date(result.updatedBy.at).toLocaleString(locale) })
        : t('updatedBy', { name: result.updatedBy.by.name, at: new Date(result.updatedBy.at).toLocaleString(locale) })}</p>
      {result.state !== 'source-missing' ? null : <p className={css.warning}>{t('measurement.source-missing')}</p>}
      <details className={css.history}>
        <summary>{t('history', { title: result.title })}</summary>
        {result.history.length === 0 ? <p>{t('history.empty')}</p> : (
          <ol className={css.samples}>
            {result.history.map((point, index) => (
              <li key={index}>
                {t('history.sample', {
                  at: new Date(point.at).toLocaleString(locale), value: point.value, state: t(`measurement.${point.state}`),
                })}
                {point.note === undefined ? null : <p>{point.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  )
}

function findObjective(nodes: readonly GoalsNode[], id: string): GoalsNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node
    const nested = findObjective(node.children, id)
    if (nested !== undefined) return nested
  }
  return undefined
}

function ResultSourceFields({ t, required = true }: { readonly t: GoalsTranslate; readonly required?: boolean }): ReactNode {
  const [automatic, setAutomatic] = useState(false)
  return <>
    <fieldset className={css.resultSources}>
      <legend>{t('source.label')}</legend>
      <label><input name="source" type="radio" value="manual" checked={!automatic}
        onChange={() => { setAutomatic(false) }} />{t('source.manual')}</label>
      <label><input name="source" type="radio" value="shared-task-rate" checked={automatic}
        onChange={() => { setAutomatic(true) }} />{t('source.resolver')}</label>
    </fieldset>
    {automatic ? <p>{t('source.sharedTasks')}</p> : <>
      <div><label>{t('startValue')}<Input name="start" type="number" step="any" required={required} defaultValue={0} /></label>
        <label>{t('goalValue')}<Input name="goal" type="number" step="any" required={required} defaultValue={100} /></label></div>
      <label>{t('resultUnit')}<Input name="unit" maxLength={24} /></label>
    </>}
  </>
}

const PERIOD_DAYS = [30, 60, 90, 180] as const

function PeriodFields({ period, t }: { readonly period: GoalsNode['period']; readonly t: GoalsTranslate }): ReactNode {
  const [today] = useState(() => new Date())
  const [end, setEnd] = useState(period === undefined ? relativeDate(today, 90) : inputDate(new Date(period.endsAt)))
  const start = period === undefined ? inputDate(today) : inputDate(new Date(period.startsAt))
  const presets = PERIOD_DAYS.map(days => ({ days, end: relativeDate(today, days) }))
  const previousEnd = period === undefined ? undefined : inputDate(new Date(period.endsAt))
  return <div className={css.periodFields}>
    <label>{t('period.label')}
      <select value={end} onChange={(event) => { setEnd(event.target.value) }}>
        {previousEnd === undefined || presets.some(preset => preset.end === previousEnd) ? null : (
          <option value={previousEnd}>{previousEnd}</option>
        )}
        {presets.map(preset => <option key={preset.days} value={preset.end}>{t('period.days', { days: preset.days })}</option>)}
        <option value="custom">{t('period.custom')}</option>
      </select>
    </label>
    {end === 'custom' ? <div className={css.customDates}>
      <label>{t('startDate')}<Input name="startDate" type="date" required defaultValue={start} /></label>
      <label>{t('endDate')}<Input name="endDate" type="date" required defaultValue={previousEnd ?? relativeDate(today, 90)} /></label>
    </div> : <>
      <input name="startDate" type="hidden" value={start} />
      <input name="endDate" type="hidden" value={end} />
    </>}
  </div>
}

function relativeDate(today: Date, days: number): string {
  const value = new Date(today)
  value.setDate(value.getDate() + days)
  return inputDate(value)
}

function inputDate(value: Date): string {
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
}

function GoalsSummary({ summary, t }: { readonly summary: GoalsView['summary']; readonly t: GoalsTranslate }): ReactNode {
  return (
    <div className={css.summaryTiles}>
      <StatTile label={t('metrics.progress')} value={summary.progress === null ? '—' : t('progress', { percent: Math.round(summary.progress * 100) })} />
      <StatTile label={t('metrics.active')} value={summary.active} />
      <StatTile label={t('metrics.risk')} value={summary.atRisk} />
      <StatTile label={t('metrics.unmeasured')} value={summary.unmeasured} />
    </div>
  )
}
