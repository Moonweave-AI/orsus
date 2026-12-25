/**
 * Memory owner and scope resolution for a Work Session, shared by the memory tools and every-turn memory.
 * @module
 */

import type { Context } from '@moonweaveai/cordis'
import {
  resolveCanonicalMemoryScopes,
  type CanonicalMemoryScopeInput,
  type CanonicalMemoryScopes,
  type MemoryScope,
  type ResidentId,
} from '@moonweaveai/orsus-experimental-memory'
import type { ResidentMemoryLink } from '@moonweaveai/orsus-experimental-resident'
import type { Session } from '@moonweaveai/orsus-session'

/** A Session's memory owner and scopes. */
export interface MemoryCaller {
  /** The bound Resident, otherwise the canonical owner. */
  readonly resident: ResidentId
  /** Whether a Resident owns the Session. */
  readonly isResident: boolean
  readonly sessionId: string
  /** The identity input the scopes were resolved from, reusable for a layered compile. */
  readonly scopeInput: CanonicalMemoryScopeInput
  readonly canonical: CanonicalMemoryScopes
  readonly defaultWriteScope: MemoryScope
}

/**
 * Resolve a Session's memory owner and scopes from its Resident binding and Space.
 * @param ctx - context providing the optional `spaceRoot` and `residents` services.
 * @param link - the optional Resident memory link.
 * @param session - the Session.
 * @returns the owner and the canonical scopes.
 */
export async function resolveMemoryCaller(ctx: Context, link: ResidentMemoryLink | undefined, session: Session): Promise<MemoryCaller> {
  return callerForSession(ctx, session, await link?.residentOf(session.id))
}

/**
 * Resolve automatic memory for a Work Session with no binding or an admitted external resident binding.
 * @param ctx - context providing the optional `spaceRoot` and `residents` services.
 * @param link - resident memory link. Without it, resolve the Session as unbound.
 * @param session - the Session.
 * @returns the owner and scopes, or `undefined` when the resident binding excludes automatic conversation memory.
 */
export async function resolveConversationCaller(
  ctx: Context, link: ResidentMemoryLink | undefined, session: Session,
): Promise<MemoryCaller | undefined> {
  const binding = await link?.conversationBindingOf(session.id)
  if (binding?.kind === 'excluded') return undefined
  return callerForSession(ctx, session, binding?.kind === 'external' ? binding.resident : undefined)
}

function callerForSession(ctx: Context, session: Session, resident: ResidentId | undefined): MemoryCaller {
  const sessionId = String(session.id)
  const spaceRoot: { spaceOfSession(id: string): string | undefined } | undefined = ctx.get('spaceRoot')
  const spaceId = spaceRoot?.spaceOfSession(sessionId)
    ?? (resident === undefined ? undefined : ctx.get('residents')?.get(resident)?.charter.personaPage.spaceId)
  const scopeInput: CanonicalMemoryScopeInput = {
    spaceId,
    residentId: resident,
    sessionId,
    cwd: spaceRoot === undefined ? session.header.cwd : undefined,
  }
  const canonical = resolveCanonicalMemoryScopes(scopeInput)
  return {
    resident: resident ?? canonical.ownerId,
    isResident: resident !== undefined,
    sessionId,
    scopeInput,
    canonical,
    defaultWriteScope: canonical.defaultWriteScope,
  }
}
