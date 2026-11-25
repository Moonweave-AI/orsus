/** Host lookup of durable resident Session ownership for authorization. */

import type { Session, SessionHeader, SessionId } from '@moonweaveai/dsh-session'
import type { ResidentId } from './types.ts'

const MAX_ANCESTORS = 128

/** Read the exact stored resident thread binding. */
export interface ResidentBindingService {
  /**
   * Read the binding independently of the resident's current state or presence.
   * @param session - trusted Session id. Forks and parent Sessions are never followed.
   * @returns the recorded resident id, or undefined when the Session has no thread binding.
   */
  boundResidentId(session: SessionId): ResidentId | undefined
  /**
   * Read an immutable parent header prepared for this exact Session lifecycle.
   * @param session - the descendant whose access preparation owns the evidence.
   * @param parentId - ancestor identity requested by the authority walk.
   * @returns the previously validated header, if available.
   */
  preparedParent?(session: Session, parentId: SessionId): SessionHeader | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Durable resident Session ownership for Host authorization. */
    residentBindings: ResidentBindingService
  }
}

/**
 * Resolve the nearest bound Session through live or prepared immutable headers.
 * @param bindings - durable exact binding reader.
 * @param session - calling Session.
 * @param getSession - live Session reader for parent identities.
 * @returns the bound Session and resident, or undefined for an ordinary Session chain.
 * @throws when a parent is unavailable or the chain is cyclic or exceeds the authority walk limit.
 */
export function residentBindingForSession(
  bindings: ResidentBindingService,
  session: Session,
  getSession: (id: SessionId) => Session | undefined,
): { sessionId: SessionId; residentId: ResidentId } | undefined {
  const visited = new Set<SessionId>()
  let header = session.header
  while (true) {
    visit(visited, header.id)
    const residentId = bindings.boundResidentId(header.id)
    if (residentId !== undefined) return { sessionId: header.id, residentId }
    const parentId = header.parentSession
    if (parentId === undefined) return undefined
    checkParent(visited, parentId)
    header = verifyParent(parentId, getSession(parentId)?.header ?? bindings.preparedParent?.(session, parentId))
  }
}

function visit(visited: Set<SessionId>, id: SessionId): void {
  checkParent(visited, id)
  visited.add(id)
}

function checkParent(visited: ReadonlySet<SessionId>, id: SessionId): void {
  if (visited.has(id)) throw new Error('Resident authority parent chain is cyclic.')
  if (visited.size > MAX_ANCESTORS) throw new Error('Resident authority parent chain exceeds the traversal limit.')
}

function verifyParent(id: SessionId, parent: SessionHeader | undefined): SessionHeader {
  if (parent?.id !== id) throw new Error(`Resident authority parent '${id}' is unavailable.`)
  return parent
}

/** Resident's exact binding lookup and read-only per-lifecycle parent evidence. */
export class ResidentSessionAncestry implements ResidentBindingService {
  private readonly parents = new WeakMap<Session, ReadonlyMap<SessionId, SessionHeader>>()

  /**
   * @param boundResidentId - live lookup of exact durable resident bindings.
   * @param readParent - live or stored immutable Session header lookup.
   */
  constructor(
    readonly boundResidentId: ResidentBindingService['boundResidentId'],
    private readonly readParent: (id: SessionId, signal: AbortSignal) => Promise<SessionHeader | undefined>,
  ) {}

  /**
   * Read an Agent's cold ancestry before its synchronous Session access checks.
   * @param session - exact unpublished Session instance that owns these headers.
   * @param signal - cancellation propagated to every read.
   * @returns once the chain is complete, or rejects without retaining partial evidence.
   */
  async prepare(session: Session, signal: AbortSignal): Promise<void> {
    if (session.header.parentSession === undefined || this.boundResidentId(session.id) !== undefined) return
    const visited = new Set<SessionId>()
    const parents = new Map<SessionId, SessionHeader>()
    let header = session.header
    while (true) {
      signal.throwIfAborted()
      visit(visited, header.id)
      const parentId = header.parentSession
      if (parentId === undefined || this.boundResidentId(header.id) !== undefined) break
      checkParent(visited, parentId)
      header = verifyParent(parentId, await this.readParent(parentId, signal))
      parents.set(parentId, header)
    }
    this.parents.set(session, parents)
  }

  /** @inheritdoc */
  preparedParent(session: Session, parentId: SessionId): SessionHeader | undefined {
    return this.parents.get(session)?.get(parentId)
  }
}
