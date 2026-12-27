/**
 * Pure assembly of the swarm work set and of one item's trace from recorded Sessions, workspace records, and CLI workers.
 * @module @moonweaveai/orsus-experimental-workspace-comms/swarm-work-model
 */

import {
  SWARM_BUILTIN_AGENT_ID,
  type SwarmTraceNode, type SwarmWorkItem, type SwarmWorkKind, type SwarmWorkRun, type SwarmWorkState,
} from './swarm-work-types.ts'

/** The fields of one Session log event that the assembly reads. */
export interface WorkEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

/** What a Session log says about its turns. */
export interface SessionWorkFacts {
  readonly runs: readonly SwarmWorkRun[]
  readonly toolCalls: number
  /** First words the person or the caller asked for. */
  readonly prompt: string
  /** Set when the Session operated a computer. */
  readonly usedComputer: boolean
  /** An approval or a question of the open turn has no answer yet. */
  readonly asking: boolean
}

/** One Session as the Session list reports it. */
export interface WorkSessionSource {
  readonly sessionId: string
  readonly updatedAt: number
  readonly running: boolean
  readonly title: string
  readonly workKind?: string
  readonly workRef?: string
  readonly parentSessionId?: string
  readonly subagent: boolean
  /** A decision of the viewer is open for this Session. */
  readonly waiting: boolean
  readonly agentId?: string
  readonly facts: SessionWorkFacts
}

/** One workspace record the set reads: a task or a run. */
export interface WorkRecordSource {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly agentId?: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly goalId?: string
  readonly projectId?: string
  readonly priority?: number
  readonly startedAt?: number
  readonly endedAt?: number
  readonly updatedAt?: number
}

/** One CLI worker run. */
export interface WorkWorkerSource {
  readonly runId: string
  readonly label: string
  readonly prompt: string
  readonly harnessId: string
  readonly harnessName: string
  readonly status: string
  readonly createdAt: number
  readonly startedAt?: number
  readonly endedAt?: number
  readonly sessionId?: string
  /** Session the worker was started from. */
  readonly fromSessionId?: string
  readonly toolCalls: number
}

/** An active goal, project, or automation, listed as an item of its own while no other item stands for it. */
export interface WorkPlanSource {
  readonly kind: 'goal' | 'project' | 'automation'
  readonly id: string
  readonly title: string
  readonly state: 'planned' | 'scheduled' | 'paused'
  readonly agentId?: string
  readonly updatedAt: number
}

/** Everything the set is assembled from. */
export interface WorkSources {
  readonly sessions: readonly WorkSessionSource[]
  readonly tasks: readonly WorkRecordSource[]
  readonly runs: readonly WorkRecordSource[]
  readonly workers: readonly WorkWorkerSource[]
  readonly plans?: readonly WorkPlanSource[]
  /** `<kind>:<id>` of work whose Session is listed but not read yet. */
  readonly unreadWork?: ReadonlySet<string>
  readonly agentName: (agentId: string) => string | undefined
}

const TITLE_CHARS = 96
const OPAQUE = /^(?:[a-z]+[-_:])?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$|^(?:ses|session|run|task)[-_:][\w-]{6,}$/iu
const COMPUTER_TOOL = /^(?:computer|cua)(?:[-_]|$)/iu

/** Tools whose open call means the agent waits for the person; the shared agent state reads the same ones. */
const ASKING_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'exit_plan_mode'])

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null ? value as Readonly<Record<string, unknown>> : {}
const text = (value: unknown): string => typeof value === 'string' ? value : ''

/** One line of recorded words, cut to a readable length. */
export function oneLine(value: string, max = TITLE_CHARS): string {
  const collapsed = value.replace(/\s+/gu, ' ').trim()
  return collapsed.length <= max ? collapsed : `${collapsed.slice(0, max - 1).trimEnd()}…`
}

/**
 * Pick the name of a piece of work: the first candidate that is not an identifier and does not only repeat the agent.
 * @param agentName - name of the agent doing the work.
 * @param candidates - recorded names, best first.
 * @returns the name, or an empty string when no candidate says anything.
 */
export function workTitle(agentName: string, ...candidates: readonly (string | undefined)[]): string {
  const agent = agentName.trim().toLowerCase()
  for (const candidate of candidates) {
    const title = oneLine(candidate ?? '')
    const lower = title.toLowerCase()
    if (title === '' || lower === agent || lower === `@${agent}` || OPAQUE.test(title)) continue
    return title
  }
  return ''
}

/** Text of the blocks of one message that have the given type. */
function blockText(message: unknown, type: 'text' | 'reasoning'): string {
  const content = record(message)['content']
  if (typeof content === 'string') return type === 'text' ? content : ''
  if (!Array.isArray(content)) return ''
  return content.map(block => record(block)['type'] === type ? text(record(block)['text']) : '').filter(Boolean).join('\n')
}

/** Words of a message the person or a caller sent; injected context has another source. */
function requestText(data: unknown): string {
  const source = record(record(data)['source'])['kind']
  return source === undefined || source === 'user' ? blockText(data, 'text') : ''
}

function endStatus(reason: unknown): SwarmWorkRun['status'] {
  const kind = text(record(reason)['kind'])
  return kind === 'completed' || kind === 'step-cap' ? 'done' : kind === 'aborted' ? 'stopped' : 'failed'
}

/**
 * Read turns, the first request, and tool use out of one Session log.
 * @param events - the log in order.
 * @param running - whether the Session is running now; an open turn of a stopped Session ended without a record.
 * @returns the facts the set needs.
 */
export function sessionFacts(events: readonly WorkEvent[], running: boolean): SessionWorkFacts {
  const runs: SwarmWorkRun[] = []
  let open: { readonly id: string; readonly startMs: number } | undefined
  let toolCalls = 0
  let prompt = ''
  let usedComputer = false
  let lastTime = 0
  const asked = new Set<string>()
  for (const event of events) {
    lastTime = event.time
    if (event.type === 'turn/start' || event.type === 'turn/end') asked.clear()
    if (event.type === 'approval/asked') asked.add(`approval:${text(record(event.data)['id'])}`)
    else if (event.type === 'approval/decided') asked.delete(`approval:${text(record(event.data)['id'])}`)
    else if (event.type === 'tool/result') asked.delete(`call:${text(record(record(event.data)['message'])['toolCallId'])}`)
    else if (event.type === 'tool/call' && ASKING_TOOLS.has(text(record(event.data)['name']))) asked.add(`call:${text(record(event.data)['callId'])}`)
    if (event.type === 'turn/start') {
      if (open !== undefined) runs.push({ ...open, endMs: event.time, status: 'stopped' })
      open = { id: `turn:${String(event.seq)}`, startMs: event.time }
    } else if (event.type === 'turn/end' && open !== undefined) {
      runs.push({ ...open, endMs: event.time, status: endStatus(record(event.data)['reason']) })
      open = undefined
    } else if (event.type === 'tool/call') {
      toolCalls += 1
      usedComputer ||= COMPUTER_TOOL.test(text(record(event.data)['name']))
    } else if (event.type === 'user/message' && prompt === '') {
      prompt = oneLine(requestText(event.data))
    }
  }
  if (open !== undefined) runs.push(running ? { ...open, status: 'running' } : { ...open, endMs: lastTime, status: 'stopped' })
  // Only a running Session can still be answered; a stopped one left its question behind.
  return { runs, toolCalls, prompt, usedComputer, asking: running && asked.size > 0 }
}

const SESSION_KINDS: Readonly<Record<string, SwarmWorkKind>> = {
  chat: 'chat', message: 'message', task: 'task', project: 'project', goal: 'goal', automation: 'automation',
  computer: 'computer', 'side-chat': 'side-chat', worker: 'worker',
}

function sessionKind(source: WorkSessionSource, run: WorkRecordSource | undefined): SwarmWorkKind {
  if (source.subagent) return 'subagent'
  const recorded = SESSION_KINDS[source.workKind ?? '']
  if (recorded !== undefined && recorded !== 'chat') return recorded
  if (source.facts.usedComputer) return 'computer'
  if (run?.taskId !== undefined) return 'task'
  return run?.goalId === undefined ? 'chat' : 'goal'
}

function lastState(runs: readonly SwarmWorkRun[]): SwarmWorkState {
  const last = runs.at(-1)?.status
  return last === undefined || last === 'running' ? 'done' : last
}

function runStatus(status: string): SwarmWorkRun['status'] {
  return status === 'running' || status === 'queued' ? 'running'
    : status === 'failed' ? 'failed' : status === 'stopped' || status === 'cancelled' ? 'stopped' : 'done'
}

function workerState(status: string): SwarmWorkState {
  return status === 'completed' ? 'done' : status === 'cancelled' ? 'stopped'
    : status === 'failed' ? 'failed' : status === 'running' ? 'running' : status === 'queued' ? 'queued' : 'waiting'
}

/**
 * Assemble the set. One Session is one item, however many runs it had; a task or run without a listed Session is an
 * item of its own; a CLI worker is one item.
 * @param sources - recorded Sessions, tasks, runs, and workers the viewer may read.
 * @returns items, newest first.
 */
export function buildWorkSet(sources: WorkSources): SwarmWorkItem[] {
  const items: SwarmWorkItem[] = []
  const name = (agentId: string): string => agentId === SWARM_BUILTIN_AGENT_ID ? '' : sources.agentName(agentId) ?? ''
  const bySession = new Map(sources.sessions.map(source => [source.sessionId, source]))
  // A side chat names the Session it belongs to in its item identity, `<parent>#<n>`.
  const parentOf = (source: WorkSessionSource): string | undefined =>
    source.parentSessionId ?? (source.workKind === 'side-chat' ? source.workRef?.split('#')[0] : undefined)
  const runsBySession = Map.groupBy(sources.runs.filter(run => run.sessionId !== undefined), run => run.sessionId ?? '')
  const taskById = new Map(sources.tasks.map(task => [task.id, task]))
  const coveredTasks = new Set<string>()
  const workerSessions = new Set(sources.workers.flatMap(worker => worker.sessionId ?? []))

  const agentOfSession = (source: WorkSessionSource, seen = new Set<string>()): string => {
    const own = source.agentId ?? runsBySession.get(source.sessionId)?.find(run => run.agentId !== undefined)?.agentId
    if (own !== undefined) return own
    seen.add(source.sessionId)
    const from = parentOf(source)
    const parent = from === undefined ? undefined : bySession.get(from)
    return parent === undefined || seen.has(parent.sessionId) ? SWARM_BUILTIN_AGENT_ID : agentOfSession(parent, seen)
  }

  for (const source of sources.sessions) {
    if (workerSessions.has(source.sessionId)) continue
    const recorded = runsBySession.get(source.sessionId) ?? []
    // A Session nobody has asked anything is not work yet.
    if (source.facts.runs.length === 0 && recorded.length === 0 && !source.running && !source.waiting) continue
    const run = recorded.toSorted((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
    const taskId = run?.taskId ?? (source.workKind === 'task' ? source.workRef : undefined)
    const task = taskId === undefined ? undefined : taskById.get(taskId)
    if (taskId !== undefined) coveredTasks.add(taskId)
    const agentId = agentOfSession(source)
    const agentName = name(agentId)
    // Turns are the invocations; recorded runs stand in for a Session whose log has none.
    const runs = source.facts.runs.length > 0 ? source.facts.runs : recorded.flatMap(entry => entry.startedAt === undefined ? [] : [{
      id: `run:${entry.id}`, startMs: entry.startedAt, status: runStatus(entry.status),
      ...(entry.endedAt === undefined ? {} : { endMs: entry.endedAt }),
    }]).toSorted((a, b) => a.startMs - b.startMs)
    items.push({
      id: `session:${source.sessionId}`,
      kind: sessionKind(source, run),
      title: workTitle(agentName, task?.title, run?.title, source.title, source.facts.prompt),
      agentId,
      agentName,
      state: source.waiting || source.facts.asking ? 'waiting' : source.running ? 'running' : lastState(runs),
      updatedAt: source.updatedAt,
      sessionId: source.sessionId,
      ...(parentOf(source) === undefined ? {} : { parentId: `session:${parentOf(source) ?? ''}` }),
      ...(taskId === undefined ? {} : { taskId }),
      toolCalls: source.facts.toolCalls,
      runs,
    })
  }

  for (const run of sources.runs) {
    if (run.sessionId !== undefined && (bySession.has(run.sessionId) || workerSessions.has(run.sessionId))) continue
    if (run.taskId !== undefined) coveredTasks.add(run.taskId)
    const agentId = run.agentId ?? SWARM_BUILTIN_AGENT_ID
    const agentName = name(agentId)
    const status = runStatus(run.status)
    items.push({
      id: `run:${run.id}`,
      kind: run.taskId !== undefined ? 'task' : run.goalId !== undefined ? 'goal' : 'automation',
      title: workTitle(agentName, run.taskId === undefined ? undefined : taskById.get(run.taskId)?.title, run.title),
      agentId,
      agentName,
      state: run.status === 'queued' ? 'queued' : status === 'running' ? 'running' : status,
      updatedAt: run.endedAt ?? run.startedAt ?? 0,
      ...(run.taskId === undefined ? {} : { taskId: run.taskId }),
      toolCalls: 0,
      runs: run.startedAt === undefined ? [] : [{
        id: `run:${run.id}`, startMs: run.startedAt, status, ...(run.endedAt === undefined ? {} : { endMs: run.endedAt }),
      }],
    })
  }

  // An open task that nobody has started yet waits in the queue, assigned to an agent or to nobody.
  for (const task of sources.tasks) {
    if (coveredTasks.has(task.id)) continue
    if (task.status === 'done' || task.status === 'canceled') continue
    // A task of a person is not work of an agent.
    const agentName = task.agentId === undefined ? '' : sources.agentName(task.agentId)
    if (agentName === undefined) continue
    items.push({
      id: `task:${task.id}`, kind: 'task', title: workTitle(agentName, task.title), agentId: task.agentId ?? '', agentName,
      state: task.status === 'backlog' ? 'planned' : 'queued', updatedAt: task.updatedAt ?? 0, taskId: task.id,
      ...(task.priority === undefined ? {} : { priority: task.priority }),
      toolCalls: 0, runs: [],
    })
  }

  for (const worker of sources.workers) {
    const startMs = worker.startedAt
    const state = workerState(worker.status)
    const from = worker.fromSessionId ?? worker.sessionId
    items.push({
      id: `worker:${worker.runId}`,
      kind: 'worker',
      title: workTitle(worker.harnessName, worker.label, worker.prompt),
      agentId: worker.harnessId,
      agentName: worker.harnessName,
      state,
      updatedAt: worker.endedAt ?? startMs ?? worker.createdAt,
      ...(worker.sessionId === undefined ? {} : { sessionId: worker.sessionId }),
      ...(from === undefined || !bySession.has(from) || from === worker.sessionId ? {} : { parentId: `session:${from}` }),
      toolCalls: worker.toolCalls,
      runs: startMs === undefined ? [] : [{
        id: `worker:${worker.runId}`, startMs,
        status: state === 'done' || state === 'failed' || state === 'stopped' ? state : 'running',
        ...(worker.endedAt === undefined ? {} : { endMs: worker.endedAt }),
      }],
    })
  }

  const covered = new Set(sources.unreadWork)
  const listed = new Set(items.flatMap(item => item.sessionId ?? []))
  for (const source of sources.sessions) {
    if (listed.has(source.sessionId) && source.workKind !== undefined && source.workRef !== undefined) {
      covered.add(`${source.workKind}:${source.workRef}`)
    }
  }
  const workedTasks = new Set(items.flatMap(item => item.runs.length > 0 ? item.taskId ?? [] : []))
  for (const entry of [...sources.runs, ...sources.tasks.filter(task => workedTasks.has(task.id))]) {
    if (entry.goalId !== undefined) covered.add(`goal:${entry.goalId}`)
    if (entry.projectId !== undefined) covered.add(`project:${entry.projectId}`)
  }
  for (const plan of sources.plans ?? []) {
    if (covered.has(`${plan.kind}:${plan.id}`)) continue
    const agentName = plan.agentId === undefined ? undefined : sources.agentName(plan.agentId)
    items.push({
      id: `${plan.kind}:${plan.id}`, kind: plan.kind, title: workTitle(agentName ?? '', plan.title),
      agentId: agentName === undefined ? '' : plan.agentId ?? '', agentName: agentName ?? '',
      state: plan.state, updatedAt: plan.updatedAt, toolCalls: 0, runs: [],
    })
  }

  return items.toSorted((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
}

const FILE_ARGUMENTS = ['file_path', 'path', 'filePath', 'notebook_path'] as const
const SUMMARY_ARGUMENTS = [...FILE_ARGUMENTS, 'command', 'query', 'pattern', 'url', 'description', 'title', 'name'] as const
const WRITING_TOOL = /write|edit|patch|create|replace/iu
const DETAIL_CHARS = 2_000

function parsedArguments(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw !== 'string') return record(raw)
  try {
    return record(JSON.parse(raw))
  } catch (_malformed: unknown) {
    // A model can emit arguments that are not JSON; the call then has no readable target.
    return {}
  }
}

/** Keep the file below a tool call that changes it. */
function fileNode(nodes: SwarmTraceNode[], callNodeId: string, tool: string, input: Readonly<Record<string, unknown>>, at: number): void {
  const path = FILE_ARGUMENTS.map(key => text(input[key])).find(value => value !== '')
  if (path === undefined || !WRITING_TOOL.test(tool)) return
  const base = path.split(/[\\/]/u).findLast(part => part !== '') ?? path
  nodes.push({ id: `${callNodeId}:file`, parentId: callNodeId, kind: 'file', label: base, detail: path, at })
}

/**
 * Turn one Session log into the tree of its turns: thinking, tool calls with the files they change, and results.
 * @param events - the log in order.
 * @param running - whether the Session is running now.
 * @returns nodes in log order; a parent comes before its children.
 */
export function sessionTrace(events: readonly WorkEvent[], running: boolean): SwarmTraceNode[] {
  const nodes: SwarmTraceNode[] = []
  const index = new Map<string, number>()
  const add = (node: SwarmTraceNode): void => { index.set(node.id, nodes.length); nodes.push(node) }
  const patch = (id: string, change: Partial<SwarmTraceNode>): void => {
    const at = index.get(id)
    const node = at === undefined ? undefined : nodes[at]
    if (at !== undefined && node !== undefined) nodes[at] = { ...node, ...change }
  }
  let turn: string | undefined
  let result: { readonly seq: number; readonly words: string; readonly at: number } | undefined
  const below = (): { readonly parentId?: string } => turn === undefined ? {} : { parentId: turn }
  const closeResult = (): void => {
    if (result !== undefined) {
      add({ id: `result:${String(result.seq)}`, ...below(), kind: 'result', label: oneLine(result.words), detail: result.words.slice(0, DETAIL_CHARS), at: result.at })
    }
    result = undefined
  }
  for (const event of events) {
    const data = record(event.data)
    if (event.type === 'turn/start') {
      turn = `turn:${String(event.seq)}`
      add({ id: turn, kind: 'turn', label: '', state: 'running', at: event.time })
    } else if (event.type === 'turn/end' && turn !== undefined) {
      closeResult()
      patch(turn, { state: endStatus(data['reason']) })
      turn = undefined
    } else if (event.type === 'user/message' && turn !== undefined) {
      const words = requestText(data)
      const at = index.get(turn)
      if (words !== '' && at !== undefined && nodes[at]?.label === '') patch(turn, { label: oneLine(words), detail: words.slice(0, DETAIL_CHARS) })
    } else if (event.type === 'assistant/message') {
      const thinking = blockText(data['message'], 'reasoning')
      if (thinking !== '') {
        add({ id: `thinking:${String(event.seq)}`, ...below(), kind: 'thinking', label: oneLine(thinking), detail: thinking.slice(0, DETAIL_CHARS), at: event.time })
      }
      const words = blockText(data['message'], 'text')
      if (words !== '') result = { seq: event.seq, words, at: event.time }
    } else if (event.type === 'tool/call') {
      const name = text(data['name'])
      const input = parsedArguments(data['arguments'])
      const target = SUMMARY_ARGUMENTS.map(key => text(input[key])).find(value => value !== '')
      const id = `call:${text(data['callId'])}`
      add({ id, ...below(), kind: 'tool', label: name, state: 'running', at: event.time, ...(target === undefined ? {} : { detail: oneLine(target, 400) }) })
      fileNode(nodes, id, name, input, event.time)
    } else if (event.type === 'tool/result') {
      const message = record(data['message'])
      patch(`call:${text(message['toolCallId'])}`, { state: message['isError'] === true ? 'failed' : 'done' })
    }
  }
  closeResult()
  return running ? nodes : nodes.map(node => node.state === 'running' ? { ...node, state: 'stopped' } : node)
}

/**
 * Keep the nodes of one trace that hold the words, with the nodes above them.
 * @param nodes - one item's trace, parents before children.
 * @param query - lower-case words; empty matches every node of the kind.
 * @param kind - only nodes of this kind; every kind when absent.
 * @param room - most matches to keep.
 * @returns kept nodes in trace order, the matches among them, and whether further matches were left out.
 */
export function searchTrace(
  nodes: readonly SwarmTraceNode[], query: string, kind: string | undefined, room: number,
): { readonly nodes: readonly SwarmTraceNode[]; readonly matches: number; readonly more: boolean } {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const keep = new Set<string>()
  let matches = 0
  let more = false
  for (const node of nodes) {
    if (kind !== undefined && node.kind !== kind) continue
    if (query !== '' && !node.label.toLowerCase().includes(query) && !(node.detail?.toLowerCase().includes(query) ?? false)) continue
    if (matches >= room) { more = true; break }
    matches += 1
    for (let next: SwarmTraceNode | undefined = node; next !== undefined && !keep.has(next.id);
      next = next.parentId === undefined ? undefined : byId.get(next.parentId)) keep.add(next.id)
  }
  return { nodes: nodes.filter(node => keep.has(node.id)), matches, more }
}

/** One entry of a CLI worker's conversation. */
export interface WorkerEntry {
  readonly kind: string
  readonly at: number
  readonly text?: string
  readonly name?: string
  readonly status?: string
  readonly input?: string
  readonly callId?: string
  readonly files?: readonly { readonly path: string }[]
}

/**
 * Turn a CLI worker's conversation into the same tree a Session has.
 * @param entries - the conversation in order.
 * @returns nodes in order; each request of the person opens a turn.
 */
export function workerTrace(entries: readonly WorkerEntry[]): SwarmTraceNode[] {
  const nodes: SwarmTraceNode[] = []
  const calls = new Map<string, number>()
  let turn: string | undefined
  const below = (): { readonly parentId?: string } => turn === undefined ? {} : { parentId: turn }
  for (const [position, entry] of entries.entries()) {
    const id = `worker:${String(position)}`
    const words = entry.text ?? ''
    const spoken = words === '' ? {} : { detail: words.slice(0, DETAIL_CHARS) }
    if (entry.kind === 'user') {
      turn = id
      nodes.push({ id, kind: 'turn', label: oneLine(words), at: entry.at, ...spoken })
    } else if (entry.kind === 'thinking' || entry.kind === 'text') {
      nodes.push({ id, ...below(), kind: entry.kind === 'text' ? 'result' : 'thinking', label: oneLine(words), at: entry.at, ...spoken })
    } else if (entry.kind === 'tool') {
      const state = entry.status === 'started' ? 'running' : entry.status === 'completed' ? 'done' : 'failed'
      // A later entry of the same call reports how it ended.
      const known = entry.callId === undefined ? undefined : calls.get(entry.callId)
      const earlier = known === undefined ? undefined : nodes[known]
      if (known !== undefined && earlier !== undefined) { nodes[known] = { ...earlier, state }; continue }
      if (entry.callId !== undefined) calls.set(entry.callId, nodes.length)
      nodes.push({ id, ...below(), kind: 'tool', label: entry.name ?? '', state, at: entry.at, ...(entry.input === undefined ? {} : { detail: oneLine(entry.input, 400) }) })
    } else if (entry.kind === 'files') {
      for (const [file, { path }] of (entry.files ?? []).entries()) {
        nodes.push({ id: `${id}:${String(file)}`, ...below(), kind: 'file', label: path.split(/[\\/]/u).findLast(part => part !== '') ?? path, detail: path, at: entry.at })
      }
    } else if (entry.kind === 'error') {
      nodes.push({ id, ...below(), kind: 'result', label: oneLine(words), state: 'failed', at: entry.at, ...spoken })
    }
  }
  return nodes
}
