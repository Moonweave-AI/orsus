/**
 * Service Provider of `ctx.residentControls` over Resident admission and thread restrictions.
 * @module @moonweaveai/dsh-experimental-resident/src/controls
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession, type ResidentBindingService } from './binding.ts'
import type { SessionId } from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ResidentArchived, ResidentNotFound, ResidentInputInvalid } from './errors.ts'
import { ResidentControlsClosed, ResidentOffboardingFenceConflict, ThreadFreezeStale, ThreadNotFrozen } from './controls-errors.ts'
import type {
  FreezeReceipt, FreezeThreadRequest, OffboardingFenceOwner, ResidentControlService, ThreadFreezeRecord,
} from './controls-types.ts'
import type { residentDomainSpec } from './schema.ts'
import type { ApprovalRef, PrincipalId, ResidentId, ResidentView } from './types.ts'

/** Cancel reason recorded in the `turn/end` of a turn stopped by a freeze. */
export const THREAD_FREEZE_CANCEL_REASON = 'resident-thread-frozen'

/**
 * Test both sources of a Resident admission exclusion.
 * @param domain - Resident's open authoritative domain.
 * @param id - resident whose new work may be blocked.
 * @returns whether an editor or Workforce froze admission.
 */
export function isResidentAdmissionFrozen(domain: Domain<typeof residentDomainSpec>, id: ResidentId): boolean {
  return domain.table('admission_freezes').get(id) !== undefined
    || domain.table('offboarding_admission_fences').get(id) !== undefined
}

/** Dependencies of {@link ResidentControls}. */
export interface ResidentControlsOptions {
  /** Plugin context: reads `agents` to stop a running turn. */
  readonly ctx: Context
  /** The opened `resident` domain, closed by the caller after {@link ResidentControls.dispose}. */
  readonly domain: Domain<typeof residentDomainSpec>
  /** Exact Resident bindings and prepared ancestor headers. */
  readonly bindings: ResidentBindingService
  /** Time source for `frozenAt`. */
  readonly clock: Clock
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Judges an approval against the resident's persona page. */
  readonly verifyEditor: (id: ResidentId, approval: ApprovalRef) => Promise<void>
  /** Keeps the principals that resolvers confirm as human members. */
  readonly authorizedHumans: (principals: readonly PrincipalId[]) => Promise<readonly PrincipalId[]>
  /** Called after a release moved a legacy resident to `active`. */
  readonly activated: (residentId: ResidentId) => void
}

/**
 * Stores thread freezes and stops the running turn of a frozen thread. The enforcement points that refuse
 * new work on a frozen thread live in the thread owner, which reads the same table.
 */
export class ResidentControls implements ResidentControlService {
  private readonly threadQueues = new Map<SessionId, Promise<undefined>>()
  private readonly residentQueues = new Map<ResidentId, Promise<undefined>>()
  private closed = false

  /** @param options - dependencies. */
  constructor(private readonly options: ResidentControlsOptions) {}

  /** Refuse further calls and wait for calls in progress, before the domain closes. */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all([...this.threadQueues.values(), ...this.residentQueues.values()])
  }

  /** @inheritdoc */
  async freezeResident(residentId: ResidentId, reason: string): Promise<void> {
    this.assertOpen()
    if (!reason.trim()) throw new ResidentInputInvalid([{ path: 'reason', message: 'a freeze reason is required' }])
    if (this.options.resident(residentId) === undefined) throw new ResidentNotFound(residentId)
    await this.options.domain.table('admission_freezes').put(residentId, reason)
    await this.drainResident(residentId)
  }

  /** @inheritdoc */
  async fenceOffboarding(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void> {
    this.assertOpen()
    if (this.options.resident(residentId) === undefined) throw new ResidentNotFound(residentId)
    await this.serialized(this.residentQueues, residentId, async () => {
      this.assertOpen()
      await this.options.domain.transaction((tx) => {
        const fences = tx.table('offboarding_admission_fences')
        const current = fences.get(residentId)
        if (current === undefined) fences.put(residentId, owner)
        else if (current !== owner) throw new ResidentOffboardingFenceConflict(residentId)
      })
      await this.drainResident(residentId)
    })
  }

  /** @inheritdoc */
  async releaseOffboardingFence(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void> {
    this.assertOpen()
    await this.serialized(this.residentQueues, residentId, async () => {
      this.assertOpen()
      await this.release(residentId, (tx) => {
        const fences = tx.table('offboarding_admission_fences')
        if (fences.get(residentId) !== owner) return false
        fences.delete(residentId)
        return true
      })
    })
  }

  /**
   * Remove one admission denial. When none remains, a resident the v4 migration left in `probation` or `dormant`
   * because of it becomes `active` in the same transaction.
   * @param residentId - resident being released.
   * @param remove - deletes the denial and reports whether one was removed.
   */
  private async release(
    residentId: ResidentId,
    remove: (tx: Parameters<Parameters<Domain<typeof residentDomainSpec>['transaction']>[0]>[0]) => boolean,
  ): Promise<void> {
    const activated = await this.options.domain.transaction((tx) => {
      if (!remove(tx) || tx.table('admission_freezes').get(residentId) !== undefined
        || tx.table('offboarding_admission_fences').get(residentId) !== undefined) return false
      const residents = tx.table('residents')
      const record = residents.get(residentId)
      if (record?.state !== 'probation' && record?.state !== 'dormant') return false
      residents.put(residentId, { ...record, state: 'active' })
      return true
    })
    if (activated) this.options.activated(residentId)
  }

  private async drainResident(residentId: ResidentId): Promise<void> {
    const agents = this.options.ctx.get('agents')
    const pending: Promise<void>[] = []
    for (const agent of agents?.list() ?? []) {
      const binding = residentBindingForSession(this.options.bindings, agent.session, id => this.options.ctx.get('sessions')?.get(id))
      if (binding?.residentId !== residentId) continue
      agent.cancel({ kind: 'hook', reason: THREAD_FREEZE_CANCEL_REASON }, { keepInbox: true })
      pending.push(agent.whenIdle())
    }
    await Promise.all(pending)
  }

  /** @inheritdoc */
  async releaseResident(residentId: ResidentId, approval: ApprovalRef): Promise<void> {
    this.assertOpen()
    await this.options.verifyEditor(residentId, approval)
    this.assertOpen()
    await this.release(residentId, (tx) => {
      const freezes = tx.table('admission_freezes')
      if (freezes.get(residentId) === undefined) return false
      freezes.delete(residentId)
      return true
    })
  }

  /** @inheritdoc */
  isResidentFrozen(residentId: ResidentId): boolean {
    return isResidentAdmissionFrozen(this.options.domain, residentId)
  }

  /** @inheritdoc */
  async freezeThread(request: FreezeThreadRequest): Promise<FreezeReceipt> {
    this.assertOpen()
    return this.serialized(this.threadQueues, request.sessionId, async () => {
      this.assertOpen()
      const { sessionId, residentId } = request
      const resident = this.options.resident(residentId)
      const thread = this.options.domain.table('resident_thread').get(sessionId)
      if (thread?.residentId !== residentId
        || resident === undefined || resident.state === 'archived') {
        throw new ThreadFreezeStale(sessionId, residentId)
      }
      const existing = this.options.domain.table('thread_freezes').get(sessionId)
      const freeze: ThreadFreezeRecord = existing ?? {
        sessionId,
        residentId,
        topicKey: thread.topicKey,
        reason: request.reason,
        frozenAt: this.options.clock.now().getTime(),
        ...request.incidentId === undefined ? {} : { incidentId: request.incidentId },
      }
      if (existing === undefined) await this.options.domain.table('thread_freezes').put(sessionId, freeze)
      return { freeze, alreadyFrozen: existing !== undefined, turnCancelled: this.stopTurn(sessionId) }
    })
  }

  /** @inheritdoc */
  async releaseThread(sessionId: SessionId, approval: ApprovalRef): Promise<ThreadFreezeRecord> {
    this.assertOpen()
    return this.serialized(this.threadQueues, sessionId, async () => {
      this.assertOpen()
      const freeze = this.options.domain.table('thread_freezes').get(sessionId)
      if (freeze === undefined) throw new ThreadNotFrozen(sessionId)
      await this.options.verifyEditor(freeze.residentId, approval)
      this.assertOpen()
      await this.options.domain.table('thread_freezes').delete(sessionId)
      return freeze
    })
  }

  /** @inheritdoc */
  frozenThreads(residentId: ResidentId): readonly ThreadFreezeRecord[] {
    return [...this.options.domain.table('thread_freezes').entries()]
      .map(([, record]) => record)
      .filter(record => record.residentId === residentId)
      .sort((a, b) => a.frozenAt - b.frozenAt || a.sessionId.localeCompare(b.sessionId))
  }

  /** @inheritdoc */
  isFrozen(sessionId: SessionId): boolean {
    return this.options.domain.table('thread_freezes').get(sessionId) !== undefined
  }

  /** @inheritdoc */
  verifyEditor(residentId: ResidentId, approval: ApprovalRef): Promise<void> {
    return this.options.verifyEditor(residentId, approval)
  }

  /** @inheritdoc */
  authorizedHumans(principals: readonly PrincipalId[]): Promise<readonly PrincipalId[]> {
    return this.options.authorizedHumans(principals)
  }

  /** @inheritdoc */
  async escalationRecipients(residentId: ResidentId): Promise<readonly PrincipalId[]> {
    const resident = this.options.resident(residentId)
    if (resident === undefined) throw new ResidentNotFound(residentId)
    if (resident.state === 'archived') throw new ResidentArchived(residentId, 'receive escalations')
    const humans = resident.charter.escalation.flatMap(member => member.kind === 'human' ? [member.principal] : [])
    return await this.options.authorizedHumans(humans)
  }

  private stopTurn(sessionId: SessionId): boolean {
    const agent = this.options.ctx.get('agents')?.get(sessionId)
    if (agent === undefined) return false
    const running = agent.status === 'running'
    agent.cancel({ kind: 'hook', reason: THREAD_FREEZE_CANCEL_REASON }, {
      keepInbox: true, keepInboxOnDispose: () => this.isFrozen(agent.id),
    })
    return running
  }

  private assertOpen(): void {
    if (this.closed) throw new ResidentControlsClosed()
  }

  /** Run `run` after earlier calls for the same owner settle; a failure reaches only its own caller. */
  private async serialized<K, T>(queues: Map<K, Promise<undefined>>, key: K, run: () => Promise<T>): Promise<T> {
    const result = (queues.get(key) ?? Promise.resolve()).then(run)
    const tail = result.then(() => undefined, (_failure: unknown) => undefined)
    queues.set(key, tail)
    try {
      return await result
    } finally {
      if (queues.get(key) === tail) queues.delete(key)
    }
  }
}
