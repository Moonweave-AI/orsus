/** Marks a stored invitation accepted once the invited member has replaced the temporary password. */
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { PeopleContext, PeopleDomain } from './support.ts'

/**
 * Follow the first sign-in of invited members, including those who signed in while this plugin was not loaded. The
 * member is the actor, so the activity names the person who joined.
 * @param ctx - Host context with the Space registry and the workspace domain.
 * @param domain - storage domain holding the `invitation` rows.
 * @returns a disposer that waits for an acceptance already being written.
 */
export function followInvitations(ctx: PeopleContext, domain: PeopleDomain): () => Promise<void> {
  let closed = false
  let chain: Promise<void> = Promise.resolve()
  const accept = async (spaceId: string | undefined): Promise<void> => {
    for (const [, row] of [...domain.table('invitation').entries()]) {
      if (closed) return
      if (row.state !== 'invited' || (spaceId !== undefined && row.spaceId !== spaceId)) continue
      if (!ctx.spaceRegistry.hasAcceptedInvitation(row.spaceId, row.principalId)) continue
      const actor: WorkspaceActor = { kind: 'human', id: row.principalId, spaceId: row.spaceId }
      const result = await ctx.workspaceDomain.act('acceptInvite', { id: row.principalId }, actor)
      if (!result.ok) ctx.logger.warn('An accepted invitation could not be recorded', { status: result.status })
    }
  }
  const schedule = (spaceId?: string): void => {
    chain = chain.then(() => accept(spaceId)).catch((error: unknown) => {
      ctx.logger.warn('Accepted invitations could not be recorded', { error })
    })
  }
  const stop = ctx.on('space/changed', ({ spaceId, reason }) => { if (reason === 'member') schedule(spaceId) })
  schedule()
  return async () => {
    closed = true
    stop()
    await chain
  }
}
