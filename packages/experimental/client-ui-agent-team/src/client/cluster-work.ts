/**
 * What an agent is working on, read from stored records: its runs, tasks, open request, and calendar.
 * Times on the lanes are recorded instants; work whose start was never recorded is marked at the present only.
 */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  OrgInboxRecord, OrgPlannedBlockRecord, OrgProjectRecord, OrgRunRecord, OrgSnapshot, OrgTaskRecord,
} from './org-swarm-store.ts'
import { meansAgent, type SwarmAgentNode, type SwarmViewModel } from './swarm-data.ts'
import type { ClusterAgentItem, ClusterMissionGroup, ClusterTimelineSegment } from './cluster-types.ts'

/** Mission key of agents whose work names no project, task, run, or Session. */
export const OTHER_WORK = 'other'

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
/** Longest pause between two records of the same step. */
const MERGE_GAP_MS = 5_000

/** Records one agent's row is made of. */
export interface ClusterAgentWork {
  /** Run going on now. */
  readonly currentRun?: OrgRunRecord
  /** Most recent run, going on or finished. */
  readonly lastRun?: OrgRunRecord
  /** Task behind the current run or the open request, otherwise the agent's task in progress. */
  readonly task?: OrgTaskRecord
  /** Mission the agent belongs to while it works or waits. */
  readonly mission: ClusterMissionRef
}

/** Stable reference to the record a mission is named after. */
export interface ClusterMissionRef {
  readonly key: string
  readonly title: string
  readonly icon: ClusterMissionGroup['iconKind']
  readonly projectId?: string
  readonly waveId?: string
  readonly goalText?: string
  readonly ownerId?: string
}

/**
 * Epoch instant of a wall-clock hour on a stored calendar day, in the viewer's time zone.
 * @param day - calendar-day number.
 * @param hour - hour of that day, with fractions.
 * @returns epoch milliseconds.
 */
export function instantOfDayHour(day: number, hour: number): number {
  const date = new Date(day * DAY_MS)
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime() + hour * HOUR_MS
}

/**
 * Mission reference of one project.
 * @param project - stored project.
 * @returns reference keyed by the project.
 */
export function projectMission(project: OrgProjectRecord): ClusterMissionRef {
  return {
    key: `project:${project.id}`,
    title: project.name ?? project.id,
    icon: 'folder',
    projectId: project.id,
    ...(project.description === undefined || project.description.trim() === '' ? {} : { goalText: project.description }),
    ...(project.lead === undefined || project.lead === null ? {} : { ownerId: project.lead }),
  }
}

/**
 * Tasks of one project that belong to its present work: neither deleted, archived, canceled, nor still in the backlog.
 * @param org - workspace records.
 * @param projectId - project to read.
 * @returns the project's tasks in stored order.
 */
export function missionTasks(org: OrgSnapshot, projectId: string): readonly OrgTaskRecord[] {
  return (org.tasks ?? []).filter(tk => tk.project === projectId && tk.trashed !== true && tk.archived !== true
    && tk.status !== 'canceled' && tk.status !== 'backlog')
}

/**
 * Runs of one agent, the newest first.
 * @param agent - agent node of the shared swarm model.
 * @param org - workspace records.
 * @returns the runs; none for an agent without a workspace record.
 */
export function agentRuns(agent: SwarmAgentNode, org: OrgSnapshot): readonly OrgRunRecord[] {
  if (agent.residentId === undefined) return []
  return (org.runs ?? [])
    .filter(run => run.agent === agent.residentId)
    .toSorted((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
}

/**
 * Whether a request to a person comes from one run.
 * @param request - the open request.
 * @param run - the run to compare with.
 * @returns true when both name the same Session or the same task.
 */
export function requestOfRun(request: OrgInboxRecord, run: OrgRunRecord): boolean {
  return (run.session !== undefined && request.toolCall?.sessionId === run.session)
    || (run.task !== undefined && request.task === run.task)
}

/**
 * Choose which of an agent's open requests its row shows: the one that holds up the run going on, else the newest.
 * The others stay in the Inbox and show here once this one is answered.
 * @param inbox - Inbox entries of the agent.
 * @param run - the run going on, when there is one.
 * @returns the request to show, or undefined when nothing waits for a person.
 */
export function openRequestOf(inbox: readonly OrgInboxRecord[], run: OrgRunRecord | undefined): OrgInboxRecord | undefined {
  const open = inbox.filter(item => item.status === 'open' && item.kind !== 'info' && item.kind !== 'mention')
    .toSorted((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return (run === undefined ? undefined : open.find(item => requestOfRun(item, run))) ?? open[0]
}

/**
 * Find the records behind one agent's present work.
 * @param agent - agent node of the shared swarm model.
 * @param org - workspace records.
 * @param request - the agent's open request to a person, when there is one.
 * @param model - shared swarm model carrying the waves of an agent-team Session.
 * @param sessionId - Session the agent works in.
 * @param sessionTitle - title of that Session.
 * @returns runs, task, and mission of the agent.
 */
export function resolveAgentWork(
  agent: SwarmAgentNode,
  org: OrgSnapshot,
  request: OrgInboxRecord | undefined,
  model: SwarmViewModel,
  sessionId: SessionId | undefined,
  sessionTitle: string | undefined,
): ClusterAgentWork {
  const own = agentRuns(agent, org)
  const currentRun = own.find(run => run.status === 'running')
  const lastRun = currentRun ?? own[0]
  const tasks = org.tasks ?? []
  const named = currentRun?.task ?? request?.task
  const task = tasks.find(entry => entry.id === named)
    ?? tasks.find(entry => agent.residentId !== undefined && entry.assignee === agent.residentId
      && (entry.status === 'progress' || entry.status === 'review') && entry.trashed !== true && entry.archived !== true)
  return {
    ...(currentRun === undefined ? {} : { currentRun }),
    ...(lastRun === undefined ? {} : { lastRun }),
    ...(task === undefined ? {} : { task }),
    mission: missionRefOf(agent, org, request, model, currentRun, task, sessionId, sessionTitle),
  }
}

function missionRefOf(
  agent: SwarmAgentNode,
  org: OrgSnapshot,
  request: OrgInboxRecord | undefined,
  model: SwarmViewModel,
  run: OrgRunRecord | undefined,
  task: OrgTaskRecord | undefined,
  sessionId: SessionId | undefined,
  sessionTitle: string | undefined,
): ClusterMissionRef {
  const names = new Set([agent.name, agent.displayName])
  const waves = model.waves.filter(wave =>
    meansAgent(wave, agent, names.has(wave.parentAgent) || wave.memberNames.some(name => names.has(name))))
  const wave = waves.findLast(entry => entry.status === 'running') ?? waves.at(-1)
  const waveRef: ClusterMissionRef | undefined = !agent.inActiveSwarm || wave === undefined
    ? undefined
    : {
      key: `wave:${wave.id}`, title: wave.label, icon: 'rocket', waveId: wave.id,
      ...(wave.summary === undefined ? {} : { goalText: wave.summary }),
    }
  // A wave with tasks of its own is an agent team's plan; a wave read from history only repeats one run.
  const planned = new Set<string>(model.tasks.map(entry => entry.id))
  if (waveRef !== undefined && wave?.taskIds.some(id => planned.has(id)) === true) return waveRef
  const projectId = run?.project ?? request?.project ?? task?.project
  const project = (org.projects ?? []).find(entry => entry.id === projectId)
  if (project !== undefined) return projectMission(project)
  if (waveRef !== undefined) return waveRef
  if (task !== undefined) {
    return { key: `task:${task.id}`, title: task.title, icon: 'target', ...(task.desc === undefined ? {} : { goalText: task.desc }) }
  }
  if (run !== undefined) return { key: `run:${run.id}`, title: run.title, icon: 'rocket' }
  if (sessionId !== undefined && sessionTitle !== undefined && sessionTitle !== '') {
    return { key: `session:${sessionId}`, title: sessionTitle, icon: 'chat' }
  }
  return { key: OTHER_WORK, title: '', icon: 'chat' }
}

/** One recorded step of an agent: a trace span, or two spans that the run and its Session recorded for the same step. */
export interface ClusterRecordedStep {
  readonly id: string
  readonly label: string
  readonly startMs: number
  /** Recorded end; absent while the step goes on and where no end was recorded. */
  readonly endMs?: number
  readonly status: 'running' | 'ok' | 'error'
}

/**
 * Recorded steps of one agent. Spans with the same text that touch each other are one step, only the latest step
 * can still be going on.
 * @param spans - the agent's trace spans.
 * @returns steps in time order.
 */
export function recordedSteps(spans: SwarmViewModel['spans']): readonly ClusterRecordedStep[] {
  const steps: ClusterRecordedStep[] = []
  for (const span of spans.toSorted((a, b) => a.startMs - b.startMs)) {
    const endMs = span.status === 'running' ? undefined : span.endMs
    const last = steps.at(-1)
    if (last !== undefined && last.label === span.label && span.startMs <= (last.endMs ?? Number.POSITIVE_INFINITY) + MERGE_GAP_MS) {
      const running = last.status === 'running' && span.status === 'running'
      const ends = [last.endMs, endMs].filter(end => end !== undefined)
      steps[steps.length - 1] = {
        id: last.id, label: last.label, startMs: last.startMs,
        ...(running || ends.length === 0 ? {} : { endMs: Math.max(...ends) }),
        status: last.status === 'error' || span.status === 'error' ? 'error' : running ? 'running' : 'ok',
      }
      continue
    }
    steps.push({ id: span.id, label: span.label, startMs: span.startMs, ...(endMs === undefined ? {} : { endMs }), status: span.status })
  }
  return steps.map((step, index) => step.status === 'running' && index < steps.length - 1 ? { ...step, status: 'ok' } : step)
}

/** One row of the trace list. */
export interface ClusterTraceRow {
  readonly span: SwarmViewModel['spans'][number]
  /** Name the agent has everywhere else on the page. */
  readonly agentName: string
  /** What the agent does with the step now; absent for a step that is over. */
  readonly now?: 'running' | 'waiting'
  /** Recorded duration; absent while the step goes on and where no end was recorded. */
  readonly durationMs?: number
}

/**
 * Rows of the trace list. A record without an end counts as going on only for the agent's latest step, and only while
 * the agent works or waits. A step that the run and its Session both recorded is one row.
 * @param model - agents and spans of the page.
 * @param states - what every agent does now, by agent id.
 * @returns rows in the order of the spans.
 */
export function traceRows(
  model: Pick<SwarmViewModel, 'agents' | 'spans'>,
  states: ReadonlyMap<string, ClusterAgentItem['state']>,
): readonly ClusterTraceRow[] {
  const agentOf = (span: SwarmViewModel['spans'][number]): SwarmViewModel['agents'][number] | undefined => {
    const name = span.agentName.toLowerCase()
    return model.agents.find(agent => meansAgent(
      span, agent, agent.id === span.agentId || agent.name.toLowerCase() === name || agent.displayName.toLowerCase() === name,
    ))
  }
  const latest = new Map<string, number>()
  for (const span of model.spans) {
    const agent = agentOf(span)
    if (agent !== undefined) latest.set(agent.id, Math.max(latest.get(agent.id) ?? 0, span.startMs))
  }
  const parents = new Set<string | undefined>(model.spans.map(span => span.parentSpanId))
  const rows: ClusterTraceRow[] = []
  for (const span of model.spans) {
    const agent = agentOf(span)
    const agentName = agent?.displayName ?? span.agentName
    const state = agent === undefined ? undefined : states.get(agent.id)
    const isLatest = agent !== undefined && latest.get(agent.id) === span.startMs
    const now = span.status !== 'running' || !isLatest
      ? undefined
      : state === 'working' ? 'running' : state === 'waiting' ? 'waiting' : undefined
    const durationMs = span.status === 'running' ? undefined : span.durationMs
    const row: ClusterTraceRow = {
      span, agentName, ...(now === undefined ? {} : { now }), ...(durationMs === undefined ? {} : { durationMs }),
    }
    const twin = span.parentSpanId !== undefined || parents.has(span.id)
      ? -1
      : rows.findIndex(other => other.agentName === agentName && other.span.label === span.label && other.span.parentSpanId === undefined
        && !parents.has(other.span.id) && Math.abs(other.span.startMs - span.startMs) <= MERGE_GAP_MS)
    if (twin === -1) rows.push(row)
    else if (rows[twin]?.durationMs === undefined) rows[twin] = row
  }
  return rows
}

/** Inputs of {@link laneSegments}. */
export interface LaneSegmentInput {
  readonly agent: SwarmAgentNode
  readonly work: ClusterAgentWork
  readonly runs: readonly OrgRunRecord[]
  readonly blocks: readonly OrgPlannedBlockRecord[]
  readonly steps: readonly ClusterRecordedStep[]
  /** True while the agent runs without asking a person. */
  readonly working: boolean
  /** Instant the agent started waiting for a person; absent when it is not waiting or the instant is unknown. */
  readonly waitingSince?: number
  readonly waiting: boolean
  readonly currentTitle?: string
  readonly waitingLabel: string
  readonly windowStartMs: number
  readonly windowEndMs: number
  readonly nowMs: number
}

/**
 * Steps of one agent inside the shown window: recorded steps, or whole runs where no steps were recorded,
 * the wait for a person, and runs planned on the calendar.
 * @param input - the agent's records and the window.
 * @returns segments in time order.
 */
export function laneSegments(input: LaneSegmentInput): readonly ClusterTimelineSegment[] {
  const { agent, work, windowStartMs, windowEndMs, nowMs } = input
  const workEnd = Math.min(nowMs, input.waitingSince ?? nowMs)
  const segments: ClusterTimelineSegment[] = []
  const push = (segment: ClusterTimelineSegment): void => {
    if (segment.endMs < windowStartMs || segment.startMs > windowEndMs) return
    segments.push({
      ...segment, startMs: Math.max(windowStartMs, segment.startMs), endMs: Math.min(windowEndMs, segment.endMs),
    })
  }
  for (const [index, step] of input.steps.entries()) {
    const running = step.status === 'running'
    push({
      id: step.id, label: step.label, startMs: step.startMs,
      endMs: Math.max(step.startMs, step.endMs ?? (running ? workEnd : input.steps[index + 1]?.startMs ?? step.startMs)),
      state: step.status === 'error' ? 'error' : running && input.working ? 'running' : 'done',
    })
  }
  if (segments.length === 0) {
    for (const run of input.runs) {
      if (run.startedAt === undefined) continue
      const live = run.status === 'running'
      const endedAt = run.endedAt ?? run.result?.endedAt
      if (!live && endedAt === undefined) continue
      push({
        id: `run:${run.id}`, label: run.title, startMs: run.startedAt,
        endMs: Math.max(run.startedAt, live ? workEnd : endedAt ?? run.startedAt),
        state: run.status === 'failed' ? 'error' : live && input.working ? 'running' : 'done',
      })
    }
  }
  if (input.working && !segments.some(segment => segment.state === 'running') && input.currentTitle !== undefined) {
    push({ id: `now:${agent.id}`, label: input.currentTitle, startMs: nowMs, endMs: nowMs, state: 'running' })
  }
  if (input.waiting) {
    push({
      id: `wait:${agent.id}`, label: input.waitingLabel, startMs: Math.min(nowMs, input.waitingSince ?? nowMs), endMs: nowMs,
      state: 'waiting',
    })
  }
  for (const block of input.blocks) {
    if (block.kind !== 'run' || block.who !== agent.residentId || block.state !== 'planned') continue
    if (work.currentRun !== undefined && block.run === work.currentRun.id) continue
    const startMs = instantOfDayHour(block.day, block.from)
    if (startMs < nowMs) continue
    push({ id: `plan:${block.id}`, label: block.title, startMs, endMs: instantOfDayHour(block.day, block.to), state: 'planned' })
  }
  return segments.toSorted((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

/** Position of one segment on its lane, in percent of the lane's width. */
export interface LanePlacement {
  readonly segment: ClusterTimelineSegment
  readonly left: number
  readonly width: number
  /** The recorded segments drawn as this one card, when neighbouring short ones share it. */
  readonly members?: readonly ClusterTimelineSegment[]
}

/** Narrowest planned segment, in percent of the lane. */
const MIN_WIDTH = 1.6
/** The wait for a person, the step going on now, and a card of short steps keep room for their text. */
const MIN_TEXT_WIDTH = 13
/** Smallest width, in percent of the lane, at which a segment shows its text; no past segment is drawn narrower. */
export const MIN_LABEL_WIDTH = 9

const goesOn = (segment: ClusterTimelineSegment): boolean => segment.state === 'waiting' || segment.state === 'running'

/** One card for neighbouring short segments; their recorded times stay on the members. */
function cardOf(members: readonly ClusterTimelineSegment[]): ClusterTimelineSegment {
  const [first] = members as readonly [ClusterTimelineSegment, ...ClusterTimelineSegment[]]
  if (members.length === 1) return first
  return {
    id: `short:${first.id}`, label: first.label, startMs: first.startMs, endMs: Math.max(...members.map(entry => entry.endMs)),
    state: members.some(entry => entry.state === 'error') ? 'error' : 'done',
  }
}

/** Place finished and ongoing segments from the present leftwards, joining those that would be unreadable. */
function placePast(segments: readonly ClusterTimelineSegment[], pct: (ms: number) => number, end: number): LanePlacement[] {
  const short = (entry: ClusterTimelineSegment): boolean => !goesOn(entry) && pct(entry.endMs) - pct(entry.startMs) < MIN_LABEL_WIDTH
  const units: ClusterTimelineSegment[][] = []
  for (const segment of segments.toSorted((a, b) => a.endMs - b.endMs || a.startMs - b.startMs)) {
    const last = units.at(-1)?.at(-1)
    if (last !== undefined && short(last) && short(segment) && pct(segment.startMs) - pct(last.endMs) < MIN_LABEL_WIDTH) {
      units.at(-1)?.push(segment)
    } else units.push([segment])
  }
  const joinable = (unit: readonly ClusterTimelineSegment[] | undefined): boolean => unit?.every(entry => !goesOn(entry)) === true
  for (;;) {
    const placed: LanePlacement[] = []
    let limit = end
    let squeezed: number | undefined
    for (const [index, members] of [...units.entries()].toReversed()) {
      const segment = cardOf(members)
      const right = Math.min(limit, pct(segment.endMs))
      const least = goesOn(segment) || members.length > 1 ? MIN_TEXT_WIDTH : MIN_LABEL_WIDTH
      const left = Math.max(0, Math.min(pct(segment.startMs), right - least))
      if (right - left < least - 0.01 && !goesOn(segment)) squeezed ??= index
      if (right - left < 0.4) continue
      placed.unshift({ segment, left, width: right - left, ...(members.length === 1 ? {} : { members }) })
      limit = left
    }
    if (squeezed === undefined) return placed
    const other = [squeezed + 1, squeezed - 1].find(index => joinable(units[index]))
    if (other === undefined) return placed
    const from = Math.min(squeezed, other)
    units.splice(from, 2, [...units[from] ?? [], ...units[from + 1] ?? []])
  }
}

/**
 * Place segments on the lane without overlaps. Past segments grow to the left until their text is readable,
 * neighbouring short ones share one card, and planned ones grow to the right, so nothing crosses the present.
 * @param segments - segments in time order.
 * @param windowStartMs - left edge of the window.
 * @param windowEndMs - right edge of the window.
 * @param nowMs - the present.
 * @returns placements in time order; segments pushed out of the window are left out.
 */
export function placeSegments(
  segments: readonly ClusterTimelineSegment[], windowStartMs: number, windowEndMs: number, nowMs: number,
): readonly LanePlacement[] {
  const span = Math.max(1, windowEndMs - windowStartMs)
  const pct = (ms: number): number => Math.max(0, Math.min(100, ((ms - windowStartMs) / span) * 100))
  const past = placePast(segments.filter(entry => entry.state !== 'planned'), pct, pct(nowMs))
  const planned: LanePlacement[] = []
  let from = pct(nowMs)
  for (const segment of segments.filter(entry => entry.state === 'planned')) {
    const left = Math.max(from, pct(segment.startMs))
    const right = Math.min(100, Math.max(pct(segment.endMs), left + MIN_WIDTH))
    if (right - left < 0.4) continue
    planned.push({ segment, left, width: right - left })
    from = right
  }
  return [...past, ...planned]
}
