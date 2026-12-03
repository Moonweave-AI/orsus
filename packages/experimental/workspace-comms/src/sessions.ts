/**
 * The `session` and `checkpoint` kinds and their actions. Work sessions and checkpoints are stored in this package's
 * domain, scoped to a Space. A session's status is derived: `closed` once a member ended it, `waiting` while an open
 * Inbox item of its agent concerns its product Session, otherwise `idle`.
 * @module @moonweaveai/dsh-experimental-workspace-comms/sessions
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AllowanceId } from '@moonweaveai/dsh-experimental-autonomy'
import {
  EntityId, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { bumpPatch, entityOf, isActivePerson, nameOf, pageOf, refuse, whereText, type CommsContext } from './core.ts'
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

const createInput = z.object({
  agent: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  project: z.string().min(1).optional(),
  task: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
})
const bindAgentInput = z.object({
  sessionId: z.string().min(1),
  agent: z.string().min(1),
  title: z.string().trim().min(1).max(200).optional(),
})
const setSwarmModeInput = z.object({
  sessionId: z.string().min(1),
  enabled: z.boolean(),
  selectedAgentIds: z.array(z.string().min(1)).optional(),
  teamId: z.string().min(1).optional(),
})
const renameInput = z.object({ id: z.string().min(1), title: z.string().trim().min(1).max(200) })
const idInput = z.object({ id: z.string().min(1) })
const checkpointInput = z.object({
  session: z.string().min(1),
  title: z.string().trim().max(200).optional(),
  branch: z.boolean().optional(),
  from: z.string().min(1).optional(),
})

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
  const disposers = [
    workspace.registerKind(SESSION_KIND, {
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
    }),
    workspace.registerKind(CHECKPOINT_KIND, {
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
    }),
    workspace.registerAction('createSession', {
      authority: 'routine',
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
          inverse: outcome => ({ action: 'closeSession', input: { id: outcome.value } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, string>),
    workspace.registerAction('bindSessionAgent', {
      authority: 'routine',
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
          inverse: outcome => existing !== undefined
            ? { action: 'bindSessionAgent', input: { sessionId: input.sessionId, agent: existing.agent, title: existing.title } }
            : { action: 'closeSession', input: { id: outcome.value } },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof bindAgentInput>, string>),
    workspace.registerAction('setSessionSwarmMode', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof setSwarmModeInput>, string>),
    workspace.registerAction('renameSession', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof renameInput>, null>),
    workspace.registerAction('closeSession', {
      authority: 'routine',
      input: idInput,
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('reopenSession', {
      authority: 'routine',
      input: idInput,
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('createCheckpoint', {
      authority: 'routine',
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
          inverse: outcome => ({ action: 'deleteCheckpoint', input: { id: outcome.value } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof checkpointInput>, string>),
    workspace.registerAction('deleteCheckpoint', {
      authority: 'routine',
      input: idInput,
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('requestRevert', {
      authority: 'sensitive',
      input: z.object({ checkpoint: z.string().min(1) }),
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
          inverse: outcome => ({
            action: 'reopenCheckpoint',
            input: { id: record.id, backup: outcome.value.backup, discarded: outcome.value.discarded },
          }),
        }
      },
    } satisfies ActionDefinition<{ checkpoint: string }, { backup: string; discarded: string[] }>),
    workspace.registerAction('reopenCheckpoint', {
      authority: 'routine',
      input: z.object({
        id: z.string().min(1),
        backup: z.string().min(1).optional(),
        discarded: z.array(z.string().min(1)).optional(),
      }),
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
    } satisfies ActionDefinition<{ id: string; backup?: string | undefined; discarded?: string[] | undefined }, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
