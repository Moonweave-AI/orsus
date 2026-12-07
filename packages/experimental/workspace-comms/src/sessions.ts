/**
 * The `session` and `checkpoint` kinds and their actions. Work sessions and checkpoints are stored in this package's
 * domain, scoped to a Space. A session's status is derived: `closed` once a member ended it, `waiting` while an open
 * Inbox item of its agent concerns its product Session, otherwise `idle`.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/sessions
 */

import { randomUUID } from 'node:crypto'
import { AllowanceId } from '@moonweaveai/cantilune-experimental-autonomy'
import {
  EntityId, type EntityFilter, type EntityPage, type EntitySummary, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/cantilune-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import {
  bumpPatch, entityHref, entityOf, humanTitle, isActivePerson, looksLikeOpaqueId, nameOf, pageOf, refuse,
  resolveFromEntities, whereText, type CommsContext,
} from './core.ts'
import type { CheckpointRecord, SessionRecord } from './schema.ts'
import type { SessionStatus } from './types.ts'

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
    ...swarmMode === undefined ? {} : { swarmMode },
  })
}

function checkpointEntity(c: CommsContext, record: CheckpointRecord): WorkspaceEntity {
  return entityOf(c, CHECKPOINT_KIND, record.id, {
    session: record.session, title: record.title, at: record.at, kind: record.kind, status: record.status, from: record.from, by: record.by,
  })
}

function sessionOf(c: CommsContext, id: string, actor: WorkspaceActor): SessionRecord {
  const record = c.domain.table('session').get(id)
  if (record === undefined || record.spaceId !== actor.spaceId) refuse('session.not-found')
  return record
}

function checkpointOf(c: CommsContext, id: string, actor: WorkspaceActor): CheckpointRecord {
  const record = c.domain.table('checkpoint').get(id)
  if (record === undefined || record.spaceId !== actor.spaceId) refuse('checkpoint.not-found')
  return record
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
      const items = [...c.domain.table('checkpoint').entries()].map(([, row]) => row)
        .filter(record => record.spaceId === viewer.spaceId && (session === undefined || record.session === session))
        .sort((a, b) => a.at - b.at)
        .map(record => checkpointEntity(c, record))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const record = c.domain.table('checkpoint').get(id)
      return record === undefined || record.spaceId !== viewer.spaceId ? undefined : checkpointEntity(c, record)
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
            await put({
              id, spaceId: actor.spaceId, title: input.title, agent: input.agent, created: c.now(),
              ...(input.project === undefined ? {} : { project: input.project }),
              ...(input.task === undefined ? {} : { task: input.task }),
              ...(resolvedSessionId === undefined ? {} : { sessionId: resolvedSessionId }),
            })
            if (resolvedSessionId !== undefined) {
              await c.bindSessionResident?.(SessionId(resolvedSessionId), residentId)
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
      plan(input, actor) {
        const residentId = ResidentId(input.agent)
        const resident = c.residents.get(residentId)
        if (resident?.state === 'archived' || (resident === undefined && c.registry.getPrincipal(input.agent) !== undefined)) {
          refuse('session.needs-agent')
        }
        const existing = [...c.domain.table('session').entries()]
          .map(([, row]) => row)
          .find(row => row.spaceId === actor.spaceId && (row.sessionId === input.sessionId || row.id === input.sessionId))
        const title = input.title ?? existing?.title ?? nameOf(c, input.agent)
        return {
          target: sessionTarget(existing?.id ?? input.sessionId, title),
          text: { key: 'session.agent-bound', params: { title, agent: nameOf(c, input.agent) } },
          async apply() {
            if (existing !== undefined) {
              const targetSessionId = SessionId(existing.sessionId ?? input.sessionId)
              await put({ ...existing, agent: input.agent, title })
              await c.bindSessionResident?.(targetSessionId, residentId)
              return { value: existing.id, patches: [bumpPatch(c, SESSION_KIND, existing.id)] }
            }
            const id = `ses_${randomUUID()}`
            await put({
              id,
              spaceId: actor.spaceId,
              title,
              agent: input.agent,
              sessionId: input.sessionId,
              created: c.now(),
            })
            await c.bindSessionResident?.(SessionId(input.sessionId), residentId)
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
        const existing = [...c.domain.table('session').entries()]
          .map(([, row]) => row)
          .find(row => row.spaceId === actor.spaceId && (row.sessionId === input.sessionId || row.id === input.sessionId))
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
        return {
          target: checkpointTarget('new', session.title),
          text: { key: input.branch === true ? 'checkpoint.branched' : 'checkpoint.created', params: { title: session.title } },
          async apply() {
            const id = `cp_${randomUUID()}`
            await c.domain.table('checkpoint').put(id, {
              id, spaceId: actor.spaceId, session: session.id, title: input.title ?? '', at: c.now(),
              kind: input.branch === true ? 'branch' : 'checkpoint', status: 'open', by: actor.id,
              ...(input.from === undefined ? {} : { from: input.from }),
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
      plan(input, actor) {
        const record = checkpointOf(c, input.id, actor)
        return {
          target: checkpointTarget(record.id, record.title),
          text: { key: 'checkpoint.deleted', params: { title: record.title } },
          async apply() {
            await c.domain.table('checkpoint').delete(record.id)
            return { value: null, patches: [bumpPatch(c, CHECKPOINT_KIND, record.id, 'drop')] }
          },
        }
      },
    }),
    workspace.registerAction('requestRevert', {
      authority: 'sensitive',
      area: 'comms',
      kind: CHECKPOINT_KIND,
      summary: 'Revert a session to an earlier open checkpoint, creating a safety backup checkpoint.',
      input: requestRevertInput,
      plan(input, actor) {
        const record = checkpointOf(c, input.checkpoint, actor)
        const session = sessionOf(c, record.session, actor)
        if (record.status !== 'open' || record.kind === 'revert-request') refuse('checkpoint.not-revertible')
        return {
          target: sessionTarget(session.id, session.title),
          text: { key: 'checkpoint.reverted', params: { title: session.title } },
          ask: { key: 'checkpoint.revert-ask', params: { title: session.title } },
          sensitive: actor.kind === 'agent',
          async apply() {
            const newer = [...c.domain.table('checkpoint').entries()].map(([, row]) => row)
              .filter(other => other.spaceId === actor.spaceId && other.session === record.session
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
              title: record.title === '' ? 'Before revert' : `Before revert to ${record.title}`,
              at: c.now(),
              kind: 'checkpoint',
              status: 'open',
              from: record.id,
              by: actor.id,
            })
            return {
              value: { backup: backupId, discarded: newer.map(other => other.id) },
              patches: [
                bumpPatch(c, CHECKPOINT_KIND, record.id),
                ...newer.map(other => bumpPatch(c, CHECKPOINT_KIND, other.id)),
                bumpPatch(c, CHECKPOINT_KIND, backupId),
                bumpPatch(c, SESSION_KIND, session.id),
              ],
            }
          },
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
      summary: 'Undo a checkpoint revert and restore discarded checkpoints.',
      input: reopenCheckpointInput,
      plan(input, actor) {
        const record = checkpointOf(c, input.id, actor)
        const session = sessionOf(c, record.session, actor)
        return {
          target: sessionTarget(session.id, session.title),
          text: { key: 'checkpoint.reopened', params: { title: session.title } },
          async apply() {
            const patches = []
            await c.domain.table('checkpoint').put(record.id, { ...record, status: 'open' })
            patches.push(bumpPatch(c, CHECKPOINT_KIND, record.id))
            for (const id of input.discarded ?? []) {
              const other = c.domain.table('checkpoint').get(id)
              if (other !== undefined && other.spaceId === actor.spaceId) {
                await c.domain.table('checkpoint').put(other.id, { ...other, status: 'open' })
                patches.push(bumpPatch(c, CHECKPOINT_KIND, other.id))
              }
            }
            if (input.backup !== undefined && c.domain.table('checkpoint').get(input.backup)?.spaceId === actor.spaceId) {
              await c.domain.table('checkpoint').delete(input.backup)
              patches.push(bumpPatch(c, CHECKPOINT_KIND, input.backup, 'drop'))
            }
            patches.push(bumpPatch(c, SESSION_KIND, session.id))
            return { value: null, patches }
          },
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
