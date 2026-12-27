/**
 * Provider of `ctx.humanInbox`: durable items, the append-only audit log, expiry, and approval waiters.
 * @module @moonweaveai/orsus-experimental-human-inbox/service
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { Domain, DomainTransaction } from '@moonweaveai/orsus-storage-domain'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import {
  InboxClosed, InboxDecisionForbidden, InboxDecisionInvalid, InboxItemInvalid, InboxItemNotFound,
  InboxItemNotOpen, InboxQuestionClosed, InboxReopenInvalid, InboxUrgencyRejected,
} from './errors.ts'
import { originatingSessionIdOf } from './decision-note.ts'
import { argumentsHashOf } from './continuation.ts'
import { appendAuditRecord, assertAuditRecord, pruneAuditRecords, redactAuditRecord, selectAuditRecords } from './audit-stream.ts'
import { auditKey, inboxItemSchema } from './schema.ts'
import type { inboxItemDomainSpec } from './schema.ts'
import { DECISION_KINDS, InboxItemId, continuationStateOf, isGovernedApproval, isInboxUnread, isPersonalAcknowledgement, needsOneTimeDecision } from './types.ts'
import type {
  InboxToolCall,
  AuditAppendOptions, AuditStreamQuery, AuditStreamRecord, AuditStreamService, ComputerActApprovalPayload, NewAuditStreamRecord,
  ContinuationQuery, HumanInboxService, InboxAction, InboxApprovalOwner, InboxApproverPolicy, InboxAuditAction,
  InboxAuditActor, InboxAuditEntry,
  InboxChange, InboxChangeListener, InboxDecision, InboxDecisionScope, InboxItemKind, InboxRisk, HumanInboxItem,
  InboxItemState, InboxPage, InboxPageResult, InboxRecipientRouter,
  MemberRef, NewInboxItem, NewSystemAlert, PrincipalId,
  SystemAlertReceipt, ToolApprovalClaim, ToolApprovalDetail, ToolSuspension,
} from './types.ts'

/** Options of {@link HumanInboxProvider}. */
export interface HumanInboxProviderOptions {
  /** Time source for timestamps, expiry, and the sweep timer. */
  readonly clock: Clock
  /** Phrases (matched case-insensitively) that make `post` reject an `approval` item (ADV-09). */
  readonly urgencyPhrases: readonly string[]
  /** Seconds between expiry sweeps. */
  readonly expirySweepSeconds: number
  /** Milliseconds an approved continuation stays usable before it closes unused after the decision. */
  readonly continuationGrantMs: number
  /** Records an `audit` read returns when its query sets no `limit`. */
  readonly auditPageSize: number
  /** Absolute paths inside environments; text naming a path under one is not a Host path. */
  readonly environmentPathRoots: readonly string[]
  /** Milliseconds a stream record is kept before the sweep removes it; undefined keeps every record. */
  readonly auditRetentionMs?: number | undefined
  /** Derives the risk note of a tool approval from the call's Session sandbox policy; `undefined` when none applies. */
  readonly riskOf: (sessionId: SessionId) => InboxRisk | undefined
  /**
   * Delivers the decider's note to the agent that authored a decided item, as a logged `agent.inject()`.
   * A rejection is logged and does not affect the decision.
   */
  readonly deliverNote: (item: HumanInboxItem, note: string) => Promise<void>
}

/** How a final item state answers a waiting approval request; anything but a human approval fails closed. */
const OUTCOME_OF_STATE: Readonly<Record<InboxItemState, ApprovalOutcome>> = {
  open: 'unavailable',
  approved: 'allowed-once',
  rejected: 'rejected',
  done: 'rejected',
  expired: 'rejected',
}

/** Author recorded on a system alert: the source service, in the member form that every item carries. */
const SYSTEM_AUTHOR = (source: string): MemberRef => ({ kind: 'agent', resident: ResidentId(source) })

/** Audit note of a tool approval whose waiting call belonged to an earlier Host process. */
const ORPHANED_APPROVAL = 'the waiting tool call ended with the previous Host process'

interface DescribedApproval {
  readonly detail: ToolApprovalDetail
  posting?: boolean
  itemId?: InboxItemId
}

/** Normalize an optional Space identifier, dropping blank strings. */
function normalizedSpaceId(spaceId: string | undefined): string | undefined {
  if (spaceId === undefined) return undefined
  const trimmed = spaceId.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** The optional structured payload fields of a new item, without the absent ones. */
function payloadOf(
  item: NewInboxItem,
): Partial<Pick<HumanInboxItem, 'risk' | 'draft' | 'question' | 'review' | 'actions' | 'mirrored' | 'computerAct' | 'activity' | 'askedBy' | 'request'>> {
  return {
    ...item.risk === undefined ? {} : { risk: item.risk },
    ...item.draft === undefined ? {} : { draft: item.draft },
    ...item.question === undefined ? {} : { question: item.question },
    ...item.review === undefined ? {} : { review: item.review },
    ...item.actions === undefined ? {} : { actions: item.actions },
    ...item.mirrored === undefined ? {} : { mirrored: item.mirrored },
    ...item.computerAct === undefined ? {} : { computerAct: item.computerAct },
    ...item.activity === undefined ? {} : { activity: item.activity },
    ...item.askedBy === undefined ? {} : { askedBy: item.askedBy },
    ...item.request === undefined ? {} : { request: item.request },
    ...item.wording === undefined ? {} : { wording: item.wording },
  }
}

function callKey(session: string, call: string): string {
  return JSON.stringify([session, call])
}

/** Allowed spelling of a system alert source. */
const SYSTEM_SOURCE = /^[a-z][a-z0-9-]*$/

/**
 * Fold text so that padding, line breaks, invisible format characters, fullwidth forms, and case cannot hide a phrase.
 * @param text - title, body, or configured phrase.
 * @returns lower-case NFKC text without format characters and with one space per whitespace run.
 */
function comparable(text: string): string {
  return text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').toLowerCase()
}

/** Stores inbox items and audit entries atomically, publishing changes after commit. */
export class HumanInboxProvider implements HumanInboxService {
  /** Configured pressure phrases; callers receive a copy and cannot change inbox policy. */
  get urgencyPhrases(): readonly string[] {
    return this.urgencyMatchers.map(({ original }) => original)
  }

  /** Append-only audit stream; it exposes no update or delete operation. */
  readonly auditStream: AuditStreamService = {
    append: (record, options) => this.appendAudit(record, options),
    read: query => this.readAudit(query ?? {}),
  }

  private readonly listeners = new Set<InboxChangeListener>()
  private readonly routers = new Set<InboxRecipientRouter>()
  private readonly waiters = new Set<{ readonly id: InboxItemId; readonly resolve: (outcome: ApprovalOutcome) => void }>()
  /** Recently settled items that already had an active in-flight waiter (used to guard against double-waking). */
  private readonly settledWithWaiter = new Set<InboxItemId>()
  private readonly urgencyMatchers: readonly { readonly original: string; readonly normalized: string }[]
  private readonly sweepTimer: TimerHandle
  /** Calls that a tool policy described and is waiting on, keyed by Session and call id. */
  private readonly described = new Map<string, DescribedApproval>()
  private readonly approverPolicies = new Set<InboxApproverPolicy>()
  private readonly approvalOwners = new Set<InboxApprovalOwner>()
  /** In-process delivery of a question's answer, keyed by item id; used instead of the Host bridge. */
  private readonly questionContinuations = new Map<InboxItemId, (answer: AskUserQuestionAnswer) => boolean>()
  /** Note deliveries still running; `close` waits for them. */
  private readonly notes = new Set<Promise<void>>()
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false

  /**
   * @param ctx - context used for logging listener failures.
   * @param domain - open `inbox_item` domain on an atomic backend, owned by the caller.
   * @param options - clock, urgency phrases, and sweep interval.
   */
  constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof inboxItemDomainSpec>,
    private readonly options: HumanInboxProviderOptions,
  ) {
    this.urgencyMatchers = options.urgencyPhrases.map((original) => {
      const normalized = comparable(original)
      if (normalized.trim().length === 0) throw new TypeError('Human inbox urgency phrases must contain visible text.')
      return { original, normalized }
    })
    this.sweepTimer = options.clock.setInterval(
      () => this.expireDue().then(() => this.pruneAudit()).catch((error: unknown) => {
        this.ctx.logger.warn(`human-inbox: expiry sweep failed: ${String(error)}`)
      }),
      options.expirySweepSeconds * 1000,
    )
  }

  /** @inheritDoc */
  post(item: NewInboxItem, admit?: (posting: HumanInboxItem) => Promise<void>): Promise<HumanInboxItem> {
    const input = structuredClone(item)
    return this.serial(async () => {
      const now = this.options.clock.now().getTime()
      this.validate(input, now)
      const spaceId = normalizedSpaceId(input.spaceId) ?? normalizedSpaceId(input.review?.spaceId)
      const parsed = inboxItemSchema.safeParse({
        id: InboxItemId(randomUUID()),
        kind: input.kind,
        to: input.to,
        from: input.from,
        title: input.title,
        body: input.body,
        basis: input.basis ?? {},
        section: input.section ?? input.kind,
        ...spaceId === undefined ? {} : { spaceId },
        state: 'open',
        createdAt: now,
        ...input.toolCall === undefined ? {} : { toolCall: input.toolCall },
        ...input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt },
        ...payloadOf(input),
      })
      if (!parsed.success) {
        const fields = parsed.error.issues.map(issue => issue.path.join('.')).join(', ')
        throw new InboxItemInvalid(`invalid fields (${fields})`)
      }
      await admit?.(structuredClone(parsed.data))
      const stored = this.routed(parsed.data)
      await this.domain.transaction(tx => this.store(tx, stored, stored.from, now))
      this.notify({ type: 'posted', item: stored })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  registerRecipientRouter(router: InboxRecipientRouter): () => void {
    this.routers.add(router)
    void this.reroute().catch((error: unknown) => {
      this.ctx.logger.warn(`human-inbox: adding recipients to stored open decisions failed: ${String(error)}`)
    })
    return () => { this.routers.delete(router) }
  }

  /**
   * Apply the registered recipient routers to every stored open decision item. Call after ownership changes.
   * Nothing is stored when one router fails, and the items keep their previous recipients.
   * @returns after the added recipients are stored.
   */
  reroute(): Promise<void> {
    return this.serial(async () => {
      const rerouted = await this.domain.transaction((tx) => {
        const changes: { readonly item: HumanInboxItem; readonly added: readonly PrincipalId[] }[] = []
        for (const [, item] of tx.table('items').entries()) {
          const next = this.routed(item)
          if (next === item) continue
          tx.table('items').put(next.id, next)
          changes.push({ item: next, added: next.to.slice(item.to.length) })
        }
        return changes
      })
      for (const change of rerouted) this.notify({ type: 'rerouted', ...change })
    })
  }

  /** The item with every routed recipient appended; the same object when there is none to add. A mirror stays private to its recipient. */
  private routed(item: HumanInboxItem): HumanInboxItem {
    if (item.state !== 'open' || !DECISION_KINDS.includes(item.kind) || item.mirrored === true) return item
    const to = new Set(item.to)
    for (const router of this.routers) for (const principal of router(structuredClone(item))) to.add(principal)
    const added = [...to].filter(principal => !item.to.includes(principal))
    return added.length === 0 ? item : { ...item, to: [...item.to, ...added] }
  }

  /**
   * Whether the call's description demands a decision of its own.
   * @param sessionId - Session of the call.
   * @param callId - the call.
   * @returns true while a description with `freshApproval` is held for the call.
   */
  requiresFreshApproval(sessionId: SessionId, callId: ToolCallId | undefined): boolean {
    return callId !== undefined && this.described.get(callKey(sessionId, callId))?.detail.freshApproval === true
  }

  /** @inheritDoc */
  describeToolApproval(detail: ToolApprovalDetail): ToolApprovalClaim {
    const key = callKey(detail.sessionId, detail.callId)
    if (this.described.has(key)) throw new InboxItemInvalid('its tool call already waits for an approval')
    const entry: DescribedApproval = { detail: { ...detail } }
    this.described.set(key, entry)
    return {
      approved: () => entry.itemId !== undefined && this.domain.table('items').get(entry.itemId)?.state === 'approved',
      decision: () => {
        const item = entry.itemId === undefined ? undefined : this.domain.table('items').get(entry.itemId)
        const record = item?.decision
        if (item === undefined || item.state !== 'approved' || record === undefined || record.by.kind !== 'human') return undefined
        return { scope: record.scope ?? 'once', by: record.by.principal, itemId: item.id, at: record.at }
      },
      release: () => {
        if (this.described.get(key) === entry) this.described.delete(key)
      },
    }
  }

  /**
   * Post the approval item of one tool call, adding the plugin and arguments its policy described.
   * @param item - the approval item without its tool call.
   * @param call - identity of the call the approval request names.
   * @returns the stored open item.
   */
  async postToolApproval(
    item: NewInboxItem,
    call: Pick<ToolApprovalDetail, 'sessionId' | 'toolName'> & {
      readonly callId?: ToolApprovalDetail['callId'] | undefined
      readonly freshApproval?: boolean | undefined
      readonly jobScoped?: boolean | undefined
      readonly similar?: InboxToolCall['similar']
      readonly computerAct?: ComputerActApprovalPayload | undefined
      readonly riskTier?: InboxRisk['tier']
    },
  ): Promise<HumanInboxItem> {
    const entry = call.callId === undefined ? undefined : this.described.get(callKey(call.sessionId, call.callId))
    // A second request for a described call cannot borrow its description or satisfy its claim.
    const detail = entry?.itemId === undefined && entry?.posting !== true && entry?.detail.toolName === call.toolName ? entry : undefined
    if (detail !== undefined) detail.posting = true
    const rated = item.risk ?? this.options.riskOf(call.sessionId)
    const risk = rated === undefined || call.riskTier === undefined ? rated : { ...rated, tier: call.riskTier }
    const freshApproval = call.freshApproval === true || detail?.detail.freshApproval === true || risk?.tier === 3
    const computerAct = item.computerAct ?? call.computerAct
    const stored = await this.post({
      ...item,
      ...risk === undefined ? {} : { risk },
      ...computerAct === undefined ? {} : { computerAct },
      ...detail?.detail.askedBy === undefined ? {} : { askedBy: detail.detail.askedBy },
      toolCall: {
        sessionId: call.sessionId,
        toolName: call.toolName,
        ...call.callId === undefined ? {} : { callId: call.callId },
        ...detail === undefined ? {} : {
          arguments: detail.detail.arguments,
          ...detail.detail.pluginId === undefined ? {} : { pluginId: detail.detail.pluginId },
        },
        ...freshApproval ? { freshApproval: true } : {},
        ...call.jobScoped === true ? { jobScoped: true } : {},
        ...freshApproval || call.similar === undefined ? {} : { similar: call.similar },
      },
    })
    if (detail !== undefined) detail.itemId = stored.id
    return stored
  }

  /**
   * Expire open approvals of tool calls left by an earlier Host process. Their waiting calls ended with
   * that process, so a later decision could not run anything. Call once, before any approval is posted.
   * @returns after the expiries and their audit entries are stored.
   */
  expireOrphanedToolApprovals(): Promise<void> {
    // A continuation does not wait on a live call: it survives the restart and is decided later.
    return this.expireOpen(
      item => item.kind === 'approval' && item.toolCall !== undefined && item.continuation === undefined, ORPHANED_APPROVAL)
  }

  /** @inheritDoc */
  suspendToolCall(suspension: ToolSuspension): Promise<HumanInboxItem> {
    const { call, activationId } = suspension
    if (call.arguments.length === 0) return Promise.reject(new InboxItemInvalid('its suspended call has no arguments text'))
    const argumentsHash = argumentsHashOf(call.arguments)
    return this.serial(async () => {
      const open = this.findContinuation(call.sessionId, call.toolName, argumentsHash, item => item.state === 'open')
      if (open !== undefined) return structuredClone(open)
      const now = this.options.clock.now().getTime()
      const input = structuredClone(suspension.item)
      this.validate(input, now)
      const risk = input.risk ?? this.options.riskOf(call.sessionId)
      const spaceId = normalizedSpaceId(input.spaceId) ?? normalizedSpaceId(input.review?.spaceId)
      const parsed = inboxItemSchema.safeParse({
        id: InboxItemId(randomUUID()),
        kind: 'approval',
        to: input.to,
        from: input.from,
        title: input.title,
        body: input.body,
        basis: input.basis ?? {},
        section: input.section ?? 'approvals',
        ...spaceId === undefined ? {} : { spaceId },
        state: 'open',
        createdAt: now,
        toolCall: {
          sessionId: call.sessionId,
          toolName: call.toolName,
          ...call.callId === undefined ? {} : { callId: call.callId },
          arguments: call.arguments,
          ...call.pluginId === undefined ? {} : { pluginId: call.pluginId },
          ...call.freshApproval === true ? { freshApproval: true } : {},
        },
        ...input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt },
        ...risk === undefined ? {} : { risk },
        ...input.computerAct === undefined ? {} : { computerAct: input.computerAct },
        ...input.askedBy === undefined ? {} : { askedBy: input.askedBy },
        continuation: {
          activationId,
          argumentsHash,
          ...suspension.toolDigest === undefined ? {} : { toolDigest: suspension.toolDigest },
        },
      })
      if (!parsed.success) {
        const fields = parsed.error.issues.map(issue => issue.path.join('.')).join(', ')
        throw new InboxItemInvalid(`invalid fields (${fields})`)
      }
      const stored = this.routed(parsed.data)
      await this.domain.transaction(tx => this.store(tx, stored, stored.from, now))
      this.notify({ type: 'posted', item: stored })
      return structuredClone(stored)
    })
  }

  /** @inheritDoc */
  consumeContinuation(query: ContinuationQuery): Promise<HumanInboxItem | undefined> {
    return this.serial(async () => {
      const consumed = await this.domain.transaction((tx) => {
        const now = this.options.clock.now().getTime()
        for (const [, item] of tx.table('items').entries()) {
          if (item.toolCall?.sessionId !== query.sessionId || item.toolCall.toolName !== query.toolName
            || item.continuation?.argumentsHash !== query.argumentsHash || continuationStateOf(item, now) !== 'ready') continue
          if (query.toolDigest !== undefined && item.continuation.toolDigest !== query.toolDigest) continue
          const decider = item.decision?.by.kind === 'human' ? item.decision.by.principal : undefined
          if (decider === undefined) continue
          if (!this.mayDecide(item, decider, 'approved')) continue
          return this.store(tx, { ...item, continuation: { ...item.continuation, consumedAt: now } },
            { kind: 'system', source: 'continuation' }, now, 'the approved call was admitted to run', 'acted')
        }
        return undefined
      })
      if (consumed !== undefined) this.notify({ type: 'acted', item: consumed })
      return structuredClone(consumed)
    })
  }

  /** The first stored item of a Session's call whose continuation matches and that `accepts`. */
  private findContinuation(
    sessionId: SessionId, toolName: string, argumentsHash: string, accepts: (item: HumanInboxItem) => boolean,
  ): HumanInboxItem | undefined {
    for (const [, item] of this.domain.table('items').entries()) {
      if (item.toolCall?.sessionId === sessionId && item.toolCall.toolName === toolName
        && item.continuation?.argumentsHash === argumentsHash && accepts(item)) return item
    }
    return undefined
  }

  /** An approved continuation gets its expiry, counted from the decision. */
  private withGrant(item: HumanInboxItem, now: number): HumanInboxItem {
    if (item.continuation === undefined || item.state !== 'approved') return item
    return { ...item, continuation: { ...item.continuation, validUntil: now + this.options.continuationGrantMs } }
  }

  /** @inheritDoc */
  postSystemAlert(alert: NewSystemAlert): Promise<SystemAlertReceipt> {
    const input = structuredClone(alert)
    return this.serial(async () => {
      const now = this.options.clock.now().getTime()
      if (!SYSTEM_SOURCE.test(input.source)) throw new InboxItemInvalid('its alert source is not lowercase letters, digits, and hyphens')
      if (input.incidentId.length === 0) throw new InboxItemInvalid('its incident id is empty')
      this.validate({ ...input, kind: 'alert', from: SYSTEM_AUTHOR(input.source) }, now)
      const parsed = inboxItemSchema.safeParse({
        id: InboxItemId(`system-alert:${input.source}:${input.incidentId}`),
        kind: 'alert',
        to: input.to,
        from: SYSTEM_AUTHOR(input.source),
        title: input.title,
        body: input.body,
        basis: input.basis ?? {},
        section: input.section ?? 'alert',
        state: 'open',
        createdAt: now,
        ...input.actions === undefined ? {} : { actions: input.actions },
      })
      if (!parsed.success) {
        const fields = parsed.error.issues.map(issue => issue.path.join('.')).join(', ')
        throw new InboxItemInvalid(`invalid fields (${fields})`)
      }
      const stored = parsed.data
      const receipt = await this.domain.transaction((tx) => {
        const existing = tx.table('items').get(stored.id)
        if (existing !== undefined) return { item: existing, created: false }
        return { item: this.store(tx, stored, { kind: 'system', source: input.source }, now), created: true }
      })
      if (receipt.created) this.notify({ type: 'posted', item: receipt.item })
      return structuredClone(receipt)
    })
  }

  /** @inheritDoc */
  decide(
    id: InboxItemId, decision: InboxDecision, actor: MemberRef, note?: string, authorize?: () => boolean,
    scope?: InboxDecisionScope,
  ): Promise<HumanInboxItem> {
    const decider = actor.kind === 'human' ? { kind: actor.kind, principal: actor.principal } : undefined
    return this.serial(async () => {
      const settled = await this.domain.transaction((tx) => {
        if (authorize?.() === false) throw new InboxDecisionForbidden(id)
        const item = tx.table('items').get(id)
        if (item === undefined) throw new InboxItemNotFound(id)
        if (decider === undefined || !item.to.includes(decider.principal)) throw new InboxDecisionForbidden(id)
        if (!this.mayDecide(item, decider.principal, decision)) throw new InboxDecisionForbidden(id)
        if (item.state !== 'open') throw new InboxItemNotOpen(id, item.state)
        const now = this.options.clock.now().getTime()
        if (item.expiresAt !== undefined && item.expiresAt <= now) {
          return this.store(tx, { ...item, state: 'expired' }, { kind: 'system' }, now, 'expired before it was decided')
        }
        const isToolDraft = item.kind === 'draft' && (item.toolCall !== undefined || item.title.startsWith('Draft: '))
        const grantsScope = decision === 'approved' && (item.kind === 'approval' || isToolDraft)
        const freshApproval = needsOneTimeDecision(item)
          || (item.toolCall !== undefined && this.requiresFreshApproval(item.toolCall.sessionId, item.toolCall.callId))
        if (DECISION_KINDS.includes(item.kind) === (decision === 'done') || item.kind === 'question'
          || (item.mirrored === true && item.kind !== 'approval')
          || (scope !== undefined && !grantsScope)
          // A draft's lasting choice becomes an allowance of its agent, and a `session` one also needs the drafting Session.
          || (isToolDraft && scope !== undefined && scope !== 'once'
            && (item.from.kind !== 'agent' || (scope === 'session' && originatingSessionIdOf(item) === undefined)))
          || (freshApproval && scope !== undefined && scope !== 'once')) {
          throw new InboxDecisionInvalid(id, decision)
        }
        const reach = decision === 'approved'
          ? (item.kind === 'approval' ? scope ?? 'once' : isToolDraft ? scope : undefined)
          : undefined
        const record = { verdict: decision, ...reach === undefined ? {} : { scope: reach }, by: decider, at: now }
        const decided = this.withGrant({ ...item, state: decision, decision: record }, now)
        return this.store(tx, decided, decider, now, note, undefined, undefined, reach)
      })
      this.publishSettlement(settled)
      if (settled.state === 'expired') throw new InboxItemNotOpen(id, 'expired')
      if (note !== undefined && note.trim() !== '' && DECISION_KINDS.includes(settled.kind) && settled.from.kind === 'agent') {
        this.deliver(settled, note)
      }
      return structuredClone(settled)
    })
  }

  /** Hand a decision note to the author without blocking the inbox queue. */
  private deliver(item: HumanInboxItem, note: string): void {
    const delivery = this.options.deliverNote(structuredClone(item), note).catch((error: unknown) => {
      this.ctx.logger.warn(`human-inbox: delivering the decision note of '${item.id}' to its author failed: ${String(error)}`)
    }).finally(() => { this.notes.delete(delivery) })
    this.notes.add(delivery)
  }

  /**
   * Attach an in-process delivery to a question item, so {@link HumanInboxProvider.answerQuestion} hands the answer to it
   * instead of the Host's Session bridge. An MCP task's input request is such a question: no Session call waits for it.
   * @param id - the question item the delivery answers.
   * @param deliver - receives the validated answer; returns false when nothing waits for it any more.
   * @returns disposer that detaches the delivery; an item without one needs a Host bridge and a tool call.
   */
  bindQuestionContinuation(id: InboxItemId, deliver: (answer: AskUserQuestionAnswer) => boolean): () => void {
    this.questionContinuations.set(id, deliver)
    return () => { if (this.questionContinuations.get(id) === deliver) this.questionContinuations.delete(id) }
  }

  /** @inheritDoc */
  async closeQuestion(id: InboxItemId, actor: MemberRef): Promise<HumanInboxItem> {
    const closed = await this.changeAsRecipient(id, actor, undefined, (tx, current, recipient, now) => {
      if (current.kind !== 'question' || current.mirrored === true || current.toolCall !== undefined) {
        throw new InboxDecisionInvalid(id, 'done')
      }
      if (current.state !== 'open') throw new InboxItemNotOpen(id, current.state)
      const readBy = [...new Set([...current.readBy ?? [], recipient.principal])]
      const decision = { verdict: 'done' as const, by: recipient, at: now }
      return this.store(tx, { ...current, state: 'done', readBy, decision }, recipient, now)
    }, (item) => { this.notify({ type: 'decided', item }) })
    this.publishSettlement(closed)
    return closed
  }

  /** @inheritDoc */
  answerQuestion(
    id: InboxItemId, answer: AskUserQuestionAnswer, actor: MemberRef,
    bridge: (call: { readonly sessionId: SessionId; readonly callId: ToolCallId }, answer: AskUserQuestionAnswer) => boolean,
    authorize?: () => boolean,
  ): Promise<HumanInboxItem> {
    return this.serial(async () => {
      if (actor.kind !== 'human' || authorize?.() === false) throw new InboxDecisionForbidden(id)
      const current = this.requireRecipient(this.domain.table('items'), id, actor.principal)
      const call = current.toolCall
      const payload = current.question
      const continuation = this.questionContinuations.get(id)
      if (current.kind !== 'question' || payload === undefined) throw new InboxDecisionInvalid(id, 'done')
      if (current.state !== 'open') throw new InboxItemNotOpen(id, current.state)
      const now = this.options.clock.now().getTime()
      if (current.expiresAt !== undefined && current.expiresAt <= now) throw new InboxItemNotOpen(id, 'expired')
      if (call?.callId === undefined && continuation === undefined) {
        // A mirrored question without a tool call asked for an MCP task's input; its task no longer waits.
        throw current.mirrored === true ? new InboxQuestionClosed(id) : new InboxDecisionInvalid(id, 'done')
      }
      const named = new Set(answer.answers.map(entry => entry.id))
      if (named.size !== answer.answers.length || payload.questions.length !== named.size
        || !payload.questions.every(question => named.has(question.id))) {
        throw new InboxItemInvalid('its answer must name each question exactly once')
      }
      const delivered = continuation !== undefined
        ? continuation(structuredClone(answer))
        : call?.callId !== undefined && bridge({ sessionId: call.sessionId, callId: call.callId }, structuredClone(answer))
      if (!delivered) throw new InboxQuestionClosed(id)
      const answered = await this.domain.transaction(tx => this.store(
        tx, { ...current, state: 'done', question: { ...payload, answer: structuredClone(answer) } },
        actor, now, undefined, 'answered'))
      this.notify({ type: 'answered', item: answered })
      return structuredClone(answered)
    })
  }

  /** @inheritDoc */
  async performAction(
    id: InboxItemId, index: number, actor: MemberRef, perform: (action: InboxAction) => Promise<void>, authorize?: () => boolean,
  ): Promise<HumanInboxItem> {
    if (actor.kind !== 'human') throw new InboxDecisionForbidden(id)
    const action = await this.serial(() => {
      if (authorize?.() === false) throw new InboxDecisionForbidden(id)
      const current = this.requireRecipient(this.domain.table('items'), id, actor.principal)
      if (current.kind !== 'alert') throw new InboxDecisionInvalid(id, 'done')
      if (current.state !== 'open') throw new InboxItemNotOpen(id, current.state)
      const found = current.actions?.[index]
      if (found === undefined) throw new InboxItemInvalid('it has no such action')
      return Promise.resolve(structuredClone(found))
    })
    let failure: Error | undefined
    try {
      await perform(action)
    } catch (error) {
      failure = error instanceof Error ? error : new Error(JSON.stringify(error), { cause: error })
    }
    const label = action.kind === 'retry' ? `retry ${action.target.kind}` : `reauth ${action.provider}`
    const acted = await this.serial(() => this.domain.transaction((tx) => {
      const item = this.requireRecipient(tx.table('items'), id, actor.principal)
      return this.store(tx, item, actor, this.options.clock.now().getTime(),
        failure === undefined ? `${label} started` : `${label} failed: ${failure.message}`,
        'acted')
    }))
    this.notify({ type: 'acted', item: acted })
    if (failure !== undefined) throw failure
    return structuredClone(acted)
  }

  /** @inheritDoc */
  setRead(id: InboxItemId, read: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem> {
    let changed = false
    return this.changeAsRecipient(id, actor, authorize, (tx, current, recipient) => {
      if (current.state !== 'open') return current
      const readers = current.readBy ?? []
      if (readers.includes(recipient.principal) === read) return current
      changed = true
      const next = { ...current, readBy: read ? [...readers, recipient.principal] : readers.filter(item => item !== recipient.principal) }
      tx.table('items').put(id, next)
      return next
    }, (item) => { if (changed) this.notify({ type: 'read', item }) })
  }

  /** @inheritDoc */
  markAllRead(principal: PrincipalId, section?: string): Promise<number> {
    return this.serial(async () => {
      const marked = await this.domain.transaction((tx) => {
        const items: HumanInboxItem[] = []
        for (const [, item] of tx.table('items').entries()) {
          if (!item.to.includes(principal) || (section !== undefined && item.section !== section)
            || !isInboxUnread(item, principal)) continue
          const next = { ...item, readBy: [...item.readBy ?? [], principal] }
          tx.table('items').put(next.id, next)
          items.push(next)
        }
        return items
      })
      for (const item of marked) this.notify({ type: 'read', item })
      return marked.length
    })
  }

  /** @inheritDoc */
  registerApproverPolicy(policy: InboxApproverPolicy): () => void {
    this.approverPolicies.add(policy)
    return () => { this.approverPolicies.delete(policy) }
  }

  /** @inheritDoc */
  registerApprovalOwner(owner: InboxApprovalOwner): () => void {
    this.approvalOwners.add(owner)
    return () => { this.approvalOwners.delete(owner) }
  }

  /**
   * Read the one person who may approve an item.
   * @param item - the item.
   * @returns the person named by the service that posted it, or undefined when no service names one.
   */
  approvalOwner(item: HumanInboxItem): PrincipalId | undefined {
    for (const owner of this.approvalOwners) {
      const principal = owner(structuredClone(item))
      if (principal !== undefined) return principal
    }
    return undefined
  }

  /** Whether the approver rules let a principal decide an item this way; items without approver rules always pass. */
  private mayDecide(item: HumanInboxItem, principal: PrincipalId, decision: InboxDecision): boolean {
    if (!isGovernedApproval(item)) return true
    const owner = this.approvalOwner(item)
    if (owner !== undefined && owner !== principal && decision !== 'rejected') return false
    return [...this.approverPolicies].every(policy => policy(structuredClone(item), principal))
  }

  /**
   * Settle an open tool approval item once the Session's inline UI decided it.
   * No-op when the item is already settled or is not an `approval` item.
   * @param id - the open approval item.
   * @param outcome - decision produced by the inline Session UI.
   * @param decidedBy - human principal who decided in the Session UI, when known.
   * @param note - optional audit note.
   * @param storedAllowance - true when a stored allowance gave the outcome; `decidedBy` then names who granted it.
   * @returns the settled item once it and its audit entry are stored; undefined when nothing was open to settle.
   */
  settleToolApproval(
    id: InboxItemId,
    outcome: ApprovalOutcome,
    decidedBy?: PrincipalId,
    note?: string,
    storedAllowance?: boolean,
  ): Promise<HumanInboxItem | undefined> {
    const state: InboxItemState = outcome === 'allowed-once' ? 'approved' : outcome === 'rejected' ? 'rejected' : 'expired'
    return this.serial(async () => {
      const settled = await this.domain.transaction((tx) => {
        const item = tx.table('items').get(id)
        if (item?.state !== 'open' || item.kind !== 'approval') return undefined
        const now = this.options.clock.now().getTime()
        // A stored allowance approves nothing past its expiry; the sweep expires the item.
        if (storedAllowance === true && item.expiresAt !== undefined && item.expiresAt <= now) return undefined
        const isDecision = state === 'approved' || state === 'rejected'
        const actor: InboxAuditActor = isDecision && decidedBy !== undefined
          ? { kind: 'human', principal: decidedBy }
          : { kind: 'system', source: 'session' }
        const decision = isDecision && decidedBy !== undefined
          ? {
            verdict: state,
            ...(state === 'approved' ? { scope: 'once' as const } : {}),
            by: { kind: 'human' as const, principal: decidedBy },
            ...(storedAllowance === true ? { storedAllowance } : {}),
            at: now,
          }
          : item.decision
        const next: HumanInboxItem = this.withGrant({
          ...item,
          state,
          ...(decision === undefined ? {} : { decision }),
        }, now)
        return this.store(
          tx,
          next,
          actor,
          now,
          note ?? `the Session answered ${outcome}`,
          state,
          undefined,
          state === 'approved' ? 'once' : undefined,
        )
      })
      if (settled !== undefined) this.publishSettlement(settled)
      return settled === undefined ? undefined : structuredClone(settled)
    })
  }

  /**
   * List detached copies of all currently open items matching a predicate, for internal Host unblocking.
   * @param predicate - filter over open items.
   * @returns matching open items.
   */
  listOpen(predicate: (item: HumanInboxItem) => boolean): readonly HumanInboxItem[] {
    const matches: HumanInboxItem[] = []
    for (const [, item] of this.domain.table('items').entries()) {
      if (item.state === 'open' && predicate(item)) matches.push(structuredClone(item))
    }
    return matches
  }

  /**
   * Whether an active in-flight waiter is currently parked on `id`.
   * @param id - inbox item id.
   * @returns true while at least one `awaitOutcome` waiter is active for `id`.
   */
  hasActiveWaiter(id: InboxItemId): boolean {
    for (const waiter of this.waiters) {
      if (waiter.id === id) return true
    }
    return false
  }

  /**
   * Whether `id` was settled while an active in-flight waiter was already parked on it.
   * @param id - inbox item id.
   * @returns true if settlement already unblocked a live waiter.
   */
  wasSettledByWaiter(id: InboxItemId): boolean {
    return this.settledWithWaiter.has(id)
  }

  /**
   * Record that an external live waiter (such as a mirrored Session request) already received the settlement of `id`.
   * @param id - inbox item id handled by a live waiter.
   */
  markSettledByWaiter(id: InboxItemId): void {
    if (this.settledWithWaiter.size >= 512) {
      const oldest = this.settledWithWaiter.values().next().value
      if (oldest !== undefined) this.settledWithWaiter.delete(oldest)
    }
    this.settledWithWaiter.add(id)
  }

  /**
   * Approve every open `approval` item matching `predicate` when permissions widen, unblocking any parked waiters.
   * @param predicate - selects open approval items now covered by widened permissions.
   * @param note - audit note explaining why the approval was settled automatically.
   * @param allowance - the stored allowance that covers the items; each is then recorded as approved by it, naming the
   *   person who granted it. Without it, an addressee of the item is recorded as the decider.
   * @returns number of open approval items settled.
   */
  async approveOpenMatching(
    predicate: (item: HumanInboxItem) => boolean,
    note: string,
    allowance?: { readonly grantedBy: PrincipalId },
  ): Promise<number> {
    if (this.closed) return 0
    const open = this.listOpen(item =>
      item.kind === 'approval'
      && !needsOneTimeDecision(item)
      && !(item.toolCall !== undefined && this.requiresFreshApproval(item.toolCall.sessionId, item.toolCall.callId))
      && predicate(item),
    )
    let settledCount = 0
    for (const item of open) {
      if (allowance !== undefined) {
        try {
          const settled = await this.settleToolApproval(item.id, 'allowed-once', allowance.grantedBy, note, true)
          if (settled === undefined) continue
          settledCount += 1
          if (settled.from.kind === 'agent') this.deliver(settled, note)
        } catch (error) {
          this.ctx.logger.warn(`human-inbox: live-unblocking '${item.id}' failed: ${String(error)}`)
        }
        continue
      }
      const approver = item.to.find(principal => this.mayDecide(item, principal, 'approved')) ?? item.to[0]
      if (approver === undefined) continue
      try {
        await this.decide(item.id, 'approved', { kind: 'human', principal: approver }, note)
        settledCount += 1
      } catch (error) {
        if (error instanceof InboxItemNotOpen || error instanceof InboxClosed) continue
        if (error instanceof InboxDecisionForbidden) {
          await this.settleToolApproval(item.id, 'allowed-once', approver, note)
          settledCount += 1
          continue
        }
        this.ctx.logger.warn(`human-inbox: live-unblocking '${item.id}' failed: ${String(error)}`)
      }
    }
    return settledCount
  }

  /**
   * Settle the mirror of an ordinary Session's approval once that Session's own answerer decided it.
   * A call that is no longer open, or is no mirror, stays as it is.
   * @param id - the mirror item.
   * @param outcome - the outcome the Session logged: a grant approves, a rejection rejects, anything else expires the item.
   * @returns after the settlement and its `system` audit entry are stored.
   */
  settleMirroredApproval(id: InboxItemId, outcome: ApprovalOutcome): Promise<void> {
    const state: InboxItemState = outcome === 'allowed-once' ? 'approved' : outcome === 'rejected' ? 'rejected' : 'expired'
    return this.settleMirror(id, 'approval', item => ({ ...item, state }), `the Session answered ${outcome}`, state)
  }

  /**
   * Settle the mirror of an ordinary Session's question when its live wait ended. The answer text stays in the Session: the
   * item records only that it was answered.
   * @param id - the mirror item.
   * @param answered - whether the Session's answer UI returned an answer; false expires the item because the wait was aborted.
   * @returns after the settlement is stored. A question that outlived its wait must not be passed here.
   */
  settleMirroredQuestion(id: InboxItemId, answered: boolean): Promise<void> {
    return this.settleMirror(id, 'question', item => ({ ...item, state: answered ? 'done' : 'expired' }),
      answered ? 'answered in the Session' : 'the question wait ended without an answer',
      answered ? 'answered' : 'expired')
  }

  private settleMirror(
    id: InboxItemId, kind: 'approval' | 'question', change: (item: HumanInboxItem) => HumanInboxItem, note: string,
    action: InboxAuditAction,
  ): Promise<void> {
    return this.serial(async () => {
      const settled = await this.domain.transaction((tx) => {
        const item = tx.table('items').get(id)
        if (item?.state !== 'open' || item.kind !== kind || item.mirrored !== true) return undefined
        return this.store(tx, change(item), { kind: 'system', source: 'session' }, this.options.clock.now().getTime(), note, action)
      })
      if (settled === undefined) return
      if (action === 'answered') this.notify({ type: 'answered', item: settled })
      else this.publishSettlement(settled)
    })
  }

  /** @inheritDoc */
  setLater(id: InboxItemId, later: boolean, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem> {
    return this.updateLater(id, later, actor, authorize)
  }

  /** @inheritDoc */
  snooze(id: InboxItemId, until: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem> {
    return this.updateLater(id, until, actor, authorize)
  }

  private updateLater(id: InboxItemId, later: boolean | number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem> {
    let changed = false
    return this.changeAsRecipient(id, actor, authorize, (tx, current, recipient, now) => {
      if (current.state !== 'open') throw new InboxItemNotOpen(id, current.state)
      if (current.expiresAt !== undefined && current.expiresAt <= now) throw new InboxItemNotOpen(id, 'expired')
      const until = typeof later === 'number' ? later : undefined
      if (until !== undefined && (!Number.isSafeInteger(until) || !Number.isFinite(new Date(until).getTime()) || until <= now)) {
        throw new InboxItemInvalid('its snooze deadline is not a future timestamp')
      }
      const manual = later === true
      const recipients = current.deferredFor ?? []
      const snoozes = current.snoozedFor ?? []
      if (recipients.includes(recipient.principal) === manual
        && snoozes.find(entry => entry.principal === recipient.principal)?.until === until) return current
      const deferredFor = recipients.filter(principal => principal !== recipient.principal)
      const snoozedFor = snoozes.filter(entry => entry.principal !== recipient.principal)
      if (manual) deferredFor.push(recipient.principal)
      if (until !== undefined) snoozedFor.push({ principal: recipient.principal, until })
      changed = true
      return this.store(tx, { ...current, deferredFor, snoozedFor }, recipient, now, undefined, later === false ? 'restored' : 'deferred')
    }, (item) => { if (changed) this.notify({ type: later === false ? 'restored' : 'deferred', item }) })
  }

  /** @inheritDoc */
  reopen(id: InboxItemId, completion: number, actor: MemberRef, authorize?: () => boolean): Promise<HumanInboxItem> {
    return this.changeAsRecipient(id, actor, authorize, (tx, current, recipient, now) => {
      if (!isPersonalAcknowledgement(current, recipient.principal, now)) throw new InboxReopenInvalid(id)
      const observed = current.completion
        ?? legacyCompletions(new Set([id]), recipient.principal, tx.table('inbox_audit').entries()).get(id)
      if (observed === undefined || observed !== completion) throw new InboxReopenInvalid(id)
      return this.store(tx, { ...current, state: 'open', deferredFor: undefined, snoozedFor: undefined, completion: undefined },
        recipient, now, undefined, 'restored', observed)
    }, (item) => { this.notify({ type: 'reopened', item }) })
  }

  /** Apply one serialized change to an item on behalf of a human recipient, then return a copy of the result. */
  private changeAsRecipient(
    id: InboxItemId,
    actor: MemberRef,
    authorize: (() => boolean) | undefined,
    change: (
      tx: DomainTransaction<typeof inboxItemDomainSpec>, current: HumanInboxItem,
      recipient: Extract<MemberRef, { kind: 'human' }>, now: number,
    ) => HumanInboxItem,
    committed?: (item: HumanInboxItem) => void,
  ): Promise<HumanInboxItem> {
    const recipient = actor.kind === 'human' ? { kind: actor.kind, principal: actor.principal } : undefined
    return this.serial(async () => {
      const item = await this.domain.transaction((tx) => {
        if (recipient === undefined || authorize?.() === false) throw new InboxDecisionForbidden(id)
        const current = this.requireRecipient(tx.table('items'), id, recipient.principal)
        return change(tx, current, recipient, this.options.clock.now().getTime())
      })
      committed?.(item)
      return structuredClone(item)
    })
  }

  /** @inheritDoc */
  reply(id: InboxItemId, body: string, actor: MemberRef, authorize: (sender: PrincipalId) => boolean): Promise<HumanInboxItem> {
    return this.serial(async () => {
      const reply = await this.domain.transaction((tx) => {
        if (actor.kind !== 'human') throw new InboxDecisionForbidden(id)
        const original = this.requireRecipient(tx.table('items'), id, actor.principal)
        if (original.from.kind !== 'human' || original.from.principal === actor.principal || !authorize(original.from.principal)) {
          throw new InboxDecisionForbidden(id)
        }
        const text = body.trim()
        if (text === '' || text.length > 4000) throw new InboxItemInvalid('its reply is empty or too long')
        const now = this.options.clock.now().getTime()
        const item = inboxItemSchema.parse({
          id: InboxItemId(randomUUID()), kind: 'mention', to: [original.from.principal], from: actor,
          title: original.title, body: text, basis: { trigger: original.id }, section: 'mention',
          ...original.spaceId === undefined ? {} : { spaceId: original.spaceId },
          state: 'open', createdAt: now,
        })
        return this.store(tx, item, actor, now)
      })
      this.notify({ type: 'posted', item: reply })
      return structuredClone(reply)
    })
  }

  private requireRecipient(
    items: { get(id: InboxItemId): HumanInboxItem | undefined }, id: InboxItemId, principal: PrincipalId,
  ): HumanInboxItem {
    const item = items.get(id)
    if (item === undefined) throw new InboxItemNotFound(id)
    if (!item.to.includes(principal)) throw new InboxDecisionForbidden(id)
    return item
  }

  /** @inheritDoc */
  get(id: InboxItemId): HumanInboxItem | undefined {
    return structuredClone(this.domain.table('items').get(id))
  }

  /** @inheritDoc */
  list(principal: PrincipalId, section: string | undefined, page: InboxPage): InboxPageResult {
    const matching = [...this.domain.table('items').entries()]
      .map(([, item]) => item)
      .filter(item => item.to.includes(principal)
        && (section === undefined || item.section === section)
        && (page.states === undefined || page.states.includes(item.state))
        && (page.unread === undefined || isInboxUnread(item, principal) === page.unread))
      .sort((a, b) => b.createdAt - a.createdAt)
    const offset = page.offset ?? 0
    const items = matching.slice(offset, offset + page.limit)
    const now = this.options.clock.now().getTime()
    const legacy = new Set(items
      .filter(item => item.completion === undefined && isPersonalAcknowledgement(item, principal, now))
      .map(item => item.id))
    if (legacy.size === 0) return { items: structuredClone(items), total: matching.length }
    const completions = legacyCompletions(legacy, principal, this.domain.table('inbox_audit').entries())
    return {
      items: structuredClone(items.map((item) => {
        const completion = completions.get(item.id)
        return completion === undefined ? item : { ...item, completion }
      })),
      total: matching.length,
    }
  }

  /** @inheritDoc */
  audit(id: InboxItemId): readonly InboxAuditEntry[] {
    return structuredClone([...this.domain.table('inbox_audit').entries()]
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
    const item = this.domain.table('items').get(id)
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

  /** @inheritDoc */
  revokeResident(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): Promise<void> {
    return this.expireOpen(item => DECISION_KINDS.includes(item.kind)
      && item.from.kind === 'agent' && item.from.resident === resident, 'resident offboarding')
  }

  /** @inheritDoc */
  async expireRetiredRequests(triggerPrefix: string, reason: string): Promise<void> {
    if (triggerPrefix.length === 0) throw new InboxItemInvalid('the trigger prefix is empty')
    await this.expireOpen(item => DECISION_KINDS.includes(item.kind)
      && item.basis.trigger?.startsWith(triggerPrefix) === true, reason)
  }

  /** Remove audit stream records older than the configured retention; the newest record always stays. No-op without retention. */
  pruneAudit(): Promise<void> {
    const { auditRetentionMs } = this.options
    if (auditRetentionMs === undefined) return Promise.resolve()
    return this.serial(() => this.domain.transaction((tx) => {
      pruneAuditRecords(tx, this.options.clock.now().getTime() - auditRetentionMs)
    }))
  }

  /** Expire every open item whose `expiresAt` has passed; also runs on the sweep timer. */
  expireDue(): Promise<void> {
    return this.expireOpen((item, now) => item.expiresAt !== undefined && item.expiresAt <= now, 'expired')
  }

  /** Expire, as one serialized change, every open item that `matches`, and publish each settlement. */
  private expireOpen(matches: (item: HumanInboxItem, now: number) => boolean, note: string): Promise<void> {
    return this.serial(async () => {
      const expired = await this.domain.transaction((tx) => {
        const now = this.options.clock.now().getTime()
        const items: HumanInboxItem[] = []
        for (const [, item] of tx.table('items').entries()) {
          if (item.state === 'open' && matches(item, now)) {
            items.push(this.store(tx, { ...item, state: 'expired' }, { kind: 'system' }, now, note))
          }
        }
        return items
      })
      for (const item of expired) this.publishSettlement(item)
    })
  }

  /** Stop the sweep, refuse further changes, wait for running changes, and fail open approval waits closed. */
  async close(): Promise<void> {
    this.closed = true
    this.options.clock.clearInterval(this.sweepTimer)
    await this.tail
    await Promise.all([...this.notes])
    for (const waiter of [...this.waiters]) waiter.resolve('unavailable')
  }

  private expireOne(id: InboxItemId, note: string): Promise<void> {
    return this.serial(async () => {
      const expired = await this.domain.transaction((tx) => {
        const item = tx.table('items').get(id)
        if (item?.state !== 'open') return undefined
        return this.store(tx, { ...item, state: 'expired' }, { kind: 'system' }, this.options.clock.now().getTime(), note)
      })
      if (expired !== undefined) this.publishSettlement(expired)
    })
  }

  private validate(item: NewInboxItem, now: number): void {
    if (item.to.length === 0 || item.to.some(principal => principal.length === 0)) {
      throw new InboxItemInvalid('it needs at least one recipient')
    }
    if (item.title.trim().length === 0) throw new InboxItemInvalid('its title is empty')
    if (item.expiresAt !== undefined && !(item.expiresAt > now)) throw new InboxItemInvalid('it expires in the past')
    this.validatePayload(item)
    if (isGovernedApproval(item)) {
      const text = comparable(`${item.title}\n${item.body}`)
      const phrase = this.urgencyMatchers.find(({ normalized }) => text.includes(normalized))
      if (phrase !== undefined) throw new InboxUrgencyRejected(phrase.original)
    }
  }

  /** Each structured payload belongs to exactly one item kind. */
  private validatePayload(item: NewInboxItem): void {
    const only = (present: boolean, kinds: readonly InboxItemKind[], name: string): void => {
      if (present && !kinds.includes(item.kind)) throw new InboxItemInvalid(`${name} belongs to ${kinds.join(' or ')} items`)
    }
    only(item.risk !== undefined, ['approval'], 'its risk note')
    only(item.computerAct !== undefined, ['approval'], 'its computer action payload')
    only(item.request !== undefined, ['approval'], 'its workspace request')
    only(item.draft !== undefined, ['draft'], 'its draft payload')
    only(item.review !== undefined, ['proposal'], 'its review bridge')
    only(item.actions !== undefined, ['alert'], 'its actions')
    only(item.mirrored === true, ['approval', 'question'], 'its mirror flag')
    only(item.question !== undefined, ['question'], 'its questions')
    if (item.kind === 'question' && (item.question === undefined || item.question.answer !== undefined)) {
      throw new InboxItemInvalid('a question needs its questions and no answer')
    }
  }

  private publishSettlement(item: HumanInboxItem): void {
    let wokeWaiter = false
    for (const waiter of [...this.waiters]) {
      if (waiter.id === item.id) {
        wokeWaiter = true
        waiter.resolve(OUTCOME_OF_STATE[item.state])
      }
    }
    if (wokeWaiter) {
      if (this.settledWithWaiter.size >= 512) {
        const oldest = this.settledWithWaiter.values().next().value
        if (oldest !== undefined) this.settledWithWaiter.delete(oldest)
      }
      this.settledWithWaiter.add(item.id)
    }
    this.notify({ type: item.state === 'expired' ? 'expired' : 'decided', item })
  }

  private store(
    tx: DomainTransaction<typeof inboxItemDomainSpec>,
    item: HumanInboxItem,
    actor: InboxAuditActor,
    at: number,
    note?: string,
    action: InboxAuditAction = item.state === 'open' ? 'posted' : item.state,
    restoredCompletion?: number,
    scope?: InboxDecisionScope,
  ): HumanInboxItem {
    const audit = tx.table('inbox_audit')
    const seq = audit.size + 1
    const entry: InboxAuditEntry = {
      seq, itemId: item.id, action, actor, at,
      ...(note === undefined ? {} : { note }),
      ...(restoredCompletion === undefined ? {} : { restoredCompletion }),
      ...(scope === undefined ? {} : { scope }),
      ...(action === 'approved' && item.decision?.storedAllowance === true ? { storedAllowance: true } : {}),
    }
    const stored = action === 'done' ? { ...item, completion: seq } : item
    audit.put(auditKey(seq), entry)
    tx.table('items').put(stored.id, stored)
    const approval = approvalRecord(stored, actor, action, scope)
    if (approval !== undefined) appendAuditRecord(tx, approval, at)
    return stored
  }

  private async appendAudit(record: NewAuditStreamRecord, options: AuditAppendOptions | undefined): Promise<AuditStreamRecord> {
    const rules = { environmentPathRoots: this.options.environmentPathRoots }
    const input = options?.redact === true ? redactAuditRecord(structuredClone(record), rules) : structuredClone(record)
    assertAuditRecord(input, rules)
    const stored = await this.serial(() => this.domain.transaction(tx => appendAuditRecord(tx, input, this.options.clock.now().getTime())))
    return structuredClone(stored)
  }

  private readAudit(query: AuditStreamQuery): readonly AuditStreamRecord[] {
    return selectAuditRecords(this.domain.table('audit_stream').entries(), query, this.options.auditPageSize)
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

/** Verbs of the item actions that the audit stream records for an approval. */
const APPROVAL_VERBS: Partial<Record<InboxAuditAction, string>> = {
  posted: 'requested', approved: 'approved', rejected: 'rejected', expired: 'expired', acted: 'continuation admitted',
}

/**
 * The stream record of an approval item's audited change; the call arguments and item text stay out of it.
 * @param item - the stored item after the change.
 * @param actor - who caused the change.
 * @param action - the change.
 * @param scope - reach of an approval.
 * @returns the record, or undefined when the item is no approval or the change is not one the stream records.
 */
function approvalRecord(
  item: HumanInboxItem, actor: InboxAuditActor, action: InboxAuditAction, scope: InboxDecisionScope | undefined,
): NewAuditStreamRecord | undefined {
  const verb = item.kind === 'approval' ? APPROVAL_VERBS[action] : undefined
  if (verb === undefined) return undefined
  const { toolCall, continuation } = item
  return {
    kind: 'approval',
    actor,
    subject: item.id,
    summary: `approval ${verb}${toolCall === undefined ? '' : ` for ${toolCall.toolName}`} in section ${item.section}`,
    detail: {
      itemId: item.id,
      section: item.section,
      action,
      ...toolCall === undefined ? {} : { toolName: toolCall.toolName, sessionId: toolCall.sessionId },
      ...toolCall?.pluginId === undefined ? {} : { pluginId: toolCall.pluginId },
      ...scope === undefined ? {} : { scope },
      ...action === 'approved' && item.decision?.storedAllowance === true ? { storedAllowance: true } : {},
      ...continuation === undefined ? {} : { continuation: true, activationId: continuation.activationId },
    },
  }
}

function legacyCompletions(
  ids: ReadonlySet<InboxItemId>,
  principal: PrincipalId,
  audit: Iterable<readonly [string, InboxAuditEntry]>,
): Map<InboxItemId, number> {
  const completions = new Map<InboxItemId, number>()
  for (const [, entry] of audit) {
    if (!ids.has(entry.itemId) || entry.action !== 'done' || entry.actor.kind !== 'human' || entry.actor.principal !== principal) continue
    if ((completions.get(entry.itemId) ?? 0) < entry.seq) completions.set(entry.itemId, entry.seq)
  }
  return completions
}
