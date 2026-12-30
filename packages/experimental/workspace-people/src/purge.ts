/**
 * The polymorphic `purge` action of the lab: handles `person` directly (retired agents and removed humans) and
 * delegates `project`, `task`, `doc`, `file`, and `goal` to their owning purge actions via `ctx.workspaceDomain.act`.
 * @module @moonweaveai/orsus-experimental-workspace-people/purge
 */

import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedTable, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import { bindingsOf, consequenceOf, handOver, holdingsOf } from './departure.ts'
import { lifecycleFor } from './people.ts'
import { PERSON_KIND, bump, dropPatch, invalid, requireManager, translate, withInFlightPerson, type PeopleEnv } from './support.ts'

const DELEGATE: Readonly<Record<'project' | 'task' | 'doc' | 'file' | 'goal', string>> = {
  project: 'purgeProject',
  task: 'purgeTask',
  doc: 'purgeDoc',
  file: 'purgeFile',
  goal: 'purgeGoal',
}

/**
 * Register `purge`.
 * @param env - services and revision counters.
 * @returns the disposer that removes the registration.
 */
export function registerPurge(env: PeopleEnv): () => void {
  const { ctx, domain, inFlightPersons } = env
  const sk = ctx.workspaceDomain.schemaKit
  const purgeInput = sk.object({
    kind: sk.enum(['project', 'task', 'doc', 'file', 'goal', 'person'] as const),
    id: sk.entityRef(undefined, { aliases: ['entityId'] }),
  })
  return ctx.workspaceDomain.registerAction('purge', {
    managerDecides: true,
    authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
    summary: 'Permanently purge an agent, a removed member, or a trashed workspace entity.',
    input: purgeInput,
    plan(input, actor) {
      requireManager(ctx, actor)
      if (input.kind !== 'person') {
        const delegated = DELEGATE[input.kind]
        return {
          target: { kind: input.kind, id: EntityId(input.id) },
          text: { key: 'people.entity-purged', params: { kind: input.kind, id: input.id } },
          ask: { key: 'people.entity-purge-ask', params: { kind: input.kind, id: input.id } },
          async apply() {
            const result = await ctx.workspaceDomain.act(delegated, { id: input.id }, actor)
            if (!result.ok) throw invalid(result.reason.key, result.reason.params)
            return { value: result.value, patches: result.patches }
          },
        }
      }
      if (input.id === actor.id) throw invalid('person.cannot-remove-self', { id: input.id })
      if (scopedTable(domain.table('purged'), actor.spaceId).get(input.id) !== undefined) throw invalid('person.not-found', { id: input.id })
      const agent = ctx.residents.get(ResidentId(input.id))
      if (agent !== undefined && agent.charter.personaPage.spaceId === actor.spaceId) {
        const active = agent.state !== 'archived'
        const held = active ? holdingsOf(ctx, { kind: 'agent', resident: agent.id }, actor.spaceId) : undefined
        const bindings = held === undefined ? [] : bindingsOf(held, undefined)
        return {
          target: { kind: PERSON_KIND, id: EntityId(agent.id), label: agent.name },
          text: { key: 'people.person-purged', params: { name: agent.name } },
          ask: { key: 'people.person-purge-ask', params: { name: agent.name } },
          ...held === undefined ? {} : { consequence: consequenceOf(held), bindings },
          // A purge cannot be undone: `restoreAgent` brings the agent back instead.
          async apply() {
            return await withInFlightPerson(inFlightPersons, actor.spaceId, agent.id, async () => {
              const handed = held === undefined ? [] : await translate(() => handOver(env, actor.spaceId, held, undefined))
              if (active) {
                await translate(() => lifecycleFor(ctx, actor).archive(agent.id))
              }
              await domain.transaction((tx) => {
                scopedTxTable(tx.table('purged'), actor.spaceId).put(agent.id, { spaceId: actor.spaceId, at: Date.now(), by: actor.id })
              })
              const rev = await bump(domain, actor.spaceId, PERSON_KIND, agent.id)
              return { value: agent.id, patches: [dropPatch(PERSON_KIND, agent.id, rev + 1), ...handed] }
            })
          },
        }
      }
      const removed = scopedTable(domain.table('removed'), actor.spaceId).get(input.id)
      if (removed !== undefined) {
        return {
          target: { kind: PERSON_KIND, id: EntityId(removed.principalId), label: removed.name },
          text: { key: 'people.person-purged', params: { name: removed.name } },
          ask: { key: 'people.person-purge-ask', params: { name: removed.name } },
          async apply() {
            await domain.transaction((tx) => {
              scopedTxTable(tx.table('removed'), actor.spaceId).delete(removed.principalId)
              scopedTxTable(tx.table('purged'), actor.spaceId).put(removed.principalId, { spaceId: actor.spaceId, at: Date.now(), by: actor.id })
            })
            const rev = await bump(domain, actor.spaceId, PERSON_KIND, removed.principalId)
            return { value: removed.principalId, patches: [dropPatch(PERSON_KIND, removed.principalId, rev + 1)] }
          },
        }
      }
      const activeHuman = ctx.spaceRegistry.listMembers(actor.spaceId).find(row => row.principalId === input.id)
      if (activeHuman !== undefined) {
        const display = ctx.spaceRegistry.getPrincipal(input.id)?.displayName ?? input.id
        throw invalid('purge.not-retired', { name: display })
      }
      throw invalid('person.not-found', { id: input.id })
    },
  })
}
