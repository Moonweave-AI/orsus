/**
 * The `allowance` kind and its actions. An allowance entity is one temporary permission of an agent, stored by the
 * autonomy allowance store. Only members grant allowances; any principal may revoke one. A repeatable capability call
 * of an agent runs at once under a matching allowance and otherwise waits for a member's approval.
 * @module @moonweaveai/orsus-experimental-workspace-comms/allowances
 */

import { AllowanceId, type AllowanceRecord } from '@moonweaveai/orsus-experimental-autonomy'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session'
import {
  EntityId, WorkspaceActionForbidden, type EntityFilter, type EntityPage, type EntitySummary, type SettledApproval,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  bumpPatch, entityHref, entityOf, guard, humanTitle, looksLikeOpaqueId, nameOf, pageOf, putPatch, refuse, whereText,
  type CommsContext,
} from './core.ts'
import { INBOX_KIND } from './inbox.ts'
import type { AllowanceStatus } from './types.ts'

/** Kind name. */
export const ALLOWANCE_KIND = 'allowance'

/** Repeatable capabilities a Session asks to use. */
export const CAPABILITIES = ['run-code', 'terminal-input', 'plugin-write', 'widen-run'] as const

const target = (id: string, label: string) => ({ kind: ALLOWANCE_KIND, id: EntityId(id), label })
const sessionIdOf = (id: string): SessionId => id as SessionId

function statusOf(c: CommsContext, record: AllowanceRecord): AllowanceStatus {
  const status = c.allowances.statusOf(record)
  return status === 'used' ? 'ended' : status
}

function capabilityOf(record: AllowanceRecord): string {
  return record.matcher.kind === 'operation' ? `${record.toolName}: ${record.matcher.value}` : record.toolName
}

function allowanceEntity(c: CommsContext, record: AllowanceRecord): WorkspaceEntity {
  return entityOf(c, ALLOWANCE_KIND, record.id, {
    agent: record.residentId,
    capability: capabilityOf(record),
    label: c.domain.table('allowance_label').get(record.id),
    scope: record.scope,
    by: record.grantedBy,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    session: record.sessionId,
    status: statusOf(c, record),
    item: record.approvalRef,
    uses: record.uses,
  })
}

/** Whether the allowance's agent lives in the viewer's Space. */
function visible(c: CommsContext, record: AllowanceRecord, viewer: WorkspaceActor): boolean {
  return c.residents.get(record.residentId)?.charter.personaPage.spaceId === viewer.spaceId
}

/** Deterministic product Session id of a work session: its linked product Session id, else its own record id. */
function workSessionId(record: { readonly id: string; readonly sessionId?: string | undefined }): string {
  return record.sessionId ?? record.id
}

/** Product Session id of a work session record id, or the id itself when no record has it. */
function productSession(c: CommsContext, id: string): string {
  const record = c.domain.table('session').get(id)
  return record === undefined ? id : workSessionId(record)
}

/** Product Session an agent's call runs in: the named work session, else the agent's newest open one. */
function openSessionOf(c: CommsContext, agent: string, hint: string | undefined): string | undefined {
  if (hint !== undefined) return productSession(c, hint)
  const newest = [...c.domain.table('session').entries()].map(([, row]) => row)
    .filter(record => record.agent === agent && record.closedAt === undefined)
    .sort((a, b) => b.created - a.created)[0]
  return newest === undefined ? undefined : workSessionId(newest)
}

/**
 * Store the allowance a member chose when approving a pended capability call for a session or an hour.
 * A `once` approval stores nothing: the replayed call is the one use. A `session` approval of an agent with no open
 * Session stores no allowance either, and is recorded so that the inbox item says so.
 * @param c - communication context.
 * @param settled - the settled approval.
 * @returns the granted allowance, or undefined when the approval grants none.
 */
export async function grantSettled(c: CommsContext, settled: SettledApproval): Promise<AllowanceRecord | undefined> {
  const scope = settled.scope
  if (!settled.approved || settled.capability === undefined || settled.decidedBy === undefined || (scope !== 'session' && scope !== 'hour' && scope !== 'always')) return undefined
  const sessionId = scope === 'session' ? openSessionOf(c, settled.actor.id, undefined) : undefined
  if (scope === 'session' && sessionId === undefined) {
    await c.domain.table('allowance_unstored').put(settled.itemId, true)
    // The decision was already announced; without a new revision a client that read the item then keeps that copy.
    const { spaceId } = settled.actor
    c.workspace.announce(spaceId, [bumpPatch(c, INBOX_KIND, settled.itemId, 'put', spaceId)])
    return undefined
  }
  return c.allowances.grant({
    scope, residentId: ResidentId(settled.actor.id), toolName: settled.capability, grantedBy: settled.decidedBy,
    approvalRef: settled.itemId, ...(sessionId === undefined ? {} : { sessionId: sessionIdOf(sessionId) }),
  })
}

function summarizeAllowance(c: CommsContext, entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['label'] ?? entity['capability'], String(entity.id), 'Allowance')
  const agentId = typeof entity['agent'] === 'string' ? entity['agent'] : undefined
  const agentName = agentId === undefined ? undefined : nameOf(c, agentId)
  const subtitle = agentName !== undefined && !looksLikeOpaqueId(agentName) ? agentName : undefined
  const scope = typeof entity['scope'] === 'string' ? entity['scope'] : undefined
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(scope === undefined ? {} : { badge: scope }),
    icon: 'allowance',
    statusTone: status === 'active' ? 'success' : 'neutral',
    href: entityHref(ALLOWANCE_KIND, String(entity.id)),
  }
}

/**
 * Register the `allowance` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerAllowances(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const sessionOfAgent = (agent: string, hint: string | undefined) => openSessionOf(c, agent, hint)
  const disposeKind = workspace.registerKind(ALLOWANCE_KIND, {
    descriptor: {
      summary: 'Temporary capability allowance granted to an agent.',
      searchableFields: ['label', 'capability', 'scope', 'status'],
      summarize: entity => summarizeAllowance(c, entity),
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const agent = whereText(filter, 'agent')
      const status = whereText(filter, 'status')
      const items = c.allowances.list({ includeEnded: true })
        .filter(record => visible(c, record, viewer) && (agent === undefined || record.residentId === agent))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(record => allowanceEntity(c, record))
        .filter(entity => status === undefined || entity['status'] === status)
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const record = c.allowances.get(AllowanceId(id))
      return record === undefined || !visible(c, record, viewer) ? undefined : allowanceEntity(c, record)
    },
  })
  const sk = workspace.schemaKit

  const grantInput = sk.object({
    agent: sk.entityRef('person', { aliases: ['agentId'] }),
    capability: sk.string({ min: 1 }),
    label: sk.optional(sk.string({ trim: true, min: 1, max: 200 })),
    scope: sk.enum(['session', 'hour', 'always'] as const),
    session: sk.optional(sk.entityRef('session', { aliases: ['sessionId'] })),
  })
  const revokeInput = sk.object({
    id: sk.entityRef(ALLOWANCE_KIND, { aliases: ['allowanceId'] }),
  })
  const useInput = sk.object({
    capability: sk.string({ min: 1 }),
    label: sk.string({ min: 1, max: 200 }),
    session: sk.optional(sk.entityRef('session', { aliases: ['sessionId'] })),
  })

  const disposers = [
    disposeKind,
    workspace.registerAction('grantAllowance', {
      authority: 'routine',
      area: 'comms',
      kind: ALLOWANCE_KIND,
      summary: 'Grant a temporary capability allowance to an agent.',
      input: grantInput,
      plan(input, actor) {
        const label = input.label ?? input.capability
        if (actor.kind === 'agent') {
          throw new WorkspaceActionForbidden({ key: 'allowance.grant-by-agent' }, target('new', label), { key: 'allowance.grant-by-agent' })
        }
        const resident = c.residents.get(ResidentId(input.agent))
        if (resident === undefined || resident.charter.personaPage.spaceId !== actor.spaceId) refuse('allowance.needs-agent')
        const sessionId = input.scope === 'hour' || input.scope === 'always' ? undefined : sessionOfAgent(input.agent, input.session)
        if (input.scope === 'session' && sessionId === undefined) refuse('allowance.needs-session')
        return {
          target: target('new', label),
          text: { key: 'allowance.granted', params: { agent: nameOf(c, input.agent), capability: input.capability, scope: input.scope } },
          async apply() {
            const record = await guard(() => c.allowances.grant({
              scope: input.scope, residentId: ResidentId(input.agent), toolName: input.capability, grantedBy: actor.id,
              approvalRef: `workspace-grant:${actor.id}:${c.now()}`,
              ...(sessionId === undefined ? {} : { sessionId: sessionIdOf(sessionId) }),
            }))
            if (input.label !== undefined) await c.domain.table('allowance_label').put(record.id, input.label)
            return { value: record.id, patches: [putPatch(c, ALLOWANCE_KIND, record.id)] }
          },
          inverse: (outcome: { readonly value: string }) => ({ action: 'revokeAllowance', input: { id: outcome.value } }),
        }
      },
    }),
    workspace.registerAction('revokeAllowance', {
      authority: 'routine',
      area: 'comms',
      kind: ALLOWANCE_KIND,
      summary: 'Revoke an active capability allowance.',
      input: revokeInput,
      plan(input, actor) {
        const record = c.allowances.get(AllowanceId(input.id))
        if (record === undefined || !visible(c, record, actor)) refuse('allowance.not-found')
        if (c.allowances.statusOf(record) !== 'active') refuse('allowance.not-active')
        const label = c.domain.table('allowance_label').get(record.id)
        return {
          target: target(record.id, label ?? record.toolName),
          text: { key: 'allowance.revoked', params: { agent: nameOf(c, record.residentId), capability: record.toolName } },
          async apply() {
            await guard(() => c.allowances.revoke(record.id, actor.id))
            return { value: null, patches: [putPatch(c, ALLOWANCE_KIND, record.id)] }
          },
          inverse: () => record.scope === 'once' ? undefined : ({
            action: 'grantAllowance',
            input: {
              agent: record.residentId,
              capability: record.toolName,
              scope: record.scope,
              ...(label === undefined ? {} : { label }),
              ...(record.scope === 'session' && record.sessionId !== undefined ? { session: record.sessionId } : {}),
            },
          }),
        }
      },
    }),
    workspace.registerAction('useCapability', {
      authority: 'sensitive',
      area: 'comms',
      kind: ALLOWANCE_KIND,
      summary: 'Exercise a repeatable capability under an active allowance or human approval.',
      input: useInput,
      async preapproval(input, actor) {
        const sessionId = sessionOfAgent(actor.id, input.session)
        const used = await c.allowances.use({
          residentId: ResidentId(actor.id),
          sessionId: sessionIdOf(sessionId ?? `workspace:${actor.id}`),
          toolName: input.capability,
          arguments: {},
        })
        return used?.grantedBy
      },
      plan(input, actor) {
        return {
          target: { kind: 'person', id: EntityId(actor.id), label: nameOf(c, actor.id) },
          text: { key: 'capability.used', params: { label: input.label } },
          ask: { key: 'capability.ask', params: { label: input.label } },
          capability: input.capability,
          apply() { return Promise.resolve({ value: null, patches: [] }) },
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
