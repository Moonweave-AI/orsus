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
import { bumpPatch, entityOf, isActivePerson, pageOf, refuse, whereText, type CommsContext } from './core.ts'
import type { CheckpointRecord, SessionRecord } from './schema.ts'
import type { SessionStatus } from './types.ts'

/** Kind name of work sessions. */
export const SESSION_KIND = 'session'
/** Kind name of checkpoints. */
export const CHECKPOINT_KIND = 'checkpoint'

const sessionTarget = (id: string, label: string) => ({ kind: SESSION_KIND, id: EntityId(id), label })
const checkpointTarget = (id: string, label: string) => ({ kind: CHECKPOINT_KIND, id: EntityId(id), label })

function statusOf(c: CommsContext, record: SessionRecord, viewer: WorkspaceActor): SessionStatus {
  if (record.closedAt !== undefined) return 'closed'
  if (record.sessionId === undefined || viewer.kind !== 'human') return 'idle'
  const open = c.inbox.list(viewer.id, undefined, { limit: c.limits.inboxWindow, states: ['open'] }).items
  return open.some(item => item.toolCall?.sessionId === record.sessionId) ? 'waiting' : 'idle'
}

function sessionEntity(c: CommsContext, record: SessionRecord, viewer: WorkspaceActor): WorkspaceEntity {
  return entityOf(c, SESSION_KIND, record.id, {
    title: record.title, agent: record.agent, status: statusOf(c, record, viewer), project: record.project, task: record.task,
    sessionId: record.sessionId, created: record.created,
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
})
const renameInput = z.object({ id: z.string().min(1), title: z.string().trim().min(1).max(200) })
const idInput = z.object({ id: z.string().min(1) })
const checkpointInput = z.object({
  session: z.string().min(1),
  title: z.string().trim().max(200).optional(),
  branch: z.boolean().optional(),
  from: z.string().min(1).optional(),
})

/**
 * Register the `session` and `checkpoint` kinds and their actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerSessions(c: CommsContext, workspace: WorkspaceDomainService): () => void {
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
            await put({
              id, spaceId: actor.spaceId, title: input.title, agent: input.agent, created: c.now(),
              ...(input.project === undefined ? {} : { project: input.project }),
              ...(input.task === undefined ? {} : { task: input.task }),
              ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
            })
            return { value: id, patches: [bumpPatch(c, SESSION_KIND, id)] }
          },
          inverse: outcome => ({ action: 'closeSession', input: { id: outcome.value } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, string>),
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
            const ended = record.sessionId === undefined ? [] : c.allowances.list({ residentId: ResidentId(record.agent) })
              .filter(item => item.scope === 'session' && item.sessionId === record.sessionId)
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
            await c.domain.table('checkpoint').put(record.id, { ...record, status: 'reverted' })
            return { value: null, patches: [bumpPatch(c, CHECKPOINT_KIND, record.id), bumpPatch(c, SESSION_KIND, session.id)] }
          },
          inverse: () => ({ action: 'reopenCheckpoint', input: { id: record.id } }),
        }
      },
    } satisfies ActionDefinition<{ checkpoint: string }, null>),
    workspace.registerAction('reopenCheckpoint', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const record = checkpointOf(c, input.id, actor)
        const session = sessionOf(c, record.session, actor)
        return {
          target: sessionTarget(session.id, session.title),
          text: { key: 'checkpoint.reopened', params: { title: session.title } },
          async apply() {
            await c.domain.table('checkpoint').put(record.id, { ...record, status: 'open' })
            return { value: null, patches: [bumpPatch(c, CHECKPOINT_KIND, record.id), bumpPatch(c, SESSION_KIND, session.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
