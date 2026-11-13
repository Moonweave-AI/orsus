/**
 * Service Provider of `ctx.autonomyCaps` over the `autonomy_cap` storage domain.
 * @module @moonweaveai/dsh-experimental-autonomy/caps
 */

import type { SessionId } from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type { ApprovalRef, ResidentId, ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { AutonomyCapsClosed, AutonomyCapStale, AutonomyNotCapped } from './errors.ts'
import type { autonomyCapDomainSpec } from './caps-schema.ts'
import type { AutonomyCapReceipt, AutonomyCapRecord, AutonomyCapService, LowerAutonomyRequest } from './caps-types.ts'

/** Dependencies of {@link AutonomyCaps}. */
export interface AutonomyCapsOptions {
  /** The opened `autonomy_cap` domain, closed by the caller after {@link AutonomyCaps.dispose}. */
  readonly domain: Domain<typeof autonomyCapDomainSpec>
  /** Time source for `cappedAt`. */
  readonly clock: Clock
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Reads the exact durable resident binding of a Session. */
  readonly boundResident: (session: SessionId) => ResidentId | undefined
  /** Judges an approval against the resident's persona page. */
  readonly verifyEditor: (id: ResidentId, approval: ApprovalRef) => Promise<void>
}

/** Stores caps; {@link AutonomyServiceImpl} reads them at every evaluation. */
export class AutonomyCaps implements AutonomyCapService {
  private readonly queues = new Map<ResidentId, Promise<undefined>>()
  private closed = false

  /** @param options - dependencies. */
  constructor(private readonly options: AutonomyCapsOptions) {}

  /** Refuse further changes and wait for changes in progress, before the domain closes. */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all(this.queues.values())
  }

  /** @inheritdoc */
  async lower(request: LowerAutonomyRequest): Promise<AutonomyCapReceipt> {
    this.assertOpen()
    return this.serialized(request.residentId, async () => {
      this.assertOpen()
      const { residentId, sessionId } = request
      const resident = this.options.resident(residentId)
      if (this.options.boundResident(sessionId) !== residentId || resident === undefined || resident.state === 'archived') {
        throw new AutonomyCapStale(residentId, sessionId)
      }
      const existing = this.options.domain.table('autonomy_caps').get(residentId)
      if (existing !== undefined) return { cap: existing, alreadyCapped: true }
      const cap: AutonomyCapRecord = {
        residentId,
        level: 1,
        reason: request.reason,
        cappedAt: this.options.clock.now().getTime(),
        observedSession: sessionId,
        ...request.incidentId === undefined ? {} : { incidentId: request.incidentId },
      }
      await this.options.domain.table('autonomy_caps').put(residentId, cap)
      return { cap, alreadyCapped: false }
    })
  }

  /** @inheritdoc */
  async release(residentId: ResidentId, approval: ApprovalRef): Promise<AutonomyCapRecord> {
    this.assertOpen()
    return this.serialized(residentId, async () => {
      this.assertOpen()
      const cap = this.options.domain.table('autonomy_caps').get(residentId)
      if (cap === undefined) throw new AutonomyNotCapped(residentId)
      await this.options.verifyEditor(residentId, approval)
      this.assertOpen()
      await this.options.domain.table('autonomy_caps').delete(residentId)
      return cap
    })
  }

  /** @inheritdoc */
  capOf(residentId: ResidentId): AutonomyCapRecord | undefined {
    return this.options.domain.table('autonomy_caps').get(residentId)
  }

  private assertOpen(): void {
    if (this.closed) throw new AutonomyCapsClosed()
  }

  /** Run `run` after earlier calls for the same resident settle; a failure reaches only its own caller. */
  private async serialized<T>(key: ResidentId, run: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(run)
    const tail = result.then(() => undefined, (_failure: unknown) => undefined)
    this.queues.set(key, tail)
    try {
      return await result
    } finally {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    }
  }
}
