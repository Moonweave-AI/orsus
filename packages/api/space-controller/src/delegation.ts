/** Application scope checks for helpers created by the native subagent runtime. */
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/cantilune-session'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import type { WorkSetRecord } from '@moonweaveai/cantilune-space/types'
import type {} from './conversation-native.ts'

function scopeOf(set: WorkSetRecord & { id: string }): string {
  const { id: _id, revision: _revision, runId: _run, sessionId: _session, purpose: _purpose,
    createdAt: _created, ...scope } = set
  return JSON.stringify(scope)
}

/** Require the captured helper scope and its delegating owner to remain current.
 * @param ctx - Live native Agent registry and authorization projections.
 * @param registry - Application work sets and task attempts.
 * @param session - Helper's immutable native ancestry.
 * @param set - Captured application scope; task and member conversations retain their own checks.
 */
export function assertHelperScope(ctx: Context, registry: SpaceRegistry, session: Session, set: WorkSetRecord & { id: string }): void {
  if (ctx.get('workspaceDomain' as string) !== undefined && set.aiMemberId === null && set.runId === null) return
  if (session.header.origin !== 'subagent' || set.runId !== null || set.purpose !== null) return
  const parentId = session.header.parentSession
  const parent = parentId === undefined ? undefined : ctx.get('agents')?.get(parentId)
  if (parent === undefined) throw new SpaceStateError('page/forbidden', 'The delegating Agent is inactive; resume its retained execution before using helper tools.')
  const run = registry.getSessionRun(String(parent.id))
  if (run !== undefined && (run.endedAt !== null || run.phase !== 'running')) {
    throw new SpaceStateError('page/forbidden', 'The delegating task is no longer running.')
  }
  const source = run === undefined ? registry.getSessionWorkSet(String(parent.id)) : registry.getRunWorkSet(run.id)
  if (source === undefined || scopeOf(source) !== scopeOf(set)) {
    throw new SpaceStateError('page/forbidden', 'The delegating scope changed; request a new scoped delegation.')
  }
  if (parent.session.header.origin !== 'subagent' && source.aiMemberId === null
    && ctx.get('sessionProjections')?.stateOf(parent.session, 'nativeConversationAuthorization')?.localOwner !== true) {
    throw new SpaceStateError('page/forbidden', 'The delegating conversation no longer has local-owner authorization.')
  }
  assertHelperScope(ctx, registry, parent.session, source)
}
