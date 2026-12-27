/** Whose rights an agent's Session has in a shared Space. @module orsus-api-space-controller/session-member */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { SpaceStateError, type default as SpaceRegistry } from '@moonweaveai/orsus-space'

/** Caller the workspace domain acts for. */
export interface SessionDomainActor {
  readonly kind: 'human' | 'agent'
  readonly id: string
  readonly spaceId: string
  readonly forMember?: string
  readonly agentAuthored?: true
}

/** Reads of the execution envelope service, without depending on its package. */
interface SessionRights {
  resolve(options: { readonly agent: Agent; readonly requestedSpaceId: string }): { readonly actor: SessionDomainActor }
  memberBehind(spaceId: string, agent: Agent): string | undefined
}

function sessionRights(ctx: Context): SessionRights | undefined {
  return ctx.get('executionEnvelope' as string) as SessionRights | undefined
}

/**
 * The principal whose rights the native ledger applies to an agent's Session: the member the Session records, else the
 * signed-in account, else the trusted person at this computer. The Space's owner never stands in for another member.
 * @param ctx - Host context; without the execution envelope the person at this computer acts.
 * @param registry - membership ledger.
 * @param agent - calling agent.
 * @param spaceId - Space the call runs in.
 * @returns `owner` for the Space's owner and the person at this computer, otherwise the member's principal id.
 * @throws SpaceStateError when the member of the Session is not an active member of the Space.
 */
export function sessionLedgerActor(ctx: Context, registry: SpaceRegistry, agent: Agent, spaceId: string): string {
  const rights = sessionRights(ctx)
  if (rights === undefined) return 'owner'
  const behind = rights.memberBehind(spaceId, agent)
  const account = registry.getAccountScope()
  const person = behind ?? (account.mode === 'account' ? account.principalId : undefined)
  if (person === undefined) return 'owner'
  const membership = registry.listMembers(spaceId).find(member => member.principalId === person)
  if (membership?.status === 'active') return membership.role === 'owner' ? 'owner' : person
  // An id no Space knows names nobody, as before an account was linked.
  if (registry.hasLeftSpace(spaceId, person) || behind !== undefined && !registry.isLocalOwnerPrincipal(behind) && registry
    .listSpaces().some(space => registry.listMembers(space.id).some(member => member.principalId === behind))) {
    throw new SpaceStateError('page/forbidden', 'The member who started this Session is not an active member of this Space.')
  }
  return 'owner'
}

/**
 * The actor of an agent's workspace domain call: an agent with its own profile acts as itself, with its approvals;
 * any other Session acts with its member's rights.
 * @param ctx - Host context; without the execution envelope the Space's first manager acts.
 * @param registry - membership ledger.
 * @param agent - calling agent.
 * @param spaceId - Space the call runs in.
 * @returns the domain actor.
 * @throws Error when the member of the Session is not an active member of the Space.
 */
export function sessionDomainActor(ctx: Context, registry: SpaceRegistry, agent: Agent, spaceId: string): SessionDomainActor {
  const rights = sessionRights(ctx)
  if (rights === undefined) {
    const active = registry.listMembers(spaceId).filter(member => member.status === 'active')
    const principal = active.find(member => member.role === 'owner')
      ?? active.find(member => member.role === 'admin')
      ?? active.find(member => member.role === 'member')
      ?? active[0]
    return { kind: 'human', id: principal?.principalId ?? 'owner', spaceId }
  }
  // Refuses the Session of a member who left, also when the agent acts under its own profile.
  sessionLedgerActor(ctx, registry, agent, spaceId)
  const { actor } = rights.resolve({ agent, requestedSpaceId: spaceId })
  if (actor.kind !== 'human') return actor
  const forMember = rights.memberBehind(spaceId, agent)
  return { ...actor, agentAuthored: true, ...forMember === undefined ? {} : { forMember } }
}
