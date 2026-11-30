/**
 * Lab-shaped view model of the work pages. The container derives it from the workspace store; components read it
 * through {@link useWork} and run actions through {@link useDo}. Titles and names reach components as `[text, text]`
 * pairs so the lab markup that picks a locale with `l()` runs unchanged, and day fields are offsets from today.
 * @module @moonweaveai/dsh-experimental-client-ui-work/projects/model
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { ConfirmDialog, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { ActivityFilter, ActivityId, ActivityPage } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { ReadResult, StoreResult, WorkspaceState } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { Translate } from '../locales.ts'
import { formatDay } from '../model.ts'

/** Text pair: the host stores one string, so both entries hold it. */
export type Bi = [string, string]
export type Id = string
export type Status = 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'
export type Prio = 0 | 1 | 2 | 3 | 4

/** A member or an agent, derived from ids until the people area serves its own kind. */
export interface Person { id: Id; kind: 'human' | 'agent'; name: Bi; status: 'active' | 'retired' | 'removed' | 'invited' }
export interface Task {
  id: Id
  title: Bi
  status: Status
  prio: Prio
  assignee: Id | null
  project: Id
  labels: Id[]
  start: number | null
  due: number | null
  est?: number | null
  blocked?: boolean
  blockedBy?: Id[]
  relates?: Id[]
  desc?: Bi
  subs?: { title: Bi; done: boolean }[]
  recurring?: boolean
  created: number
  milestone?: Id | null
  trashed?: boolean
  archived?: boolean
  by?: Id
  lastBy?: Id
  rev?: number
  canceledReason?: string
}
export interface Project { id: Id; name: Bi; lead: Id | null; members: Id[]; health: 'on' | 'risk' | 'off'; due: number; hue: string; status: 'active' | 'archived' | 'trashed'; description?: string | undefined; goal?: Bi; kr?: Bi }
export interface Label { id: Id; name: Bi; hue: string }
export interface Milestone { id: Id; project: Id; title: Bi; at: number }
export interface SavedView { id: Id; name: Bi; owner: Id; layout?: 'list' | 'board' | 'timeline' | 'calendar'; group?: string; filters?: Record<string, string[]>; q?: string }
export interface Block { id: Id; title: Bi; day: number; from: number; to: number; who: Id | null; kind: 'focus' | 'run' | 'meeting'; state?: 'planned' | 'running' | 'done' | 'canceled'; repeat?: 'weekly' | 'weekdays'; task?: Id; project?: Id; by?: Id; run?: Id }
export interface Comment { id: Id; on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: Id }; by: Id; text: string; at: number; resolved?: boolean }
export interface Attachment { id: Id; on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: Id }; name: string; size: number; by: Id; at: number }
export interface Run { id: Id; agent: Id; title: Bi; task?: Id; project?: Id; session?: Id; status: 'planned' | 'running' | 'done' | 'stopped'; startedAt: number }
export interface InboxApproval { id: Id; agent: Id; title: string; task?: Id }

/** A workspace action named for the host, with lab-shaped input (day offsets, text pairs). */
export interface Call { readonly action: string; readonly input: Record<string, unknown> }

/** Action builders by name; each returns a {@link Call} that {@link useDo} runs. */
export type ActionName = 'addAttachment' | 'archiveProject' | 'archiveTask' | 'cancelTask' | 'createComment' | 'createMilestone' | 'createProject'
  | 'createTask' | 'createView' | 'deleteAttachment' | 'deleteComment' | 'deleteMilestone' | 'deleteProject' | 'deleteTask' | 'deleteView'
  | 'editComment' | 'label.create' | 'label.delete' | 'label.recolor' | 'label.rename' | 'mergeTasks' | 'moveTask' | 'purgeTask'
  | 'renameProject' | 'renameView' | 'resolveComment' | 'restoreProject' | 'restoreTask' | 'startRun' | 'stopRun'
  | 'updateMilestone' | 'updateProject' | 'updateTask' | 'updateView'
export const actions: Record<ActionName, (input?: Record<string, unknown>) => Call> = new Proxy<Record<ActionName,
  (input?: Record<string, unknown>) => Call>>(
  // The Proxy answers every name in ActionName; the target only types it.
  {} as Record<ActionName, (input?: Record<string, unknown>) => Call>,
  { get: (_target, action: string) => (input: Record<string, unknown> = {}): Call => ({ action, input }) },
)

/** Agents the demo Space knows by id; every other id is shown as a member until the people kind exists. */
const AGENT_NAMES: Readonly<Record<string, string>> = { atlas: 'Atlas', scout: 'Scout', ledger: 'Ledger' }

/**
 * Derive a person from an id.
 * @param id - member or resident id.
 * @returns the person with a capitalized id as its name.
 */
export function personFromId(id: Id): Person {
  const agent = AGENT_NAMES[id]
  const name = agent ?? `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`
  return { id, kind: agent === undefined ? 'human' : 'agent', name: [name, name], status: 'active' }
}

const pair = (text: string): Bi => [text, text]

/** Everything the pages read. */
export interface WorkModel {
  readonly today: number
  readonly tasks: readonly Task[]
  readonly projects: readonly Project[]
  readonly labels: readonly Label[]
  readonly milestones: readonly Milestone[]
  readonly views: readonly SavedView[]
  readonly blocks: readonly Block[]
  readonly people: readonly Person[]
  readonly comments: readonly Comment[]
  readonly attachments: readonly Attachment[]
  readonly runs: readonly Run[]
  readonly approvals: readonly InboxApproval[]
  readonly actor: Id
  /** Read one page of the activity log. */
  readonly activity: (filter: ActivityFilter) => Promise<ReadResult<ActivityPage>>
  /** Undo one applied activity entry. */
  readonly undo: (id: ActivityId) => Promise<StoreResult>
  /** Run one action on the host. */
  readonly run: (call: Call, force: boolean) => Promise<StoreResult>
  readonly t: Translate
  /** BCP 47 locale for dates. */
  readonly locale: string
}

const DAY_KEYS = new Set(['due', 'start', 'at', 'day'])
const TEXT_KEYS = new Set(['title', 'name', 'desc'])

/**
 * Convert lab-shaped input to the host's: day offsets become absolute days and text pairs become one string.
 * @param value - lab input.
 * @param today - epoch day of today.
 * @param key - property name the value sits under.
 * @returns the host input.
 */
export function toHostInput(value: unknown, today: number, key = ''): JsonValue {
  if (typeof value === 'number' && DAY_KEYS.has(key)) return value + today
  if (Array.isArray(value)) {
    if (TEXT_KEYS.has(key) && value.length === 2 && typeof value[0] === 'string') return value[0]
    return value.map((item: unknown) => toHostInput(item, today, key))
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !==
      undefined).map(([name, item]) => [name, toHostInput(item, today, name)]))
  }
  return (value ?? null) as JsonValue
}

/**
 * Build the view model from store state.
 * @param state - store snapshot.
 * @param today - epoch day of today.
 * @param run - action runner.
 * @param t - page translator.
 * @param locale - BCP 47 locale.
 * @param ledger - activity log reader and undo.
 * @returns the lab-shaped model.
 */
export function buildModel(state: WorkspaceState, today: number, run: WorkModel['run'], t: Translate, locale: string, ledger: Pick<WorkModel, 'activity' | 'undo'>): WorkModel {
  const rel = (day: number | null | undefined): number | null => (day === null || day === undefined ? null : day - today)
  const tasks = (state.kinds.task?.items ?? []).map(({ subs, desc, blockedBy, relates, ...x }): Task => ({
    ...x, prio: x.prio as Prio, title: pair(x.title), due: rel(x.due), start: rel(x.start), created: x.created - today, labels:
      [...x.labels],
    ...(blockedBy === undefined ? {} : { blockedBy: [...blockedBy] }), ...(relates === undefined ? {} : { relates: [...relates] }),
    ...(desc === undefined ? {} : { desc: pair(desc) }),
    ...(subs === undefined ? {} : { subs: subs.map(sub => ({ done: sub.done, title: pair(sub.title) })) }),
  }))
  const projects =
    (state.kinds.project?.items ?? []).map((x): Project => ({ ...x, name: pair(x.name), members: [...x.members], due: x.due - today }))
  const labels = (state.kinds.label?.items ?? []).map((x): Label => ({ id: x.id, name: pair(x.name), hue: x.color ?? 'var(--dsw-text-3)' }))
  const milestones =
    (state.kinds.milestone?.items ?? []).filter(x => x.trashed !== true).map((x):
    Milestone => ({ id: x.id, project: x.project, title: pair(x.title), at: x.at - today }))
  const views = (state.kinds.view?.items ?? []).map((x): SavedView => ({
    id: x.id, name: pair(x.name), owner:
      x.owner, ...(x.layout === undefined ? {} : { layout: x.layout }), ...(x.group === undefined ? {} : { group: x.group }),
    ...(x.filters === undefined ? {} :
      { filters: Object.fromEntries(Object.entries(x.filters).map(([key, ids]) => [key, [...ids]])) }), ...(x.q === undefined ? {} :
      { q: x.q }),
  }))
  const blocks = (state.kinds.block?.items ?? []).map((x): Block => ({ ...x, title: pair(x.title), day: x.day - today }))
  const runs = (state.kinds.run?.items ?? []).map((x): Run => ({ ...x, title: pair(x.title) }))
  const attachments = (state.kinds.attachment?.items ?? []).map((x): Attachment => ({
    id: x.id, on: x.on, name: x.name, size: x.size, by: x.by, at: x.at,
  }))
  const kindsRecord = state.kinds as Readonly<Record<string, { readonly items: readonly Record<string, unknown>[] } | undefined>>
  const rawPeople = kindsRecord['person']?.items ?? []
  const peopleById = new Map<Id, Person>()
  let selfActor: Id | undefined
  for (const row of rawPeople) {
    const { id, kind, name, status, self } = row
    if (typeof id !== 'string' || typeof name !== 'string') continue
    const personKind: Person['kind'] = kind === 'agent' ? 'agent' : 'human'
    const personStatus: Person['status'] = status === 'retired' || status === 'removed' || status === 'invited' ? status : 'active'
    peopleById.set(id, { id, kind: personKind, name: pair(name), status: personStatus })
    if (self === true) selfActor = id
  }
  const comments: Comment[] = []
  for (const row of kindsRecord['comment']?.items ?? []) {
    const { id, on, by, text, at, resolved } = row
    const target = on !== null && typeof on === 'object' && !Array.isArray(on) ? on as Record<string, unknown> : undefined
    const targetKind = target?.['kind']
    const targetId = target?.['id']
    if (typeof id === 'string' && (targetKind === 'doc' || targetKind === 'task' || targetKind === 'goal')
      && typeof targetId === 'string' && typeof by === 'string' && typeof text === 'string' && typeof at === 'number') {
      comments.push({ id, on: { kind: targetKind, id: targetId }, by, text, at, ...(resolved === true || (resolved !== null && typeof resolved === 'object') ? { resolved: true } : {}) })
    }
  }
  const approvals: InboxApproval[] = []
  for (const row of kindsRecord['inbox']?.items ?? []) {
    const { id, kind, status, agent, title, task } = row
    if (typeof id === 'string' && kind === 'approval' && status === 'open' && typeof agent === 'string' && typeof title === 'string') {
      approvals.push({ id, agent, title, ...(typeof task === 'string' ? { task } : {}) })
    }
  }
  const ids = new Set<Id>()
  for (const task of tasks) {
    if (task.assignee !== null) ids.add(task.assignee)
    if (task.by !== undefined) ids.add(task.by)
  }
  for (const project of projects) { if (project.lead !== null) ids.add(project.lead); project.members.forEach(member => ids.add(member)) }
  for (const id of ids) if (!peopleById.has(id)) peopleById.set(id, personFromId(id))
  const people = [...peopleById.values()]
  const actor = selfActor ?? people.find(person => person.kind === 'human')?.id ?? 'you'
  return {
    today, tasks, projects, labels, milestones, views, blocks, people, comments, attachments, runs, approvals, actor, run, t, locale,
    ...ledger,
  }
}

const WorkContext = createContext<WorkModel | null>(null)

/** Provide the model to the page. */
export function WorkProvider({ model, children }: { model: WorkModel; children: ReactNode }) {
  return <WorkContext.Provider value={model}>{children}</WorkContext.Provider>
}

/**
 * Read the model.
 * @returns the model of the enclosing {@link WorkProvider}.
 */
export function useWork(): WorkModel {
  const model = useContext(WorkContext)
  if (model === null) throw new Error('work model is not provided')
  return model
}

/** Page translator. */
export const useT = (): Translate => useWork().t

/** Lab locale picker: both entries of a pair are the stored text. */
export const useL = () => (text: Bi): string => text[0]

/**
 * Person by id, or a placeholder person for an id the model does not know.
 * @returns a lookup.
 */
export function usePersonOf(): (id: Id | null | undefined) => Person | undefined {
  const { people } = useWork()
  return useCallback(id => (id == null ? undefined : people.find(person => person.id === id) ?? personFromId(id)), [people])
}

/** Person name; a retired person carries the retired marker. */
export const useName = () => (person: Person | undefined): string => (person === undefined ? '' : person.name[0])

/** Outcome of one run, in the lab's `Result` vocabulary. */
export type Result = StoreResult

/** Options of {@link UseDo.act}. */
export interface ActOptions
{ ok?: string | undefined
  onOk?: (result: Extract<StoreResult, { ok: true }>) => void
  onForced?:
  (result: Extract<StoreResult, { ok: true }>) => void }

/** Task fields a quick-create passes. */
export interface TaskDef
{ project?: Id
  status?: Status
  assignee?: Id | null
  labels?: Id[]
  prio?: Prio
  due?: number | null
  start?: number | null
  milestone?: Id | null
  desc?: Bi }

/** Store operations of the task views. */
export interface UseDo {
  act: (call: (force: boolean) => Call, options?: ActOptions) => Promise<StoreResult>
  patch: (id: Id, patch: Partial<Task>) => Promise<StoreResult>
  patchMany: (ids: Id[], patch: Partial<Task>) => void
  create: (title: string, def: TaskDef, options?: { onId?: (id: Id) => void; quiet?: boolean }) => Promise<StoreResult>
  remove: (ids: Id[], force?: boolean) => Promise<number>
  /** The in-use dialog; render once. */
  node: ReactNode
}

/**
 * Operations over the host with toasts, Undo, and the "Stop and delete" retry when bindings exist.
 * @returns the operations and the dialog node to render.
 */
export function useDo(): UseDo {
  const work = useWork()
  const push = lab.useLabToast()
  const [inUse, setInUse] = useState<{ bindings: readonly { label?: string; why: string }[]; again: () => void } | null>(null)
  const { t, run, today } = work
  const act = useCallback<UseDo['act']>(async (call, options = {}) => {
    const go = async (force: boolean): Promise<StoreResult> => {
      const { action, input } = call(force)
      const result = await run({ action, input: toHostInput(input, today) as Record<string, unknown> }, force)
      if (result.ok) {
        const { undo } = result
        if (options.ok !== undefined) {
          push({ v: 'success', title: options.ok, ...(undo === undefined ? {} : { action: t('undo'), onAction: () => { void undo.undo() } }) })
        }
        options.onOk?.(result)
        if (force) options.onForced?.(result)
      } else if (result.status === 'in-use') setInUse({ bindings: result.bindings, again: () => { void go(true) } })
      else if (result.status === 'pending') push({ v: 'info', title: t('sentToTheInbox') })
      else push({ v: 'error', title: t('refused') })
      return result
    }
    return go(false)
  }, [run, today, push, t])
  const patch = useCallback((id: Id, changes: Partial<Task>) => {
    const { project, ...rest } = changes
    if (project !== undefined) return act(() => actions.moveTask({ id, project }))
    if (rest.status === 'canceled') return act(force => actions.cancelTask({ id, force }))
    return act(() => actions.updateTask({ id, patch: rest }))
  }, [act])
  const create = useCallback<UseDo['create']>((title, def, options = {}) => {
    const project = def.project ?? work.projects.find(item => item.status === 'active')?.id ?? ''
    return act(() => actions.createTask({ title, ...def, project }), { ok: options.quiet === true ? undefined : t('createdTheTask'), onOk: (result) => { if (typeof result.value === 'string') options.onId?.(result.value) } })
  }, [act, work.projects, t])
  const remove = useCallback(async (ids: Id[], force = false) => {
    const forced = (result: Extract<StoreResult, { ok: true }>): void => { push({ v: 'success', title: t('deletedP1Tasks', { p1: 1 }), action: t('undo'), onAction: () => { void result.undo?.undo() } }) }
    const results = await Promise.all(ids.map(id => act(f => actions.deleteTask({ id, force: force || f }), { onForced: forced })))
    const done = results.filter(result => result.ok)
    if (done.length > 0) push({ v: 'success', title: t('deletedP1Tasks', { p1: done.length }), action: t('undo'), onAction: () => { for (const result of done) void result.undo?.undo() } })
    return done.length
  }, [act, push, t])
  const node = inUse === null ? null : (
    <ConfirmDialog title={t('inUse')} confirmLabel={t('stopAndDelete')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setInUse(null) }}
      onConfirm={() => { inUse.again(); setInUse(null) }}>
      <ul>{inUse.bindings.map((binding, index) => <li key={index}>{binding.label ?? binding.why}</li>)}</ul>
    </ConfirmDialog>
  )
  return useMemo(() => ({ act, patch, patchMany: (ids, changes) => { ids.forEach((id) => { void patch(id, changes) }) }, create, remove,
    node }),
  [act, patch, create, remove, node])
}

/**
 * Format a day given as an offset from today.
 * @returns a formatter taking the offset and `Intl.DateTimeFormat` options.
 */
export function useFmtDate(): (offset: number, options?: Intl.DateTimeFormatOptions) => string {
  const { today, locale } = useWork()
  return (offset, options = { month: 'short', day: 'numeric' }) => formatDay(today + offset, locale, options)
}
