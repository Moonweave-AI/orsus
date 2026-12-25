/** Resident-owned Session lookup and the durable queue for memory withdrawal requests. */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Service, type Context } from '@moonweaveai/cordis'
import { brandString, type Branded } from '@moonweaveai/orsus-brand'
import { FactId, MemoryError } from '@moonweaveai/orsus-experimental-memory'
import type { MemorySource } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import type { Domain, DomainTransaction } from '@moonweaveai/orsus-storage-domain'
import type { ResidentBindingService } from './binding.ts'
import type { residentDomainSpec, ResidentRecord } from './schema.ts'
import { ResidentId } from './types.ts'

/** Identity of one pending forget request. */
export type ForgetRequestId = Branded<'ForgetRequestId'>

/**
 * Brand an id issued by the forget-request provider.
 * @param id - the provider-issued id.
 * @returns the branded id.
 */
export function ForgetRequestId(id: string): ForgetRequestId {
  return brandString<ForgetRequestId>(id)
}

/** A resident's request to withdraw one of its own facts. */
export interface ForgetRequest {
  readonly resident: ResidentId
  readonly fact: FactId
  readonly reason: string
  /** The tool call that carried the request. */
  readonly source: MemorySource
}

/** One stored forget request with its provider-issued identity. */
export interface PendingForgetRequest extends ForgetRequest {
  readonly id: ForgetRequestId
}

/** Stored and newly submitted forget requests share the same validation. */
export const pendingForgetRequestSchema: z.ZodType<PendingForgetRequest> = z.object({
  id: z.string().min(1).transform(ForgetRequestId),
  resident: z.string().min(1).transform(ResidentId),
  fact: z.string().min(1).transform(FactId),
  reason: z.string().min(1),
  source: z.object({ session: z.string().min(1).transform(SessionId), seq: z.number().int().nonnegative() }),
})

/** Whether the request was recorded by this call or was already pending. */
export type ForgetRequestStatus = 'pending' | 'already-pending'

/** The pending request identity and whether it was newly recorded. */
export interface ForgetReceipt {
  readonly id: ForgetRequestId
  readonly status: ForgetRequestStatus
}

/** Resident binding status for automatic Work Session memory. */
export type ConversationMemoryBinding =
  | { readonly kind: 'unbound' }
  | { readonly kind: 'excluded' }
  | { readonly kind: 'external'; readonly resident: ResidentId }

declare module '@moonweaveai/cordis' {
  interface Context {
    residentMemory: ResidentMemoryLink
  }
}

/** Resident capabilities used by memory tools. */
export abstract class ResidentMemoryLink extends Service {
  constructor(ctx: Context) {
    super(ctx, 'residentMemory')
  }

  /**
   * Resolve the resident that owns a durable resident-thread Session (including an idle-closed Session)
   * or an externally bound Session.
   * @param session - the exact Session id.
   * @returns the resident, or undefined for an unbound Session, fork, or archived resident.
   */
  abstract residentOf(session: SessionId): Promise<ResidentId | undefined>

  /**
   * Resolve an exact binding for automatic Work Session memory. Providers that only report ownership leave
   * all owned Sessions to the resident package.
   * @param session - the exact Session id.
   * @returns `external` for an admitted external binding, `excluded` for resident threads or unavailable owners,
   * or `unbound` for a Session without a binding.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider is closing.
   */
  async conversationBindingOf(session: SessionId): Promise<ConversationMemoryBinding> {
    const resident = await this.residentOf(session)
    return resident === undefined ? { kind: 'unbound' } : { kind: 'excluded' }
  }

  /**
   * Record one pending request per resident and fact for review. Applying an approval owns fact withdrawal.
   * @param request - the resident, fact, reason, and the Session and event that carried the request.
   * @returns the identity of the recorded or already pending request.
   * @throws {MemoryError} `MEMORY_FORBIDDEN` when the Session does not belong to the non-archived resident,
   * `MEMORY_FACT_NOT_FOUND` when the fact is missing, foreign, or inactive, or `MEMORY_INVALID_REQUEST`
   * when this provider is closing or there is no capable memory service.
   */
  abstract requestForget(request: ForgetRequest): Promise<ForgetReceipt>
}

type ResidentDomain = Domain<typeof residentDomainSpec>
type ResidentReads = Pick<DomainTransaction<typeof residentDomainSpec>, 'table'>
  | Pick<ResidentDomain, 'table'>

/** Holds the resident domain open until admitted forget requests finish. */
export class ResidentMemoryProvider extends ResidentMemoryLink {
  private closed = false
  private readonly pending = new Set<Promise<ForgetReceipt>>()

  /**
   * @param ctx - context that owns the registration and resolves the memory service.
   * @param domain - the resident storage domain, owned by the caller.
   * @param boundResidentId - fallback lookup of externally bound Sessions.
   * @param mayAdopt - whether the resident is active and admitted to automatic work memory.
   */
  constructor(
    ctx: Context,
    private readonly domain: ResidentDomain,
    private readonly boundResidentId: ResidentBindingService['boundResidentId'],
    private readonly mayAdopt: (resident: ResidentId) => boolean,
  ) {
    super(ctx)
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async returns failures from the domain as rejections
  async residentOf(session: SessionId): Promise<ResidentId | undefined> {
    this.assertOpen()
    return residentBoundTo(this.domain, session, this.boundResidentId)?.id
  }

  /** @inheritDoc */
  // oxlint-disable-next-line typescript/require-await -- async returns failures from the domain as rejections
  override async conversationBindingOf(session: SessionId): Promise<ConversationMemoryBinding> {
    this.assertOpen()
    if (this.domain.table('resident_thread').get(session) !== undefined) return { kind: 'excluded' }
    const resident = this.boundResidentId(session)
    if (resident === undefined) return { kind: 'unbound' }
    return this.mayAdopt(resident) ? { kind: 'external', resident } : { kind: 'excluded' }
  }

  /** @inheritDoc */
  async requestForget(request: ForgetRequest): Promise<ForgetReceipt> {
    this.assertOpen()
    const owned = pendingForgetRequestSchema.safeParse({ ...request, id: ForgetRequestId(randomUUID()) })
    if (!owned.success) {
      throw new MemoryError('A forget request requires a resident id, fact id, nonempty reason, and valid source event.', 'MEMORY_INVALID_REQUEST')
    }
    const pending = Promise.resolve().then(() => this.record(owned.data))
    this.pending.add(pending)
    try {
      return await pending
    } finally {
      this.pending.delete(pending)
    }
  }

  /** Reject new requests and wait for admitted requests before the owning plugin closes storage. */
  async close(): Promise<void> {
    this.closed = true
    await Promise.allSettled(this.pending)
  }

  private assertOpen(): void {
    if (this.closed) throw new MemoryError('Resident memory is shutting down.', 'MEMORY_INVALID_REQUEST')
  }

  private async record(request: PendingForgetRequest): Promise<ForgetReceipt> {
    verifyOwner(this.domain, request, this.boundResidentId)
    const memory = this.ctx.get('memory')
    if (memory === undefined) throw new MemoryError('Load a memory provider before requesting withdrawal.', 'MEMORY_INVALID_REQUEST')
    if (!await memory.hasCurrentFact(request.resident, request.fact)) {
      throw new MemoryError('No current fact matches this request.', 'MEMORY_FACT_NOT_FOUND', { fact: request.fact })
    }
    return await this.domain.transaction((tx): ForgetReceipt => {
      verifyOwner(tx, request, this.boundResidentId)
      const requests = tx.table('pending_forget_requests')
      const key = JSON.stringify([request.resident, request.fact])
      const pending = requests.get(key)
      if (pending !== undefined) return { id: pending.id, status: 'already-pending' }
      requests.put(key, request)
      return { id: request.id, status: 'pending' }
    })
  }
}

/**
 * Resolve a live resident through the exact stored Session binding, falling back to an external Session binding.
 * @param store - resident domain or an active transaction.
 * @param session - the exact Session id.
 * @param boundResidentId - optional fallback lookup of externally bound Sessions.
 * @returns the bound resident, or undefined if unbound or archived.
 */
export function residentBoundTo(
  store: ResidentReads,
  session: SessionId,
  boundResidentId?: ResidentBindingService['boundResidentId'],
): ResidentRecord | undefined {
  const thread = store.table('resident_thread').get(session)
  const residentId = thread === undefined ? boundResidentId?.(session) : thread.residentId
  if (residentId === undefined) return undefined
  const resident = store.table('residents').get(residentId)
  return resident === undefined || resident.state === 'archived' ? undefined : resident
}

function verifyOwner(
  store: ResidentReads,
  request: ForgetRequest,
  boundResidentId?: ResidentBindingService['boundResidentId'],
): void {
  if (residentBoundTo(store, request.source.session, boundResidentId)?.id !== request.resident) {
    throw new MemoryError('This Session cannot request withdrawal for that resident.', 'MEMORY_FORBIDDEN')
  }
}
