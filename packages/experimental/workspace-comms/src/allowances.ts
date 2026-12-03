/**
 * The `allowance` kind and its actions. An allowance entity is one temporary permission of an agent, stored by the
 * autonomy allowance store. Only members grant allowances; any principal may revoke one. A repeatable capability call
 * of an agent runs at once under a matching allowance and otherwise waits for a member's approval.
 * @module @moonweaveai/dsh-experimental-workspace-comms/allowances
 */

import { z } from 'zod'
import { AllowanceId, type AllowanceRecord } from '@moonweaveai/dsh-experimental-autonomy'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { SessionId } from '@moonweaveai/dsh-session'
import {
  EntityId, WorkspaceActionForbidden, type ActionDefinition, type SettledApproval, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { entityOf, guard, nameOf, pageOf, putPatch, refuse, whereText, type CommsContext } from './core.ts'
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
 * A `once` approval stores nothing: the replayed call is the one use.
 * @param c - communication context.
 * @param settled - the settled approval.
 * @returns the granted allowance, or undefined when the approval grants none.
 */
export async function grantSettled(c: CommsContext, settled: SettledApproval): Promise<AllowanceRecord | undefined> {
  const scope = settled.scope
  if (!settled.approved || settled.capability === undefined || settled.decidedBy === undefined || (scope !== 'session' && scope !== 'hour' && scope !== 'always')) return undefined
  const sessionId = scope === 'session' ? openSessionOf(c, settled.actor.id, undefined) : undefined
  if (scope === 'session' && sessionId === undefined) return undefined
  return c.allowances.grant({
    scope, residentId: ResidentId(settled.actor.id), toolName: settled.capability, grantedBy: settled.decidedBy,
    approvalRef: settled.itemId, ...(sessionId === undefined ? {} : { sessionId: sessionIdOf(sessionId) }),
  })
}

const grantInput = z.object({
  agent: z.string().min(1),
  capability: z.string().min(1),
  label: z.string().trim().min(1).max(200).optional(),
  scope: z.enum(['session', 'hour', 'always']),
  session: z.string().min(1).optional(),
})
const revokeInput = z.object({ id: z.string().min(1) })
const useInput = z.object({ capability: z.string().min(1), label: z.string().min(1).max(200), session: z.string().min(1).optional() })

/**
 * Register the `allowance` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerAllowances(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const sessionOfAgent = (agent: string, hint: string | undefined) => openSessionOf(c, agent, hint)
  const disposers = [
    workspace.registerKind(ALLOWANCE_KIND, {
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
    }),
    workspace.registerAction('grantAllowance', {
      authority: 'routine',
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
          inverse: outcome => ({ action: 'revokeAllowance', input: { id: outcome.value } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof grantInput>, string>),
    workspace.registerAction('revokeAllowance', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof revokeInput>, null>),
    workspace.registerAction('useCapability', {
      authority: 'sensitive',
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
    } satisfies ActionDefinition<z.infer<typeof useInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
