/**
 * The `session` and `checkpoint` kinds and their actions. Work sessions and checkpoints are stored in this package's
 * domain, scoped to a Space. A session's status is derived: `closed` once a member ended it, `waiting` while an open
 * Inbox item of its agent concerns its product Session, otherwise `idle`.
 * @module @moonweaveai/orsus-experimental-workspace-comms/sessions
 */

import { randomUUID } from 'node:crypto'
import type { Agent } from '@moonweaveai/orsus-agent'
import { AllowanceId } from '@moonweaveai/orsus-experimental-autonomy'
import {
  EntityId, type EntityFilter, type EntityPage, type EntitySummary, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { boundContextSummary, createUserMessage, type UserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { mayRestoreSession } from '@moonweaveai/orsus-space'
import {
  bumpPatch, entityHref, entityOf, humanTitle, isActivePerson, isSharedGroupSession, looksLikeOpaqueId,
  mayMemberOwnProductSession, nameOf, pageOf, refuse, resolveFromEntities, whereText, type CommsContext,
} from './core.ts'
import type { CheckpointRecord, SessionRecord } from './schema.ts'
import type { SessionStatus } from './types.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /**
     * Someone other than the agent replaced the workspace files of its Session with the files of a checkpoint.
     * @persistenceAttribution
     */
    'checkpoint-restored': { readonly kind: 'checkpoint-restored'; readonly form: 'notice'; readonly summary: string }
  }
}

/** Kind name of work sessions. */
export const SESSION_KIND = 'session'
/** Kind name of checkpoints. */
export const CHECKPOINT_KIND = 'checkpoint'

const sessionTarget = (id: string, label: string) => ({ kind: SESSION_KIND, id: EntityId(id), label })
const checkpointTarget = (id: string, label: string) => ({ kind: CHECKPOINT_KIND, id: EntityId(id), label })

function isSessionRunning(c: CommsContext, record: SessionRecord, viewer: WorkspaceActor): boolean {
  if (record.sessionId !== undefined && c.isSessionActive?.(record.sessionId) === true) return true
  try {
    const runs = c.workspace.query('run', {}, viewer).items
    return runs.some(run =>
      run['status'] === 'running'
      && (run['session'] === record.id || (record.sessionId !== undefined && run['session'] === record.sessionId)))
  } catch (_error: unknown) {
    // The `run` kind may not be mounted in isolated Host configurations.
    return false
  }
}

function statusOf(c: CommsContext, record: SessionRecord, viewer: WorkspaceActor): SessionStatus {
  if (record.closedAt !== undefined) return 'closed'
  if (record.sessionId !== undefined && viewer.kind === 'human') {
    const open = c.inbox.list(viewer.id, undefined, { limit: c.limits.inboxWindow, states: ['open'] }).items
    if (open.some(item => item.toolCall?.sessionId === record.sessionId)) return 'waiting'
  }
  return isSessionRunning(c, record, viewer) ? 'running' : 'idle'
}

function sessionEntity(c: CommsContext, record: SessionRecord, viewer: WorkspaceActor): WorkspaceEntity {
  const swarmMode = record.swarmMode === undefined
    ? undefined
    : {
      enabled: record.swarmMode.enabled,
      ...record.swarmMode.selectedAgentIds === undefined ? {} : { selectedAgentIds: [...record.swarmMode.selectedAgentIds] },
      ...record.swarmMode.teamId === undefined ? {} : { teamId: record.swarmMode.teamId },
    }
  return entityOf(c, SESSION_KIND, record.id, {
    title: record.title, agent: record.agent, status: statusOf(c, record, viewer), project: record.project, task: record.task,
    sessionId: record.sessionId, created: record.created,
    ...(viewer.kind === 'human' && record.goalLink?.member === viewer.id && record.agent === record.goalLink.agent
      && record.closedAt === undefined ? { goal: record.goalLink.goal } : {}),
    ...swarmMode === undefined ? {} : { swarmMode },
  })
}

function checkpointEntity(c: CommsContext, record: CheckpointRecord): WorkspaceEntity {
  return entityOf(c, CHECKPOINT_KIND, record.id, {
    session: record.session, title: record.title, at: record.at, kind: record.kind, status: record.status, from: record.from, by: record.by,
    snapshot: record.snapshot, replacedBy: record.replacedBy, ofStart: record.ofStart,
    auto: record.auto, productSession: record.productSession, failure: record.failure,
  })
}

function sessionOf(c: CommsContext, id: string, actor: WorkspaceActor): SessionRecord {
  const record = c.domain.table('session').get(id)
  if (record === undefined || record.spaceId !== actor.spaceId) refuse('session.not-found')
  return record
}

/**
 * The Space a product Session was created in.
 * @param c - communication context.
 * @param sessionId - product Session.
 * @returns the Space, or undefined when the Session's directory belongs to none.
 */
export function spaceOfProductSession(c: CommsContext, sessionId: string): string | undefined {
  const lookup: { spaceOfSession?(id: string): string | undefined } | undefined = c.ctx?.get('spaceRoot')
  return lookup?.spaceOfSession?.(sessionId)
}

/** Refuse a product Session of another Space with the answer an unknown id gets. */
function refuseForeignSession(c: CommsContext, sessionId: string, actor: WorkspaceActor): void {
  const space = spaceOfProductSession(c, sessionId)
  if (space !== undefined && space !== actor.spaceId) refuse('session.not-found')
}

/** Refuse binding or reconfiguring another member's Session (including an unrecorded Host Session),
  while keeping shared group conversations usable. */
function refuseUnownedProductSession(c: CommsContext, sessionId: string, actor: WorkspaceActor): void {
  const memberId = actor.kind === 'human' ? actor.id : actor.forMember
  if (memberId === undefined) return
  if (mayMemberOwnProductSession(c, actor.spaceId, sessionId, memberId)) return
  if (isSharedGroupSession(c, sessionId, memberId)) return
  refuse('session.not-found', { detail: 'This conversation belongs to another member.' })
}

/** The actor's work session that has this id or runs this product Session, refusing a Session the actor may not change. */
function ownWorkSession(c: CommsContext, id: string, actor: WorkspaceActor): SessionRecord | undefined {
  const existing = [...c.domain.table('session').entries()]
    .map(([, row]) => row)
    .find(row => row.spaceId === actor.spaceId && (row.sessionId === id || row.id === id))
  const productSession = existing?.sessionId ?? id
  refuseForeignSession(c, productSession, actor)
  refuseUnownedProductSession(c, productSession, actor)
  return existing
}

/**
 * A record as the viewer's Space sees it. One saved for a product Session is listed under the work session bound to
 * it, in the Space of that Session; without a Space, only an owner or admin sees it.
 */
function presented(c: CommsContext, record: CheckpointRecord, viewer: WorkspaceActor): CheckpointRecord | undefined {
  const { productSession } = record
  if (productSession === undefined) return record.spaceId === viewer.spaceId ? record : undefined
  const space = spaceOfProductSession(c, productSession)
  if (space !== undefined && space !== viewer.spaceId) return undefined
  const work = [...c.domain.table('session').entries()].map(([, row]) => row)
    .find(row => row.spaceId === viewer.spaceId && row.sessionId === productSession)
  if (space === undefined && work === undefined) {
    const role = c.registry.listMembers(viewer.spaceId).find(row => row.principalId === viewer.id)?.role
    if (role !== 'owner' && role !== 'admin') return undefined
  }
  return { ...record, spaceId: viewer.spaceId, session: work?.id ?? productSession }
}

function checkpointsOf(c: CommsContext, viewer: WorkspaceActor): CheckpointRecord[] {
  return [...c.domain.table('checkpoint').entries()].flatMap(([, row]) => presented(c, row, viewer) ?? [])
}

function checkpointOf(c: CommsContext, id: string, actor: WorkspaceActor): CheckpointRecord {
  const raw = c.domain.table('checkpoint').get(id)
  const record = raw === undefined ? undefined : presented(c, raw, actor)
  if (record === undefined) refuse('checkpoint.not-found')
  return record
}

/** The work session of a record, or a stand-in for a product Session that has none. */
function sessionOfCheckpoint(c: CommsContext, record: CheckpointRecord, actor: WorkspaceActor): SessionRecord {
  if (record.productSession !== record.session) return sessionOf(c, record.session, actor)
  return { id: record.session, spaceId: actor.spaceId, title: '', agent: '', sessionId: record.session, created: record.at }
}

/** Delete the Git ref of a snapshot that no record names any more. A failure is logged; the record is already gone. */
async function releaseSnapshot(c: CommsContext, sessionId: string | undefined, snapshot: string | undefined): Promise<void> {
  const snapshots = c.ctx?.get('sessionSnapshots') as SessionSnapshotsFace | undefined
  if (sessionId === undefined || snapshot === undefined || snapshots === undefined) return
  const released = await snapshots.release(SessionId(sessionId), snapshot)
  if (!released.ok) c.ctx?.logger.warn(`workspace-comms: could not delete snapshot ${snapshot}: ${released.code} ${released.detail}`)
}

function summarizeSession(c: CommsContext, entity: WorkspaceEntity): EntitySummary {
  const rawTitle = typeof entity['title'] === 'string' ? entity['title'].trim() : ''
  const productSessionId = typeof entity['sessionId'] === 'string' ? entity['sessionId'] : undefined
  const titleCandidate = productSessionId !== undefined && rawTitle === productSessionId ? '' : rawTitle
  const title = humanTitle(titleCandidate, String(entity.id), 'Conversation')
  const agentId = typeof entity['agent'] === 'string' ? entity['agent'] : undefined
  const agentName = agentId === undefined ? undefined : nameOf(c, agentId)
  const subtitle = agentName !== undefined && agentName.trim() !== '' && !looksLikeOpaqueId(agentName) ? agentName : undefined
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = status === 'running'
    ? 'info'
    : status === 'waiting'
      ? 'warning'
      : status === 'idle'
        ? 'success'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(status === undefined ? {} : { badge: status }),
    icon: 'session',
    statusTone,
    href: entityHref(SESSION_KIND, String(entity.id)),
  }
}

function summarizeCheckpoint(entity: WorkspaceEntity): EntitySummary {
  const fallback = entity['kind'] === 'branch' ? 'Branch' : 'Checkpoint'
  const title = humanTitle(entity['title'], String(entity.id), fallback)
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = status === 'open' ? 'info' : status === 'reverted' ? 'warning' : 'neutral'
  return {
    title,
    ...(status === undefined ? {} : { badge: status }),
    icon: 'checkpoint',
    statusTone,
    href: entityHref(CHECKPOINT_KIND, String(entity.id)),
  }
}

/** Structural view of the optional `ctx.sessionSnapshots` service of the Session workbench. */
export interface SessionSnapshotsFace {
  /**
   * @param sessionId - product Session.
   * @param limits - cancellation and size bounds.
   * @returns the new snapshot id, or the failure.
   */
  capture(sessionId: string, limits?: {
    readonly signal?: AbortSignal
    readonly maxFiles?: number
    readonly maxBytes?: number
  }): Promise<{ readonly ok: true; readonly id: string } | SnapshotFailureFace>
  /**
   * @param sessionId - product Session.
   * @param id - snapshot to delete.
   * @returns success, or the failure.
   */
  release(sessionId: string, id: string): Promise<{ readonly ok: true } | SnapshotFailureFace>
  restore(sessionId: string, id: string, options?: { readonly expected?: string }): Promise<
    { readonly ok: true; readonly backup: string; readonly drifted: boolean } | SnapshotFailureFace
  >
  sharing(sessionId: string, others: readonly string[]): Promise<readonly string[]>
}

interface SnapshotFailureFace {
  readonly ok: false
  readonly code: string
  readonly detail: string
  readonly backup?: string
}

/** Files of one work session as the snapshot service addresses them. */
interface SessionFiles {
  readonly snapshots: SessionSnapshotsFace
  readonly sessionId: SessionId
}

/**
 * The snapshot service and the product Session whose files a checkpoint of `session` holds. A work session can name
 * any product Session, so the files of one that belongs to no Space are open only to an owner or admin; an agent's
 * restore asks a person.
 */
function filesOf(c: CommsContext, session: SessionRecord, actor: WorkspaceActor): SessionFiles {
  if (session.sessionId === undefined) refuse('checkpoint.no-workspace')
  refuseForeignSession(c, session.sessionId, actor)
  if (actor.kind === 'human' && spaceOfProductSession(c, session.sessionId) === undefined) {
    const role = c.registry.listMembers(actor.spaceId).find(row => row.principalId === actor.id)?.role
    if (role !== 'owner' && role !== 'admin') refuse('checkpoint.managers-only')
  }
  const snapshots = c.ctx?.get('sessionSnapshots') as SessionSnapshotsFace | undefined
  if (snapshots === undefined) refuse('checkpoint.snapshots-unavailable')
  return { snapshots, sessionId: SessionId(session.sessionId) }
}

/** A Session title as the title services report it. */
interface TitleWithSource {
  readonly title: string
  readonly source: { readonly kind: string }
}

/** Reads of the Session title services, without depending on their packages. */
interface TitleReads {
  get(name: 'sessions'): { get(id: SessionId): unknown } | undefined
  get(name: 'sessionTitle'): { get(session: unknown): TitleWithSource | undefined } | undefined
  get(name: 'sessionQuery'): {
    readTitleSnapshot(sessionId: SessionId): Promise<{ readonly title?: TitleWithSource }>
  } | undefined
}

/** @returns the name a person gave the Session by hand, live or stored; undefined when it has none. */
async function nameGivenByHand(c: CommsContext, sessionId: string): Promise<string | undefined> {
  const reads = c.ctx as TitleReads | undefined
  const live = reads?.get('sessions')?.get(SessionId(sessionId))
  let found: TitleWithSource | undefined
  if (live !== undefined) {
    found = reads?.get('sessionTitle')?.get(live)
  } else {
    try {
      found = (await reads?.get('sessionQuery')?.readTitleSnapshot(SessionId(sessionId)))?.title
    } catch (error: unknown) {
      // A Session no store holds yet has no name to keep.
      c.ctx?.logger.warn(`workspace-comms: the title of session "${sessionId}" could not be read: ${String(error)}`)
    }
  }
  return found?.source.kind === 'user' ? found.title : undefined
}

/**
 * Refuse a member who restores another member's Session, or undoes such a restore. A Session no member's request
 * created belongs to the person at this Host's computer.
 */
function requireRestoreRight(c: CommsContext, sessionId: string, actor: WorkspaceActor): void {
  if (actor.kind !== 'human') return
  const role = c.registry.listMembers(actor.spaceId)
    .find(row => row.principalId === actor.id && row.status === 'active')?.role
  type HostOwner = ((spaceId: string) => { readonly principalId: string } | undefined) | undefined
  const host = (c.ctx as { get(key: 'resolveLocalSpaceOwner'): HostOwner } | undefined)?.get('resolveLocalSpaceOwner')
  const starter = c.ctx?.get('spaceRoot')?.starterOfSession(sessionId) ?? host?.(actor.spaceId)?.principalId
  if (!mayRestoreSession(role, actor.id, starter)) refuse('checkpoint.managers-only')
}

/**
 * Refuse deleting a saved file state: a member needs the right to restore its Session, and an agent must be running
 * in that Session.
 */
function requireDeleteRight(c: CommsContext, sessionId: string | undefined, actor: WorkspaceActor): void {
  if (actor.kind === 'agent') {
    if (sessionId === undefined || c.ctx?.get('agents')?.currentInitiator()?.id !== sessionId) refuse('checkpoint.managers-only')
  } else if (sessionId !== undefined) {
    requireRestoreRight(c, sessionId, actor)
  }
}

/** Live Agents of other Sessions that work in the files a restore can replace. */
async function neighborsOf(c: CommsContext, files: SessionFiles): Promise<readonly Agent[]> {
  const others = (c.ctx?.get('agents')?.list() ?? []).filter(agent => agent.id !== files.sessionId)
  if (others.length === 0) return []
  const shared = await files.snapshots.sharing(files.sessionId, others.map(agent => agent.id))
  return others.filter(agent => shared.includes(agent.id))
}

function refuseSnapshot(c: CommsContext, failure: SnapshotFailureFace): never {
  if (failure.code === 'restore-incomplete') {
    const earlier = `refs/orsus/checkpoints/${failure.backup ?? ''}`
    c.ctx?.logger.warn(`workspace-comms: a restore left mixed files; the earlier state is ${earlier}: ${failure.detail}`)
  }
  const params = failure.code === 'would-overwrite' ? { path: failure.detail } : { detail: failure.detail }
  refuse(`checkpoint.${failure.code}`, failure.detail === '' ? undefined : params)
}

/** Hold every listed Agent idle, with its input waiting, until `task` settles. */
function holding<T>(agents: readonly { readonly agent: Agent; readonly busy: string }[], task: () => Promise<T>): Promise<T> {
  return agents.reduceRight<() => Promise<T>>((next, { agent, busy }) => async () => {
    let done: Promise<T>
    try {
      done = agent.runMaintenance(next)
    } catch (_busy: unknown) {
      // Another turn or maintenance task claimed the Agent first.
      refuse(busy)
    }
    return done
  }, task)()
}

/**
 * Run `task` while no turn can write to the files of the product Session: its running turn is cancelled, with its
 * queued input kept, and input that arrives meanwhile waits until the task settles. A running turn of another
 * Session in the same files refuses the task, because nobody asked to end that turn.
 */
async function whileStopped<T>(
  c: CommsContext, files: SessionFiles, actor: WorkspaceActor, task: (neighbors: readonly Agent[]) => Promise<T>,
): Promise<T> {
  const agents = c.ctx?.get('agents')
  // A Session without a live Agent is loaded, because a message sent to it meanwhile would start a turn that nothing
  // holds. One that cannot be loaded cannot start a turn either.
  if (agents?.get(files.sessionId) === undefined) await sessionResolver(c)?.resolveAgent(files.sessionId)
  const agent = agents?.get(files.sessionId)
  const initiator = agents?.currentInitiator()
  // The Session's own subagents end with the turn that is cancelled below.
  const busy = (await neighborsOf(c, files))
    .some(other => other.status === 'running' && (agent === undefined || agents?.isOwnedBy(other.id, agent) !== true))
  if (busy) refuse('checkpoint.folder-busy')
  if (agent?.status === 'running') {
    // Waiting for the turn that issued this call would never finish, and an agent may not end another's turn.
    if (actor.kind !== 'human' || initiator !== undefined) refuse('checkpoint.session-running')
    agent.cancel({ kind: 'user' }, { keepInbox: true })
    await agent.whenIdle()
  }
  const neighbors = await neighborsOf(c, files)
  if (neighbors.some(other => other.status === 'running')) refuse('checkpoint.folder-busy')
  return holding([
    ...agent === undefined ? [] : [{ agent, busy: 'checkpoint.session-running' }],
    ...neighbors.map(other => ({ agent: other, busy: 'checkpoint.folder-busy' })),
  ], () => task(neighbors))
}

/** Structural view of the optional `ctx.sessionController` service, which loads a stored Session. */
interface SessionResolverFace {
  resolveAgent(sessionId: SessionId): Promise<{ readonly agent: { inject(message: UserMessage): void } } | { readonly error: unknown }>
}

const sessionResolver = (c: CommsContext): SessionResolverFace | undefined =>
  c.ctx?.get('sessionController')

/**
 * Tell the agent of a Session, and the live agents that share its files, that files changed on disk. The message
 * waits in each Session's log for the next request and starts no turn. The agent's own restore needs no message in
 * its Session, because its tool result reports it. A failure is logged only: the files are already restored.
 */
async function tellAgents(
  c: CommsContext, sessionId: SessionId, session: SessionRecord, actor: WorkspaceActor, neighbors: readonly Agent[], summary: string,
): Promise<void> {
  const tell = async (id: SessionId, target: () => Promise<{ inject(message: UserMessage): void }>): Promise<void> => {
    try {
      (await target()).inject(createUserMessage({
        content: [{
          type: 'text',
          text: `${summary} File contents you read or wrote earlier in this conversation may no longer be on disk: read a file again before you rely on it or edit it.`,
        }],
        source: { kind: 'checkpoint-restored', form: 'notice', summary: boundContextSummary(summary) },
      }))
    } catch (error: unknown) {
      c.ctx?.logger.warn(`workspace-comms: could not tell the agent of ${id} that its files were restored: ${String(error)}`)
    }
  }
  const controller = sessionResolver(c)
  if (controller !== undefined && actor.id !== session.agent) {
    await tell(sessionId, async () => {
      const resolved = await controller.resolveAgent(sessionId)
      if ('error' in resolved) throw resolved.error
      return resolved.agent
    })
  }
  for (const neighbor of neighbors) await tell(neighbor.id, () => Promise.resolve(neighbor))
}

/** The marker a checkpoint kept by a restore carries when its unnamed original was saved at the start of the Session. */
const ofStart = (record: CheckpointRecord): { ofStart?: true } =>
  record.auto === true || record.ofStart === true ? { ofStart: true } : {}

const quoted = (record: CheckpointRecord): string => {
  if (record.title !== '') return `the checkpoint ${JSON.stringify(record.title)}`
  return ofStart(record).ofStart === true ? 'the checkpoint saved at the start of the Session' : 'an unnamed checkpoint'
}

/** Optional lifecycle hooks wired by the `workspace-comms` host entrypoint. */
export interface RegisterSessionsOptions {
  /** Mirror a work-session rename onto the bound product Session via `sessionController.rename`. */
  readonly onRenameSession?: (sessionId: SessionId, title: string) => Promise<void> | void
}

/**
 * Register the `session` and `checkpoint` kinds and their actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @param options - optional lifecycle hooks.
 * @returns one disposer that removes every registration.
 */
export function registerSessions(
  c: CommsContext,
  workspace: WorkspaceDomainService,
  options?: RegisterSessionsOptions,
): () => void {
  const put = async (record: SessionRecord) => { await c.domain.table('session').put(record.id, record) }
  // Sessions whose files are being restored. A second restore is refused instead of queued: waiting could block the
  // turn that the first one is waiting to end.
  const restoring = new Set<string>()
  const restoreOnce = async <T>(session: string, run: () => Promise<T>): Promise<T> => {
    if (restoring.has(session)) refuse('checkpoint.restoring')
    restoring.add(session)
    try {
      return await run()
    } finally {
      restoring.delete(session)
    }
  }
  const disposeSessionKind = workspace.registerKind(SESSION_KIND, {
    descriptor: {
      summary: 'Work session pairing an agent with a Space, project, or task.',
      searchableFields: ['title', 'status'],
      summarize: entity => summarizeSession(c, entity),
      resolveRef(query: string, viewer: WorkspaceActor) {
        const entities = [...c.domain.table('session').entries()]
          .map(([, row]) => row)
          .filter(record => record.spaceId === viewer.spaceId)
          .sort((a, b) => b.created - a.created)
          .map(record => sessionEntity(c, record, viewer))
        return resolveFromEntities(
          SESSION_KIND,
          entities,
          entity => summarizeSession(c, entity),
          query,
          entity => typeof entity['sessionId'] === 'string' ? [entity['sessionId']] : [],
        )
      },
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const agent = whereText(filter, 'agent')
      const items = [...c.domain.table('session').entries()].map(([, row]) => row)
        .filter(record => record.spaceId === viewer.spaceId && (agent === undefined || record.agent === agent))
        .sort((a, b) => b.created - a.created)
        .map(record => sessionEntity(c, record, viewer))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const record = c.domain.table('session').get(id)
      return record === undefined || record.spaceId !== viewer.spaceId ? undefined : sessionEntity(c, record, viewer)
    },
  })
  const disposeCheckpointKind = workspace.registerKind(CHECKPOINT_KIND, {
    descriptor: {
      summary: 'Saved session checkpoint or branch snapshot.',
      searchableFields: ['title', 'status', 'kind'],
      summarize: summarizeCheckpoint,
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const session = whereText(filter, 'session')
      const items = checkpointsOf(c, viewer)
        .filter(record => session === undefined || record.session === session)
        .sort((a, b) => a.at - b.at)
        .map(record => checkpointEntity(c, record))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const raw = c.domain.table('checkpoint').get(id)
      const record = raw === undefined ? undefined : presented(c, raw, viewer)
      return record === undefined ? undefined : checkpointEntity(c, record)
    },
  })
  const sk = workspace.schemaKit
  const createInput = sk.object({
    agent: sk.entityRef('person', { aliases: ['agentId'] }),
    title: sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] }),
    project: sk.optional(sk.entityRef('project', { aliases: ['projectId'] })),
    task: sk.optional(sk.entityRef('task', { aliases: ['taskId'] })),
    sessionId: sk.optional(sk.string({ min: 1 })),
    cwd: sk.optional(sk.string({ min: 1 })),
  })
  const bindAgentInput = sk.object({
    goal: sk.optional(sk.entityRef('goal')),
    project: sk.optional(sk.entityRef('project', { aliases: ['projectId'] })),
    task: sk.optional(sk.entityRef('task', { aliases: ['taskId'] })),
    sessionId: sk.entityRef(SESSION_KIND, { aliases: ['session', 'id'] }),
    agent: sk.entityRef('person', { aliases: ['agentId'] }),
    title: sk.optional(sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] })),
  })
  const setSwarmModeInput = sk.object({
    sessionId: sk.entityRef(SESSION_KIND, { aliases: ['session', 'id'] }),
    enabled: sk.boolean(),
    selectedAgentIds: sk.optional(sk.array(sk.entityRef('person'))),
    teamId: sk.optional(sk.entityRef('team', { aliases: ['team'] })),
  })
  const sessionIdField = sk.entityRef(SESSION_KIND, { aliases: ['session', 'sessionId'] })
  const renameInput = sk.object({
    id: sessionIdField,
    title: sk.string({ trim: true, min: 1, max: 200, aliases: ['name'] }),
  })
  const sessionRefInput = sk.object({ id: sessionIdField })
  const checkpointIdField = sk.entityRef(CHECKPOINT_KIND, { aliases: ['checkpoint', 'checkpointId'] })
  const checkpointRefInput = sk.object({ id: checkpointIdField })
  const checkpointInput = sk.object({
    session: sk.entityRef(SESSION_KIND, { aliases: ['sessionId'] }),
    title: sk.optional(sk.string({ trim: true, max: 200, aliases: ['name'] })),
    branch: sk.optional(sk.boolean()),
    from: sk.optional(sk.entityRef(CHECKPOINT_KIND)),
  })
  const requestRevertInput = sk.object({
    checkpoint: sk.entityRef(CHECKPOINT_KIND, { aliases: ['id', 'checkpointId'] }),
  })
  const reopenCheckpointInput = sk.object({
    id: checkpointIdField,
    backup: sk.optional(sk.entityRef(CHECKPOINT_KIND)),
    discarded: sk.optional(sk.array(sk.entityRef(CHECKPOINT_KIND))),
  })

  const disposers = [
    disposeSessionKind,
    disposeCheckpointKind,
    workspace.registerAction('createSession', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Create a work session bound to an active agent.',
      input: createInput,
      plan(input, actor) {
        if (!isActivePerson(c, input.agent) || c.residents.get(ResidentId(input.agent)) === undefined) refuse('session.needs-agent')
        if (input.sessionId !== undefined) {
          refuseForeignSession(c, input.sessionId, actor)
          refuseUnownedProductSession(c, input.sessionId, actor)
        }
        return {
          target: sessionTarget('new', input.title),
          text: { key: 'session.created', params: { title: input.title } },
          async apply() {
            const id = `ses_${randomUUID()}`
            const residentId = ResidentId(input.agent)
            const resolvedSessionId = (await c.ensureProductSession?.({
              agent: residentId,
              ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
              ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
            })) ?? input.sessionId
            // An agent's new Session belongs to the member that agent works for.
            const member = actor.kind === 'human' ? actor.id : actor.forMember
            if (member !== undefined && input.sessionId === undefined && resolvedSessionId !== undefined) {
              await c.ctx?.get('spaceRoot')?.noteSessionStarter(actor.spaceId, resolvedSessionId, member)
            }
            await put({
              id, spaceId: actor.spaceId, title: input.title, agent: input.agent, created: c.now(),
              ...(input.project === undefined ? {} : { project: input.project }),
              ...(input.task === undefined ? {} : { task: input.task }),
              ...(resolvedSessionId === undefined ? {} : { sessionId: resolvedSessionId }),
            })
            if (resolvedSessionId !== undefined) {
              await c.bindSessionResident?.(SessionId(resolvedSessionId), residentId)
              // Only a Session made here takes the title; one that already existed keeps its own name.
              if (input.sessionId === undefined && input.title.trim() !== '') {
                await options?.onRenameSession?.(SessionId(resolvedSessionId), input.title.trim())
              }
            }
            return { value: id, patches: [bumpPatch(c, SESSION_KIND, id)] }
          },
          inverse: (outcome: { readonly value: string }) => ({ action: 'closeSession', input: { id: outcome.value } }),
        }
      },
    }),
    workspace.registerAction('bindSessionAgent', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Bind or reassign the active agent for a product session.',
      input: bindAgentInput,
      async plan(input, actor) {
        const residentId = ResidentId(input.agent)
        const resident = c.residents.get(residentId)
        if (resident?.state === 'archived' || (resident === undefined && c.registry.getPrincipal(input.agent) !== undefined)) {
          refuse('session.needs-agent')
        }
        const existing = ownWorkSession(c, input.sessionId, actor)
        // A linked Session keeps its name: the person may have given it by hand, and `renameSession` changes it.
        // Linking for the first time also keeps a name a person gave the conversation.
        const named = existing === undefined ? await nameGivenByHand(c, input.sessionId) : undefined
        const title = existing?.title ?? named ?? input.title ?? nameOf(c, input.agent)
        const link = input.goal !== undefined && actor.kind === 'human'
          ? { goalLink: { goal: input.goal, member: actor.id, agent: input.agent } }
          : {}
        return {
          target: sessionTarget(existing?.id ?? input.sessionId, title),
          text: { key: 'session.agent-bound', params: { title, agent: nameOf(c, input.agent) } },
          async apply() {
            if (existing !== undefined) {
              const targetSessionId = SessionId(existing.sessionId ?? input.sessionId)
              await put({
                ...existing,
                ...link,
                ...(input.project === undefined ? {} : { project: input.project }),
                ...(input.task === undefined ? {} : { task: input.task }),
                agent: input.agent,
                title,
              })
              await c.bindSessionResident?.(targetSessionId, residentId)
              return { value: existing.id, patches: [bumpPatch(c, SESSION_KIND, existing.id)] }
            }
            const id = `ses_${randomUUID()}`
            await put({
              id,
              spaceId: actor.spaceId,
              title,
              ...link,
              ...(input.project === undefined ? {} : { project: input.project }),
              ...(input.task === undefined ? {} : { task: input.task }),
              agent: input.agent,
              sessionId: input.sessionId,
              created: c.now(),
            })
            await c.bindSessionResident?.(SessionId(input.sessionId), residentId)
            if (named === undefined && input.title !== undefined && input.title.trim() !== '') {
              await options?.onRenameSession?.(SessionId(input.sessionId), input.title.trim())
            }
            return { value: id, patches: [bumpPatch(c, SESSION_KIND, id)] }
          },
          inverse: (outcome: { readonly value: string }) => existing !== undefined
            ? { action: 'bindSessionAgent', input: { sessionId: input.sessionId, agent: existing.agent, title: existing.title } }
            : { action: 'closeSession', input: { id: outcome.value } },
        }
      },
    }),
    workspace.registerAction('setSessionSwarmMode', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Configure multi-agent swarm mode settings on a work session.',
      input: setSwarmModeInput,
      plan(input, actor) {
        const existing = ownWorkSession(c, input.sessionId, actor)
        const nextSwarmMode = {
          enabled: input.enabled,
          ...input.selectedAgentIds === undefined ? {} : { selectedAgentIds: [...new Set(input.selectedAgentIds)] },
          ...input.teamId === undefined ? {} : { teamId: input.teamId },
        }
        return {
          target: sessionTarget(existing?.id ?? input.sessionId, existing?.title ?? input.sessionId),
          text: { key: 'session.swarm-mode-updated', params: { title: existing?.title ?? input.sessionId } },
          async apply() {
            if (existing !== undefined) {
              await put({ ...existing, swarmMode: nextSwarmMode })
              return { value: existing.id, patches: [bumpPatch(c, SESSION_KIND, existing.id)] }
            }
            const activeResident = c.residents.list().find(resident => resident.state !== 'archived')
            if (activeResident === undefined) return { value: input.sessionId, patches: [] }
            const id = `ses_${randomUUID()}`
            await put({
              id,
              spaceId: actor.spaceId,
              title: activeResident.name,
              agent: activeResident.id,
              sessionId: input.sessionId,
              created: c.now(),
              swarmMode: nextSwarmMode,
            })
            await c.bindSessionResident?.(SessionId(input.sessionId), ResidentId(activeResident.id))
            return { value: id, patches: [bumpPatch(c, SESSION_KIND, id)] }
          },
        }
      },
    }),
    workspace.registerAction('renameSession', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Rename a work session and its bound product session.',
      input: renameInput,
      plan(input, actor) {
        const record = sessionOf(c, input.id, actor)
        return {
          target: sessionTarget(record.id, input.title),
          text: { key: 'session.renamed', params: { from: record.title, to: input.title } },
          async apply() {
            await put({ ...record, title: input.title })
            if (record.sessionId !== undefined) {
              await options?.onRenameSession?.(SessionId(record.sessionId), input.title)
            }
            return { value: null, patches: [bumpPatch(c, SESSION_KIND, record.id)] }
          },
          inverse: () => ({ action: 'renameSession', input: { id: record.id, title: record.title } }),
        }
      },
    }),
    workspace.registerAction('closeSession', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Close a work session and revoke its session-scoped allowances.',
      input: sessionRefInput,
      plan(input, actor) {
        const record = sessionOf(c, input.id, actor)
        if (record.closedAt !== undefined) refuse('session.already-closed')
        return {
          target: sessionTarget(record.id, record.title),
          text: { key: 'session.closed', params: { title: record.title } },
          async apply() {
            await put({ ...record, closedAt: c.now() })
            const boundSession = record.sessionId ?? record.id
            const ended = c.allowances.list({ residentId: ResidentId(record.agent) })
              .filter(item => item.scope === 'session' && item.sessionId === boundSession)
            for (const item of ended) await c.allowances.revoke(AllowanceId(item.id), actor.id)
            return {
              value: null,
              patches: [bumpPatch(c, SESSION_KIND, record.id), ...ended.map(item => bumpPatch(c, 'allowance', item.id))],
            }
          },
          inverse: () => ({ action: 'reopenSession', input: { id: record.id } }),
        }
      },
    }),
    workspace.registerAction('reopenSession', {
      authority: 'routine',
      area: 'comms',
      kind: SESSION_KIND,
      summary: 'Reopen a previously closed work session.',
      input: sessionRefInput,
      plan(input, actor) {
        const record = sessionOf(c, input.id, actor)
        if (record.closedAt === undefined) refuse('session.not-closed')
        return {
          target: sessionTarget(record.id, record.title),
          text: { key: 'session.reopened', params: { title: record.title } },
          async apply() {
            const { closedAt: _closedAt, ...open } = record
            await put(open)
            return { value: null, patches: [bumpPatch(c, SESSION_KIND, record.id)] }
          },
          inverse: () => ({ action: 'closeSession', input: { id: record.id } }),
        }
      },
    }),
    workspace.registerAction('createCheckpoint', {
      authority: 'routine',
      area: 'comms',
      kind: CHECKPOINT_KIND,
      summary: 'Create a checkpoint or branch on a work session.',
      input: checkpointInput,
      plan(input, actor) {
        const session = sessionOf(c, input.session, actor)
        if (input.from !== undefined) checkpointOf(c, input.from, actor)
        // A branch records where it starts and holds no files.
        const files = input.branch === true ? undefined : filesOf(c, session, actor)
        return {
          target: checkpointTarget('new', session.title),
          text: { key: input.branch === true ? 'checkpoint.branched' : 'checkpoint.created', params: { title: session.title } },
          async apply() {
            const captured = await files?.snapshots.capture(files.sessionId)
            if (captured?.ok === false) refuseSnapshot(c, captured)
            const id = `cp_${randomUUID()}`
            await c.domain.table('checkpoint').put(id, {
              id, spaceId: actor.spaceId, session: session.id, title: input.title ?? '', at: c.now(),
              kind: input.branch === true ? 'branch' : 'checkpoint', status: 'open', by: actor.id,
              ...(input.from === undefined ? {} : { from: input.from }),
              ...(captured === undefined ? {} : { snapshot: captured.id }),
            })
            return { value: id, patches: [bumpPatch(c, CHECKPOINT_KIND, id)] }
          },
          inverse: (outcome: { readonly value: string }) => ({ action: 'deleteCheckpoint', input: { id: outcome.value } }),
        }
      },
    }),
    workspace.registerAction('deleteCheckpoint', {
      authority: 'routine',
      area: 'comms',
      kind: CHECKPOINT_KIND,
      summary: 'Delete a session checkpoint.',
      input: checkpointRefInput,
      plan(input, actor, context) {
        const record = checkpointOf(c, input.id, actor)
        const sessionId = record.productSession ?? c.domain.table('session').get(record.session)?.sessionId
        // Undoing a creation removes only what its creator just saved.
        if (record.snapshot !== undefined && !(context?.isUndo === true && record.by === actor.id)) {
          requireDeleteRight(c, sessionId, actor)
        }
        return {
          target: checkpointTarget(record.id, record.title),
          text: { key: 'checkpoint.deleted', params: { title: record.title } },
          async apply() {
            await c.domain.table('checkpoint').delete(record.id)
            await releaseSnapshot(c, sessionId, record.snapshot)
            return { value: null, patches: [bumpPatch(c, CHECKPOINT_KIND, record.id, 'drop')] }
          },
        }
      },
    }),
    workspace.registerAction('requestRevert', {
      authority: 'sensitive',
      area: 'comms',
      kind: CHECKPOINT_KIND,
      summary: 'Restore the workspace files of a session to an earlier open checkpoint, keeping the replaced files as a backup checkpoint.',
      input: requestRevertInput,
      plan(input, actor) {
        const record = checkpointOf(c, input.checkpoint, actor)
        const session = sessionOfCheckpoint(c, record, actor)
        if (record.status !== 'open' || record.kind === 'revert-request') refuse('checkpoint.not-revertible')
        const { snapshot } = record
        if (snapshot === undefined) refuse('checkpoint.no-snapshot')
        const files = filesOf(c, session, actor)
        requireRestoreRight(c, files.sessionId, actor)
        return {
          target: sessionTarget(session.id, session.title),
          text: { key: 'checkpoint.reverted', params: { title: session.title } },
          ask: { key: 'checkpoint.revert-ask', params: { title: session.title } },
          sensitive: actor.kind === 'agent',
          apply: () => restoreOnce(session.id, () => whileStopped(c, files, actor, async (neighbors) => {
            // Another call may have reverted past this checkpoint since it was planned.
            if (checkpointOf(c, record.id, actor).status !== 'open') refuse('checkpoint.not-revertible')
            const restored = await files.snapshots.restore(files.sessionId, snapshot)
            if (!restored.ok) refuseSnapshot(c, restored)
            const newer = checkpointsOf(c, actor)
              .filter(other => other.session === record.session
                && other.id !== record.id && other.at > record.at && other.status === 'open')
            await c.domain.table('checkpoint').put(record.id, { ...record, status: 'reverted' })
            for (const other of newer) {
              await c.domain.table('checkpoint').put(other.id, { ...other, status: 'discarded' })
            }
            const backupId = `cp_${randomUUID()}`
            await c.domain.table('checkpoint').put(backupId, {
              id: backupId,
              spaceId: actor.spaceId,
              session: session.id,
              title: record.title,
              at: c.now(),
              kind: 'checkpoint',
              status: 'open',
              from: record.id,
              by: actor.id,
              snapshot: restored.backup,
              replacedBy: 'revert',
              ...ofStart(record),
              ...record.productSession === undefined ? {} : { productSession: record.productSession },
            })
            await tellAgents(c, files.sessionId, session, actor, neighbors, `The workspace files were restored to ${quoted(record)}.`)
            return {
              value: { backup: backupId, discarded: newer.map(other => other.id) },
              patches: [
                bumpPatch(c, CHECKPOINT_KIND, record.id),
                ...newer.map(other => bumpPatch(c, CHECKPOINT_KIND, other.id)),
                bumpPatch(c, CHECKPOINT_KIND, backupId),
                ...record.productSession === session.id ? [] : [bumpPatch(c, SESSION_KIND, session.id)],
              ],
            }
          })),
          inverse: (outcome: { readonly value: { readonly backup: string; readonly discarded: readonly string[] } }) => ({
            action: 'reopenCheckpoint',
            input: { id: record.id, backup: outcome.value.backup, discarded: [...outcome.value.discarded] },
          }),
        }
      },
    }),
    workspace.registerAction('reopenCheckpoint', {
      authority: 'routine',
      area: 'comms',
      kind: CHECKPOINT_KIND,
      summary: 'Undo a checkpoint revert: restore the replaced workspace files and the discarded checkpoints.',
      input: reopenCheckpointInput,
      plan(input, actor) {
        const record = checkpointOf(c, input.id, actor)
        const session = sessionOfCheckpoint(c, record, actor)
        if (record.status !== 'reverted') refuse('checkpoint.not-reverted')
        // A revert recorded without a snapshot changed no file, so only its records are reopened.
        let files: (ReturnType<typeof filesOf> & { readonly backup: string; readonly target: string }) | undefined
        if (record.snapshot !== undefined) {
          const stored = input.backup === undefined ? undefined : c.domain.table('checkpoint').get(input.backup)
          const backup = stored === undefined ? undefined : presented(c, stored, actor)
          if (backup?.spaceId !== actor.spaceId || backup.from !== record.id || backup.snapshot === undefined) {
            refuse('checkpoint.no-backup')
          }
          files = { ...filesOf(c, session, actor), backup: backup.snapshot, target: record.snapshot }
          requireRestoreRight(c, files.sessionId, actor)
        }
        const reopen = async (edited: string | undefined) => {
          const patches = []
          await c.domain.table('checkpoint').put(record.id, { ...record, status: 'open' })
          patches.push(bumpPatch(c, CHECKPOINT_KIND, record.id))
          for (const id of input.discarded ?? []) {
            const other = c.domain.table('checkpoint').get(id)
            // The list comes from the caller: only what a revert of this Session discarded goes back to open.
            if (other?.spaceId === actor.spaceId && other.session === record.session && other.status === 'discarded') {
              await c.domain.table('checkpoint').put(other.id, { ...other, status: 'open' })
              patches.push(bumpPatch(c, CHECKPOINT_KIND, other.id))
            }
          }
          const replaced = input.backup === undefined ? undefined : c.domain.table('checkpoint').get(input.backup)
          if (input.backup !== undefined && replaced?.spaceId === actor.spaceId && replaced.from === record.id) {
            await c.domain.table('checkpoint').delete(input.backup)
            await releaseSnapshot(c, session.sessionId, replaced.snapshot)
            patches.push(bumpPatch(c, CHECKPOINT_KIND, input.backup, 'drop'))
          }
          if (edited !== undefined) {
            // Files changed after the revert are about to be replaced, so they stay reachable as a checkpoint.
            const id = `cp_${randomUUID()}`
            await c.domain.table('checkpoint').put(id, {
              id, spaceId: actor.spaceId, session: session.id,
              title: record.title, at: c.now(), kind: 'checkpoint', status: 'open', from: record.id, by: actor.id,
              snapshot: edited, replacedBy: 'undo',
              ...ofStart(record),
              ...record.productSession === undefined ? {} : { productSession: record.productSession },
            })
            patches.push(bumpPatch(c, CHECKPOINT_KIND, id))
          }
          if (record.productSession !== session.id) patches.push(bumpPatch(c, SESSION_KIND, session.id))
          return { value: null, patches }
        }
        return {
          target: sessionTarget(session.id, session.title),
          text: { key: 'checkpoint.reopened', params: { title: session.title } },
          sensitive: actor.kind === 'agent',
          apply() {
            if (files === undefined) return reopen(undefined)
            const { snapshots, sessionId, backup, target } = files
            return restoreOnce(session.id, () => whileStopped(c, files, actor, async (neighbors) => {
              if (checkpointOf(c, record.id, actor).status !== 'reverted') refuse('checkpoint.not-reverted')
              const restored = await snapshots.restore(sessionId, backup, { expected: target })
              if (!restored.ok) refuseSnapshot(c, restored)
              await tellAgents(c, sessionId, session, actor, neighbors, `The restore of the workspace files to ${quoted(record)} was undone.`)
              // The state this undo replaced is only worth keeping when it differs from what the revert left.
              if (!restored.drifted) await releaseSnapshot(c, sessionId, restored.backup)
              return reopen(restored.drifted ? restored.backup : undefined)
            }))
          },
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
