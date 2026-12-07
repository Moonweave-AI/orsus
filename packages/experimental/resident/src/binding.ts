/** Host lookup of durable resident Session ownership for authorization. */

import type { Session, SessionHeader, SessionId } from '@moonweaveai/cantilune-session'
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
  /**
   * Register an external Session-to-Resident binding (such as a Work Session bound by `workspace-comms`).
   * Resident thread bindings always take precedence over external bindings.
   * @param session - product Session id.
   * @param resident - bound Resident id.
   * @returns disposer that removes this external binding.
   */
  registerSessionBinding?(session: SessionId, resident: ResidentId): () => void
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

/**
 * Resolve the resident of a Session that is not live, from its stored header and its ancestors' headers.
 * @param bindings - durable exact binding reader.
 * @param sessionId - Session to resolve.
 * @param readHeader - live or stored Session header lookup.
 * @returns the resident, or undefined when the Session is not stored or no Session in its chain is bound.
 * @throws when a parent of a stored Session is unavailable or the chain is cyclic or exceeds the walk limit.
 */
export async function storedResidentOf(
  bindings: ResidentBindingService,
  sessionId: SessionId,
  readHeader: (id: SessionId) => Promise<SessionHeader | undefined>,
): Promise<ResidentId | undefined> {
  const visited = new Set<SessionId>()
  let header = await readHeader(sessionId)
  while (header !== undefined) {
    visit(visited, header.id)
    const residentId = bindings.boundResidentId(header.id)
    if (residentId !== undefined) return residentId
    const parentId = header.parentSession
    if (parentId === undefined) return undefined
    checkParent(visited, parentId)
    header = verifyParent(parentId, await readHeader(parentId))
  }
  return undefined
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
  private readonly externalBindings = new Map<SessionId, ResidentId>()

  /**
   * @param threadResidentId - live lookup of exact durable resident thread bindings.
   * @param readParent - live or stored immutable Session header lookup.
   */
  constructor(
    private readonly threadResidentId: ResidentBindingService['boundResidentId'],
    private readonly readParent: (id: SessionId, signal: AbortSignal) => Promise<SessionHeader | undefined>,
  ) {}

  /** @inheritdoc */
  readonly boundResidentId = (session: SessionId): ResidentId | undefined => (
    this.threadResidentId(session) ?? this.externalBindings.get(session)
  )

  /** @inheritdoc */
  registerSessionBinding(session: SessionId, resident: ResidentId): () => void {
    this.externalBindings.set(session, resident)
    return () => {
      if (this.externalBindings.get(session) === resident) {
        this.externalBindings.delete(session)
      }
    }
  }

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
