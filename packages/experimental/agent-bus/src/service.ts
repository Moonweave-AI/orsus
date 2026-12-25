/**
 * Agent bus provider: threads, envelopes, delivery, and limits.
 * @module @moonweaveai/orsus-experimental-agent-bus/service
 */

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ResidentBindingService, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { TopicKey, type ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { deliverToAgent } from './deliver.ts'
import { BusError } from './errors.ts'
import { dedupeMembers, envelopeSource, frameEnvelope, inboxWords, memberKey } from './frame.ts'
import type { busEnvelopeDomainSpec, busThreadDomainSpec } from './schema.ts'
import { billableTokens } from './tokens.ts'
import {
  EnvelopeId, ThreadId,
  type AgentBusService, type BusDirectory, type BusDraft, type BusEnvelope, type BusEnvelopeListener, BusHopLimitSource,
  type BusEnvelopeTrust, type BusLimits, type BusTrustSource, type BusRef, type BusSessionRef, type BusTarget, type BusThread,
  type BusThreadActivity, type BusThreadTranscript,
  type BusTrigger, type DeliveryReceipt, type OpenThreadRequest, type SendReceipt,
} from './types.ts'

const HOUR_MS = 3_600_000

interface OpenCause {
  envelopeId: string
  threadId: string
  turn: number | undefined
  /** Envelope that keeps the open turn's charge after a later envelope replaced this cause mid-turn. */
  turnOwner?: { envelopeId: string; threadId: string; turn: number }
}

type ThreadDomain = Domain<typeof busThreadDomainSpec>
type EnvelopeDomain = Domain<typeof busEnvelopeDomainSpec>

/**
 * Stored agent bus. Callers pass the sender; drafts cannot name `from`, `hop`, or `causedBy`.
 */
export class AgentBus implements AgentBusService {
  private stopped = false
  private directory: BusDirectory | undefined
  private readonly trustSources: { readonly trustOf: BusTrustSource }[] = []
  private readonly hopLimitSources: { readonly limitOf: BusHopLimitSource }[] = []
  private readonly listeners = new Set<BusEnvelopeListener>()
  private readonly causes = new Map<string, OpenCause>()
  private readonly openTurn = new Map<string, number>()
  private readonly turnsOpen = new Set<string>()
  private readonly deliveryLocks = new Map<EnvelopeId, Promise<void>>()

  /**
   * @param threadDomain - open `bus_thread` domain.
   * @param envelopeDomain - open `bus_envelope` domain.
   * @param residents - resident threads that receive envelopes.
   * @param inbox - human inbox for human recipients.
   * @param bindings - session ownership, when the resident plugin is mounted.
   * @param clock - clock for timestamps and the pair-rate window.
   * @param limits - hop, token, and pair-rate limits.
   * @param createId - id source. The service prefixes thread and envelope ids.
   * @param reportListenerError - receives a listener failure after the envelope is stored.
   */
  constructor(
    private readonly threadDomain: ThreadDomain,
    private readonly envelopeDomain: EnvelopeDomain,
    private readonly residents: ResidentService,
    private readonly inbox: HumanInboxService,
    private readonly bindings: ResidentBindingService | undefined,
    private readonly clock: Clock,
    private readonly limits: BusLimits,
    private readonly createId: () => string,
    private readonly reportListenerError: (error: unknown) => void,
  ) {}

  /**
   * Stop accepting calls and drop listeners. Stored records stay until the domains close.
   */
  stop(): void {
    this.stopped = true
    this.listeners.clear()
    this.directory = undefined
    this.trustSources.length = 0
    this.hopLimitSources.length = 0
    this.causes.clear()
    this.deliveryLocks.clear()
  }

  /** @inheritdoc */
  registerHopLimit(source: BusHopLimitSource): () => void {
    const entry = { limitOf: source }
    this.hopLimitSources.push(entry)
    return () => {
      const index = this.hopLimitSources.indexOf(entry)
      if (index >= 0) this.hopLimitSources.splice(index, 1)
    }
  }

  /** The configured hop limit, or a higher one a source holds for the thread. */
  private hopLimitOf(thread: BusThread | undefined): number {
    if (thread === undefined) return this.limits.maxHop
    return Math.max(this.limits.maxHop, ...this.hopLimitSources.map(({ limitOf }) => limitOf(thread) ?? 0))
  }

  /** @inheritdoc */
  registerTrustSource(source: BusTrustSource): () => void {
    const entry = { trustOf: source }
    this.trustSources.push(entry)
    return () => {
      const index = this.trustSources.indexOf(entry)
      if (index >= 0) this.trustSources.splice(index, 1)
    }
  }

  /** The stamp of the first source that knows the sending Session; undefined when none does. */
  private trustOf(session: SessionId): BusEnvelopeTrust | undefined {
    for (const { trustOf } of this.trustSources) {
      const trust = trustOf(session)
      if (trust !== undefined) return trust
    }
    return undefined
  }

  /** @inheritdoc */
  async revokeResident(resident: ResidentId): Promise<void> {
    this.assertRunning()
    await this.threadDomain.transaction((tx) => {
      tx.table('revoked_residents').put(resident, true)
      for (const [id, thread] of tx.table('thread').entries()) {
        const participants = thread.participants.filter(member => member.kind !== 'agent' || member.resident !== resident)
        if (participants.length !== thread.participants.length) {
          tx.table('thread').put(id, { ...thread, participants,
            state: participants.length === 0 ? 'closed' : thread.state })
        }
      }
    })
  }

  /** @inheritdoc */
  async restoreResident(resident: ResidentId): Promise<void> {
    this.assertRunning()
    await this.threadDomain.table('revoked_residents').delete(resident)
  }

  /** @inheritdoc */
  isResidentRevoked(resident: ResidentId): boolean {
    return this.threadDomain.table('revoked_residents').get(resident) === true
  }

  private assertNotRevoked(member: MemberRef): void {
    if (member.kind !== 'agent') return
    if (this.isResidentRevoked(member.resident) || this.residents.get(member.resident)?.state === 'archived') {
      throw new BusError('not-participant', 'Resident bus access has been revoked.')
    }
  }

  /** @inheritdoc */
  async handoff(key: string, sender: MemberRef, draft: BusDraft): Promise<BusEnvelope> {
    this.assertRunning()
    this.assertNotRevoked(sender)
    if (!key || draft.act !== 'handoff' || draft.threadId === undefined) {
      throw new BusError('content-invalid', 'A keyed handoff requires an existing thread.')
    }
    const thread = this.requireThread(draft.threadId)
    if (thread.state !== 'open') throw new BusError('thread-frozen', 'Handoff needs an open thread.')
    if (thread.tokensUsed > this.limits.perThreadTokenBudget) {
      throw new BusError('budget-frozen', 'Handoff thread has exhausted its token budget.')
    }
    this.assertParticipant(thread, sender)
    const recipients = dedupeMembers(await this.expand(draft.to))
    for (const member of recipients) this.assertNotRevoked(member)
    const envelope = this.blankEnvelope({ thread, sender, to: draft.to, act: 'handoff',
      content: requireText(draft.content, 'content-invalid', 'Handoff content is required.'),
      refs: this.refsOf(draft), deadline: this.deadlineOf(draft), priority: draft.priority,
      hop: 0, causedBy: undefined, recipients })
    const id = EnvelopeId(`handoff-${createHash('sha256').update(key).digest('hex')}`)
    const stored = await this.commitEnvelope({ ...envelope, id }, recipients)
    if (stored.delivery.receipts.every(receipt => receipt.state === 'delivered')) return stored
    return this.deliver(stored, stored.delivery.receipts.map(receipt => receipt.recipient))
  }

  async openThread(sender: MemberRef, request: OpenThreadRequest): Promise<BusThread> {
    this.assertRunning()
    this.assertNotRevoked(sender)
    if (request.topic.trim().length === 0) throw new BusError('topic-invalid', 'A thread topic must not be empty.')
    if (request.budgetRef.trim().length === 0) throw new BusError('budget-invalid', 'budgetRef must not be empty.')
    if (request.requestKey !== undefined && request.requestKey.trim().length === 0) {
      throw new BusError('content-invalid', 'Thread request key must not be empty.')
    }
    const expanded: MemberRef[] = []
    for (const participant of request.participants) expanded.push(...await this.expand(participant))
    expanded.push(sender)
    const participants = dedupeMembers(expanded)
    for (const member of participants) this.assertNotRevoked(member)
    const thread: BusThread = {
      id: ThreadId(request.requestKey === undefined ? `thread-${this.createId()}`
        : `thread-key-${createHash('sha256').update(JSON.stringify([memberKey(sender), request.requestKey])).digest('hex')}`),
      topic: request.topic,
      participants,
      starter: sender,
      budgetRef: request.budgetRef,
      state: 'open',
      tokensUsed: 0,
      createdAt: this.clock.now().getTime(),
    }
    return this.threadDomain.transaction((tx) => {
      for (const member of participants) this.assertNotRevoked(member)
      const table = tx.table('thread')
      if (request.requestKey !== undefined) {
        const existing = table.get(thread.id)
        if (existing !== undefined) {
          if (existing.topic !== thread.topic || existing.budgetRef !== thread.budgetRef
            || !isDeepStrictEqual(existing.participants, thread.participants)) {
            throw new BusError('content-invalid', 'The thread replay differs from its original request.')
          }
          return existing
        }
      }
      table.put(thread.id, thread)
      return thread
    })
  }

  async send(sender: MemberRef, draft: BusDraft, origin?: SessionId): Promise<SendReceipt> {
    this.assertRunning()
    this.assertNotRevoked(sender)
    rejectModelControls(draft)
    this.assertBound(sender, origin)
    const content = requireText(draft.content, 'content-invalid', 'content must not be empty.')
    const refs = this.refsOf(draft)
    const deadline = this.deadlineOf(draft)
    const cause = origin === undefined ? undefined : this.triggering(origin, sender)
    if (cause !== undefined && draft.threadId !== undefined && draft.threadId !== cause.threadId) {
      throw new BusError('cause-mismatch', 'A reply stays on the thread of the envelope that caused it.')
    }
    const threadId = cause?.threadId ?? draft.threadId
    if (threadId === undefined || threadId.length === 0) {
      throw new BusError('thread-required', 'Open a thread before sending, or reply from a session that received an envelope.')
    }
    const thread = this.requireThread(threadId)
    this.assertParticipant(thread, sender)
    if (thread.tokensUsed > this.limits.perThreadTokenBudget) {
      if (thread.state === 'open') await this.freezeOpen(thread.id, 'budget')
      throw new BusError('budget-frozen', `Thread ${thread.id} is over its token budget of ${this.limits.perThreadTokenBudget}.`)
    }
    if (thread.state === 'frozen') throw new BusError('thread-frozen', `Thread ${thread.id} is frozen.`)
    if (thread.state === 'closed') throw new BusError('thread-closed', `Thread ${thread.id} is closed.`)
    const hop = cause === undefined ? 0 : cause.hop + 1
    if (cause !== undefined && forbidsReply(cause.act)) {
      throw new BusError('reply-forbidden', `Replies to ${cause.act} envelopes are rejected.`)
    }
    const recipients = dedupeMembers(await this.expand(draft.to)).filter(member => memberKey(member) !== memberKey(sender))
    if (recipients.length === 0) throw new BusError('recipient-empty', 'The envelope has no recipient other than the sender.')
    this.assertNotRevoked(sender)
    for (const recipient of recipients) this.assertNotRevoked(recipient)
    const chain = this.chain(cause?.envelopeId)
    if (repeatsEdge(chain, sender, recipients)) {
      await this.freezeOpen(thread.id, 'loop')
      throw new BusError('loop-frozen', 'A repeated recipient in this causal chain froze the thread before the hop limit.')
    }
    const trust = origin === undefined ? undefined : this.trustOf(origin)
    if (hop > this.hopLimitOf(thread)) return this.escalate(sender, thread, draft, content, refs, deadline, cause, trust)
    const envelope = this.blankEnvelope({
      thread, sender, to: draft.to, act: draft.act, content, refs, deadline, priority: draft.priority,
      hop, causedBy: cause?.envelopeId, recipients, trust,
    })
    await this.commitEnvelope(envelope, recipients)
    return { disposition: 'delivered', envelope: await this.deliver(envelope, recipients), thread: this.requireThread(thread.id) }
  }

  async freeze(threadId: ThreadId, reason: string, actor: MemberRef): Promise<BusThread> {
    this.assertRunning()
    const explanation = requireText(reason, 'content-invalid', 'A freeze reason must not be empty.')
    const thread = this.requireThread(threadId)
    await this.assertFreezer(thread, actor)
    if (thread.state === 'frozen') throw new BusError('thread-frozen', `Thread ${threadId} is already frozen.`)
    if (thread.state === 'closed') throw new BusError('thread-closed', `Thread ${threadId} is closed.`)
    return this.threadDomain.table('thread').update(threadId, current =>
      copyThread(current, { state: 'frozen', frozenReason: explanation, frozenBy: actor }))
  }

  hopLimit(): number {
    return this.limits.maxHop
  }

  async unfreeze(threadId: ThreadId, actor: MemberRef): Promise<BusThread> {
    this.assertRunning()
    const thread = this.requireThread(threadId)
    await this.assertFreezer(thread, actor)
    if (thread.state === 'open') throw new BusError('not-frozen', `Thread ${threadId} is not frozen.`)
    if (thread.state === 'closed') throw new BusError('thread-closed', `Thread ${threadId} is closed.`)
    return this.threadDomain.table('thread').update(threadId, current =>
      copyThread(current, { state: 'open', clearFreeze: true }))
  }

  thread(threadId: ThreadId): BusThread | undefined {
    this.assertRunning()
    return this.threadDomain.table('thread').get(threadId)
  }

  threads(participant: MemberRef): readonly BusThread[] {
    this.assertRunning()
    const key = memberKey(participant)
    return [...this.threadDomain.table('thread').entries()]
      .map(([, thread]) => thread)
      .filter(thread => thread.participants.some(member => memberKey(member) === key))
      .sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id))
  }

  read(threadId: ThreadId, reader: MemberRef): BusThreadTranscript {
    this.assertRunning()
    const thread = this.requireThread(threadId)
    this.assertParticipant(thread, reader)
    const envelopes = [...this.envelopeDomain.table('envelope').entries()]
      .map(([, envelope]) => envelope)
      .filter(envelope => envelope.threadId === threadId)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
    return { thread, envelopes }
  }

  /** @inheritdoc */
  activity(threadIds: ReadonlySet<ThreadId>): ReadonlyMap<ThreadId, BusThreadActivity> {
    this.assertRunning()
    const latest = new Map<ThreadId, BusEnvelope>()
    for (const [, envelope] of this.envelopeDomain.table('envelope').entries()) {
      if (!threadIds.has(envelope.threadId)) continue
      const current = latest.get(envelope.threadId)
      if (current === undefined || envelope.createdAt > current.createdAt
        || (envelope.createdAt === current.createdAt && envelope.id.localeCompare(current.id) > 0)) {
        latest.set(envelope.threadId, envelope)
      }
    }
    return new Map([...latest].map(([id, { act, hop, createdAt, from, to, delivery: { receipts } }]) => [id, {
      act, hop, createdAt, from, to, maxHop: this.hopLimitOf(this.threadDomain.table('thread').get(id)),
      recipients: receipts.map(receipt => receipt.recipient),
      delivery: receipts.some(receipt => receipt.state === 'failed') ? 'failed'
        : receipts.some(receipt => receipt.state === 'pending') ? 'pending' : 'delivered',
    }]))
  }

  triggering(sessionId: SessionId, sender: MemberRef): BusTrigger | undefined {
    this.assertRunning()
    const cause = this.causes.get(sessionId)
    if (cause === undefined) return undefined
    const envelope = this.envelopeDomain.table('envelope').get(EnvelopeId(cause.envelopeId))
    if (envelope === undefined || envelope.act === 'escalate') return undefined
    if (!addressedTo(envelope, sender)) return undefined
    return { envelopeId: envelope.id, threadId: envelope.threadId, act: envelope.act, hop: envelope.hop }
  }

  onEnvelope(listener: BusEnvelopeListener): () => void {
    this.assertRunning()
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  registerDirectory(directory: BusDirectory): () => void {
    this.assertRunning()
    const previous = this.directory
    this.directory = directory
    return () => {
      if (this.directory === directory) this.directory = previous
    }
  }

  async observe(session: BusSessionRef, event: SessionEvent): Promise<void> {
    if (this.stopped) return
    if (event.type === 'turn/start') {
      this.openTurn.set(session.id, event.data.turn)
      this.turnsOpen.add(session.id)
      const cause = this.causes.get(session.id)
      if (cause !== undefined && cause.turn === undefined) this.causes.set(session.id, { ...cause, turn: event.data.turn })
      return
    }
    if (event.type === 'turn/end') {
      this.turnsOpen.delete(session.id)
      return
    }
    if (event.type === 'user/message') {
      const source = event.data.source
      const kind: string = source.kind
      // AgentLoop logs runtime context beside the input that caused the model request.
      if (kind === 'runtime-context') return
      if (source.kind === 'bus_envelope') {
        const previous = this.causes.get(session.id)
        const open = this.turnsOpen.has(session.id) ? this.openTurn.get(session.id) : undefined
        const turn = bindCauseTurn(open, previous)
        const owner = open === undefined ? undefined : turnOwnerOf(previous, open)
        this.causes.set(session.id, {
          envelopeId: source.envelopeId,
          threadId: source.threadId,
          turn,
          ...turn === undefined && owner !== undefined ? { turnOwner: owner } : {},
        })
      } else {
        this.causes.delete(session.id)
      }
      return
    }
    if (event.type !== 'assistant/message') return
    const cause = this.causes.get(session.id)
    const usage = event.data.usage
    if (cause === undefined || usage === undefined) return
    const payer = cause.turn === event.data.turn
      ? cause
      : cause.turnOwner?.turn === event.data.turn ? cause.turnOwner : undefined
    if (payer === undefined) return
    await this.charge(payer.threadId, payer.envelopeId, session.id, event.data.turn, event.data.step, billableTokens(usage))
  }

  private assertRunning(): void {
    if (this.stopped) throw new BusError('stopped', 'The agent bus has stopped.')
  }

  private assertBound(sender: MemberRef, origin: SessionId | undefined): void {
    if (origin === undefined || this.bindings === undefined) return
    const bound = this.bindings.boundResidentId(origin)
    if (sender.kind !== 'agent' || bound !== sender.resident) {
      throw new BusError('sender-spoofed', 'This session is not bound to the sender.')
    }
  }

  private requireThread(threadId: ThreadId): BusThread {
    const thread = this.threadDomain.table('thread').get(threadId)
    if (thread === undefined) throw new BusError('thread-not-found', `No bus thread has id ${threadId}.`)
    return thread
  }

  private assertParticipant(thread: BusThread, member: MemberRef): void {
    if (!thread.participants.some(participant => memberKey(participant) === memberKey(member))) {
      throw new BusError('not-participant', 'The member is not a participant in this thread.')
    }
  }

  private async assertFreezer(thread: BusThread, actor: MemberRef): Promise<void> {
    if (actor.kind === 'human' || memberKey(actor) === memberKey(thread.starter)) return
    const coordinator = this.directory === undefined ? undefined : await this.directory.coordinatorOf(thread.starter)
    if (coordinator !== undefined && memberKey(coordinator) === memberKey(actor)) return
    throw new BusError('freeze-forbidden', 'Only a human, the thread starter, or the starter\'s coordinator can change the freeze.')
  }

  private async expand(target: BusTarget): Promise<readonly MemberRef[]> {
    if (target.kind !== 'circle') return [target]
    if (target.id.length === 0) throw new BusError('participants-invalid', 'A circle id must not be empty.')
    const directory = this.directory
    if (directory === undefined) throw new BusError('directory-required', 'Circle targets need a registered organization directory.')
    const members = await directory.members(target.id)
    if (members.length === 0) throw new BusError('circle-empty', `Circle ${target.id} has no members.`)
    return members
  }

  private refsOf(draft: BusDraft): readonly BusRef[] {
    const refs = draft.refs ?? []
    for (const ref of refs) {
      if (ref.id.trim().length === 0) throw new BusError('refs-invalid', 'A reference id must not be empty.')
    }
    return refs
  }

  private deadlineOf(draft: BusDraft): string | undefined {
    if (draft.deadline === undefined) return undefined
    if (!Number.isFinite(Date.parse(draft.deadline))) throw new BusError('deadline-invalid', 'deadline must be a date string.')
    return draft.deadline
  }

  private chain(origin: EnvelopeId | undefined): BusEnvelope[] {
    const out: BusEnvelope[] = []
    const seen = new Set<string>()
    let id = origin
    while (id !== undefined) {
      /* v8 ignore next -- causedBy links written by this service do not cycle */
      if (seen.has(id)) return out
      seen.add(id)
      const envelope = this.envelopeDomain.table('envelope').get(id)
      /* v8 ignore next -- triggering only returns an envelope id this service stored */
      if (envelope === undefined) return out
      out.push(envelope)
      id = envelope.causedBy
    }
    return out
  }

  private async escalate(
    sender: MemberRef,
    thread: BusThread,
    draft: BusDraft,
    content: string,
    refs: readonly BusRef[],
    deadline: string | undefined,
    cause: BusTrigger | undefined,
    trust: BusEnvelopeTrust | undefined,
  ): Promise<SendReceipt> {
    const target = await this.escalationTarget(thread)
    const stored = await this.ensureParticipant(thread.id, target)
    const recipients = [target].filter(member => memberKey(member) !== memberKey(sender))
    if (recipients.length === 0) {
      throw new BusError('escalation-unavailable', 'Hop limit reached, and the escalation target is the sender.')
    }
    const envelope = this.blankEnvelope({
      thread: stored,
      sender,
      to: target,
      act: 'escalate',
      content: `Not delivered: the agents reached the limit of ${this.hopLimitOf(stored)} handoffs in this conversation.\n${content}`,
      refs,
      deadline,
      priority: draft.priority,
      hop: this.hopLimitOf(stored) + 1,
      causedBy: cause?.envelopeId,
      recipients,
      trust,
    })
    await this.commitEnvelope(envelope, recipients)
    const delivered = await this.deliver(envelope, recipients)
    return { disposition: 'escalated', envelope: delivered, thread: this.requireThread(stored.id), target }
  }

  private async escalationTarget(thread: BusThread): Promise<MemberRef> {
    const directory = this.directory
    if (directory !== undefined) {
      const coordinator = await directory.coordinatorOf(thread.starter)
      if (coordinator !== undefined) return coordinator
      const owner = await directory.owner()
      if (owner !== undefined) return owner
    }
    if (thread.starter.kind === 'human') return thread.starter
    throw new BusError('escalation-unavailable', 'Hop limit reached, and no coordinator, owner, or human starter is available.')
  }

  private async ensureParticipant(threadId: ThreadId, member: MemberRef): Promise<BusThread> {
    return this.threadDomain.table('thread').update(threadId, (current) => {
      this.assertNotRevoked(member)
      if (current.participants.some(participant => memberKey(participant) === memberKey(member))) return current
      return copyThread(current, { participants: [...current.participants, member] })
    })
  }

  private blankEnvelope(input: {
    thread: BusThread
    sender: MemberRef
    to: BusTarget
    act: BusEnvelope['act']
    content: string
    refs: readonly BusRef[]
    deadline: string | undefined
    priority: BusDraft['priority']
    hop: number
    causedBy: EnvelopeId | undefined
    recipients: readonly MemberRef[]
    trust?: BusEnvelopeTrust | undefined
  }): BusEnvelope {
    return {
      id: EnvelopeId(`env-${this.createId()}`),
      threadId: input.thread.id,
      from: input.sender,
      to: input.to,
      act: input.act,
      content: input.content,
      refs: input.refs,
      ...(input.deadline === undefined ? {} : { deadline: input.deadline }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      hop: input.hop,
      ...(input.causedBy === undefined ? {} : { causedBy: input.causedBy }),
      budgetRef: input.thread.budgetRef,
      ...input.trust === undefined ? {} : { trust: input.trust },
      createdAt: this.clock.now().getTime(),
      delivery: {
        receipts: input.recipients.map(recipient => ({ recipient, state: 'pending' as const })),
        charges: [],
      },
    }
  }

  private async commitEnvelope(envelope: BusEnvelope, recipients: readonly MemberRef[]): Promise<BusEnvelope> {
    const fromKey = memberKey(envelope.from)
    const limit = this.limits.perPairMessagesPerHour
    const hour = envelope.createdAt - HOUR_MS
    return this.envelopeDomain.transaction((tx) => {
      this.assertNotRevoked(envelope.from)
      for (const recipient of recipients) this.assertNotRevoked(recipient)
      const table = tx.table('envelope')
      const existing = table.get(envelope.id)
      if (existing !== undefined) {
        const original = [existing.from, existing.to, existing.content, existing.refs, existing.threadId,
          existing.act, existing.deadline, existing.priority]
        const replay = [envelope.from, envelope.to, envelope.content, envelope.refs, envelope.threadId,
          envelope.act, envelope.deadline, envelope.priority]
        if (!isDeepStrictEqual(original, replay)) {
          throw new BusError('content-invalid', 'The handoff replay differs from its original notification.')
        }
        return existing
      }
      for (const recipient of recipients) {
        const toKey = memberKey(recipient)
        let count = 0
        for (const [, existing] of table.entries()) {
          if (existing.createdAt < hour) continue
          if (countsPair(existing, fromKey, toKey)) count += 1
        }
        if (count >= limit) {
          throw new BusError('pair-rate', `This pair already has ${count} messages in the last hour; the limit is ${limit}.`)
        }
      }
      table.put(envelope.id, envelope)
      return envelope
    })
  }

  private async withDeliveryLock<T>(envelopeId: EnvelopeId, work: () => Promise<T>): Promise<T> {
    const previous = this.deliveryLocks.get(envelopeId) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => gate, () => gate)
    this.deliveryLocks.set(envelopeId, tail)
    await previous.catch(() => undefined)
    try {
      return await work()
    } finally {
      release()
      if (this.deliveryLocks.get(envelopeId) === tail) {
        this.deliveryLocks.delete(envelopeId)
      }
    }
  }

  private async deliver(envelope: BusEnvelope, recipients: readonly MemberRef[]): Promise<BusEnvelope> {
    return this.withDeliveryLock(envelope.id, async () => {
      this.assertRunning()
      let current = this.envelopeDomain.table('envelope').get(envelope.id) ?? envelope
      if (current.delivery.receipts.every(receipt => receipt.state === 'delivered')) return current
      const targets = current.delivery.receipts.length === recipients.length
        ? current.delivery.receipts.map(receipt => receipt.recipient)
        : recipients
      for (const [index, recipient] of targets.entries()) {
        if (current.delivery.receipts[index]?.state === 'delivered') continue
        let receipt: DeliveryReceipt
        try {
          receipt = recipient.kind === 'human'
            ? await this.deliverHuman(current, recipient.principal)
            : await this.deliverResident(current, recipient.resident)
        } catch (error: unknown) {
          receipt = {
            recipient,
            state: 'failed',
            error: error instanceof Error ? error.message : 'delivery failed',
          }
        }
        current = await this.envelopeDomain.table('envelope').update(current.id, latest => ({
          ...latest,
          delivery: {
            receipts: latest.delivery.receipts.map((item, itemIndex) => itemIndex === index ? receipt : item),
            charges: latest.delivery.charges,
          },
        }))
      }
      this.notify(current)
      if (current.delivery.receipts.some(receipt => receipt.state === 'failed')) {
        throw new BusError('delivery-failed', `Delivery of ${current.id} failed for at least one recipient.`)
      }
      return current
    })
  }

  private async deliverResident(envelope: BusEnvelope, resident: ResidentId): Promise<DeliveryReceipt> {
    this.assertNotRevoked({ kind: 'agent', resident })
    const agent = await this.residents.openThread(resident, TopicKey(`bus:${envelope.threadId}`))
    this.assertNotRevoked({ kind: 'agent', resident })
    const message = createUserMessage({
      content: [{ type: 'text', text: frameEnvelope(envelope) }],
      source: envelopeSource(envelope),
    })
    const mode = deliverToAgent(agent, message)
    return { recipient: { kind: 'agent', resident }, state: 'delivered', mode, sessionId: agent.id }
  }

  private async deliverHuman(envelope: BusEnvelope, principal: string): Promise<DeliveryReceipt> {
    const item = await this.inbox.post({
      kind: envelope.act === 'escalate' ? 'alert' : 'mention',
      to: [principal],
      from: envelope.from,
      ...inboxWords(envelope),
      basis: { trigger: envelope.id },
    })
    return { recipient: { kind: 'human', principal }, state: 'delivered', inboxItemId: item.id }
  }

  private async freezeOpen(threadId: ThreadId, reason: string): Promise<void> {
    await this.threadDomain.table('thread').update(threadId, current =>
      copyThread(current, { state: 'frozen', frozenReason: reason }))
  }

  private async charge(
    threadId: string,
    envelopeId: string,
    sessionId: string,
    turn: number,
    step: number,
    tokens: number,
  ): Promise<void> {
    const envelope = this.envelopeDomain.table('envelope').get(EnvelopeId(envelopeId))
    if (envelope === undefined || envelope.threadId !== threadId) return
    await this.envelopeDomain.table('envelope').update(envelope.id, (current) => {
      if (current.delivery.charges.some(charge => charge.sessionId === sessionId && charge.turn === turn && charge.step === step)) {
        return current
      }
      return {
        ...current,
        delivery: {
          receipts: current.delivery.receipts,
          charges: [...current.delivery.charges, { sessionId, turn, step, tokens }],
        },
      }
    })
    await this.recompute(ThreadId(threadId))
  }

  private async recompute(threadId: ThreadId): Promise<void> {
    let total = 0
    for (const [, envelope] of this.envelopeDomain.table('envelope').entries()) {
      if (envelope.threadId !== threadId) continue
      for (const charge of envelope.delivery.charges) total += charge.tokens
    }
    await this.threadDomain.table('thread').update(threadId, current =>
      retoken(current, total, this.limits.perThreadTokenBudget))
  }

  private notify(envelope: BusEnvelope): void {
    for (const listener of this.listeners) {
      try {
        listener(envelope)
      } catch (error: unknown) {
        this.reportListenerError(error)
      }
    }
  }
}

/**
 * Bind a new envelope to the open turn when that turn has no charged cause yet.
 * The agent loop appends `turn/start`, then the step's `user/message` events, then `turn/end`
 * (`packages/core/agent-loop/src/agent.ts`, `turn()` and `step()`), so a bus message observed
 * between `turn/end` and the next `turn/start` belongs to no open turn and waits for that
 * `turn/start`. An envelope observed before `turn/start` is bound by the `turn/start` handler.
 * Both orders charge the same turn.
 * @param openTurn - turn opened by `turn/start` and not yet ended, or `undefined` when no turn is open.
 * @param previous - cause already recorded on this session, if any.
 * @returns the turn to charge now, or `undefined` until the next `turn/start`.
 */
function bindCauseTurn(openTurn: number | undefined, previous: OpenCause | undefined): number | undefined {
  if (openTurn === undefined) return undefined
  if (previous === undefined) return openTurn
  if (previous.turn === undefined || previous.turn === openTurn) return undefined
  return openTurn
}

/**
 * Find the envelope that already pays for the open turn, so a mid-turn envelope does not drop that charge.
 * @param previous - cause recorded before the new envelope, if any.
 * @param openTurn - turn that is open now.
 * @returns the paying envelope, or `undefined` when the open turn has none.
 */
function turnOwnerOf(previous: OpenCause | undefined, openTurn: number): OpenCause['turnOwner'] {
  if (previous === undefined) return undefined
  if (previous.turn === openTurn) return { envelopeId: previous.envelopeId, threadId: previous.threadId, turn: openTurn }
  return previous.turnOwner?.turn === openTurn ? previous.turnOwner : undefined
}

/**
 * Reject draft fields the model must not supply.
 * @param draft - send draft.
 */
function rejectModelControls(draft: BusDraft): void {
  if (draft.from !== undefined) throw new BusError('sender-spoofed', 'The bus sets the sender. A draft must not include from.')
  if (draft.hop !== undefined) throw new BusError('model-hop', 'The bus sets hop. A draft must not include hop.')
  if (draft.causedBy !== undefined) throw new BusError('model-caused-by', 'The bus sets causedBy. A draft must not include causedBy.')
}

/**
 * Whether a reply to this act is rejected.
 * @param act - act of the causing envelope.
 * @returns true for `inform` and `accept`.
 */
function forbidsReply(act: BusTrigger['act']): boolean {
  return act === 'inform' || act === 'accept'
}

/**
 * Whether an envelope counts as one message of a directed pair inside the rate window.
 * @param envelope - stored envelope.
 * @param fromKey - sender key.
 * @param toKey - recipient key.
 * @returns true when this envelope is from that sender to that recipient.
 */
function countsPair(envelope: BusEnvelope, fromKey: string, toKey: string): boolean {
  if (memberKey(envelope.from) !== fromKey) return false
  return envelope.delivery.receipts.some(receipt => memberKey(receipt.recipient) === toKey)
}

/**
 * Whether the sender already addressed any of these recipients in the causal chain.
 * @param chain - causing envelopes, newest last or first; order does not matter.
 * @param sender - member about to send.
 * @param recipients - members about to receive.
 * @returns true when a directed pair repeats.
 */
function repeatsEdge(chain: readonly BusEnvelope[], sender: MemberRef, recipients: readonly MemberRef[]): boolean {
  const from = memberKey(sender)
  const historical = new Set<string>()
  for (const envelope of chain) {
    for (const receipt of envelope.delivery.receipts) historical.add(`${memberKey(envelope.from)}>${memberKey(receipt.recipient)}`)
  }
  return recipients.some(recipient => historical.has(`${from}>${memberKey(recipient)}`))
}

/**
 * Whether the member was a successfully delivered recipient.
 * @param envelope - stored envelope.
 * @param sender - member who would reply.
 * @returns true when delivery to that member succeeded.
 */
function addressedTo(envelope: BusEnvelope, sender: MemberRef): boolean {
  const key = memberKey(sender)
  return envelope.delivery.receipts.some(receipt => receipt.state === 'delivered' && memberKey(receipt.recipient) === key)
}

function requireText(value: string, code: 'content-invalid' | 'topic-invalid', message: string): string {
  if (value.trim().length === 0) throw new BusError(code, message)
  return value
}

function copyThread(thread: BusThread, patch: {
  state?: BusThread['state']
  participants?: readonly MemberRef[]
  tokensUsed?: number
  frozenReason?: string
  frozenBy?: MemberRef
  clearFreeze?: boolean
}): BusThread {
  const frozenReason = patch.clearFreeze === true ? undefined : patch.frozenReason ?? thread.frozenReason
  const frozenBy = patch.clearFreeze === true ? undefined : patch.frozenBy ?? thread.frozenBy
  return {
    id: thread.id,
    topic: thread.topic,
    participants: patch.participants ?? thread.participants,
    starter: thread.starter,
    budgetRef: thread.budgetRef,
    state: patch.state ?? thread.state,
    tokensUsed: patch.tokensUsed ?? thread.tokensUsed,
    createdAt: thread.createdAt,
    ...(frozenReason === undefined ? {} : { frozenReason }),
    ...(frozenBy === undefined ? {} : { frozenBy }),
  }
}

/**
 * Replace token use and freeze an open thread that crosses its budget.
 * @param thread - stored thread.
 * @param tokensUsed - sum of envelope charges.
 * @param budget - per-thread token budget.
 * @returns the thread to store.
 */
function retoken(thread: BusThread, tokensUsed: number, budget: number): BusThread {
  const freeze = tokensUsed > budget && thread.state === 'open'
  return copyThread(thread, freeze
    ? { tokensUsed, state: 'frozen', frozenReason: 'budget' }
    : { tokensUsed })
}
