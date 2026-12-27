/**
 * The `querySwarmWork`, `searchSwarmWork` and `querySwarmTrace` workspace actions: the one set of work items behind the swarm page,
 * assembled from the viewer's Session list, workspace tasks and runs, and CLI workers.
 * @module @moonweaveai/orsus-experimental-workspace-comms/swarm-work
 */

import type { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  EntityId, schemaKit, type ActionDefinition, type WorkspaceActor, type WorkspaceDomainService,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { plain, refuse, type CommsContext } from './core.ts'
import {
  buildWorkSet, searchTrace, sessionFacts, sessionTrace, workerTrace,
  type SessionWorkFacts, type WorkerEntry, type WorkEvent, type WorkPlanSource, type WorkRecordSource,
  type WorkSessionSource, type WorkWorkerSource,
} from './swarm-work-model.ts'
import type { SwarmTrace, SwarmWorkItem, SwarmWorkSearch, SwarmWorkSet } from './swarm-work-types.ts'

const DAY_MS = 24 * 60 * 60_000

/** Deployment settings of the swarm work set. */
export interface SwarmWorkLimits {
  /** Days of agent work the set reaches back when the caller names no start. */
  readonly swarmWorkDays: number
  /** Most Sessions whose logs the set reads. */
  readonly swarmWorkSessions: number
  /** Milliseconds between two reads of the page while something runs. */
  readonly swarmWorkRefreshMs: number
  /** Most stored Session logs one read opens; the rest follow in further reads. */
  readonly swarmWorkReadBatch: number
  /** Milliseconds after which one read opens no further stored log; it opens at least one. */
  readonly swarmWorkReadMs: number
  /** Matches of one page of the search. */
  readonly swarmSearchLimit: number
}
/** Most nodes one trace returns; the newest are kept. */
const MAX_TRACE_NODES = 1_500
/** Most pages read from one workspace kind. */
const MAX_PAGES = 20

interface ListedSession {
  readonly sessionId: SessionId
  readonly updatedAt: number
  readonly running: boolean
  readonly parentSessionId?: SessionId
  readonly origin?: string
  readonly projections?: { readonly values: Readonly<Record<string, unknown>> }
}

interface SessionListFace {
  list(request: Record<string, never>, signal: AbortSignal): Promise<{ readonly items: readonly ListedSession[] }>
}

interface SessionReadFace {
  readSession(sessionId: SessionId): Promise<{ readonly events: readonly WorkEvent[] }>
}

interface LiveSessionsFace {
  get(sessionId: SessionId): { snapshotEvents(): readonly WorkEvent[] } | undefined
}

interface SchedulerFace {
  listRuns?(): readonly {
    readonly runId: string
    readonly label: string
    readonly prompt: string
    readonly harnessId: string
    readonly status: string
    readonly createdAt: number
    readonly startedAt?: number | undefined
    readonly endedAt?: number | undefined
    readonly sessionId?: string | undefined
    readonly conversation?: string | undefined
    readonly toolCalls?: readonly unknown[] | undefined
  }[]
  transcript?(runId: string): readonly WorkerEntry[]
}

interface HarnessNamesFace {
  listHarnesses(): readonly { readonly id: string; readonly displayName: string }[]
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined
const time = (value: unknown): number | undefined => typeof value === 'number' ? value : undefined

/** Read every page of one kind; a Host without the kind has no such records. */
function allOf(workspace: WorkspaceDomainService, kind: string, actor: WorkspaceActor): readonly WorkspaceEntity[] {
  const items: WorkspaceEntity[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    let answer
    try {
      answer = workspace.query(kind, { limit: 200, ...(cursor === null ? {} : { cursor }) }, actor)
    } catch (_unmounted: unknown) {
      // The work kinds belong to another plugin that a Host may leave out.
      return items
    }
    items.push(...answer.items)
    cursor = answer.nextCursor
    if (cursor === null) break
  }
  return items
}

function recordOf(entity: WorkspaceEntity, sessionIdOf: (stored: string) => string): WorkRecordSource {
  const agentId = text(entity['agent']) ?? text(entity['assignee'])
  const session = text(entity['session'])
  const taskId = text(entity['task'])
  const goalId = text(entity['goal'])
  const projectId = text(entity['project'])
  const priority = time(entity['prio'])
  const startedAt = time(entity['startedAt'])
  const endedAt = time(entity['endedAt'])
  const updatedAt = time(entity['updated']) ?? time(entity['created'])
  return {
    id: String(entity.id),
    title: text(entity['title']) ?? '',
    status: text(entity['status']) ?? '',
    ...(agentId === undefined ? {} : { agentId }),
    ...(session === undefined ? {} : { sessionId: sessionIdOf(session) }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(goalId === undefined ? {} : { goalId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(priority === undefined ? {} : { priority }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  }
}

/** Active goals, projects, and automations of the viewer's Space with the state nothing has run them out of. */
function plansOf(workspace: WorkspaceDomainService, actor: WorkspaceActor): readonly WorkPlanSource[] {
  const plan = (
    entity: WorkspaceEntity, kind: WorkPlanSource['kind'], title: string | undefined, owner: string | undefined,
    state: WorkPlanSource['state'],
  ): WorkPlanSource => ({
    kind, id: String(entity.id), title: title ?? '', state,
    updatedAt: time(entity['updatedAt']) ?? time(entity['createdAt']) ?? 0,
    ...(owner === undefined ? {} : { agentId: owner }),
  })
  return [
    ...allOf(workspace, 'goal', actor)
      .filter(goal => goal['state'] === 'active' && goal['archived'] !== true && goal['trashedAt'] === undefined)
      .map(goal => plan(goal, 'goal', text(goal['title']), text(goal['owner']), 'planned')),
    ...allOf(workspace, 'project', actor)
      .filter(project => project['status'] === 'active')
      .map(project => plan(project, 'project', text(project['name']), text(project['lead']), 'planned')),
    ...allOf(workspace, 'schedule', actor)
      .map(rule => plan(rule, 'automation', text(rule['title']), text(rule['owner']), rule['paused'] === true ? 'paused' : 'scheduled')),
    // An event rule has no time of its own: it is planned until its event arrives.
    ...allOf(workspace, 'automation', actor)
      .map(rule => plan(rule, 'automation', text(rule['title']), text(rule['owner']), rule['on'] === false ? 'paused' : 'planned')),
  ]
}

/** `<kind>:<id>` of the work a listed Session records. */
function workOf(session: ListedSession): { readonly kind?: string; readonly ref?: string } {
  return (session.projections?.values['sessionWork'] ?? {})
}

/** Reads the sources of the set and keeps what was read from each unchanged Session log. */
export class SwarmWorkReader {
  private readonly facts = new Map<string, { value?: SessionWorkFacts }>()

  /**
   * @param c - communication context with residents, Inbox, and the workspace domain.
   * @param ctx - Host context for the Session list, logs, and CLI workers.
   * @param limits - configured window, sizes, and refresh time.
   */
  constructor(private readonly c: CommsContext, private readonly ctx: Context, private readonly limits: SwarmWorkLimits) {}

  private service(name: string): unknown {
    return this.ctx.get(name)
  }

  private async eventsOf(sessionId: SessionId): Promise<readonly WorkEvent[]> {
    const live = (this.service('sessions') as LiveSessionsFace | undefined)?.get(sessionId)
    if (live !== undefined) return live.snapshotEvents()
    try {
      return (await (this.service('sessionQuery') as SessionReadFace | undefined)?.readSession(sessionId))?.events ?? []
    } catch (error: unknown) {
      // One unreadable log, for example of an older format, must not hide every other item.
      this.ctx.logger.warn(`workspace-comms: swarm work cannot read a session log: ${String(error)}`)
      return []
    }
  }

  /**
   * Drop what was read from one Session log, because the log grew. The Session list's time moves only with a prompt of
   * the person, so it does not show that a turn of an automation, a goal, or another agent was added.
   * @param sessionId - Session that recorded an event.
   */
  forget(sessionId: string): void {
    this.facts.delete(sessionId)
  }

  /** What was read from a log that cannot have grown since. */
  private kept(session: ListedSession): SessionWorkFacts | undefined {
    return session.running ? undefined : this.facts.get(session.sessionId)?.value
  }

  private async factsOf(session: ListedSession): Promise<SessionWorkFacts> {
    const kept = this.kept(session)
    if (kept !== undefined) return kept
    // An event that arrives during the read removes the entry, so the older answer is not kept.
    const entry: { value?: SessionWorkFacts } = {}
    this.facts.set(session.sessionId, entry)
    const value = sessionFacts(await this.eventsOf(session.sessionId), session.running)
    if (!session.running) entry.value = value
    return value
  }

  private names(): ReadonlyMap<string, string> {
    return new Map((this.service('harnessRegistry') as HarnessNamesFace | undefined)?.listHarnesses().map(entry => [entry.id, entry.displayName]))
  }

  /** Space of the agent a Session belongs to, when it belongs to one. */
  private attribution(sessionId: SessionId, rowAgent: string | undefined): { readonly agentId?: string; readonly spaceId?: string } {
    const bindings = (this.service('residentBindings') as { boundResidentId(id: SessionId): string | undefined } | undefined)
    const agentId = rowAgent ?? bindings?.boundResidentId(sessionId)
    if (agentId === undefined) return {}
    const spaceId = this.c.residents.get(ResidentId(agentId))?.charter.personaPage.spaceId
    return { agentId, ...(spaceId === undefined ? {} : { spaceId }) }
  }

  private isHostViewer(actor: WorkspaceActor): boolean {
    if (this.c.registry.hasLeftSpace?.(actor.spaceId, actor.id) === true) return false
    const account = this.c.registry.getAccountScope?.()
    if (account?.mode === 'signed-out') return false
    if (account?.mode === 'account') {
      if (actor.id === account.principalId) return true
      if (actor.id === 'owner' && typeof this.c.registry.listMembers === 'function') {
        return this.c.registry.listMembers(actor.spaceId)
          .some(member => member.status === 'active' && member.principalId === account.principalId && member.role === 'owner')
      }
      return false
    }
    if (this.c.registry.isLocalOwnerPrincipal?.(actor.id) === true) return true
    if (this.c.registry.getPrincipal(actor.id)?.kind === 'local-user') return true
    if (typeof this.c.registry.listMembers === 'function') {
      const active = this.c.registry.listMembers(actor.spaceId).filter(member => member.status === 'active')
      if (active.some(member => this.c.registry.isLocalOwnerPrincipal?.(member.principalId) === true)) return false
      const owners = active.filter(member => member.role === 'owner')
      return owners.length === 1 && owners[0]?.principalId === actor.id
    }
    return false
  }

  private ownsPlainSession(actor: WorkspaceActor, sessionId: string, ownsPlain: boolean): boolean {
    if (this.c.registry.hasLeftSpace?.(actor.spaceId, actor.id) === true) return false
    const starter = this.ctx.get('spaceRoot')?.starterOfSession(sessionId)
    if (starter === undefined) return ownsPlain
    if (typeof this.c.registry.listMembers === 'function') {
      const role = this.c.registry.listMembers(actor.spaceId)
        .find(member => member.status === 'active' && member.principalId === actor.id)?.role
      const actorIsLocalOwner = actor.id === 'owner' || this.c.registry.isLocalOwnerPrincipal?.(actor.id) === true
      if (!actorIsLocalOwner && role !== 'owner' && role !== 'admin' && role !== 'member') return false
    }
    if (starter === actor.id) return true
    const starterIsLocalOwner = starter === 'owner' || this.c.registry.isLocalOwnerPrincipal?.(starter) === true
    const actorIsLocalOwner = actor.id === 'owner' || this.c.registry.isLocalOwnerPrincipal?.(actor.id) === true
    return starterIsLocalOwner && actorIsLocalOwner
  }

  /**
   * Assemble the set the viewer may read.
   * @param actor - human viewer.
   * @param sinceMs - oldest change to include.
   * @param signal - ends the Session list read.
   * @param batch - most unread logs of stopped Sessions this answer reads, newest first; an unlimited batch has no
   *   time limit either.
   * @returns items, newest first.
   */
  async read(
    actor: WorkspaceActor, sinceMs: number, signal: AbortSignal, batch = this.limits.swarmWorkReadBatch,
  ): Promise<SwarmWorkSet> {
    const rows = allOf(this.c.workspace, 'session', actor)
    const linked = rows.flatMap((row) => {
      const sessionId = text(row['sessionId'])
      return sessionId === undefined ? [] : [{ row, sessionId }]
    })
    const rowBySession = new Map(linked.map(({ row, sessionId }) => [sessionId, row]))
    const sessionOfRow = new Map(linked.map(({ row, sessionId }) => [String(row.id), sessionId]))
    const sessionIdOf = (stored: string): string => sessionOfRow.get(stored) ?? stored
    // Sessions without a recorded starter belong to the person at this computer; recorded plain Sessions belong to their starter.
    const ownsPlain = this.isHostViewer(actor)

    const open = this.c.inbox.list(actor.id, undefined, { limit: this.c.limits.inboxWindow, states: ['open'] }).items
    const asking = new Set(open.flatMap(item => text(item.toolCall?.sessionId) ?? []))

    const listed = (await (this.service('sessionController') as SessionListFace | undefined)?.list({}, signal))?.items ?? []
    const readable = listed.flatMap((session) => {
      const row = rowBySession.get(session.sessionId)
      const owner = this.attribution(session.sessionId, text(row?.['agent']))
      const here = row !== undefined
        || owner.spaceId === actor.spaceId
        || (owner.spaceId === undefined && this.ownsPlainSession(actor, session.sessionId, ownsPlain))
      return here ? [{ session, owner }] : []
    }).toSorted((a, b) => Number(b.session.running) - Number(a.session.running) || b.session.updatedAt - a.session.updatedAt)

    const sessions: WorkSessionSource[] = []
    const unreadWork = new Set<string>()
    let room = batch
    let pending = false
    const readUntil = batch === Number.POSITIVE_INFINITY ? batch : performance.now() + this.limits.swarmWorkReadMs
    for (const { session, owner } of readable.slice(0, this.limits.swarmWorkSessions)) {
      signal.throwIfAborted()
      // Running logs are in memory; a stopped Session's log is read from storage, a batch at a time.
      if (!session.running && this.kept(session) === undefined) {
        if (room <= 0 || (room < batch && performance.now() >= readUntil)) {
          pending = true
          const { kind, ref } = workOf(session)
          if (kind !== undefined && ref !== undefined) unreadWork.add(`${kind}:${ref}`)
          continue
        }
        room -= 1
      }
      const facts = await this.factsOf(session)
      const last = facts.runs.at(-1)
      // The newest turn counts, whoever started it.
      const updatedAt = Math.max(session.updatedAt, last?.endMs ?? last?.startMs ?? 0)
      if (!session.running && updatedAt < sinceMs && !asking.has(session.sessionId)) continue
      const values = session.projections?.values ?? {}
      const work = workOf(session)
      sessions.push({
        sessionId: session.sessionId,
        updatedAt,
        running: session.running,
        title: text(values['title']) ?? text(rowBySession.get(session.sessionId)?.['title']) ?? '',
        ...(work.kind === undefined ? {} : { workKind: work.kind }),
        ...(work.ref === undefined ? {} : { workRef: work.ref }),
        ...(session.parentSessionId === undefined ? {} : { parentSessionId: session.parentSessionId }),
        subagent: session.origin === 'subagent',
        waiting: asking.has(session.sessionId),
        ...(owner.agentId === undefined ? {} : { agentId: owner.agentId }),
        facts,
      })
    }

    const names = this.names()
    const shown = new Set(sessions.map(session => session.sessionId))
    const workers: WorkWorkerSource[] = ((this.service('harnessScheduler') as SchedulerFace | undefined)?.listRuns?.() ?? []).flatMap((run) => {
      const from = run.conversation?.startsWith('session:') === true ? run.conversation.slice('session:'.length) : undefined
      const visible = ownsPlain || (from !== undefined && shown.has(from))
      if (!visible || Math.max(run.createdAt, run.endedAt ?? 0) < sinceMs) return []
      return [{
        runId: run.runId, label: run.label, prompt: run.prompt, harnessId: run.harnessId,
        harnessName: names.get(run.harnessId) ?? run.harnessId, status: run.status, createdAt: run.createdAt,
        ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
        ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
        ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
        ...(from === undefined ? {} : { fromSessionId: from }),
        toolCalls: run.toolCalls?.length ?? 0,
      }]
    })

    const tasks = allOf(this.c.workspace, 'task', actor)
      .filter(entity => entity['trashed'] !== true && entity['archived'] !== true)
      .map(entity => recordOf(entity, sessionIdOf))
    const runs = allOf(this.c.workspace, 'run', actor)
      .map(entity => recordOf(entity, sessionIdOf))
      .filter(run => run.status === 'running' || run.status === 'queued' || (run.endedAt ?? run.startedAt ?? 0) >= sinceMs)

    const items = buildWorkSet({
      sessions, tasks, runs, workers, unreadWork,
      plans: plansOf(this.c.workspace, actor),
      agentName: id => this.c.residents.get(ResidentId(id))?.name,
    })
    return {
      spaceId: actor.spaceId, items, truncated: readable.length > this.limits.swarmWorkSessions,
      pending, refreshMs: this.limits.swarmWorkRefreshMs,
    }
  }

  /**
   * The oldest change the set includes when the caller names none.
   * @returns epoch milliseconds the configured number of days ago.
   */
  defaultSince(): number {
    return Date.now() - this.limits.swarmWorkDays * DAY_MS
  }

  private async nodesOf(item: SwarmWorkItem): Promise<SwarmTrace['nodes']> {
    if (item.id.startsWith('worker:')) {
      return workerTrace((this.service('harnessScheduler') as SchedulerFace | undefined)?.transcript?.(item.id.slice('worker:'.length)) ?? [])
    }
    if (item.sessionId === undefined) return []
    return sessionTrace(await this.eventsOf(item.sessionId as SessionId), item.state === 'running' || item.state === 'waiting')
  }

  /**
   * Search names, agents, tool calls, and files of the viewer's set, also in traces nobody unfolded.
   * @param actor - human viewer.
   * @param request - words, an optional kind, and how many pages of matches to return.
   * @param signal - ends the search.
   * @returns matching items, the matching part of their traces, and whether there is more.
   */
  async search(
    actor: WorkspaceActor, request: { readonly query: string; readonly kind?: string | undefined; readonly pages?: number | undefined },
    signal: AbortSignal,
  ): Promise<SwarmWorkSearch> {
    const query = request.query.trim().toLowerCase()
    const limit = this.limits.swarmSearchLimit * (request.pages ?? 1)
    const { items } = await this.read(actor, this.defaultSince(), signal, Number.POSITIVE_INFINITY)
    const itemIds: string[] = []
    const traces: Record<string, SwarmTrace> = {}
    let room = limit
    for (const item of items) {
      signal.throwIfAborted()
      if (room <= 0) return { itemIds, traces, more: true }
      const named = (request.kind === undefined || item.kind === request.kind)
        && `${item.title}\n${item.agentName}`.toLowerCase().includes(query)
      const found = searchTrace(await this.nodesOf(item), query, request.kind, room - (named ? 1 : 0))
      if (found.matches > 0) traces[item.id] = { itemId: item.id, nodes: found.nodes, truncated: found.more }
      if (named || found.matches > 0) itemIds.push(item.id)
      room -= found.matches + (named ? 1 : 0)
      if (found.more) return { itemIds, traces, more: true }
    }
    return { itemIds, traces, more: false }
  }

  /**
   * Read the recorded tree below one item of the viewer's set.
   * @param actor - human viewer.
   * @param itemId - identity of the item.
   * @param signal - ends the Session list read.
   * @returns the nodes, or an empty trace for an item without a log.
   */
  async trace(actor: WorkspaceActor, itemId: string, signal: AbortSignal): Promise<SwarmTrace> {
    // Only an item the viewer's own set holds is read, so an identity cannot be guessed into another member's log.
    const item = (await this.read(actor, 0, signal)).items.find(entry => entry.id === itemId)
    if (item === undefined) return { itemId, nodes: [], truncated: false }
    const nodes = await this.nodesOf(item)
    return { itemId, nodes: nodes.slice(-MAX_TRACE_NODES), truncated: nodes.length > MAX_TRACE_NODES }
  }
}

const workFields = {
  sinceMs: schemaKit.optional(schemaKit.number({ min: 0, description: 'Oldest change to include in epoch ms; the configured window by default.' })),
}
const searchFields = {
  query: schemaKit.string({ min: 1, description: 'Words to find in names, tool calls, and files of agent work.' }),
  kind: schemaKit.optional(schemaKit.string({ min: 1, description: 'Only work or trace nodes of this kind.' })),
  pages: schemaKit.optional(schemaKit.number({ min: 1, description: 'Pages of matches to return; one by default.' })),
}
const traceFields = {
  itemId: schemaKit.string({ min: 1, description: 'Identity of one work item of querySwarmWork.' }),
}

/**
 * Register the swarm work actions. They answer members only: an agent has no reason to read other work logs.
 * @param c - communication context.
 * @param ctx - Host context.
 * @param limits - configured window, sizes, and refresh time.
 * @returns disposer unregistering the actions.
 */
export function registerSwarmWorkActions(c: CommsContext, ctx: Context, limits: SwarmWorkLimits): () => void {
  const reader = new SwarmWorkReader(c, ctx, limits)
  const answer = (name: string, actor: WorkspaceActor, read: () => Promise<unknown>) => {
    if (actor.kind !== 'human') refuse('swarm.members-only')
    return {
      silent: true,
      reads: true,
      target: { kind: 'swarm_work', id: EntityId(actor.spaceId), label: actor.spaceId },
      text: { key: 'swarm.timeline.queried', params: { spaceId: actor.spaceId, action: name } },
      apply: async () => ({ value: plain(await read()), patches: [] }),
    }
  }
  const disposeWork = c.workspace.registerAction('querySwarmWork', {
    authority: 'routine',
    area: 'comms',
    summary: 'List every piece of agent work in the active Space.',
    input: schemaKit.object(workFields),
    plan(input, actor) {
      return answer('querySwarmWork', actor, () => reader.read(actor, input.sinceMs ?? reader.defaultSince(), new AbortController().signal))
    },
  } satisfies ActionDefinition<{ sinceMs?: number | undefined }>)
  const disposeSearch = c.workspace.registerAction('searchSwarmWork', {
    authority: 'routine',
    area: 'comms',
    summary: 'Search names, tool calls, and files of all agent work in the active Space.',
    input: schemaKit.object(searchFields),
    plan(input, actor) {
      return answer('searchSwarmWork', actor, () => reader.search(actor, input, new AbortController().signal))
    },
  } satisfies ActionDefinition<{ query: string; kind?: string | undefined; pages?: number | undefined }>)
  const disposeTrace = c.workspace.registerAction('querySwarmTrace', {
    authority: 'routine',
    area: 'comms',
    summary: 'Read the turns, tool calls, files, and results of one piece of agent work.',
    input: schemaKit.object(traceFields),
    plan(input, actor) {
      return answer('querySwarmTrace', actor, () => reader.trace(actor, input.itemId, new AbortController().signal))
    },
  } satisfies ActionDefinition<{ itemId: string }>)
  const stopWatching = ctx.on('session/event', (session) => { reader.forget(session.id) })
  return () => {
    stopWatching()
    disposeTrace()
    disposeSearch()
    disposeWork()
  }
}
