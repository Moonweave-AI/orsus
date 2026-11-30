/**
 * The `allowance` kind over the autonomy allowance store, with `revokeAllowance`.
 * @module @moonweaveai/dsh-experimental-workspace-people/allowances
 */

import { z } from 'zod'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { AllowanceId, type AllowanceRecord } from '@moonweaveai/dsh-experimental-autonomy'
import {
  EntityId, type ActionDefinition, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { ALLOWANCE_KIND, invalid, pageOf, putPatch, translate, type PeopleContext, type PeopleEnv } from './support.ts'

const revokeInput = z.object({ id: z.string().min(1) })

/** Text of what an allowance covers: the tool, and the operation when the matcher names one. */
function capabilityOf(record: AllowanceRecord): string {
  return record.matcher.kind === 'operation' ? `${record.toolName}: ${record.matcher.value}` : record.toolName
}

function allowanceEntity(ctx: PeopleContext, record: AllowanceRecord): WorkspaceEntity {
  const status = ctx.autonomyAllowances.statusOf(record)
  return {
    id: EntityId(record.id),
    // Every use, revocation, and expiry moves the record, so the sum orders its states.
    rev: 1 + record.uses + (record.revokedAt === undefined ? 0 : 1) + (record.expiredAt === undefined ? 0 : 1),
    agent: record.residentId,
    capability: capabilityOf(record),
    scope: record.scope,
    by: record.grantedBy,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    status: status === 'used' ? 'ended' : status,
    uses: record.uses,
    ...record.sessionId === undefined ? {} : { session: record.sessionId },
  }
}

function inSpace(ctx: PeopleContext, actor: WorkspaceActor, record: AllowanceRecord): boolean {
  return ctx.residents.get(record.residentId)?.charter.personaPage.spaceId === actor.spaceId
}

function visible(ctx: PeopleContext, actor: WorkspaceActor, id: string): AllowanceRecord | undefined {
  const record = ctx.autonomyAllowances.get(AllowanceId(id))
  return record !== undefined && inSpace(ctx, actor, record) ? record : undefined
}

function registerAllowanceActions({ ctx }: PeopleEnv): Array<() => void> {
  return [
    ctx.workspaceDomain.registerAction('revokeAllowance', {
      authority: 'routine', actionClass: 'workforce', input: revokeInput,
      plan(input, actor) {
        // The allowance store records the member who revoked; an agent has no member principal.
        if (actor.kind === 'agent') throw invalid('people.human-only')
        const before = visible(ctx, actor, input.id)
        if (before === undefined) throw invalid('allowance.not-found', { id: input.id })
        // `visible` found the resident of the allowance, so the lookup succeeds.
        const agent = (ctx.residents.get(before.residentId) as ResidentView).name
        const label = capabilityOf(before)
        return {
          target: { kind: ALLOWANCE_KIND, id: EntityId(input.id), label },
          text: { key: 'people.allowance-revoked', params: { agent, capability: label } },
          async apply() {
            const revoked = await translate(() => ctx.autonomyAllowances.revoke(before.id, actor.id))
            return { value: input.id, patches: [putPatch(ALLOWANCE_KIND, allowanceEntity(ctx, revoked))] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof revokeInput>>),
  ]
}

/**
 * Register the `allowance` kind and `revokeAllowance`.
 * @param env - services and revision counters.
 * @returns one disposer that removes every registration.
 */
export function registerAllowances(env: PeopleEnv): () => void {
  const { ctx } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(ALLOWANCE_KIND, {
      list: (filter, actor) => {
        const agent = filter.where?.['agent']
        return pageOf(ctx.autonomyAllowances.list({ includeEnded: true })
          .filter(record => inSpace(ctx, actor, record) && (agent === undefined || record.residentId === agent))
          .map(record => allowanceEntity(ctx, record)), filter)
      },
      get: (id, actor) => {
        const record = visible(ctx, actor, id)
        return record === undefined ? undefined : allowanceEntity(ctx, record)
      },
    }),
    ...registerAllowanceActions(env),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
