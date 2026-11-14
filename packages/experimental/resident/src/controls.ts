/**
 * Service Provider of `ctx.residentControls` over the `thread_freezes` table of the `resident` domain.
 * @module @moonweaveai/dsh-experimental-resident/src/controls
 */

import type { Context } from '@moonweaveai/cordis'
import { residentBindingForSession } from './binding.ts'
import type { SessionId } from '@moonweaveai/dsh-session'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { ResidentArchived, ResidentNotFound, ResidentInputInvalid } from './errors.ts'
import { ResidentControlsClosed, ThreadFreezeStale, ThreadNotFrozen } from './controls-errors.ts'
import type { FreezeReceipt, FreezeThreadRequest, ResidentControlService, ThreadFreezeRecord } from './controls-types.ts'
import type { residentDomainSpec } from './schema.ts'
import type { ApprovalRef, PrincipalId, ResidentId, ResidentView } from './types.ts'

/** Cancel reason recorded in the `turn/end` of a turn stopped by a freeze. */
export const THREAD_FREEZE_CANCEL_REASON = 'resident-thread-frozen'

/** Dependencies of {@link ResidentControls}. */
export interface ResidentControlsOptions {
  /** Plugin context: reads `agents` to stop a running turn. */
  readonly ctx: Context
  /** The opened `resident` domain, closed by the caller after {@link ResidentControls.dispose}. */
  readonly domain: Domain<typeof residentDomainSpec>
  /** Time source for `frozenAt`. */
  readonly clock: Clock
  /** Reads the current view of a resident. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Judges an approval against the resident's persona page. */
  readonly verifyEditor: (id: ResidentId, approval: ApprovalRef) => Promise<void>
  /** Keeps the principals that resolvers confirm as human members. */
  readonly authorizedHumans: (principals: readonly PrincipalId[]) => Promise<readonly PrincipalId[]>
}

/**
 * Stores thread freezes and stops the running turn of a frozen thread. The enforcement points that refuse
 * new work on a frozen thread live in the thread owner, which reads the same table.
 */
export class ResidentControls implements ResidentControlService {
  private readonly queues = new Map<SessionId, Promise<undefined>>()
  private closed = false

  /** @param options - dependencies. */
  constructor(private readonly options: ResidentControlsOptions) {}

  /** Refuse further calls and wait for calls in progress, before the domain closes. */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all(this.queues.values())
  }

  /** @inheritdoc */
  async freezeResident(residentId: ResidentId, reason: string): Promise<void> {
    this.assertOpen()
    if (!reason.trim()) throw new ResidentInputInvalid([{ path: 'reason', message: 'a freeze reason is required' }])
    if (this.options.resident(residentId) === undefined) throw new ResidentNotFound(residentId)
    await this.options.domain.table('admission_freezes').put(residentId, reason)
    const agents = this.options.ctx.get('agents')
    const pending: Promise<void>[] = []
    for (const agent of agents?.list() ?? []) {
      const binding = residentBindingForSession({
        boundResidentId: id => this.options.domain.table('resident_thread').get(id)?.residentId,
      }, agent.session, id => this.options.ctx.get('sessions')?.get(id))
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
    await this.options.domain.table('admission_freezes').delete(residentId)
  }

  /** @inheritdoc */
  isResidentFrozen(residentId: ResidentId): boolean {
    return this.options.domain.table('admission_freezes').get(residentId) !== undefined
  }

  /** @inheritdoc */
  async freezeThread(request: FreezeThreadRequest): Promise<FreezeReceipt> {
    this.assertOpen()
    return this.serialized(request.sessionId, async () => {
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
    return this.serialized(sessionId, async () => {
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

  /** Run `run` after earlier calls for the same Session settle; a failure reaches only its own caller. */
  private async serialized<T>(key: SessionId, run: () => Promise<T>): Promise<T> {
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
