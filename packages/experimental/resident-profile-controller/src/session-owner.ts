/**
 * Who may see a live Session that belongs to a person: its starter, or the person at this computer when none was
 * recorded. The Swarm work list applies the same rule.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/session-owner
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-space'

function isPersonAtHost(ctx: Context, spaceId: string, viewer: string): boolean {
  const registry = ctx.spaceRegistry
  const account = registry.getAccountScope()
  if (account.mode === 'signed-out') return false
  if (account.mode === 'account') {
    return viewer === account.principalId || (viewer === 'owner' && registry.listMembers(spaceId).some(member =>
      member.status === 'active' && member.principalId === account.principalId && member.role === 'owner'))
  }
  if (registry.isLocalOwnerPrincipal(viewer) || registry.getPrincipal(viewer)?.kind === 'local-user') return true
  const active = registry.listMembers(spaceId).filter(member => member.status === 'active')
  if (active.some(member => registry.isLocalOwnerPrincipal(member.principalId))) return false
  const owners = active.filter(member => member.role === 'owner')
  return owners.length === 1 && owners[0]?.principalId === viewer
}

/**
 * Decide whether a viewer may see what a Session does: its identity and its newest text.
 * @param ctx - Host context.
 * @param spaceId - Space of the viewer.
 * @param viewer - human principal.
 * @param sessionId - live Session.
 * @returns whether the Session is the viewer's own.
 */
export function ownsSession(ctx: Context, spaceId: string, viewer: string, sessionId: string): boolean {
  const registry = ctx.spaceRegistry
  if (registry.hasLeftSpace(spaceId, viewer)) return false
  const starter = ctx.get('spaceRoot')?.starterOfSession(sessionId)
  if (starter === undefined) return isPersonAtHost(ctx, spaceId, viewer)
  const local = (principal: string): boolean => principal === 'owner' || registry.isLocalOwnerPrincipal(principal)
  const role = registry.listMembers(spaceId)
    .find(member => member.status === 'active' && member.principalId === viewer)?.role
  if (!local(viewer) && role !== 'owner' && role !== 'admin' && role !== 'member') return false
  return starter === viewer || (local(starter) && local(viewer))
}
