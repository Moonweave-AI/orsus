/**
 * The one answer to "what is this agent doing now". It is computed from live Sessions, the open decisions of the
 * viewer, and the pause and lifecycle records, never from stored task runs, so a crashed, stopped, or restarted
 * Session cannot keep an agent working.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/agent-state
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-user-approval'
import type {} from '@moonweaveai/orsus-experimental-duty'
import type {} from '@moonweaveai/orsus-experimental-human-inbox'
import { residentBindingForSession, ResidentId, type ResidentView } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-space'
import { AGENT_APPROVAL_SECTION } from './charter-access.ts'
import { ownsSession } from './session-owner.ts'
import type { AgentStateKind, AgentStateView, AgentStatus, LiveSessionView } from './types.ts'

/** Agent id the client uses for plain Orsus Sessions that belong to no configured agent. */
export const BUILTIN_AGENT_STATE_ID = '__builtin_atlas__'

/** Tools whose open call means the agent waits for the person rather than works. */
const ASKING_TOOLS: ReadonlySet<string> = new Set(['ask_user_question', 'exit_plan_mode'])
/** Space run phases in which the run's title names what the agent does. */
const WORKING_PHASES: ReadonlySet<string> = new Set(['starting', 'running', 'waiting'])

/** Time limits of the shared state. */
export interface AgentStateLimits {
  /** A running turn without any event or output for this long is no longer reported as working. */
  readonly quietRunLimitMs: number
  /** How long a failed turn is shown before the agent reads as idle again. */
  readonly failedShownMs: number
  /** Most characters of a running turn's newest text that the live state carries. */
  readonly shownTextChars: number
}

interface LiveRun {
  since: number
  lastEventAt: number
  readonly calls: Map<string, string>
  readonly approvals: Set<string>
  step?: number
  text?: string
}

interface Activity {
  readonly state: 'thinking' | 'tool' | 'waiting'
  readonly sessionId: SessionId
  readonly since: number
  readonly tool?: string
}

/** A running Session and the agent it works for. */
interface Running extends Activity {
  readonly owner: string
  readonly step?: number
  readonly text?: string
}

const RANK = { waiting: 3, tool: 2, thinking: 1 } as const

/** The activity shown for each agent: waiting before tool use before thinking. */
function strongest(running: readonly Running[]): Map<string, Activity> {
  const found = new Map<string, Activity>()
  for (const entry of running) {
    const current = found.get(entry.owner)
    if (current === undefined || RANK[current.state] < RANK[entry.state]) found.set(entry.owner, entry)
  }
  return found
}

/** Live per-Session bookkeeping and the projection of it, per viewer, onto agents. */
export class AgentStates {
  private readonly runs = new Map<SessionId, LiveRun>()
  private readonly failures = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private queued = false
  private changes = 0

  /**
   * @param ctx - Host context.
   * @param limits - configured time limits.
   * @param statusOf - lifecycle status of a resident.
   * @param mayRead - whether a viewer may read an agent.
   */
  constructor(
    private readonly ctx: Context,
    private readonly limits: AgentStateLimits,
    private readonly statusOf: (resident: ResidentView) => AgentStatus,
    private readonly mayRead: (viewer: string, resident: ResidentView) => boolean,
  ) {}

  /** Follow Session and Agent events for as long as the plugin is mounted. */
  start(): void {
    const ctx = this.ctx
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'running') this.run(agent.id)
      else this.runs.delete(agent.id)
      this.changed()
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.runs.delete(agent.id)
      this.changed()
    })
    ctx.on('agent/assistant-stream', ({ agent }) => {
      const run = this.runs.get(agent.id)
      if (run !== undefined) run.lastEventAt = Date.now()
    })
    ctx.on('session/event', (session, event) => { this.record(session, event) })
    ctx.inject(['humanInbox'], (scope) => {
      scope.effect(() => scope.humanInbox.onChange(() => { this.changed() }), 'agent state follows the inbox')
    })
    ctx.effect(() => ctx.residents.onChange(() => { this.changed() }), 'agent state follows agents')
  }

  /**
   * Observe changes. A time limit can also change the answer without any event, so followers re-read periodically.
   * @param listener - called after a state may have changed.
   * @returns disposer.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Number of changes seen since the plugin started. */
  get revision(): number {
    return this.changes
  }

  /** Tell followers to re-read. */
  changed(): void {
    this.changes += 1
    if (this.queued || this.listeners.size === 0) return
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      for (const listener of this.listeners) listener()
    })
  }

  /**
   * Read the state of every agent the viewer may read, and of the built-in agent.
   * @param spaceId - Space of the viewer.
   * @param viewer - human principal.
   * @returns one entry per agent, archived agents included.
   */
  list(spaceId: string, viewer: string): AgentStateView[] {
    const running = this.running()
    return this.agentViews(viewer, this.readable(spaceId, viewer), running, this.titles(spaceId, viewer, running))
  }

  /**
   * Read the state of the agents and of the running Sessions in one pass.
   * @param spaceId - Space of the viewer.
   * @param viewer - human principal.
   * @returns agents as {@link list} gives them, and the running Sessions the viewer may see.
   */
  snapshot(spaceId: string, viewer: string): { readonly agents: AgentStateView[]; readonly sessions: LiveSessionView[] } {
    const running = this.running()
    const residents = this.readable(spaceId, viewer)
    const titles = this.titles(spaceId, viewer, running)
    const shown = new Set<string>(residents.map(resident => resident.id))
    const sessions = running.flatMap((entry): LiveSessionView[] => {
      const own = ownsSession(this.ctx, spaceId, viewer, entry.sessionId)
      if (entry.owner === BUILTIN_AGENT_STATE_ID ? !own : !shown.has(entry.owner)) return []
      const task = titles.get(entry.sessionId)
      return [{
        sessionId: entry.sessionId, agentId: entry.owner, state: entry.state, since: entry.since,
        ...entry.tool === undefined ? {} : { tool: entry.tool },
        ...entry.step === undefined ? {} : { step: entry.step },
        // The words of a Session belong to the person it works for.
        ...entry.text === undefined || !own ? {} : { text: entry.text },
        ...task === undefined ? {} : { task },
      }]
    })
    return { agents: this.agentViews(viewer, residents, running, titles), sessions }
  }

  private readable(spaceId: string, viewer: string): ResidentView[] {
    return this.ctx.residents.list()
      .filter(resident => resident.charter.personaPage.spaceId === spaceId && this.mayRead(viewer, resident))
  }

  private agentViews(
    viewer: string, residents: readonly ResidentView[], running: readonly Running[],
    titles: ReadonlyMap<string, NonNullable<AgentStateView['task']>>,
  ): AgentStateView[] {
    const activities = strongest(running)
    const waiting = this.decisions(viewer)
    const views = residents.map(resident => this.view(resident, activities.get(resident.id), waiting.get(resident.id), titles))
    const builtin = activities.get(BUILTIN_AGENT_STATE_ID)
    views.push(builtin === undefined
      ? this.settled(BUILTIN_AGENT_STATE_ID, 'idle')
      // Only the state of plain Sessions is shared: their ids belong to their own owners.
      : { agentId: BUILTIN_AGENT_STATE_ID, state: builtin.state, since: builtin.since })
    return views
  }

  /**
   * Read the state of one agent.
   * @param residentId - agent.
   * @param viewer - human principal.
   * @returns the state, or undefined when the agent does not exist or the viewer may not read it.
   */
  read(residentId: string, viewer: string): AgentStateView | undefined {
    const resident = this.ctx.residents.get(ResidentId(residentId))
    return resident === undefined
      ? undefined
      : this.list(resident.charter.personaPage.spaceId, viewer).find(view => view.agentId === residentId)
  }

  private run(sessionId: SessionId): LiveRun {
    let run = this.runs.get(sessionId)
    if (run === undefined) {
      run = { since: Date.now(), lastEventAt: Date.now(), calls: new Map(), approvals: new Set() }
      this.runs.set(sessionId, run)
    }
    return run
  }

  private record(session: Session, event: SessionEvent): void {
    const run = this.runs.get(session.id)
    if (run !== undefined) run.lastEventAt = Date.now()
    switch (event.type) {
      case 'turn/start': {
        if (run !== undefined) {
          delete run.step
          delete run.text
        }
        const owner = this.ownerOf(session)
        if (owner !== undefined) this.failures.delete(owner)
        break
      }
      case 'turn/end': {
        run?.calls.clear()
        run?.approvals.clear()
        const owner = event.data.reason.kind === 'error' ? this.ownerOf(session) : undefined
        if (owner !== undefined) this.failures.set(owner, Date.now())
        break
      }
      case 'step/start':
        this.run(session.id).step = event.data.step
        break
      case 'assistant/message': {
        const text = event.data.message.content
          .flatMap(block => block.type === 'text' ? [block.text] : []).join(' ').replaceAll(/\s+/gu, ' ').trim()
        if (text !== '') this.run(session.id).text = text.slice(0, this.limits.shownTextChars)
        break
      }
      case 'tool/call':
        this.run(session.id).calls.set(event.data.callId, event.data.name)
        break
      case 'tool/result':
        run?.calls.delete(event.data.message.toolCallId)
        break
      case 'approval/asked':
        this.run(session.id).approvals.add(event.data.id)
        break
      case 'approval/decided':
        run?.approvals.delete(event.data.id)
        break
      default:
        return
    }
    this.changed()
  }

  /** The agent a Session works for: its resident, the built-in agent, or nobody when its parents are unreadable. */
  private ownerOf(session: Session): string | undefined {
    try {
      return residentBindingForSession(this.ctx.residentBindings, session, id => this.ctx.get('sessions')?.get(id))?.residentId
        ?? BUILTIN_AGENT_STATE_ID
    }
    catch (error) {
      // An unreadable parent chain (Error) names no agent; the run is then not attributed to anyone.
      this.ctx.logger.debug('agent state: Session owner unknown', { sessionId: session.id, error })
      return undefined
    }
  }

  /** What each live, running Session says. */
  private running(): Running[] {
    const found: Running[] = []
    const now = Date.now()
    const agents: readonly Agent[] = this.ctx.get('agents')?.list() ?? []
    for (const agent of agents) {
      if (agent.status !== 'running') continue
      const run = this.run(agent.id)
      if (now - run.lastEventAt > this.limits.quietRunLimitMs && run.approvals.size === 0) continue
      const owner = this.ownerOf(agent.session)
      if (owner === undefined) continue
      const tool = [...run.calls.values()].at(-1)
      const state = run.approvals.size > 0 || (tool !== undefined && ASKING_TOOLS.has(tool))
        ? 'waiting'
        : tool === undefined ? 'thinking' : 'tool'
      found.push({
        owner, state, sessionId: agent.id, since: run.since,
        ...state === 'tool' && tool !== undefined ? { tool } : {},
        ...run.step === undefined ? {} : { step: run.step },
        ...run.text === undefined ? {} : { text: run.text },
      })
    }
    return found
  }

  /** Oldest open decision each agent asked the viewer for. */
  private decisions(viewer: string): Map<string, number> {
    const found = new Map<string, number>()
    const items = this.ctx.get('humanInbox')?.list(viewer, undefined, { limit: 200, states: ['open'] }).items ?? []
    for (const item of items) {
      if (item.from.kind !== 'agent' || item.section === AGENT_APPROVAL_SECTION) continue
      if (item.kind !== 'approval' && item.kind !== 'question') continue
      const since = found.get(item.from.resident)
      if (since === undefined || item.createdAt < since) found.set(item.from.resident, item.createdAt)
    }
    return found
  }

  /** Titles of the task runs bound to a Session, to name what a working agent does. */
  private titles(
    spaceId: string, viewer: string, running: readonly Running[],
  ): Map<string, NonNullable<AgentStateView['task']>> {
    // Only a running Session is named after its task, and reading the Space costs time.
    if (running.length === 0) return new Map()
    const snapshot = this.ctx.spaceRegistry.snapshot(spaceId, viewer)
    const tasks = new Map(snapshot.pages
      .filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page]))
    const titles = new Map<string, NonNullable<AgentStateView['task']>>()
    for (const run of [...snapshot.runs].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) {
      const task = tasks.get(run.taskPageId)
      if (run.sessionId === null || task === undefined || !WORKING_PHASES.has(run.phase)) continue
      titles.set(run.sessionId, { runId: run.id, taskId: task.id, title: task.title })
    }
    return titles
  }

  private settled(agentId: string, state: AgentStateKind, since = 0): AgentStateView {
    return { agentId, state, since }
  }

  private view(
    resident: ResidentView, activity: Activity | undefined, askedAt: number | undefined,
    titles: ReadonlyMap<string, NonNullable<AgentStateView['task']>>,
  ): AgentStateView {
    const status = this.statusOf(resident)
    if (status === 'archived') return this.settled(resident.id, 'offline')
    const frozen = status !== 'active' || this.ctx.get('residentControls')?.isResidentFrozen(resident.id) === true
    const task = activity === undefined ? undefined : titles.get(activity.sessionId)
    const working = activity === undefined ? undefined : {
      agentId: resident.id as string,
      state: activity.state,
      sessionId: activity.sessionId as string,
      since: activity.since,
      ...activity.tool === undefined ? {} : { tool: activity.tool },
      ...task === undefined ? {} : { task },
    }
    if (working?.state === 'waiting') return working
    if (askedAt !== undefined) return { ...this.settled(resident.id, 'waiting', askedAt), ...working === undefined ? {} : { sessionId: working.sessionId } }
    if (working !== undefined) return working
    if (frozen || this.ctx.get('duties')?.isPaused(resident.id) === true) return this.settled(resident.id, 'paused')
    const failedAt = this.failures.get(resident.id)
    if (failedAt !== undefined && Date.now() - failedAt < this.limits.failedShownMs) return this.settled(resident.id, 'failed', failedAt)
    return this.settled(resident.id, 'idle')
  }
}
