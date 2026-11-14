/** Host lookup of durable resident Session ownership for authorization. */

import type { Session, SessionId } from '@moonweaveai/dsh-session'
import type { ResidentId } from './types.ts'

/** Read the exact stored resident thread binding. */
export interface ResidentBindingService {
  /**
   * Read the binding independently of the resident's current state or presence.
   * @param session - trusted Session id. Forks and parent Sessions are never followed.
   * @returns the recorded resident id, or undefined when the Session has no thread binding.
   */
  boundResidentId(session: SessionId): ResidentId | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Durable resident Session ownership for Host authorization. */
    residentBindings: ResidentBindingService
  }
}

/**
 * Resolve the nearest bound Session in a live parent chain without widening exact binding writes.
 * @param bindings - durable exact binding reader.
 * @param session - calling Session.
 * @param getSession - live Session reader for parent identities.
 * @returns the bound Session and resident, or undefined for an ordinary Session chain.
 * @throws when a parent is unavailable or the chain is cyclic; callers must refuse authorization.
 */
export function residentBindingForSession(
  bindings: ResidentBindingService,
  session: Session,
  getSession: (id: SessionId) => Session | undefined,
): { sessionId: SessionId; residentId: ResidentId } | undefined {
  const visited = new Set<SessionId>()
  let current = session
  while (!visited.has(current.id)) {
    visited.add(current.id)
    const residentId = bindings.boundResidentId(current.id)
    if (residentId !== undefined) return { sessionId: current.id, residentId }
    const parentId = current.header.parentSession
    if (parentId === undefined) return undefined
    const parent = getSession(parentId)
    if (parent === undefined) throw new Error(`Resident authority parent '${parentId}' is unavailable.`)
    current = parent
  }
  throw new Error('Resident authority parent chain is cyclic.')
}
