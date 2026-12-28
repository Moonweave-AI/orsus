/**
 * Lab-shaped view model of the work pages. The container derives it from the workspace store; components read it
 * through {@link useWork} and run actions through {@link useDo}. Titles and names reach components as `[text, text]`
 * pairs so the lab markup that picks a locale with `l()` runs unchanged, and day fields are offsets from today.
 * @module @moonweaveai/orsus-experimental-client-ui-work/projects/model
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { ConfirmDialog, kit, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ActivityFilter, ActivityId, ActivityPage } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { RunResult, TaskEntity } from '../types.ts'
import type { ReadResult, StoreResult, WorkspaceState } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Translate } from '../locales.ts'
import { formatDay } from '../model.ts'

/** Text pair: the host stores one string, so both entries hold it. */
export type Bi = [string, string]
export type Id = string
export type Status = 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'
export type Prio = 0 | 1 | 2 | 3 | 4

/** A member or an agent, derived from ids until the people area serves its own kind. */
export interface Person { id: Id; kind: 'human' | 'agent'; name: Bi; status: 'active' | 'retired' | 'removed' | 'invited'; model?: string; autonomy?: 'ask' | 'full' | null; avatar?: string; self?: boolean }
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
  createdAt?: number
  completedAt?: number
  milestone?: Id | null
  trashed?: boolean
  archived?: boolean
  by?: Id
  byAgent?: boolean
  forMember?: Id
  lastBy?: Id
  lastByAgent?: boolean
  lastForMember?: Id
  rev?: number
  canceledReason?: string
  sessionId?: Id
  sessionTurnSeq?: number
  originChannelId?: Id
  originMessageId?: Id
}
/** Minimal workspace goal summary projected for bi-directional Project <-> Goal linking. */
export interface GoalSummary {
  readonly id: Id
  readonly title: string
  readonly projects: readonly Id[]
  readonly archived?: boolean
}
export interface Project { id: Id; name: Bi; lead: Id | null; members: Id[]; health: 'on' | 'risk' | 'off'; due: number; hue: string; status: 'active' | 'archived' | 'trashed'; by?: Id; byAgent?: boolean; forMember?: Id; createdAt?: number | undefined; description?: string | undefined; goalId?: Id | null; goal?: Bi; kr?: Bi; taskCount?: number; doneTaskCount?: number }
export interface Label { id: Id; name: Bi; hue: string }
export interface Milestone { id: Id; project: Id; title: Bi; at: number }
export interface SavedView { id: Id; name: Bi; owner: Id; layout?: 'list' | 'board' | 'timeline' | 'calendar'; group?: string; filters?: Record<string, string[]>; q?: string }
export interface Block { id: Id; title: Bi; day: number; from: number; to: number; who: Id | null; kind: 'focus' | 'run' | 'meeting'; state?: 'planned' | 'running' | 'done' | 'canceled'; repeat?: 'weekly' | 'weekdays'; task?: Id; project?: Id; by?: Id; byAgent?: boolean; forMember?: Id; run?: Id; session?: Id; readonly sessionTitle?: string; plan?: Id; startedDays?: readonly number[] }
export interface Comment { id: Id; on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: Id }; by: Id; agentAuthored?: boolean; forMember?: Id; text: string; at: number; resolved?: boolean; edited?: boolean }
export interface Attachment { id: Id; on: { readonly kind: 'doc' | 'task' | 'goal'; readonly id: Id }; name: string; size: number; content?: string | undefined; mediaType?: string | undefined; by: Id; at: number }
export interface Run { id: Id; agent: Id; title: Bi; task?: Id; project?: Id; session?: Id; readonly sessionTitle?: string; status: 'planned' | 'running' | 'done' | 'stopped'; startedAt: number; result?: RunResult | undefined; acceptance?: string | undefined }
export interface InboxApproval { id: Id; agent: Id; title: string; task?: Id; project?: Id }
export interface DocShare { readonly id: Id; readonly title: string; readonly shares: readonly { readonly person: Id; readonly role: 'view' | 'edit' }[]; readonly project?: Id | undefined }
/** Project-linked document summary projected from workspace `doc` items. */
export interface ProjectDoc { readonly id: Id; readonly title: string; readonly project: Id }
/** Project-linked recurring schedule projected from workspace `schedule` items. */
export interface ProjectSchedule {
  readonly id: Id
  readonly title: string
  readonly owner: Id
  readonly every: string
  readonly project?: Id | undefined
  readonly paused: boolean
}
/** Project-linked event automation projected from workspace `automation` items. */
export interface ProjectAutomation {
  readonly id: Id
  readonly title: string
  readonly owner: Id
  readonly trigger: string
  readonly project?: Id | undefined
  readonly on: boolean
}

/** A workspace action named for the host, with lab-shaped input (day offsets, text pairs). */
export interface Call { readonly action: string; readonly input: Record<string, unknown> }

/** Action builders by name; each returns a {@link Call} that {@link useDo} runs. */
export type ActionName = 'addAttachment' | 'addSubtask' | 'archiveProject' | 'archiveTask' | 'cancelTask' | 'createBlock' | 'createComment' | 'createMilestone' | 'createProject'
  | 'createTask' | 'createView' | 'deleteAttachment' | 'deleteBlock' | 'deleteComment' | 'deleteMilestone' | 'deleteProject' | 'deleteTask' | 'deleteView'
  | 'editComment' | 'getDocAsset' | 'label.create' | 'label.delete' | 'label.recolor' | 'label.rename' | 'mergeTasks' | 'moveBlock' | 'moveTask' | 'purgeTask'
  | 'renameProject' | 'renameView' | 'resolveComment' | 'restoreProject' | 'restoreTask' | 'shareDoc' | 'startRun' | 'stopRun' | 'toggleSubtask'
  | 'updateBlock' | 'updateMilestone' | 'updateProject' | 'updateRun' | 'updateTask' | 'updateView' | 'uploadDocAsset'
export const actions: Record<ActionName, (input?: Record<string, unknown>) => Call> = new Proxy<Record<ActionName,
  (input?: Record<string, unknown>) => Call>>(
  // The Proxy answers every name in ActionName; the target only types it.
  {} as Record<ActionName, (input?: Record<string, unknown>) => Call>,
  { get: (_target, action: string) => (input: Record<string, unknown> = {}): Call => ({ action, input }) },
)

/**
 * Derive a fallback placeholder person from an unknown id when the `person` kind has not loaded it.
 * @param id - member or resident id.
 * @returns the person with a capitalized id as its name.
 */
export function personFromId(id: Id): Person {
  const name = `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`
  return { id, kind: 'human', name: [name, name], status: 'active' }
}

const pair = (text: string): Bi => [text, text]

/** Request to open or create a Conversation Session bound to a task's agent. */
export interface OpenTaskSessionRequest {
  readonly agent?: Id | undefined
  readonly task: Id
  readonly project: Id
  readonly title: string
  readonly runId?: Id | undefined
  readonly blockId?: Id | undefined
  readonly sessionId?: Id | undefined
  readonly turnSeq?: number | undefined
  readonly originChannelId?: Id | undefined
  readonly originMessageId?: Id | undefined
  /** True only for explicit "Start run" actions that may mint a new session when none exists. */
  readonly createIfMissing?: boolean | undefined
}

/** Everything the pages read. */
export interface WorkModel {
  readonly today: number
  /** The signed-in member is a viewer of the Space; the Host refuses every change from them. */
  readonly readOnly: boolean
  /** The change stream is down, so changes cannot reach the Host. */
  readonly offline: boolean
  readonly tasks: readonly Task[]
  readonly projects: readonly Project[]
  readonly goals: readonly GoalSummary[]
  readonly labels: readonly Label[]
  readonly milestones: readonly Milestone[]
  readonly views: readonly SavedView[]
  readonly blocks: readonly Block[]
  readonly people: readonly Person[]
  readonly comments: readonly Comment[]
  readonly attachments: readonly Attachment[]
  readonly runs: readonly Run[]
  readonly approvals: readonly InboxApproval[]
  /** Open approval or question Inbox item by the Session that waits on it. */
  readonly waitingSessions: ReadonlyMap<string, Id>
  readonly docs: readonly DocShare[]
  /** Documents whose `project` metadata points at a project id. */
  readonly projectDocs?: readonly ProjectDoc[]
  /** Recurring schedules served by the workspace store. */
  readonly schedules?: readonly ProjectSchedule[]
  /** Event-driven automations served by the workspace store. */
  readonly automations?: readonly ProjectAutomation[]
  readonly actor: Id
  /** All principal IDs marked `self: true` in the Space (including `actor`) to suppress false self-edit notices. */
  readonly selfActors?: ReadonlySet<Id>
  /** Task IDs explicitly referenced by loaded Comms messages. */
  readonly commsTaskRefs?: ReadonlySet<Id>
  /** True when the workspace calendar week starts on Sunday instead of Monday. */
  readonly weekStartsOnSunday?: boolean
  /** The shell is showing its own connection bar. */
  readonly hostBanner?: boolean
  /** Read one page of the activity log. */
  readonly activity: (filter: ActivityFilter) => Promise<ReadResult<ActivityPage>>
  /** Undo one applied activity entry. */
  readonly undo: (id: ActivityId) => Promise<StoreResult>
  /** Optional Inbox item opener. */
  readonly openInboxItem?: (id: string) => void
  /** Optional navigation callback to the Projects panel. */
  readonly openProjects?: () => void
  /** Optional navigation callback to the Calendar panel. */
  readonly openCalendar?: () => void
  /** Optional document opener by id or title. */
  readonly openDoc?: (ref: string) => void
  /** Optional opener of the agents section of Settings. */
  readonly openAgentSettings?: () => void
  /** Optional Session opener/creator bound to the task's agent. */
  readonly openTaskSession?: (request: OpenTaskSessionRequest) => Promise<void> | void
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_SESSION_RE = /^(?:ses[-_]|session-)[0-9a-f-]+$/i
const LEADING_UUID_PREFIX_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*:\s*(.*)$/i
const GENERIC_SESSION_TITLES = new Set(['新会话', 'new session'])

function isOpaqueWorkId(value: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && (UUID_RE.test(trimmed) || OPAQUE_SESSION_RE.test(trimmed))
}

function parseUuidPrefix(title: string): { readonly id: string; readonly rest: string } | undefined {
  const match = LEADING_UUID_PREFIX_RE.exec(title.trim())
  if (match === null) return undefined
  return { id: match[1] as string, rest: (match[2] ?? '').trim() }
}

function cleanLinkedSessionTitle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '' || isOpaqueWorkId(trimmed) || parseUuidPrefix(trimmed) !== undefined) return undefined
  if (GENERIC_SESSION_TITLES.has(trimmed.toLowerCase())) return undefined
  return trimmed
}

function isGenericRunTitle(title: string, whoId?: string | null, agentName?: string): boolean {
  const trimmed = title.trim()
  if (trimmed === '' || isOpaqueWorkId(trimmed) || parseUuidPrefix(trimmed) !== undefined) return true
  const lower = trimmed.toLowerCase()
  if (lower === 'run' || lower.endsWith(': run') || GENERIC_SESSION_TITLES.has(lower)) return true
  if (whoId != null && trimmed === `${whoId}: run`) return true
  if (agentName !== undefined && trimmed === `${agentName}: run`) return true
  return false
}

/**
 * Resolve the human-readable display title for a calendar block, preferring a linked Session title whenever the stored
 * block title is missing, opaque, UUID-prefixed, or a generic run placeholder.
 * @param block - calendar block view model.
 * @returns clean display title string.
 */
export function displayBlockTitle(block: Pick<Block, 'title' | 'kind' | 'sessionTitle'>): string {
  const raw = block.title[0].trim()
  const sessionTitle = cleanLinkedSessionTitle(block.sessionTitle)
  if (sessionTitle !== undefined && (block.kind === 'run' && isGenericRunTitle(raw) || raw === '' || isOpaqueWorkId(raw) || parseUuidPrefix(raw) !== undefined)) {
    return sessionTitle
  }
  const prefixed = parseUuidPrefix(raw)
  if (prefixed !== undefined && prefixed.rest !== '' && !isOpaqueWorkId(prefixed.rest)) {
    return prefixed.rest
  }
  return block.title[0]
}

/**
 * Project one stored {@link TaskEntity} into the view-model {@link Task} relative to `today`.
 * @param entity - stored task entity.
 * @param today - UTC epoch day of today.
 * @returns lab-shaped task view model.
 */
export function projectTaskEntity(entity: TaskEntity, today: number): Task {
  const rel = (day: number | null | undefined): number | null => (day === null || day === undefined ? null : day - today)
  const { subs, desc, blockedBy, relates, ...x } = entity
  return {
    ...x,
    prio: x.prio as Prio,
    title: pair(x.title),
    due: rel(x.due),
    start: rel(x.start),
    created: x.created - today,
    labels: [...x.labels],
    ...(blockedBy === undefined ? {} : { blockedBy: [...blockedBy] }),
    ...(relates === undefined ? {} : { relates: [...relates] }),
    ...(desc === undefined ? {} : { desc: pair(desc) }),
    ...(subs === undefined ? {} : { subs: subs.map(sub => ({ done: sub.done, title: pair(sub.title) })) }),
  }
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
export function buildModel(state: WorkspaceState, today: number, run: WorkModel['run'], t: Translate, locale: string, ledger: Pick<WorkModel, 'activity' | 'undo' | 'openInboxItem' | 'openProjects' | 'openCalendar' | 'openDoc' | 'openAgentSettings' | 'openTaskSession' | 'weekStartsOnSunday' | 'hostBanner'>): WorkModel {
  // Creation order; records without a creation time come first, by creation day and then id.
  const storedTasks = [...state.kinds.task?.items ?? []].sort((a, b) =>
    (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.created - b.created || a.id.localeCompare(b.id, 'en', { numeric: true }))
  const tasks = storedTasks.map(item => projectTaskEntity(item, today))
  const tasksById = new Map<Id, Task>(tasks.map(task => [task.id, task]))
  const kindsRecord = state.kinds as Readonly<Record<string, { readonly items: readonly Record<string, unknown>[] } | undefined>>
  const goals: GoalSummary[] = []
  for (const row of kindsRecord['goal']?.items ?? []) {
    const { id, title, projects: goalProjects, archived, trashedAt } = row
    if (typeof id !== 'string' || typeof title !== 'string' || typeof trashedAt === 'number') continue
    const linked = Array.isArray(goalProjects) ? goalProjects.filter((item): item is string => typeof item === 'string') : []
    goals.push({ id, title, projects: linked, ...(archived === true ? { archived: true } : {}) })
  }
  const goalsById = new Map<Id, GoalSummary>(goals.map(goal => [goal.id, goal]))
  // Creation order; records without a creation time come first in the order the store serves them.
  const stored = [...state.kinds.project?.items ?? []].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const projects = stored.map((x): Project => {
    const { goal: entityGoal, kr: entityKr, ...restProject } = x
    const directGoalId = typeof restProject.goalId === 'string' && restProject.goalId.trim() !== '' ? restProject.goalId.trim() : null
    const reverseGoal = directGoalId === null ? goals.find(goal => goal.projects.includes(restProject.id)) : undefined
    const resolvedGoalId = directGoalId ?? reverseGoal?.id ?? null
    const liveGoalTitle = resolvedGoalId === null ? undefined : goalsById.get(resolvedGoalId)?.title
    const rawGoal = liveGoalTitle ?? (typeof entityGoal === 'string' && entityGoal.trim() !== '' ? entityGoal.trim() : undefined)
    const rawKr = typeof entityKr === 'string' && entityKr.trim() !== '' ? entityKr.trim() : undefined
    return {
      ...restProject,
      name: pair(restProject.name),
      members: [...restProject.members],
      due: restProject.due - today,
      goalId: resolvedGoalId,
      ...(rawGoal === undefined ? {} : { goal: pair(rawGoal) }),
      ...(rawKr === undefined ? {} : { kr: pair(rawKr) }),
    }
  })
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
  const attachments = (state.kinds.attachment?.items ?? []).map((x): Attachment => ({
    id: x.id,
    on: x.on,
    name: x.name,
    size: x.size,
    by: x.by,
    at: x.at,
    ...(x.content === undefined ? {} : { content: x.content }),
    ...(x.mediaType === undefined ? {} : { mediaType: x.mediaType }),
  }))
  const rawPeople = kindsRecord['person']?.items ?? []
  const peopleById = new Map<Id, Person>()
  let selfActor: Id | undefined
  const selfActors = new Set<Id>()
  for (const row of rawPeople) {
    const { id, kind, name, status, self, model, autonomy, avatar } = row
    if (typeof id !== 'string' || typeof name !== 'string') continue
    const personKind: Person['kind'] = kind === 'agent' ? 'agent' : 'human'
    const personStatus: Person['status'] = status === 'retired' || status === 'removed' || status === 'invited' ? status : 'active'
    const personAutonomy: Person['autonomy'] = autonomy === 'ask' || autonomy === 'full' ? autonomy : autonomy === null ? null : undefined
    const cleanAvatar = typeof avatar === 'string' && avatar.trim() !== '' ? avatar.trim() : undefined
    peopleById.set(id, {
      id, kind: personKind, name: pair(name), status: personStatus,
      ...(typeof model === 'string' ? { model } : {}),
      ...(personAutonomy !== undefined ? { autonomy: personAutonomy } : {}),
      ...(cleanAvatar === undefined ? {} : { avatar: cleanAvatar }),
      ...(self === true ? { self: true } : {}),
    })
    if (self === true) {
      selfActors.add(id)
      if (selfActor === undefined) selfActor = id
    }
  }
  const sessionTitlesById = new Map<string, string>()
  for (const row of kindsRecord['session']?.items ?? []) {
    const clean = typeof row['title'] === 'string' ? cleanLinkedSessionTitle(row['title']) : undefined
    if (clean === undefined) continue
    const rowId = typeof row['id'] === 'string' ? row['id'].trim() : ''
    const productSessionId = typeof row['sessionId'] === 'string' ? row['sessionId'].trim() : ''
    if (rowId !== '') sessionTitlesById.set(rowId, clean)
    if (productSessionId !== '') sessionTitlesById.set(productSessionId, clean)
  }
  const cleanPersonName = (id: Id | null | undefined): string | undefined => {
    if (id == null) return undefined
    const name = peopleById.get(id)?.name[0]?.trim()
    return name !== undefined && name !== '' && !isOpaqueWorkId(name) ? name : undefined
  }
  const formatLinkedTitle = (
    rawTitle: string,
    sessionRef: Id | undefined,
    whoId: Id | null | undefined,
    taskId: Id | undefined,
    kind: 'focus' | 'run' | 'meeting',
    existingSessionTitle?: string,
  ): { readonly title: string; readonly sessionTitle?: string } => {
    const linkedSessionTitle = (sessionRef === undefined ? undefined : sessionTitlesById.get(sessionRef))
      ?? cleanLinkedSessionTitle(existingSessionTitle)
    const task = taskId === undefined ? undefined : tasksById.get(taskId)
    const agentName = cleanPersonName(whoId)
    const trimmed = rawTitle.trim()
    const uuidPrefixed = parseUuidPrefix(trimmed)
    let title = rawTitle
    if (trimmed === '' || isOpaqueWorkId(trimmed) || uuidPrefixed !== undefined) {
      const rest = uuidPrefixed?.rest ?? ''
      const cleanRest = rest !== '' && !isOpaqueWorkId(rest) && rest.toLowerCase() !== 'run' ? rest : undefined
      const displayAgent = (uuidPrefixed === undefined ? undefined : cleanPersonName(uuidPrefixed.id)) ?? agentName
      title = linkedSessionTitle
        ?? (task !== undefined ? `${task.id}: ${task.title[0]}` : undefined)
        ?? (cleanRest !== undefined ? (displayAgent !== undefined ? `${displayAgent}: ${cleanRest}` : cleanRest) : undefined)
        ?? (displayAgent !== undefined ? `${displayAgent}: ${t('cal.run2')}` : t('cal.agentRun'))
    } else if (kind === 'run' && linkedSessionTitle !== undefined && isGenericRunTitle(trimmed, whoId, agentName)) {
      title = linkedSessionTitle
    }
    return { title, ...(linkedSessionTitle === undefined ? {} : { sessionTitle: linkedSessionTitle }) }
  }
  const runs = (state.kinds.run?.items ?? []).map((x): Run => {
    const resolved = formatLinkedTitle(x.title, x.session, x.agent, x.task, 'run', x.sessionTitle)
    return {
      ...x,
      title: pair(resolved.title),
      ...(resolved.sessionTitle === undefined ? {} : { sessionTitle: resolved.sessionTitle }),
    }
  })
  const runsById = new Map<Id, Run>(runs.map(item => [item.id, item]))
  const blocks = [...state.kinds.block?.items ?? []].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })).map((x): Block => {
    const linkedRun = x.run === undefined ? undefined : runsById.get(x.run)
    const sessionRef = x.session ?? linkedRun?.session
    const taskRef = x.task ?? linkedRun?.task
    const resolved = formatLinkedTitle(x.title, sessionRef, x.who, taskRef, x.kind, x.sessionTitle ?? linkedRun?.sessionTitle)
    return {
      ...x,
      title: pair(resolved.title),
      day: x.day - today,
      ...(resolved.sessionTitle === undefined ? {} : { sessionTitle: resolved.sessionTitle }),
    }
  })
  const comments: Comment[] = []
  for (const row of kindsRecord['comment']?.items ?? []) {
    const { id, on, by, agentAuthored, forMember, text, at, resolved, edited } = row
    const target = on !== null && typeof on === 'object' && !Array.isArray(on) ? on as Record<string, unknown> : undefined
    const targetKind = target?.['kind']
    const targetId = target?.['id']
    if (typeof id === 'string' && (targetKind === 'doc' || targetKind === 'task' || targetKind === 'goal')
      && typeof targetId === 'string' && typeof by === 'string' && typeof text === 'string' && typeof at === 'number') {
      comments.push({
        id, on: { kind: targetKind, id: targetId }, by, text, at,
        ...(agentAuthored === true ? { agentAuthored: true } : {}),
        ...(typeof forMember === 'string' && forMember !== '' ? { forMember } : {}),
        ...(resolved === true || (resolved !== null && typeof resolved === 'object') ? { resolved: true } : {}),
        ...(edited === true ? { edited: true } : {}),
      })
    }
  }
  const approvals: InboxApproval[] = []
  const waitingSessions = new Map<string, Id>()
  for (const row of kindsRecord['inbox']?.items ?? []) {
    const { id, kind, status, agent, title, task, project, toolCall } = row
    if (typeof id === 'string' && status === 'open' && (kind === 'approval' || kind === 'question')
      && typeof toolCall === 'object' && toolCall !== null && 'sessionId' in toolCall && typeof toolCall.sessionId === 'string') {
      waitingSessions.set(toolCall.sessionId, id)
    }
    if (typeof id === 'string' && kind === 'approval' && status === 'open' && typeof agent === 'string' && typeof title === 'string') {
      approvals.push({ id, agent, title, ...(typeof task === 'string' ? { task } : {}), ...(typeof project === 'string' ? { project } : {}) })
    }
  }
  const docs: DocShare[] = []
  const projectDocs: ProjectDoc[] = []
  for (const row of kindsRecord['doc']?.items ?? []) {
    const { id, title, shares, project } = row
    if (typeof id !== 'string' || typeof title !== 'string') continue
    const projectRef = typeof project === 'string' && project.trim() !== '' ? project.trim() : undefined
    if (projectRef !== undefined) projectDocs.push({ id, title, project: projectRef })
    if (!Array.isArray(shares)) continue
    const parsed: { person: Id; role: 'view' | 'edit' }[] = []
    for (const share of shares) {
      if (share !== null && typeof share === 'object' && !Array.isArray(share)) {
        const rec = share as Record<string, unknown>
        const person = typeof rec['person'] === 'string' ? rec['person'] : typeof rec['who'] === 'string' ? rec['who'] : undefined
        const role = rec['role'] === 'edit' ? 'edit' : rec['role'] === 'view' ? 'view' : undefined
        if (person !== undefined && role !== undefined) parsed.push({ person, role })
      }
    }
    if (parsed.length > 0) docs.push({ id, title, shares: parsed, ...(projectRef === undefined ? {} : { project: projectRef }) })
  }
  const schedules: ProjectSchedule[] = (state.kinds.schedule?.items ?? []).map(row => ({
    id: row.id,
    title: row.title,
    owner: row.owner,
    every: row.every,
    paused: row.paused,
    ...(row.project === undefined ? {} : { project: row.project }),
  }))
  const automations: ProjectAutomation[] = (state.kinds.automation?.items ?? []).map(row => ({
    id: row.id,
    title: row.title,
    owner: row.owner,
    trigger: row.trigger,
    on: row.on,
    ...(row.project === undefined ? {} : { project: row.project }),
  }))
  const ids = new Set<Id>()
  for (const task of tasks) {
    if (task.assignee !== null) ids.add(task.assignee)
    if (task.by !== undefined && task.byAgent !== true) ids.add(task.by)
    if (task.forMember !== undefined) ids.add(task.forMember)
    if (task.lastBy !== undefined && task.lastByAgent !== true) ids.add(task.lastBy)
    if (task.lastForMember !== undefined) ids.add(task.lastForMember)
  }
  for (const project of projects) {
    if (project.lead !== null) ids.add(project.lead)
    if (project.by !== undefined && project.byAgent !== true) ids.add(project.by)
    if (project.forMember !== undefined) ids.add(project.forMember)
    project.members.forEach(member => ids.add(member))
  }
  for (const id of ids) if (!peopleById.has(id)) peopleById.set(id, personFromId(id))
  const commsTaskRefs = new Set<Id>()
  const taskRefRe = /(?:(?:orsus|cantilune|dsh):\/\/task\/([A-Za-z0-9._-]+)|\b(CAN-\d+)\b)/gu
  for (const row of kindsRecord['message']?.items ?? []) {
    const body = typeof row['text'] === 'string'
      ? row['text']
      : typeof row['body'] === 'string'
        ? row['body']
        : ''
    if (body === '') continue
    taskRefRe.lastIndex = 0
    for (let match = taskRefRe.exec(body); match !== null; match = taskRefRe.exec(body)) {
      const refId = match[1] ?? match[2]
      if (refId !== undefined && refId !== '') commsTaskRefs.add(refId)
    }
  }
  const people = [...peopleById.values()]
  const actor = selfActor ?? people.find(person => person.kind === 'human')?.id ?? 'you'
  selfActors.add(actor)
  return {
    readOnly: rawPeople.some(row => row['self'] === true && row['spaceRole'] === 'guest'),
    offline: state.link === 'reconnecting' || state.link === 'closed',
    today, tasks, projects, goals, labels, milestones, views, blocks, people,
    comments, attachments, runs, approvals, waitingSessions, docs, projectDocs, schedules, automations,
    actor, selfActors, commsTaskRefs, run, t, locale,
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
export function useName(): (person: Person | undefined) => string {
  const t = useT()
  return useCallback((person: Person | undefined): string => {
    if (person === undefined) return ''
    return person.status === 'retired' ? t('person.retired', { name: person.name[0] }) : person.name[0]
  }, [t])
}

/**
 * The avatar row data of a person for pickers and avatar stacks.
 * @param id - person id.
 * @param person - the person, if known.
 * @param name - display name of a known person.
 * @param locale - active BCP 47 locale tag for localizing fallback text.
 * @returns the option fields; an unknown id reads as a former member.
 */
/**
 * Convert an active BCP 47 locale tag into the CJK or Latin hint expected by `formatUiPrimitiveText`.
 * @param locale - active BCP 47 locale tag.
 * @returns a CJK hint for Chinese locales, `'en'` for others, or `undefined` when omitted.
 */
export function primitiveLocaleHint(locale?: string): string | undefined {
  if (locale === undefined) return undefined
  return locale.trim().toLowerCase().startsWith('zh') ? '中文' : 'en'
}

export function personFace(id: Id, person: Person | undefined, name: (person: Person) => string, locale?: string) {
  return {
    id,
    name: person === undefined ? formatUiPrimitiveText('gone.person', undefined, primitiveLocaleHint(locale)) : name(person),
    kind: person?.kind ?? 'human' as const,
    ...(person?.avatar === undefined ? {} : { avatar: person.avatar }),
  }
}

/** Outcome of one run, in the lab's `Result` vocabulary. */
export type Result = StoreResult

/** Options of {@link UseDo.act}. */
export interface ActOptions
{ ok?: string | undefined
  force?: boolean | undefined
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
  /** Signal that ends when the next change starts; a notice with its own Undo carries it. */
  undoOffer: () => AbortSignal
  /** The in-use dialog; render once. */
  node: ReactNode
}

const INTERNAL_JARGON_RE = new RegExp(
  String.raw`\b(?:SQLITE_|TypeError|ReferenceError|SyntaxError|AUTONOMY_L\d|schemaKit|token|taint|sink|budget|hostError|DTSTART|DTEND|VEVENT)\b|^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$`,
  'iu',
)

/**
 * Translate a failed store result into a plain, localized, user-facing sentence without exposing internal codes or raw Host errors.
 * @param result - failed store result.
 * @param t - localized translator.
 * @returns human-readable failure text.
 */
export function storeResultError(result: Exclude<StoreResult, { ok: true }>, t: Translate): string {
  if (result.status === 'pending') return t('sentToTheInbox')
  if (result.status === 'forbidden') return t('err.forbidden')
  if (result.status === 'unavailable') {
    if (result.reason.params?.['resultUnknown'] === 'true') return t('err.resultUnknown')
    const hostError = result.reason.params?.['hostError']
    return typeof hostError === 'string' && hostError.trim() !== '' ? t('err.hostFailed') : t('err.unavailable')
  }
  if ('reason' in result) {
    const params = result.reason.params
    const message = params?.['message']
    if (typeof message === 'string' && message.trim() !== '' && !INTERNAL_JARGON_RE.test(message.trim())) {
      return message.trim()
    }
    switch (result.reason.key) {
      case 'act.invalid-input': {
        const detail = params?.['detail']
        if (typeof detail === 'string' && detail.trim() !== '' && !INTERNAL_JARGON_RE.test(detail.trim())) {
          return t('err.invalidInputDetail', { detail: detail.trim() })
        }
        return t('err.invalidInput')
      }
      case 'act.unknown-action':
      case 'task.subtask-not-found':
        return t('err.invalidInput')
      case 'act.viewer':
      case 'act.never':
      case 'undo.forbidden':
        return t('err.forbidden')
      case 'run.note-undelivered':
        return t('err.reworkUndelivered')
      case 'project.not-found':
        return t('err.projectNotFound')
      case 'project.duplicate':
        return t('err.projectDuplicate')
      case 'task.exists':
        return t('err.taskExists')
      case 'task.not-found':
      case 'task.trashed':
      case 'undo.not-found':
        return t('err.taskNotFound')
      case 'task.dependency-cycle':
        return t('err.taskDependencyCycle')
      case 'work.changed':
        return t('err.workChanged')
      case 'undo.changed-since':
        return t('err.undoChangedSince')
      case 'undo.not-undoable':
        return t('err.undoNotUndoable')
      case 'run.already-started':
        return t('err.runAlreadyStarted')
      case 'run.agent-unavailable':
        return t('err.agentUnavailable')
      case 'block.range':
        return t('err.blockRange')
      case 'doc.asset-too-large':
        return t('fileTooLarge')
      case 'doc.asset-empty':
      case 'doc.asset-invalid-base64':
        return t('err.assetInvalid')
      default:
        if (result.status === 'invalid') return t('err.invalidInput')
        if (typeof result.reason.key === 'string' && result.reason.key.trim() !== '') return t('err.actionRefused')
    }
  }
  if (result.status === 'invalid') return t('err.invalidInput')
  return t('refused')
}

/** Per toast host, the offer that ends when a person starts another change: the Host refuses an earlier Undo after it. */
const undoOffers = new WeakMap<kit.LabToastPush, AbortController>()

function undoOffer(push: kit.LabToastPush): AbortSignal {
  let offer = undoOffers.get(push)
  if (offer === undefined) {
    offer = new AbortController()
    undoOffers.set(push, offer)
  }
  return offer.signal
}

function withdrawOffer(push: kit.LabToastPush): void {
  undoOffers.get(push)?.abort()
  undoOffers.delete(push)
}

/**
 * Take back the shown Undo notices before a change that does not go through {@link useDo}.
 * @returns a function to call when a person starts that change.
 */
export function useWithdrawUndo(): () => void {
  const push = kit.useLabToast()
  return useCallback(() => { withdrawOffer(push) }, [push])
}

/**
 * Operations over the host with toasts, Undo, and the "Stop and delete" retry when bindings exist.
 * @returns the operations and the dialog node to render.
 */
export function useDo(): UseDo {
  const work = useWork()
  const push = kit.useLabToast()
  const [inUse, setInUse] = useState<{ bindings: readonly { label?: string; why: string }[]; again: () => void } | null>(null)
  const { t, run, today } = work
  const act = useCallback<UseDo['act']>(async (call, options = {}) => {
    const go = async (force: boolean, retried: boolean): Promise<StoreResult> => {
      const { action, input } = call(force)
      withdrawOffer(push)
      const offer = undoOffer(push)
      const result = await run({ action, input: toHostInput(input, today) as Record<string, unknown> }, force)
      if (result.ok) {
        const { undo } = result
        if (options.ok !== undefined) {
          // A change started while this one was stored leaves only the confirmation.
          push({ v: 'success', title: options.ok, ...(undo === undefined || offer.aborted ? {} : { action: t('undo'), signal: offer, onAction: () => { withdrawOffer(push); void undo.undo() } }) })
        }
        options.onOk?.(result)
        if (retried) options.onForced?.(result)
      } else if (result.status === 'in-use') setInUse({ bindings: result.bindings, again: () => { void go(true, true) } })
      else if (result.status === 'pending') push({ v: 'info', title: t('sentToTheInbox') })
      else push({ v: 'error', title: storeResultError(result, t) })
      return result
    }
    return go(options.force === true, false)
  }, [run, today, push, t])
  const patch = useCallback((id: Id, changes: Partial<Task>) => {
    const { project, ...rest } = changes
    if (project !== undefined) return act(() => actions.moveTask({ id, project }))
    if (rest.status === 'canceled') return act(() => actions.cancelTask({ id }))
    return act(() => actions.updateTask({ id, patch: rest }))
  }, [act])
  const create = useCallback<UseDo['create']>((title, def, options = {}) => {
    const requested = def.project?.trim()
    const project = requested !== undefined && requested !== ''
      ? requested
      : work.projects.find(item => item.status === 'active')?.id
    const { project: _ignored, milestone, ...rest } = def
    return act(
      () => actions.createTask({
        title,
        ...rest,
        ...(milestone == null || milestone.trim() === '' ? {} : { milestone }),
        ...(project === undefined ? {} : { project }),
      }),
      { ok: options.quiet === true ? undefined : t('createdTheTask'), onOk: (result) => { if (typeof result.value === 'string') options.onId?.(result.value) } },
    )
  }, [act, work.projects, t])
  const remove = useCallback(async (ids: Id[], force = false) => {
    const forced = (result: Extract<StoreResult, { ok: true }>): void => { push({ v: 'success', title: t('deletedP1Tasks.one', { p1: 1 }), action: t('undo'), signal: undoOffer(push), onAction: () => { withdrawOffer(push); void result.undo?.undo() } }) }
    const started = ids.map(id => act(() => actions.deleteTask({ id }), { force, onForced: forced }))
    // Taken after every delete has started, so a later change withdraws the one Undo they share.
    const offer = undoOffer(push)
    const done = (await Promise.all(started)).filter(result => result.ok)
    if (done.length > 0) push({ v: 'success', title: t(done.length === 1 ? 'deletedP1Tasks.one' : 'deletedP1Tasks', { p1: done.length }), ...(offer.aborted ? {} : { action: t('undo'), signal: offer, onAction: () => { withdrawOffer(push); for (const result of done) void result.undo?.undo() } }) })
    return done.length
  }, [act, push, t])
  const node = inUse === null ? null : (
    <ConfirmDialog title={t('inUse')} confirmLabel={t('stopAndDelete')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setInUse(null) }}
      onConfirm={() => { inUse.again(); setInUse(null) }}>
      <ul>{inUse.bindings.map((binding, index) => <li key={index}>{binding.label ?? binding.why}</li>)}</ul>
    </ConfirmDialog>
  )
  return useMemo(() => ({ act, patch, patchMany: (ids, changes) => { ids.forEach((id) => { void patch(id, changes) }) }, create, remove,
    node, undoOffer: () => undoOffer(push) }),
  [act, patch, create, remove, node, push])
}

/**
 * Format a day given as an offset from today.
 * @returns a formatter taking the offset and `Intl.DateTimeFormat` options.
 */
export function useFmtDate(): (offset: number, options?: Intl.DateTimeFormatOptions) => string {
  const { today, locale } = useWork()
  return (offset, options = { month: 'short', day: 'numeric' }) => formatDay(today + offset, locale, options)
}
