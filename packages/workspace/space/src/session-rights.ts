/**
 * Which Space members may act in a Session of their Space. Host callers apply these rules before they send to, stop,
 * approve in, or restore a Session; a caller without an active role is refused.
 * @module @moonweaveai/orsus-space
 */

import type SpaceRegistry from './index.ts'
import type { MemberRole } from './public-types.ts'

/**
 * Whether a member may send to a Session, stop it, or answer what it asks.
 * @param role - the caller's role in the Session's Space, or undefined without an active membership.
 * @returns true for an owner, admin, or member; false for a guest and for an unknown caller.
 */
export function mayActInSession(role: MemberRole | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'member'
}

/**
 * Whether a member may restore a Session's workspace files or undo such a restore.
 * @param role - the caller's role in the Session's Space, or undefined without an active membership.
 * @param actorId - the caller's principal id.
 * @param starterId - principal id of the person whose Session it is, or undefined when that is unknown.
 * @returns true for an owner or admin, and for a member restoring their own Session.
 */
export function mayRestoreSession(role: MemberRole | undefined, actorId: string, starterId: string | undefined): boolean {
  return role === 'owner' || role === 'admin' || (role === 'member' && actorId === starterId)
}

/**
 * Whether a member may stop the running turn of a Session: the rule of the Session's own stop action. In a Session of a
 * Space that is a role that may act there, or a guest with an approved request for that Session. A Session outside every
 * Space is shown in the earliest active Space, so only a guest of that Space without an approved request is refused.
 * @param spaces - Space, membership, and access request reads.
 * @param spaceId - Space the Session belongs to, or undefined outside every Space.
 * @param sessionId - Session to stop.
 * @param principalId - member who asks.
 * @returns true when that member may stop the Session.
 */
export function mayStopSession(
  spaces: Pick<SpaceRegistry, 'listSpaces' | 'listMembers' | 'hasAccessGrant'>,
  spaceId: string | undefined, sessionId: string, principalId: string,
): boolean {
  const shownIn = spaceId ?? spaces.listSpaces()
    .filter(space => !space.archived && space.lifecycle === 'active')
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))[0]?.id
  if (shownIn === undefined) return true
  const role = spaces.listMembers(shownIn)
    .find(member => member.principalId === principalId && member.status === 'active')?.role
  if (role === 'guest') return spaces.hasAccessGrant(shownIn, 'session', sessionId, principalId)
  return spaceId === undefined || mayActInSession(role)
}
