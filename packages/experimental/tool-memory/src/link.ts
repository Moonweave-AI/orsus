/**
 * Service Definition of `ctx.residentMemory`: what the memory tools need from the resident package, namely which
 * resident a Session belongs to and where a forget request is recorded.
 */

import { Context, Service } from '@moonweaveai/cordis'
import { brandString, type Branded } from '@moonweaveai/dsh-brand'
import type { FactId, MemorySource, ResidentId } from '@moonweaveai/dsh-experimental-memory'
import type { SessionId } from '@moonweaveai/dsh-session/types'

/** Identity of one forget request, issued by the provider. */
export type ForgetRequestId = Branded<'ForgetRequestId'>

/**
 * Brand a forget request id issued by a provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as a forget request identity.
 */
export function ForgetRequestId(id: string): ForgetRequestId {
  return brandString<ForgetRequestId>(id)
}

/** A resident's request to withdraw one of its facts. */
export interface ForgetRequest {
  readonly resident: ResidentId
  readonly fact: FactId
  /** Why the fact should be withdrawn, as written by the resident. */
  readonly reason: string
  /** The `tool/call` event of the calling Session that carried the request. */
  readonly source: MemorySource
}

/**
 * Whether a request was newly recorded.
 *
 * - `pending`: recorded now; the fact stays recallable until a reviewer acts.
 * - `already-pending`: an earlier request for the same fact is still waiting; nothing new was recorded.
 */
export type ForgetRequestStatus = 'pending' | 'already-pending'

/** What the provider recorded for one {@link ForgetRequest}. */
export interface ForgetReceipt {
  readonly id: ForgetRequestId
  readonly status: ForgetRequestStatus
}

declare module '@moonweaveai/cordis' {
  interface Context {
    residentMemory: ResidentMemoryLink
  }
}

/**
 * Abstract bridge between the memory tools and the resident package. The resident package subclasses it, implements
 * both methods, and loads the subclass as a plugin; it registers as `ctx.residentMemory` (one provider per context).
 *
 * Implementations must honor these semantics:
 * - {@link residentOf} answers only for a Session that a resident thread owns. A fork of such a Session is not owned.
 * - {@link requestForget} never invalidates a fact. It records one pending request per (resident, fact) and reports a
 *   repeat as `already-pending`. The request stays recorded until a reviewer acts on it.
 */
export abstract class ResidentMemoryLink extends Service {
  constructor(ctx: Context) {
    super(ctx, 'residentMemory')
  }

  /**
   * Find the resident that owns a Session.
   * @param session - the calling Session.
   * @returns the resident, or undefined when no resident thread owns the Session.
   */
  abstract residentOf(session: SessionId): Promise<ResidentId | undefined>

  /**
   * Record a pending request to withdraw a fact.
   * @param request - the resident, the fact, the reason, and the `tool/call` event that carried the request.
   * @returns the identity of the recorded or already pending request.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is unknown, `MEMORY_FORBIDDEN` when it belongs to
   * another resident, or `MEMORY_FACT_ALREADY_INVALID` when it no longer holds; nothing is recorded.
   */
  abstract requestForget(request: ForgetRequest): Promise<ForgetReceipt>
}
