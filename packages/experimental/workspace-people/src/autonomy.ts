/**
 * Autonomy of agents as the lab names it: `ask` or `full`, per agent or as the workspace default. Each choice is a
 * named charter vector of the resident package, so `ask` keeps workforce changes at L2 and `full` lifts them to L3.
 * @module @moonweaveai/dsh-experimental-workspace-people/autonomy
 */

import { z } from 'zod'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { ActionDefinition, WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { DEFAULT_AUTONOMY_KEY, alignCharter, defaultAutonomy, overrideOf, type Autonomy } from './charterAutonomy.ts'
import { personEntity } from './people.ts'
import { autonomyModeSchema } from './schema.ts'
import { spaceEntity } from './spaces.ts'
import {
  PERSON_KIND, SPACE_KIND, bump, forbidden, invalid, putPatch, putPatches, requireManager, translate, type PeopleContext, type PeopleDomain,
} from './support.ts'

const setAutonomyInput = z.object({ agent: z.string().min(1), autonomy: autonomyModeSchema.nullable() })
const setDefaultInput = z.object({ autonomy: autonomyModeSchema })

function liveAgent(ctx: PeopleContext, actor: WorkspaceActor, id: string): ResidentView {
  const agent = ctx.residents.get(ResidentId(id))
  if (agent === undefined || agent.charter.personaPage.spaceId !== actor.spaceId) throw invalid('person.not-found', { id })
  if (agent.state === 'archived') throw invalid('agent.is-retired', { name: agent.name })
  return agent
}

function registerAutonomyActions(ctx: PeopleContext, domain: PeopleDomain, initial: Autonomy): Array<() => void> {
  const workspace = ctx.workspaceDomain
  return [
    workspace.registerAction('setAutonomy', {
      authority: 'routine', actionClass: 'workforce', input: setAutonomyInput,
      plan(input, actor) {
        // The charter change carries a member's approval; an agent cannot approve its own or another agent's autonomy.
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.agent) })
        requireManager(ctx, actor)
        const before = liveAgent(ctx, actor, input.agent)
        const prior = overrideOf(domain, before.id) ?? null
        const currentEffective = prior ?? defaultAutonomy(domain, initial)
        const nextEffective = input.autonomy ?? defaultAutonomy(domain, initial)
        const raising = nextEffective === 'full' && currentEffective !== 'full'
        return {
          ...raising ? { authority: 'sensitive' as const } : {},
          target: { kind: PERSON_KIND, id: EntityId(before.id), label: before.name },
          text: { key: 'people.autonomy-set', params: { name: before.name, autonomy: input.autonomy ?? 'default' } },
          async apply() {
            await translate(async () => {
              await alignCharter(ctx, before, nextEffective, actor)
              await domain.transaction((tx) => {
                const row = { ...tx.table('profile').get(before.id) }
                if (input.autonomy === null) delete row.autonomy
                else row.autonomy = input.autonomy
                if (Object.keys(row).length === 0) tx.table('profile').delete(before.id)
                else tx.table('profile').put(before.id, row)
              })
            })
            await bump(domain, PERSON_KIND, before.id)
            return { value: before.id, patches: putPatches(PERSON_KIND, [personEntity(ctx, domain, before.id, actor.spaceId)]) }
          },
          inverse: () => ({ action: 'setAutonomy', input: { agent: before.id, autonomy: prior } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setAutonomyInput>>),
    workspace.registerAction('setDefaultAutonomy', {
      authority: 'routine', actionClass: 'workforce', input: setDefaultInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: 'settings', id: EntityId('workspace') })
        requireManager(ctx, actor)
        const prior = defaultAutonomy(domain, initial)
        return {
          target: { kind: 'settings', id: EntityId('workspace'), label: 'workspace' },
          text: { key: 'people.default-autonomy-set', params: { autonomy: input.autonomy } },
          async apply() {
            const inheriting = ctx.residents.list().filter(agent => agent.charter.personaPage.spaceId === actor.spaceId
              && agent.state === 'active' && overrideOf(domain, agent.id) === undefined)
            await domain.transaction((tx) => { tx.table('setting').put(DEFAULT_AUTONOMY_KEY, { autonomy: input.autonomy }) })
            for (const agent of inheriting) await translate(() => alignCharter(ctx, agent, input.autonomy, actor))
            for (const agent of inheriting) await bump(domain, PERSON_KIND, agent.id)
            await bump(domain, SPACE_KIND, actor.spaceId)
            const entities = inheriting.map(agent => personEntity(ctx, domain, agent.id, actor.spaceId))
            const space = ctx.spaceRegistry.getSpace(actor.spaceId)
            const spacePatches = space === undefined ? [] : [putPatch(SPACE_KIND, spaceEntity(ctx, domain, initial, space))]
            return { value: input.autonomy, patches: [...spacePatches, ...putPatches(PERSON_KIND, entities)] }
          },
          inverse: () => ({ action: 'setDefaultAutonomy', input: { autonomy: prior } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setDefaultInput>>),
  ]
}

/**
 * Register `setAutonomy` and `setDefaultAutonomy`.
 * @param ctx - Host services.
 * @param domain - the open people storage domain.
 * @param initial - the configured workspace default.
 * @returns one disposer that removes both registrations.
 */
export function registerAutonomy(ctx: PeopleContext, domain: PeopleDomain, initial: Autonomy): () => void {
  const disposers = registerAutonomyActions(ctx, domain, initial)
  return () => { for (const dispose of disposers) dispose() }
}
