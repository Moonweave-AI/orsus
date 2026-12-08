/**
 * Autonomy of agents as the lab names it: `ask` or `full`, per agent or as the workspace default. Each choice is a
 * named charter vector of the resident package, so `ask` keeps workforce changes at L2 and `full` lifts them to L3.
 * @module @moonweaveai/orsus-experimental-workspace-people/autonomy
 */

import { ResidentId, type ResidentView } from '@moonweaveai/orsus-experimental-resident'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import {
  DEFAULT_AUTONOMY_KEY, agentEnvironmentField, alignCharter, amendCharterEnvironment, charterEnvironmentToJson,
  defaultAutonomy, overrideOf, type Autonomy,
} from './charterAutonomy.ts'
import { personEntity } from './people.ts'
import type { Catalog } from './plugins.ts'
import { spaceEntity } from './spaces.ts'
import {
  PERSON_KIND, SPACE_KIND, autonomyField, bump, forbidden, invalid, putPatch, putPatches, requireManager, translate,
  withInFlightPerson, type PeopleContext, type PeopleDomain,
} from './support.ts'

function autonomyToPermissionPreset(autonomy: Autonomy): string {
  switch (autonomy) {
    case 'ask': return 'read-only'
    case 'auto': return 'workspace-write'
    case 'full': return 'danger-full-access'
  }
}

interface HostSettingsMutator {
  mutate?(ns: string, ops: readonly { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }[]): Promise<void>
}

interface HostSettingsLookup {
  get?(key: 'settings'): HostSettingsMutator | undefined
}

async function syncHostDefaultPermissionPreset(ctx: PeopleContext, autonomy: Autonomy): Promise<void> {
  const settings = (ctx as PeopleContext & HostSettingsLookup).get('settings')
  if (typeof settings?.mutate !== 'function') return
  try {
    await settings.mutate('permission', [{ op: 'set', path: ['defaultPreset'], value: autonomyToPermissionPreset(autonomy) }])
  } catch (error: unknown) {
    // Host settings namespace may be read-only or absent in minimal test harnesses; workspace default stays authoritative.
    ctx.logger.debug('workspace-people: skipped syncing host permission defaultPreset', { autonomy, error })
  }
}

function liveAgent(ctx: PeopleContext, actor: WorkspaceActor, id: string): ResidentView {
  const agent = ctx.residents.get(ResidentId(id))
  if (agent === undefined || agent.charter.personaPage.spaceId !== actor.spaceId) throw invalid('person.not-found', { id })
  if (agent.state === 'archived') throw invalid('agent.is-retired', { name: agent.name })
  return agent
}

export { agentEnvironmentField } from './charterAutonomy.ts'

function registerAutonomyActions(
  ctx: PeopleContext, domain: PeopleDomain, initial: Autonomy, catalog?: Catalog, inFlightPersons?: Set<string>,
): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const setAutonomyInput = sk.object({
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId', 'id'] }),
    autonomy: sk.nullable(autonomyField({ aliases: ['mode', 'level'] })),
  })
  const setEnvironmentInput = sk.object({
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId', 'id'] }),
    environment: agentEnvironmentField(),
  })
  const setDefaultInput = sk.object({
    autonomy: autonomyField({ aliases: ['mode', 'level'] }),
    applyToAll: sk.optional(sk.boolean()),
  })
  return [
    workspace.registerAction('setAgentEnvironment', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Set or clear an agent execution environment charter section.',
      input: setEnvironmentInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.agent) })
        requireManager(ctx, actor)
        const before = liveAgent(ctx, actor, input.agent)
        const prior = before.charter.environment ?? null
        return {
          target: { kind: PERSON_KIND, id: EntityId(before.id), label: before.name },
          text: {
            key: 'people.environment-set',
            params: { name: before.name, mode: input.environment?.mode ?? 'none' },
          },
          async apply() {
            return await withInFlightPerson(inFlightPersons, actor.spaceId, before.id, async () => {
              await translate(async () => {
                const current = liveAgent(ctx, actor, before.id)
                await amendCharterEnvironment(ctx, current, input.environment, actor)
              })
              await bump(domain, actor.spaceId, PERSON_KIND, before.id)
              return { value: before.id, patches: putPatches(PERSON_KIND, [personEntity(ctx, domain, before.id, actor.spaceId, catalog)]) }
            })
          },
          inverse: () => ({
            action: 'setAgentEnvironment',
            input: { agent: before.id, environment: prior === null ? null : charterEnvironmentToJson(prior) },
          }),
        }
      },
    }),
    workspace.registerAction('setAutonomy', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
      summary: 'Set or clear an agent autonomy mode override.',
      input: setAutonomyInput,
      plan(input, actor) {
        // The charter change carries a member's approval; an agent cannot approve its own or another agent's autonomy.
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: PERSON_KIND, id: EntityId(input.agent) })
        requireManager(ctx, actor)
        const before = liveAgent(ctx, actor, input.agent)
        const prior = overrideOf(domain, actor.spaceId, before.id) ?? null
        const currentEffective = prior ?? defaultAutonomy(domain, actor.spaceId, initial)
        const nextEffective = input.autonomy ?? defaultAutonomy(domain, actor.spaceId, initial)
        const raising = nextEffective === 'full' && currentEffective !== 'full'
        return {
          ...raising ? { authority: 'sensitive' as const } : {},
          target: { kind: PERSON_KIND, id: EntityId(before.id), label: before.name },
          text: { key: 'people.autonomy-set', params: { name: before.name, autonomy: input.autonomy ?? 'default' } },
          async apply() {
            return await withInFlightPerson(inFlightPersons, actor.spaceId, before.id, async () => {
              await translate(async () => {
                await alignCharter(ctx, before, nextEffective, actor)
                await domain.transaction((tx) => {
                  const profiles = scopedTxTable(tx.table('profile'), actor.spaceId)
                  const row = { ...profiles.get(before.id), spaceId: actor.spaceId }
                  if (input.autonomy === null) delete row.autonomy
                  else row.autonomy = input.autonomy
                  const hasFields = Object.keys(row).some(key => key !== 'spaceId')
                  if (!hasFields) profiles.delete(before.id)
                  else profiles.put(before.id, row)
                })
              })
              await bump(domain, actor.spaceId, PERSON_KIND, before.id)
              return { value: before.id, patches: putPatches(PERSON_KIND, [personEntity(ctx, domain, before.id, actor.spaceId, catalog)]) }
            })
          },
          inverse: () => ({ action: 'setAutonomy', input: { agent: before.id, autonomy: prior } }),
        }
      },
    }),
    workspace.registerAction('setDefaultAutonomy', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SPACE_KIND,
      summary: 'Set the workspace default autonomy mode for agents.',
      input: setDefaultInput,
      plan(input, actor) {
        if (actor.kind === 'agent') throw forbidden('settings.agent-change', { kind: 'settings', id: EntityId('workspace') })
        requireManager(ctx, actor)
        const prior = defaultAutonomy(domain, actor.spaceId, initial)
        return {
          target: { kind: 'settings', id: EntityId('workspace'), label: 'workspace' },
          text: { key: 'people.default-autonomy-set', params: { autonomy: input.autonomy } },
          async apply() {
            const activeAgents = ctx.residents.list().filter(agent => agent.charter.personaPage.spaceId === actor.spaceId
              && agent.state === 'active')
            const targets = input.applyToAll === true
              ? activeAgents
              : activeAgents.filter(agent => overrideOf(domain, actor.spaceId, agent.id) === undefined)
            await domain.transaction((tx) => {
              scopedTxTable(tx.table('setting'), actor.spaceId).put(DEFAULT_AUTONOMY_KEY, { spaceId: actor.spaceId, autonomy: input.autonomy })
              if (input.applyToAll === true) {
                const profiles = scopedTxTable(tx.table('profile'), actor.spaceId)
                for (const agent of activeAgents) {
                  const row = profiles.get(agent.id)
                  if (row === undefined || row.autonomy === undefined) continue
                  const next = { ...row }
                  delete next.autonomy
                  const hasFields = Object.keys(next).some(key => key !== 'spaceId')
                  if (!hasFields) profiles.delete(agent.id)
                  else profiles.put(agent.id, next)
                }
              }
            })
            for (const agent of targets) {
              await withInFlightPerson(inFlightPersons, actor.spaceId, agent.id, async () => {
                await translate(() => alignCharter(ctx, agent, input.autonomy, actor))
                await bump(domain, actor.spaceId, PERSON_KIND, agent.id)
              })
            }
            await bump(domain, actor.spaceId, SPACE_KIND, actor.spaceId)
            await syncHostDefaultPermissionPreset(ctx, input.autonomy)
            const entities = targets.map(agent => personEntity(ctx, domain, agent.id, actor.spaceId, catalog))
            const space = ctx.spaceRegistry.getSpace(actor.spaceId)
            const spacePatches = space === undefined ? [] : [putPatch(SPACE_KIND, spaceEntity(ctx, domain, initial, space))]
            return { value: input.autonomy, patches: [...spacePatches, ...putPatches(PERSON_KIND, entities)] }
          },
          inverse: () => ({ action: 'setDefaultAutonomy', input: { autonomy: prior } }),
        }
      },
    }),
  ]
}

/**
 * Register `setAgentEnvironment`, `setAutonomy`, and `setDefaultAutonomy`.
 * @param ctx - Host services.
 * @param domain - the open people storage domain.
 * @param initial - the configured workspace default.
 * @param catalog - optional live plugin catalog used to project bundle/capability grant levels.
 * @param inFlightPersons - optional shared set suppressing racing resident onChange revision bumps.
 * @returns one disposer that removes all registrations.
 */
export function registerAutonomy(
  ctx: PeopleContext, domain: PeopleDomain, initial: Autonomy, catalog?: Catalog, inFlightPersons?: Set<string>,
): () => void {
  const disposers = registerAutonomyActions(ctx, domain, initial, catalog, inFlightPersons)
  return () => { for (const dispose of disposers) dispose() }
}
