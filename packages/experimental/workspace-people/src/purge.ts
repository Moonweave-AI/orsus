/**
 * The polymorphic `purge` action of the lab: handles `person` directly (retired agents and removed humans) and
 * delegates `project`, `task`, `doc`, `file`, and `goal` to their owning purge actions via `ctx.workspaceDomain.act`.
 * @module @moonweaveai/dsh-experimental-workspace-people/purge
 */

import { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { PERSON_KIND, bump, dropPatch, invalid, requireManager, type PeopleEnv } from './support.ts'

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
export function registerPurge({ ctx, domain }: PeopleEnv): () => void {
  const sk = ctx.workspaceDomain.schemaKit
  const purgeInput = sk.object({
    kind: sk.enum(['project', 'task', 'doc', 'file', 'goal', 'person'] as const),
    id: sk.entityRef(undefined, { aliases: ['entityId'] }),
  })
  return ctx.workspaceDomain.registerAction('purge', {
    authority: 'sensitive', actionClass: 'workforce', area: 'people', kind: PERSON_KIND,
    summary: 'Permanently purge a retired person or delegate purging a trashed workspace entity.',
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
      if (domain.table('purged').get(input.id) !== undefined) throw invalid('person.not-found', { id: input.id })
      const agent = ctx.residents.get(ResidentId(input.id))
      if (agent !== undefined && agent.charter.personaPage.spaceId === actor.spaceId) {
        if (agent.state !== 'archived') throw invalid('purge.not-retired', { name: agent.name })
        return {
          target: { kind: PERSON_KIND, id: EntityId(agent.id), label: agent.name },
          text: { key: 'people.person-purged', params: { name: agent.name } },
          ask: { key: 'people.person-purge-ask', params: { name: agent.name } },
          // A purge cannot be undone: `restoreAgent` brings the agent back instead.
          async apply() {
            await domain.transaction((tx) => { tx.table('purged').put(agent.id, { at: Date.now(), by: actor.id }) })
            const rev = await bump(domain, PERSON_KIND, agent.id)
            return { value: agent.id, patches: [dropPatch(PERSON_KIND, agent.id, rev + 1)] }
          },
        }
      }
      const removed = domain.table('removed').get(input.id)
      if (removed !== undefined && removed.spaceId === actor.spaceId) {
        return {
          target: { kind: PERSON_KIND, id: EntityId(removed.principalId), label: removed.name },
          text: { key: 'people.person-purged', params: { name: removed.name } },
          ask: { key: 'people.person-purge-ask', params: { name: removed.name } },
          async apply() {
            await domain.transaction((tx) => {
              tx.table('removed').delete(removed.principalId)
              tx.table('purged').put(removed.principalId, { at: Date.now(), by: actor.id })
            })
            const rev = await bump(domain, PERSON_KIND, removed.principalId)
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
