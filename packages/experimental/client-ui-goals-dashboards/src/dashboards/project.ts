/** Pure card projection from already access-filtered rows. */
import { assertNever } from '@moonweaveai/dsh-util-values'
import { DASHBOARD_TASK_STATUSES, type DashboardCard, type DashboardDocument } from './document.ts'
import type { DashboardCardView, DashboardPageAccess, DashboardPoint, DashboardSourceView } from './types.ts'

/** One task the caller can read. */
export interface ProjectTask {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly assigneeId: string | null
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
  readonly objectives: readonly ProjectObjective[]
  readonly objectivesStatus: 'ok' | 'unavailable'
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
    return { id: card.id, title: card.title, kind: 'metric', value: tasks.length, status: 'ok' }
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

function chart(card: Extract<DashboardCard, { kind: 'line' | 'bar' | 'pie' }>, input: ProjectInput): DashboardCardView {
  if (card.source === 'objectives') {
    return {
      id: card.id, title: card.title, kind: card.kind, source: card.source, truncated: false, status: input.objectivesStatus,
      points: input.objectivesStatus === 'ok'
        ? input.objectives.filter(row => row.root).map(row => ({ label: row.title, value: row.progress }))
        : [],
    }
  }
  const points: DashboardPoint[] = []
  for (const status of DASHBOARD_TASK_STATUSES) {
    const value = input.tasks.filter(task => task.status === status).length
    if (value > 0) points.push({ label: status, value })
  }
  return { id: card.id, title: card.title, kind: card.kind, source: card.source, points, status: 'ok', truncated: input.tasksTruncated }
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
