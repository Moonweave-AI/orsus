/**
 * Reads and writes of the autonomy choice that `createAgent` and the autonomy actions share: the workspace default, an
 * agent's override, and the charter matrix a choice stands for.
 * @module @moonweaveai/dsh-experimental-workspace-people/charterAutonomy
 */

import { ACTION_CLASSES, AUTONOMY_VECTORS, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { agentApprovalTrigger, AGENT_APPROVAL_SECTION } from '@moonweaveai/dsh-experimental-resident-profile-controller'
import type { WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'
import type { PeopleContext, PeopleDomain } from './support.ts'

/** The two autonomy choices of the lab. */
export type Autonomy = 'ask' | 'full'

const VECTOR = { ask: 'ask-for-sensitive', full: 'full' } as const
/** Key of the workspace default in the `setting` table. */
export const DEFAULT_AUTONOMY_KEY = 'defaultAutonomy'

/**
 * The workspace default.
 * @param domain - the people storage domain.
 * @param initial - the configured default, used until `setDefaultAutonomy` stores one.
 * @returns the choice agents without an override take.
 */
export function defaultAutonomy(domain: PeopleDomain, initial: Autonomy): Autonomy {
  return domain.table('setting').get(DEFAULT_AUTONOMY_KEY)?.autonomy ?? initial
}

/**
 * The override of one agent.
 * @param domain - the people storage domain.
 * @param id - resident id.
 * @returns the stored choice, or undefined when the agent inherits the workspace default.
 */
export function overrideOf(domain: PeopleDomain, id: string): Autonomy | undefined {
  return domain.table('profile').get(id)?.autonomy
}

/**
 * Make an agent's charter matrix the vector of a choice. A charter that already equals it is not amended.
 * @param ctx - Host services.
 * @param agent - the agent as read now.
 * @param wanted - the choice.
 * @param actor - the member who decided; their approval authorizes the protected charter field.
 * @returns after the charter is amended or found equal.
 * @throws a charter error of the resident package when the amendment is refused.
 */
export async function alignCharter(ctx: PeopleContext, agent: ResidentView, wanted: Autonomy, actor: WorkspaceActor): Promise<void> {
  const matrix = AUTONOMY_VECTORS[VECTOR[wanted]]
  if (ACTION_CLASSES.every(action => agent.charter.autonomy[action] === matrix[action])) return
  // The charter resolver accepts a human approval only as a decided Inbox draft that names this update's revision.
  const human = { kind: 'human' as const, principal: actor.id }
  const trigger = agentApprovalTrigger('update', agent.id, agent.charterRevision)
  const item = await ctx.humanInbox.post({
    kind: 'draft', from: human, to: [actor.id], title: agent.name, body: trigger, section: AGENT_APPROVAL_SECTION, basis: { trigger },
  })
  await ctx.humanInbox.decide(item.id, 'approved', human)
  const decided = Math.max(...ctx.humanInbox.audit(item.id).filter(entry => entry.action === 'approved').map(entry => entry.at))
  await ctx.residents.amendCharter(
    agent.id, { autonomy: { ...matrix } }, agent.charterRevision,
    { ...human, at: new Date(decided), requestId: item.id },
  )
}
