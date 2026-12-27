/**
 * Pure derivations for the Projects overview (Table, Timeline, Board) and full Project page:
 * category hues, lifecycle grouping (`Active | Planned | Finished`), real-data status lines,
 * timeline bar ranges with late slippage, and client-side task-completion progress curves.
 */

import {
  CATEGORY_HUES,
  categoryHueOf,
  type CategoryHue,
  type ChangeChipProps,
  type TrendPoint,
  type TrendTick,
  localDayOf,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { Translate } from '../locales.ts'
import { isActiveWorkTask } from '../model.ts'
import type { InboxApproval, Milestone, Person, Project, Run, Task } from './model.tsx'

/** Project lifecycle group on the Projects tab. */
export type ProjectGroupKind = 'active' | 'planned' | 'finished'

/** Ordered project lifecycle groups. */
export const PROJECT_GROUP_ORDER: readonly ProjectGroupKind[] = ['active', 'planned', 'finished']

/** Task carrying both `start` and `due` day offsets for timeline placement. */
export type DatedTask = Task & { readonly start: number; readonly due: number }

/** Derived summary for one project across Table, Timeline, Board, and the Project page. */
export interface ProjectSummary {
  readonly project: Project
  readonly hue: CategoryHue
  readonly group: ProjectGroupKind
  readonly archived: boolean
  readonly activeTasks: readonly Task[]
  readonly datedTasks: readonly DatedTask[]
  readonly doneCount: number
  readonly runningCount: number
  readonly totalCount: number
  readonly pct: number
  /** Percentage points gained in the last 7 days when completion times are recorded; otherwise `undefined`. */
  readonly weekPoints: number | undefined
  readonly expectedShare: number | undefined
  readonly startDay: number
  readonly endDay: number
  readonly lateEndDay: number | null
  readonly isLate: boolean
  readonly dotTone: 'ok' | 'warn' | 'bad' | ''
  readonly statusLine: string
  /** Concise status line for surfaces that already show percent done and next milestone separately. */
  readonly cardStatus: string
  readonly barLabel: string
  readonly milestones: readonly Milestone[]
  readonly nextMilestone: Milestone | undefined
}

/** Progress curve data derived strictly from finished tasks and their recorded timestamps. */
export interface ProjectProgressCurve {
  readonly points: readonly TrendPoint[]
  readonly plan: readonly [TrendPoint, TrendPoint]
  readonly forecast: TrendPoint | undefined
  readonly ticks: readonly TrendTick[]
  readonly startDay: number
  readonly endDay: number
}

const HUE_SET: ReadonlySet<string> = new Set(CATEGORY_HUES)

const PROJECT_ID_HUES: Readonly<Record<string, CategoryHue>> = {
  launch: 'orange',
  finance: 'emerald',
  onboard: 'sky',
  kb: 'violet',
}

/**
 * Resolve a theme {@link CategoryHue} for a project without raw CSS literals.
 * @param project - project view model.
 * @param finished - whether the project is finished or archived.
 * @returns a theme category hue.
 */
export function projectHueOf(project: Project, finished = false): CategoryHue {
  if (project.status === 'archived') return 'slate'
  const directId = PROJECT_ID_HUES[project.id]
  if (directId !== undefined) return finished ? 'slate' : directId
  const raw = project.hue.trim().toLowerCase()
  if (HUE_SET.has(raw)) return raw as CategoryHue
  const tokenMatch = /--dsw-cat-([a-z]+)/u.exec(raw)
  if (tokenMatch?.[1] !== undefined && HUE_SET.has(tokenMatch[1])) {
    return tokenMatch[1] as CategoryHue
  }
  if (raw.includes('success')) return 'emerald'
  if (raw.includes('info')) return 'sky'
  if (raw.includes('warn')) return 'amber'
  if (raw.includes('danger')) return 'rose'
  return finished ? 'slate' : categoryHueOf(project.id)
}

/**
 * Narrow a task to one that carries at least one date (`start` or `due`).
 * @param task - candidate work task.
 * @returns true when the task has a start or due date.
 */
export function isDatedTask(task: Task): boolean {
  return task.start !== null || task.due !== null
}

function toDatedTask(task: Task): DatedTask | undefined {
  const start = task.start ?? task.due
  const due = task.due ?? task.start
  if (start === null || due === null) return undefined
  return { ...task, start, due: Math.max(start, due) }
}

/**
 * Compute subtask or completion progress share (`0..1`) and display percentage (`null` when unstarted without subtasks).
 * @param task - work task.
 * @returns fill share in `0..1` and optional integer percentage (`0..100`) from real subtask/done counts.
 */
export function taskStepProgress(task: Task): { readonly share: number; readonly pct: number | null } {
  if (task.status === 'done') return { share: 1, pct: 100 }
  const subs = task.subs
  if (subs !== undefined && subs.length > 0) {
    const doneSubs = subs.filter(item => item.done).length
    const share = doneSubs / subs.length
    return { share, pct: doneSubs > 0 ? Math.round(share * 100) : null }
  }
  return { share: 0, pct: null }
}

/**
 * Build a short localized status line for an expanded step row on the Projects timeline.
 * @param task - dated task step.
 * @param context - approvals, waiting sessions, person lookup, date formatter, and translator.
 * @returns localized status text and whether it denotes a blocker.
 */
export function buildStepNote(
  task: Task,
  context: {
    readonly approvals: readonly InboxApproval[]
    readonly waitingSessions: ReadonlyMap<string, string>
    readonly runs: readonly Run[]
    readonly personOf: (id: string | null | undefined) => Person | undefined
    readonly personName: (person: Person | undefined) => string
    readonly fmt: (offset: number) => string
    readonly t: Translate
  },
): { readonly text: string; readonly danger: boolean } {
  const { approvals, waitingSessions, runs, personOf, personName, fmt, t } = context
  if (task.blocked === true && task.status !== 'done' && task.status !== 'canceled') {
    return { text: t('proj.step.blocked'), danger: true }
  }
  const taskRuns = runs.filter(run => run.task === task.id)
  const activeRun = taskRuns.find(run => run.status === 'running')
  const sessionRef = activeRun?.session ?? task.sessionId
  const approval = approvals.find(item => item.task === task.id)
  const waits = approval !== undefined || (sessionRef !== undefined && waitingSessions.has(sessionRef))
  if (waits) {
    const agentId = approval?.agent ?? activeRun?.agent ?? task.assignee
    const agent = personName(personOf(agentId)) || (agentId ?? t('agent2'))
    return { text: t('proj.step.waiting', { agent }), danger: false }
  }
  if (task.status === 'progress' || task.status === 'review') {
    return { text: t(`status.${task.status}`), danger: false }
  }
  if (task.start !== null && task.start > 0) {
    return { text: t('proj.step.startsOn', { date: fmt(task.start) }), danger: false }
  }
  return { text: t(`status.${task.status}`), danger: false }
}

/**
 * Derive {@link ProjectSummary} metrics, lifecycle group, timeline span, and status sentence for one project.
 * @param project - project entity view model.
 * @param context - workspace tasks, milestones, runs, approvals, people, date formatter, today epoch day, and translator.
 * @returns complete derived summary for the project.
 */
export function summarizeProject(
  project: Project,
  context: {
    readonly tasks: readonly Task[]
    readonly milestones: readonly Milestone[]
    readonly runs: readonly Run[]
    readonly approvals: readonly InboxApproval[]
    readonly personOf: (id: string | null | undefined) => Person | undefined
    readonly personName: (person: Person | undefined) => string
    readonly fmt: (offset: number) => string
    readonly today: number
    readonly t: Translate
  },
): ProjectSummary {
  const { tasks, milestones: allMilestones, runs, approvals, personOf, personName, fmt, today, t } = context
  const archived = project.status === 'archived'
  const activeTasks = tasks.filter(item => item.project === project.id && isActiveWorkTask(item))
  const datedTasks = activeTasks
    .flatMap((item) => {
      const dated = toDatedTask(item)
      return dated === undefined ? [] : [dated]
    })
    .sort((a, b) => a.start - b.start || a.due - b.due)
  const doneCount = activeTasks.filter(item => item.status === 'done').length
  const runningCount = activeTasks.filter(item => item.status === 'progress' || item.status === 'review').length
  const totalCount = activeTasks.length
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0

  const finished = archived || (totalCount > 0 && doneCount === totalCount)
  const planned = !finished && doneCount === 0 && runningCount === 0 && project.due > 0 && project.health === 'on'
  const group: ProjectGroupKind = finished ? 'finished' : planned ? 'planned' : 'active'
  const hue = projectHueOf(project, finished && archived)

  const milestones = allMilestones.filter(item => item.project === project.id).sort((a, b) => a.at - b.at)
  const upcomingMilestone = milestones.find(item => item.at >= 0) ?? milestones.at(-1)
  const nextMilestone = finished ? undefined : milestones.find(item => item.at >= 0)

  const doneTasks = activeTasks.filter(item => item.status === 'done')
  const doneEndTimes = doneTasks.map(task => finishedAt(task, runs))
  const allDoneDated = doneEndTimes.every((endedAt): endedAt is number => typeof endedAt === 'number')
  const doneOffsets = allDoneDated ? doneEndTimes.map(ms => localDayOf(ms) - today) : []
  const doneIn7d = doneOffsets.filter(day => day > -7).length
  const existed7dAgo = (project.createdAt !== undefined && localDayOf(project.createdAt) - today <= -7)
    || activeTasks.some(task => task.createdAt !== undefined && localDayOf(task.createdAt) - today <= -7)
  const weekPoints = !archived && totalCount > 0 && allDoneDated && (doneIn7d > 0 || (group === 'active' && existed7dAgo))
    ? pct - Math.round(((doneCount - doneIn7d) / totalCount) * 100)
    : undefined

  const createdOffset = project.createdAt === undefined ? undefined : localDayOf(project.createdAt) - today
  const taskStarts = datedTasks.map(item => item.start)
  const taskDues = activeTasks.flatMap(item => (item.due === null ? [] : [item.due]))
  const minTaskStart = taskStarts.length > 0 ? Math.min(...taskStarts) : undefined
  const maxTaskDue = taskDues.length > 0 ? Math.max(...taskDues) : undefined

  const realStart = minTaskStart
    ?? (createdOffset !== undefined && createdOffset <= project.due ? createdOffset : undefined)
  const rawStart = realStart
    ?? (group === 'planned' ? Math.max(1, project.due - 14) : Math.min(0, project.due - 14))
  const startDay = Math.min(rawStart, project.due)
  const endDay = Math.max(startDay + 1, project.due)

  const slippedTarget = !finished && maxTaskDue !== undefined && maxTaskDue > project.due
    ? maxTaskDue
    : (!finished && project.due < 0 ? 0 : null)
  const lateEndDay = slippedTarget !== null && slippedTarget > project.due ? slippedTarget : null

  const spanDays = endDay - startDay
  const expectedShare = realStart !== undefined && spanDays > 0 && startDay <= 0
    ? Math.min(1, Math.max(0, (0 - startDay) / spanDays))
    : undefined

  const blockedTask = activeTasks.find(item => item.blocked === true && item.status !== 'done')
  const projectApproval = approvals.find(
    item => item.project === project.id || (item.task !== undefined && activeTasks.some(task => task.id === item.task)),
  )
  const isLate = group === 'active' && (
    project.due < 0 || lateEndDay !== null || project.health === 'risk' || project.health === 'off'
  )

  let dotTone: ProjectSummary['dotTone'] = ''
  if (archived) dotTone = ''
  else if (finished) dotTone = 'ok'
  else if (project.health === 'off') dotTone = 'bad'
  else if (isLate || blockedTask !== undefined || projectApproval !== undefined) dotTone = 'warn'
  else if (group === 'active') dotTone = 'ok'

  let statusLine: string
  if (archived) {
    statusLine = t('proj.status.archived')
  } else if (finished) {
    const taskEndTimes = activeTasks.map(task => finishedAt(task, runs))
    const everyTaskDated = taskEndTimes.length > 0
      && taskEndTimes.every((endedAt): endedAt is number => typeof endedAt === 'number')
    const latestEnd = everyTaskDated ? Math.max(...taskEndTimes) : undefined
    const finishOffset = latestEnd !== undefined ? localDayOf(latestEnd) - today : undefined
    statusLine = finishOffset !== undefined
      ? t('proj.status.doneOn', { date: fmt(finishOffset) })
      : t(doneCount === 1 ? 'proj.status.allDone.one' : 'proj.status.allDone', { count: doneCount })
  } else if (project.due < 0) {
    const days = Math.abs(project.due)
    if (projectApproval !== undefined) {
      statusLine = t(days === 1 ? 'proj.status.lateWaiting.one' : 'proj.status.lateWaiting', { days, title: projectApproval.title })
    } else if (blockedTask !== undefined) {
      statusLine = t(days === 1 ? 'proj.status.lateBlocked.one' : 'proj.status.lateBlocked', { days, title: blockedTask.title[0] })
    } else {
      statusLine = t(days === 1 ? 'proj.status.daysLate.one' : 'proj.status.daysLate', { days })
    }
  } else if (projectApproval !== undefined) {
    const agent = personName(personOf(projectApproval.agent)) || projectApproval.agent
    statusLine = t('proj.status.waitingApproval', { agent })
  } else if (blockedTask !== undefined) {
    statusLine = t('proj.status.blockedByTask', { title: blockedTask.title[0] })
  } else if (project.health === 'off' || project.health === 'risk') {
    const leadText = t(project.health === 'off' ? 'health.off' : 'proj.status.behindPlan')
    const nextText = upcomingMilestone !== undefined
      ? t('proj.status.nextMilestone', { title: upcomingMilestone.title[0], date: fmt(upcomingMilestone.at) })
      : fmt(project.due)
    statusLine = `${leadText} · ${nextText}`
  } else if (group === 'planned') {
    if (minTaskStart !== undefined && minTaskStart > 0) {
      statusLine = t('proj.status.startsOn', { date: fmt(minTaskStart) })
    } else if (upcomingMilestone !== undefined) {
      statusLine = t('proj.status.nextMilestone', { title: upcomingMilestone.title[0], date: fmt(upcomingMilestone.at) })
    } else if (project.description !== undefined && project.description.trim() !== '') {
      statusLine = project.description.trim()
    } else {
      statusLine = t('proj.status.targetDate', { date: fmt(project.due) })
    }
  } else if (upcomingMilestone !== undefined) {
    statusLine = t('proj.status.nextMilestone', { title: upcomingMilestone.title[0], date: fmt(upcomingMilestone.at) })
  } else {
    const inFlight = activeTasks.find(item => item.status === 'progress' || item.status === 'review')
    statusLine = inFlight !== undefined
      ? t('proj.status.workingOn', { title: inFlight.title[0] })
      : t('proj.status.targetDate', { date: fmt(project.due) })
  }

  const barLabel = upcomingMilestone?.title[0] ?? fmt(project.due)

  let cardStatus: string
  if (archived) {
    cardStatus = t('proj.status.archived')
  } else if (finished) {
    const latestEnd = totalCount > 0 && allDoneDated ? Math.max(...doneEndTimes) : undefined
    const finishOffset = latestEnd !== undefined ? localDayOf(latestEnd) - today : undefined
    cardStatus = finishOffset !== undefined
      ? t('proj.status.doneOn', { date: fmt(finishOffset) })
      : t('proj.status.targetDate', { date: fmt(project.due) })
  } else if (project.due < 0 || projectApproval !== undefined || blockedTask !== undefined) {
    cardStatus = statusLine
  } else if (project.health === 'off') {
    cardStatus = t('health.off')
  } else if (project.health === 'risk') {
    cardStatus = t('health.risk')
  } else if (group === 'planned') {
    cardStatus = minTaskStart !== undefined && minTaskStart > 0
      ? t('proj.status.startsOn', { date: fmt(minTaskStart) })
      : t('proj.status.targetDate', { date: fmt(project.due) })
  } else {
    cardStatus = t('health.on')
  }

  return {
    project,
    hue,
    group,
    archived,
    activeTasks,
    datedTasks,
    doneCount,
    runningCount,
    totalCount,
    pct,
    weekPoints,
    expectedShare,
    startDay,
    endDay,
    lateEndDay,
    isLate,
    dotTone,
    statusLine,
    cardStatus,
    barLabel,
    milestones,
    nextMilestone,
  }
}

/**
 * Build `ChangeChip` props for a project's recorded 7-day percentage-point change.
 * @param weekPoints - percentage points gained or lost in 7 days, or `undefined` when unrecorded.
 * @param t - localized translator.
 * @returns `ChangeChipProps`, or `undefined` when no 7-day change is recorded.
 */
export function projectWeekChange(weekPoints: number | undefined, t: Translate): ChangeChipProps | undefined {
  if (weekPoints === undefined) return undefined
  const trend = weekPoints > 0 ? 'up' : weekPoints < 0 ? 'down' : 'flat'
  const sentiment = weekPoints > 0 ? 'positive' : weekPoints < 0 ? 'negative' : 'neutral'
  return {
    trend,
    sentiment,
    text: `${Math.abs(weekPoints)}%`,
    label: trend === 'flat'
      ? t('proj.change.same')
      : t(trend === 'up' ? 'proj.change.up' : 'proj.change.down', { pct: Math.abs(weekPoints) }),
  }
}

/**
 * Rank contributors who finished tasks in a project from recorded task assignees and completed runs.
 * @param activeTasks - active work tasks belonging to the project.
 * @param runs - workspace runs used when an unassigned task was finished by an agent run.
 * @returns sorted `{ personId, count }` rows with `count > 0`, descending by finished count.
 */
export function rankProjectFinishers(
  activeTasks: readonly Task[],
  runs: readonly Run[],
): readonly { readonly personId: string; readonly count: number }[] {
  const counts = new Map<string, number>()
  for (const task of activeTasks) {
    if (task.status !== 'done') continue
    const finisher = task.assignee ?? runs.find(run => run.task === task.id && run.status === 'done')?.agent
    if (finisher === undefined || finisher === '') continue
    counts.set(finisher, (counts.get(finisher) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([personId, count]) => ({ personId, count }))
    .sort((a, b) => b.count - a.count || a.personId.localeCompare(b.personId))
}

/**
 * Read when a finished task was completed: its stored instant, or the end of its last finished run on older records.
 * @param task - finished task.
 * @param runs - workspace runs.
 * @returns the instant in epoch milliseconds, or `undefined` when none is recorded.
 */
function finishedAt(task: Task, runs: readonly Run[]): number | undefined {
  if (task.completedAt !== undefined) return task.completedAt
  const ends = runs.flatMap(run => run.task === task.id && run.status === 'done' && typeof run.result?.endedAt === 'number' ? [run.result.endedAt] : [])
  return ends.length === 0 ? undefined : Math.max(...ends)
}

/**
 * Compute the project progress curve strictly from real finished task timestamps against the linear plan.
 * Never invents synthetic historical completion percentages.
 * @param summary - derived project summary.
 * @param runs - workspace runs, whose end dates tasks without a stored completion time.
 * @param today - today's UTC epoch day.
 * @param fmt - localized day-offset formatter.
 * @param t - localized translator.
 * @returns normalized points, plan line, optional pace forecast, and axis date ticks for {@link TrendChart}.
 */
export function computeProjectProgressCurve(
  summary: ProjectSummary,
  runs: readonly Run[],
  today: number,
  fmt: (offset: number) => string,
  t: Translate,
): ProjectProgressCurve {
  const { project, activeTasks, milestones } = summary
  const total = activeTasks.length
  const doneTasks = activeTasks.filter(task => task.status === 'done')

  const completionDays: number[] = []
  for (const task of doneTasks) {
    const at = finishedAt(task, runs)
    if (at !== undefined) completionDays.push(Math.min(0, localDayOf(at) - today))
  }
  completionDays.sort((a, b) => a - b)

  const earliestCompletion = completionDays[0]
  const startDay = Math.min(
    summary.startDay,
    earliestCompletion ?? summary.startDay,
    0,
  )
  const planEndDay = Math.max(startDay + 1, project.due)
  const axisEndDay = Math.max(planEndDay, 0, summary.lateEndDay ?? planEndDay)
  const span = Math.max(1, axisEndDay - startDay)
  const xOf = (day: number): number => Math.min(1, Math.max(0, (day - startDay) / span))

  const plan: readonly [TrendPoint, TrendPoint] = [
    { x: xOf(startDay), y: 0 },
    { x: xOf(planEndDay), y: 1 },
  ]

  const points: TrendPoint[] = []
  if (total > 0 && completionDays.length === doneTasks.length && (startDay < 0 || doneTasks.length > 0)) {
    const distinctDays = [...new Set([startDay, ...completionDays, 0])].filter(d => d >= startDay && d <= 0).sort((a, b) => a - b)
    for (const day of distinctDays) {
      const completedByDay = day === startDay && completionDays.every(d => d > startDay)
        ? 0
        : completionDays.filter(d => d <= day).length
      const share = completedByDay / total
      const dateLabel = day === 0 ? t('proj.curve.today') : fmt(day)
      points.push({
        x: xOf(day),
        y: share,
        text: t('proj.curve.point', { date: dateLabel, pct: Math.round(share * 100) }),
      })
    }
  }

  let forecast: TrendPoint | undefined
  const lastPoint = points.at(-1)
  if (
    lastPoint !== undefined
    && points.length >= 2
    && startDay < 0
    && axisEndDay > 0
    && doneTasks.length > 0
    && doneTasks.length < total
  ) {
    const elapsedDays = 0 - startDay
    const dailyRate = (doneTasks.length / total) / elapsedDays
    const projectedAtEnd = (doneTasks.length / total) + dailyRate * axisEndDay
    if (projectedAtEnd >= 1 && dailyRate > 0) {
      const daysToFinish = (1 - doneTasks.length / total) / dailyRate
      forecast = { x: xOf(Math.min(axisEndDay, daysToFinish)), y: 1 }
    } else {
      forecast = { x: 1, y: Math.min(1, Math.max(lastPoint.y, projectedAtEnd)) }
    }
  }

  const ticks: TrendTick[] = []
  const pushTick = (day: number, label: string, current = false): void => {
    const at = xOf(day)
    if (ticks.some(existing => Math.abs(existing.at - at) < 0.11)) return
    ticks.push({ at, label, ...(current ? { current: true } : {}) })
  }
  pushTick(startDay, fmt(startDay))
  if ((startDay < 0 && axisEndDay > 0) || axisEndDay === 0) {
    pushTick(0, t('proj.curve.today'), true)
  }
  pushTick(axisEndDay, fmt(axisEndDay))
  for (const ms of milestones) {
    if (ms.at > startDay && ms.at < axisEndDay) pushTick(ms.at, fmt(ms.at))
  }
  if (startDay < -10) {
    const midPast = Math.round(startDay / 2)
    pushTick(midPast, fmt(midPast))
  }
  ticks.sort((a, b) => a.at - b.at)

  return { points, plan, forecast, ticks, startDay, endDay: axisEndDay }
}

/**
 * Read which run and Session a start created.
 * @param value - result value of the start.
 * @returns the ids that are present.
 */
export function startedRunIds(value: unknown): { readonly sessionId: string | undefined; readonly runId: string | undefined } {
  if (value === null || typeof value !== 'object') return { sessionId: undefined, runId: undefined }
  return {
    sessionId: 'session' in value && typeof value.session === 'string' ? value.session : undefined,
    runId: 'id' in value && typeof value.id === 'string' ? value.id : undefined,
  }
}
