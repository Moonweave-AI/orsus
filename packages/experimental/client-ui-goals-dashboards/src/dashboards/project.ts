/** Card projection from access-filtered rows and validation of inherited Space access. */
import type { Context } from '@moonweaveai/cordis'
import { keyResultProgress, type KeyResultView } from '@moonweaveai/dsh-experimental-objectives'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { DASHBOARD_TASK_STATUSES, type DashboardCard, type DashboardCardView, type DashboardDocument, type DashboardPageAccess, type DashboardPoint, type DashboardSourceView } from './types.ts'

/**
 * Check that a page and all its active ancestors inherit Space-wide read access.
 * @param registry - ledger containing the page and its ancestors.
 * @param page - page whose inherited grants are inspected.
 * @returns whether ordinary Space members can inherit access without a role-specific grant.
 */
export function canInheritSpaceAccess(registry: Context['spaceRegistry'], page: {
  readonly parentId: string | null
  readonly spaceId: string
  readonly aclMode: string
}): boolean {
  if (page.aclMode !== 'inherit' || registry.getSpace(page.spaceId)?.settings.memberCanReadInherited !== true) return false
  const seen = new Set<string>()
  let parentId = page.parentId
  while (parentId !== null) {
    const parent = registry.getPage(parentId)
    if (parent === undefined || parent.spaceId !== page.spaceId || parent.lifecycle !== 'active' || parent.aclMode !== 'inherit'
      || registry.pageAudience(parentId) !== 'space' || seen.has(parentId)) return false
    seen.add(parentId)
    parentId = parent.parentId
  }
  return true
}

/** One task the caller can read. */
export interface ProjectTask {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly assigneeId: string | null
  readonly createdAt?: string
}

/** One objective measurement. `root` marks a top-level objective. */
export interface ProjectObjective {
  readonly id: string
  readonly title: string
  readonly progress: number
  readonly root: boolean
}

/** One story after score fields the card is allowed to show were copied. */
export interface ProjectStory {
  readonly id: string
  readonly title: string
  readonly relevance: number
  readonly cosine: number
  readonly credibility: number
  readonly novelty: number
  readonly routedResidents: readonly string[]
}

/** Active member lane before open-task counts are added. */
export interface ProjectLane {
  readonly id: string
  readonly name: string
}

/** Rows gathered for one read. Each row was already limited to what this caller can see. */
export interface ProjectInput {
  readonly tasks: readonly ProjectTask[]
  readonly tasksTruncated: boolean
  /** Time when the visible task sample was read. */
  readonly sampledAt?: number
  readonly objectives: readonly ProjectObjective[]
  readonly objectivesStatus: 'ok' | 'unavailable'
  readonly goalHistory?: GoalHistory
  readonly workforce: readonly { readonly state: string; readonly count: number }[]
  readonly workforceStatus: 'ok' | 'unavailable'
  readonly stories: readonly ProjectStory[]
  readonly storiesTruncated: boolean
  readonly storiesStatus: 'ok' | 'unavailable'
  readonly lanes: readonly ProjectLane[]
  /**
   * Recheck one referenced page.
   * @param pageId - page named by a card.
   * @returns access and, when visible, the current title.
   */
  page(pageId: string): { readonly access: DashboardPageAccess; readonly title?: string }
  /**
   * Display name for an assignee id.
   * @param id - principal or agent id.
   * @returns the name to show.
   */
  memberName(id: string): string
  /**
   * Resolve a summary author from the active Space roster.
   * @param id - stored summary author.
   * @returns the display name when this Space currently exposes the author.
   */
  summaryAuthorName(id: string): string | undefined
}

const OPEN_EXCLUDED = new Set(['done', 'cancelled'])

/**
 * Project every card. An aborted signal stops before the next card.
 * @param document - stored cards.
 * @param input - rows this caller may see.
 * @param signal - cancels the projection.
 * @returns card views in document order.
 */
export function projectCards(document: DashboardDocument, input: ProjectInput, signal: AbortSignal): readonly DashboardCardView[] {
  return document.cards.map((card) => {
    signal.throwIfAborted()
    return projectCard(card, input)
  })
}

function projectCard(card: DashboardCard, input: ProjectInput): DashboardCardView {
  switch (card.kind) {
    case 'metric': return metric(card, input)
    case 'line':
    case 'bar':
    case 'pie': return chart(card, input)
    case 'task-list': return {
      id: card.id, title: card.title, kind: 'task-list', truncated: input.tasksTruncated,
      tasks: input.tasks.map(task => ({
        id: task.id, title: task.title, status: task.status,
        assignee: task.assigneeId === null ? null : input.memberName(task.assigneeId),
      })),
    }
    case 'burndown': return {
      id: card.id, title: card.title, kind: 'burndown', truncated: input.tasksTruncated,
      remaining: input.tasks.filter(task => !OPEN_EXCLUDED.has(task.status)).length,
      done: input.tasks.filter(task => task.status === 'done').length,
    }
    case 'workload': return { id: card.id, title: card.title, kind: 'workload', truncated: input.tasksTruncated, lanes: lanes(input) }
    case 'workforce': return { id: card.id, title: card.title, kind: 'workforce', counts: input.workforce, status: input.workforceStatus }
    case 'signal-radar': return {
      id: card.id, title: card.title, kind: 'signal-radar', stories: input.stories,
      status: input.storiesStatus, truncated: input.storiesTruncated,
    }
    case 'agent-summary': {
      const authorName = input.summaryAuthorName(card.authorId)
      return {
        id: card.id, title: card.title, kind: 'agent-summary', body: card.body, authorId: card.authorId,
        ...(authorName === undefined ? {} : { authorName }),
        generatedAt: card.generatedAt, sources: card.sources.map(source => sourceView(source, input)),
      }
    }
    case 'embedded-page': return embedded(card, input)
    default: return assertNever(card)
  }
}

function metric(card: Extract<DashboardCard, { kind: 'metric' }>, input: ProjectInput): DashboardCardView {
  const { source } = card
  if (source.kind === 'tasks') {
    const status = source.status
    const tasks = status === undefined ? input.tasks : input.tasks.filter(task => task.status === status)
    const recentCreations = status === undefined && !input.tasksTruncated && input.sampledAt !== undefined
      ? dailyCreations(tasks, input.sampledAt) : []
    return {
      id: card.id, title: card.title, kind: 'metric', value: tasks.length, status: 'ok',
      ...(recentCreations.length === 0 ? {} : { recentCreations }),
    }
  }
  if (input.objectivesStatus === 'unavailable') {
    return { id: card.id, title: card.title, kind: 'metric', value: null, status: 'unavailable' }
  }
  const found = input.objectives.find(row => row.id === source.objectiveId)
  return {
    id: card.id, title: card.title, kind: 'metric',
    value: found === undefined ? null : found.progress,
    status: found === undefined ? 'missing' : 'ok',
  }
}

const DAY_MS = 86_400_000
const WEEK_DAYS = 7

function dailyCreations(tasks: readonly ProjectTask[], sampledAt: number): DashboardPoint[] {
  const today = Math.floor(sampledAt / DAY_MS) * DAY_MS
  const start = today - WEEK_DAYS * DAY_MS
  const counts = Array.from({ length: WEEK_DAYS }, () => 0)
  for (const task of tasks) {
    if (task.createdAt === undefined) continue
    const at = Date.parse(task.createdAt)
    if (at >= start && at < today) {
      const index = Math.floor((at - start) / DAY_MS)
      counts[index] = (counts[index] ?? 0) + 1
    }
  }
  return counts.some(Boolean) ? counts.map((value, index) => ({
    label: new Date(start + index * DAY_MS).toISOString().slice(0, 10), value,
  })) : []
}

function chart(card: Extract<DashboardCard, { kind: 'line' | 'bar' | 'pie' }>, input: ProjectInput): DashboardCardView {
  if (card.source === 'goal-history') return {
    id: card.id, title: card.title, kind: card.kind, source: card.source,
    points: input.goalHistory?.points ?? [], status: input.objectivesStatus, truncated: input.goalHistory?.truncated ?? false,
  }
  if (card.source === 'objectives') {
    return {
      id: card.id, title: card.title, kind: card.kind, source: card.source, truncated: false, status: input.objectivesStatus,
      points: input.objectivesStatus === 'ok' ? objectivePoints(input.objectives) : [],
    }
  }
  return { id: card.id, title: card.title, kind: card.kind, source: card.source, points: taskStatusPoints(input.tasks), status: 'ok', truncated: input.tasksTruncated }
}

/**
 * Count task statuses represented by the caller's visible tasks.
 * @param tasks - visible task sample.
 * @returns task counts in the product's status order.
 */
export function taskStatusPoints(tasks: readonly ProjectTask[]): DashboardPoint[] {
  const points: DashboardPoint[] = []
  for (const status of DASHBOARD_TASK_STATUSES) {
    const value = tasks.filter(task => task.status === status).length
    if (value > 0) points.push({ label: status, value })
  }
  return points
}

/**
 * Read measured progress for the caller's visible root objectives.
 * @param objectives - visible measurements.
 * @returns progress in the order supplied by the objective service.
 */
export function objectivePoints(objectives: readonly ProjectObjective[]): DashboardPoint[] {
  return objectives.filter(row => row.root).map(row => ({ label: row.title, value: row.progress }))
}

/** Recent objective readings and whether earlier observations fall outside the rendering limit. */
export interface GoalHistory {
  readonly points: readonly DashboardPoint[]
  readonly truncated: boolean
}

const WEEK_MS = WEEK_DAYS * DAY_MS
const LINE_POINT_LIMIT = 64

/**
 * Fold visible manual check-ins into weighted progress over the latest seven days.
 * A result contributes from its first observation in the window. Samples at the same timestamp are applied together.
 * @param results - key results from the configured Space's shared objective tree.
 * @param now - the current time in epoch milliseconds.
 * @param signal - cancels scans of retained records.
 * @returns actual sample timestamps and their aggregate progress percentages.
 */
export function goalHistoryPoints(results: readonly KeyResultView[], now: number, signal: AbortSignal): GoalHistory {
  const events: { readonly at: number; readonly id: string; readonly percent: number; readonly weight: number }[] = []
  for (const result of results) {
    signal.throwIfAborted()
    if (result.binding.kind !== 'manual') continue
    for (const point of result.history) {
      if (point.by === 'binding' || point.state !== 'ok' || point.at < now - WEEK_MS || point.at > now) continue
      events.push({ at: point.at, id: result.id, weight: result.weight,
        percent: keyResultProgress({ ...result, current: point.value, state: point.state }) * 100 })
    }
  }
  events.sort((left, right) => left.at - right.at)
  const lastValues = new Map<string, number>()
  const points: DashboardPoint[] = []
  let weighted = 0
  let weights = 0
  for (const [index, sample] of events.entries()) {
    signal.throwIfAborted()
    const previous = lastValues.get(sample.id)
    if (previous === undefined) weights += sample.weight
    weighted += (sample.percent - (previous ?? 0)) * sample.weight
    lastValues.set(sample.id, sample.percent)
    if (events[index + 1]?.at !== sample.at) {
      points.push({ at: sample.at, label: new Date(sample.at).toISOString(), value: Math.max(0, Math.min(100, weighted / weights)) })
    }
  }
  return { points: points.slice(-LINE_POINT_LIMIT), truncated: points.length > LINE_POINT_LIMIT }
}

type Lane = { id: string; name: string; open: number; unassigned?: boolean }

function lanes(input: ProjectInput): Lane[] {
  const counts = new Map<string, number>()
  let unassigned = 0
  for (const task of input.tasks) {
    if (OPEN_EXCLUDED.has(task.status)) continue
    if (task.assigneeId === null) unassigned += 1
    else counts.set(task.assigneeId, (counts.get(task.assigneeId) ?? 0) + 1)
  }
  const rows: Lane[] = input.lanes.map(lane => ({ id: lane.id, name: lane.name, open: counts.get(lane.id) ?? 0 }))
  for (const [id, open] of counts) {
    if (input.lanes.some(lane => lane.id === id)) continue
    rows.push({ id, name: input.memberName(id), open })
  }
  if (unassigned > 0) rows.push({ id: '', name: '', open: unassigned, unassigned: true })
  return rows
}

function sourceView(pageId: string, input: ProjectInput): DashboardSourceView {
  const page = input.page(pageId)
  return page.access === 'visible' && page.title !== undefined
    ? { id: pageId, access: 'visible', title: page.title }
    : { id: pageId, access: page.access }
}

function embedded(card: Extract<DashboardCard, { kind: 'embedded-page' }>, input: ProjectInput): DashboardCardView {
  const page = input.page(card.pageId)
  return page.access === 'visible' && page.title !== undefined
    ? { id: card.id, title: card.title, kind: 'embedded-page', pageId: card.pageId, access: 'visible', pageTitle: page.title }
    : { id: card.id, title: card.title, kind: 'embedded-page', pageId: card.pageId, access: page.access }
}
