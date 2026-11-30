/**
 * The `purge` action of the lab. This package owns it for `person`: a retired agent leaves the person kind for good
 * while its journal stays with the resident, because the agent journal is history by design. The other kinds the lab
 * purges belong to other areas and are refused here.
 * @module @moonweaveai/dsh-experimental-workspace-people/purge
 */

import { z } from 'zod'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import { EntityId, type ActionDefinition } from '@moonweaveai/dsh-experimental-workspace-domain'
import { PERSON_KIND, bump, dropPatch, invalid, requireManager, type PeopleEnv } from './support.ts'

const purgeInput = z.object({ kind: z.enum(['project', 'task', 'doc', 'file', 'goal', 'person']), id: z.string().min(1) })

/**
 * Register `purge`.
 * @param env - services and revision counters.
 * @returns the disposer that removes the registration.
 */
export function registerPurge({ ctx, domain }: PeopleEnv): () => void {
  return ctx.workspaceDomain.registerAction('purge', {
    authority: 'sensitive', actionClass: 'workforce', input: purgeInput,
    plan(input, actor) {
      requireManager(ctx, actor)
      if (input.kind !== 'person') throw invalid('purge.kind-unsupported', { kind: input.kind })
      const agent = ctx.residents.get(ResidentId(input.id))
      if (agent?.charter.personaPage.spaceId !== actor.spaceId || domain.table('purged').get(input.id) !== undefined) {
        throw invalid('person.not-found', { id: input.id })
      }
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
    },
  } satisfies ActionDefinition<z.infer<typeof purgeInput>>)
}
