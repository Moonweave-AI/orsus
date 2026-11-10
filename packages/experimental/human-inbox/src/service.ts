/**
 * Provider of `ctx.humanInbox`: durable items, the append-only audit log, expiry, and approval waiters.
 * @module @moonweaveai/dsh-experimental-human-inbox/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import type { ApprovalOutcome } from '@moonweaveai/dsh-user-approval/types'
import {
  InboxClosed, InboxDecisionForbidden, InboxDecisionInvalid, InboxItemInvalid, InboxItemNotFound,
  InboxItemNotOpen, InboxUrgencyRejected,
} from './errors.ts'
import { auditKey } from './schema.ts'
import type { inboxAuditDomainSpec, inboxItemDomainSpec } from './schema.ts'
import { DECISION_KINDS, InboxItemId } from './types.ts'
import type {
  HumanInboxService, InboxAuditActor, InboxAuditAction, InboxAuditEntry, InboxChange, InboxChangeListener,
  InboxDecision, InboxItem, InboxItemState, InboxPage, InboxPageResult, MemberRef, NewInboxItem, PrincipalId,
} from './types.ts'

/** Options of {@link HumanInboxProvider}. */
export interface HumanInboxProviderOptions {
  /** Time source for timestamps, expiry, and the sweep timer. */
  readonly clock: Clock
  /** Phrases (matched case-insensitively) that make `post` reject an `approval` item (ADV-09). */
  readonly urgencyPhrases: readonly string[]
  /** Seconds between expiry sweeps. */
  readonly expirySweepSeconds: number
}

/** How a final item state answers a waiting approval request; anything but a human approval fails closed. */
const OUTCOME_OF_STATE: Readonly<Record<InboxItemState, ApprovalOutcome>> = {
  open: 'unavailable',
  approved: 'allowed-once',
  rejected: 'rejected',
  done: 'rejected',
  expired: 'rejected',
}

/** Stores inbox items and audit entries in two storage domains, applying one change at a time. */
export class HumanInboxProvider implements HumanInboxService {
  private readonly listeners = new Set<InboxChangeListener>()
  private readonly waiters = new Set<{ readonly id: InboxItemId; readonly resolve: (outcome: ApprovalOutcome) => void }>()
  private readonly sweepTimer: TimerHandle
  private tail: Promise<unknown> = Promise.resolve()
  private lastSeq: number
  private closed = false

  /**
   * @param ctx - context used for logging listener failures.
   * @param itemDomain - open `inbox_item` domain, owned by the caller.
   * @param auditDomain - open `inbox_audit` domain, owned by the caller.
   * @param options - clock, urgency phrases, and sweep interval.
   */
  constructor(
    private readonly ctx: Context,
    private readonly itemDomain: Domain<typeof inboxItemDomainSpec>,
    private readonly auditDomain: Domain<typeof inboxAuditDomainSpec>,
    private readonly options: HumanInboxProviderOptions,
  ) {
    this.lastSeq = auditDomain.table('entries').size
    this.sweepTimer = options.clock.setInterval(
      () => this.expireDue().catch((error: unknown) => {
        this.ctx.logger.warn(`human-inbox: expiry sweep failed: ${String(error)}`)
      }),
      options.expirySweepSeconds * 1000,
    )
  }

  /** @inheritDoc */
  post(item: NewInboxItem): Promise<InboxItem> {
    const input = structuredClone(item)
    return this.serial(async () => {
      const now = this.options.clock.now().getTime()
      this.validate(input, now)
      const stored: InboxItem = {
        id: InboxItemId(randomUUID()),
        kind: input.kind,
        to: input.to,
        from: input.from,
        title: input.title,
        body: input.body,
        basis: input.basis ?? {},
        section: input.section ?? input.kind,
        state: 'open',
        createdAt: now,
        ...input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt },
      }
      await this.appendAudit(stored.id, 'posted', input.from, now)
      await this.itemDomain.table('items').put(stored.id, stored)
      this.notify({ type: 'posted', item: stored })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  decide(id: InboxItemId, decision: InboxDecision, actor: MemberRef, note?: string): Promise<InboxItem> {
    const decider = structuredClone(actor)
    return this.serial(async () => {
      const item = this.itemDomain.table('items').get(id)
      if (item === undefined) throw new InboxItemNotFound(id)
      if (decider.kind !== 'human' || !item.to.includes(decider.principal)) throw new InboxDecisionForbidden(id)
      const now = this.options.clock.now().getTime()
      if (item.state === 'open' && item.expiresAt !== undefined && item.expiresAt <= now) {
        await this.settle(item, 'expired', { kind: 'system' }, now, 'expired before it was decided')
        throw new InboxItemNotOpen(id, 'expired')
      }
      if (item.state !== 'open') throw new InboxItemNotOpen(id, item.state)
      if (DECISION_KINDS.includes(item.kind) === (decision === 'done')) throw new InboxDecisionInvalid(id, decision)
      return structuredClone(await this.settle(item, decision, decider, now, note))
    })
  }

  /** @inheritDoc */
  get(id: InboxItemId): InboxItem | undefined {
    return structuredClone(this.itemDomain.table('items').get(id))
  }

  /** @inheritDoc */
  list(principal: PrincipalId, section: string | undefined, page: InboxPage): InboxPageResult {
    const matching = [...this.itemDomain.table('items').entries()]
      .map(([, item]) => item)
      .filter(item => item.to.includes(principal)
        && (section === undefined || item.section === section)
        && (page.states === undefined || page.states.includes(item.state)))
      .sort((a, b) => b.createdAt - a.createdAt)
    const offset = page.offset ?? 0
    return { items: structuredClone(matching.slice(offset, offset + page.limit)), total: matching.length }
  }

  /** @inheritDoc */
  audit(id: InboxItemId): readonly InboxAuditEntry[] {
    return structuredClone([...this.auditDomain.table('entries').entries()]
      .map(([, entry]) => entry).filter(entry => entry.itemId === id))
  }

  /** @inheritDoc */
  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Wait until an item is settled. Used by the approval answerer.
   * @param id - the item to wait for.
   * @param signal - when aborted, the wait resolves `cancelled` and the item expires with a system audit entry.
   * @returns `allowed-once` for an approval; `rejected` for a rejection or expiry; `unavailable` when the inbox shuts down first.
   */
  awaitOutcome(id: InboxItemId, signal?: AbortSignal): Promise<ApprovalOutcome> {
    if (this.closed) return Promise.resolve('unavailable')
    if (signal?.aborted) return this.cancelApproval(id).then(() => 'cancelled')
    const item = this.itemDomain.table('items').get(id)
    if (item !== undefined && item.state !== 'open') return Promise.resolve(OUTCOME_OF_STATE[item.state])
    return new Promise<ApprovalOutcome>((resolve) => {
      const waiter = {
        id,
        resolve: (outcome: ApprovalOutcome): void => {
          this.waiters.delete(waiter)
          signal?.removeEventListener('abort', onAbort)
          resolve(outcome)
        },
      }
      const onAbort = (): void => {
        waiter.resolve('cancelled')
        void this.cancelApproval(id)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.add(waiter)
    })
  }

  private async cancelApproval(id: InboxItemId): Promise<void> {
    try {
      await this.expireOne(id, 'approval request was cancelled')
    } catch (error) {
      this.ctx.logger.warn(`human-inbox: closing cancelled approval '${id}' failed: ${String(error)}`)
    }
  }

  /** Expire every open item whose `expiresAt` has passed; also runs on the sweep timer. */
  expireDue(): Promise<void> {
    return this.serial(async () => {
      const now = this.options.clock.now().getTime()
      for (const [, item] of this.itemDomain.table('items').entries()) {
        if (item.state === 'open' && item.expiresAt !== undefined && item.expiresAt <= now) {
          await this.settle(item, 'expired', { kind: 'system' }, now, 'expired')
        }
      }
    })
  }

  /** Stop the sweep, refuse further changes, wait for running changes, and fail open approval waits closed. */
  async close(): Promise<void> {
    this.closed = true
    this.options.clock.clearInterval(this.sweepTimer)
    await this.tail
    for (const waiter of [...this.waiters]) waiter.resolve('unavailable')
  }

  private expireOne(id: InboxItemId, note: string): Promise<void> {
    return this.serial(async () => {
      const item = this.itemDomain.table('items').get(id)
      if (item?.state === 'open') {
        await this.settle(item, 'expired', { kind: 'system' }, this.options.clock.now().getTime(), note)
      }
    })
  }

  private validate(item: NewInboxItem, now: number): void {
    if (item.to.length === 0 || item.to.some(principal => principal.length === 0)) {
      throw new InboxItemInvalid('it needs at least one recipient')
    }
    if (item.title.trim().length === 0) throw new InboxItemInvalid('its title is empty')
    if (item.expiresAt !== undefined && !(item.expiresAt > now)) throw new InboxItemInvalid('it expires in the past')
    if (item.kind === 'approval') {
      const text = `${item.title}\n${item.body}`.toLowerCase()
      const phrase = this.options.urgencyPhrases.find(candidate => text.includes(candidate.toLowerCase()))
      if (phrase !== undefined) throw new InboxUrgencyRejected(phrase)
    }
  }

  /** Append the audit entry first so that a stored decision never lacks its audit entry. */
  private async settle(
    item: InboxItem,
    state: Exclude<InboxItemState, 'open'>,
    actor: InboxAuditActor,
    at: number,
    note: string | undefined,
  ): Promise<InboxItem> {
    await this.appendAudit(item.id, state, actor, at, note)
    const settled: InboxItem = { ...item, state }
    await this.itemDomain.table('items').put(item.id, settled)
    for (const waiter of [...this.waiters]) {
      if (waiter.id === item.id) waiter.resolve(OUTCOME_OF_STATE[state])
    }
    this.notify({ type: state === 'expired' ? 'expired' : 'decided', item: settled })
    return settled
  }

  private async appendAudit(
    itemId: InboxItemId,
    action: InboxAuditAction,
    actor: InboxAuditActor,
    at: number,
    note?: string,
  ): Promise<void> {
    const seq = this.lastSeq + 1
    const entry: InboxAuditEntry = { seq, itemId, action, actor, at, ...note === undefined ? {} : { note } }
    await this.auditDomain.table('entries').put(auditKey(seq), entry)
    this.lastSeq = seq
  }

  private notify(change: InboxChange): void {
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(change))
      } catch (error) {
        this.ctx.logger.warn(`human-inbox: change listener failed: ${String(error)}`)
      }
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new InboxClosed())
    const run = this.tail.then(work)
    this.tail = run.catch(() => undefined)
    return run
  }
}
