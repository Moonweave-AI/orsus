/**
 * Browser-safe agent-bus vocabulary: branded ids, envelopes, threads, and the
 * `ctx.agentBus` Service Definition.
 * @module @moonweaveai/orsus-experimental-agent-bus/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import { brandString } from '@moonweaveai/orsus-brand'
import type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session'

export type { MemberRef } from '@moonweaveai/orsus-experimental-resident/types'

/** Identifies one bus thread. */
export type ThreadId = Branded<'ThreadId'>

/**
 * Brand a bus thread id.
 * @param value - id minted by the bus or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ThreadId(value: string): ThreadId {
  return brandString<ThreadId>(value)
}

/** Identifies one envelope. */
export type EnvelopeId = Branded<'EnvelopeId'>

/**
 * Brand an envelope id.
 * @param value - id minted by the bus or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function EnvelopeId(value: string): EnvelopeId {
  return brandString<EnvelopeId>(value)
}

/** Identifies one circle. The organization package brands the same string. */
export type CircleId = Branded<'CircleId'>

/**
 * Brand a circle id.
 * @param value - id the organization directory issued.
 * @returns the same string with its compile-time brand.
 */
export function CircleId(value: string): CircleId {
  return brandString<CircleId>(value)
}

/** Every envelope act. */
export const BUS_ACTS = [
  'inform', 'request', 'accept', 'reject', 'handoff', 'cfp', 'bid', 'award', 'escalate', 'meeting',
] as const

/** What an envelope asks the recipient to do. */
export type BusAct = (typeof BUS_ACTS)[number]

/** Every envelope priority. */
export const BUS_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const

/** How soon the recipient should treat the envelope. */
export type BusPriority = (typeof BUS_PRIORITIES)[number]

/** Every reference kind an envelope can cite. */
export const BUS_REF_KINDS = ['task', 'page', 'signal'] as const

/** A task, page revision, or signal an envelope points at. `signal` is kept for stored envelopes; no tool offers it. */
export interface BusRef {
  readonly kind: (typeof BUS_REF_KINDS)[number]
  readonly id: string
}

/** A resident, a human, or a circle whose current members receive the envelope. */
export type BusTarget =
  | MemberRef
  | { readonly kind: 'circle'; readonly id: CircleId }

/** Every thread state. `closed` is honored when stored; the service does not close threads. */
export const BUS_THREAD_STATES = ['open', 'frozen', 'closed'] as const

/** Whether a thread accepts envelopes. */
export type BusThreadState = (typeof BUS_THREAD_STATES)[number]

/** One stored bus thread. */
export interface BusThread {
  readonly id: ThreadId
  readonly topic: string
  /** Members after circle expansion. The starter is included. */
  readonly participants: readonly MemberRef[]
  readonly starter: MemberRef
  readonly budgetRef: string
  readonly state: BusThreadState
  /** Provider tokens charged from turns caused by envelopes in this thread. */
  readonly tokensUsed: number
  /** Epoch milliseconds. */
  readonly createdAt: number
  /** Why the thread is frozen, when `state` is `frozen`. */
  readonly frozenReason?: string | undefined
  /** Who froze the thread, when a caller did. Automatic freezes omit it. */
  readonly frozenBy?: MemberRef | undefined
}

/** Fields a caller supplies to open a thread. The bus mints the id and stamps time. */
export interface OpenThreadRequest {
  readonly topic: string
  /** Residents, humans, and circles. Circles expand to their current members. */
  readonly participants: readonly BusTarget[]
  readonly budgetRef: string
  /** Trusted callers may reuse a durable operation key for the same thread. */
  readonly requestKey?: string
}

/** Delivery of one envelope to one member. */
export const DELIVERY_STATES = ['pending', 'delivered', 'failed'] as const

/** Whether one recipient has the envelope. */
export type DeliveryState = (typeof DELIVERY_STATES)[number]

/** How a resident thread accepted the envelope. */
export type DeliveryMode = 'steer' | 'followup'

/** One recipient's delivery record. */
export interface DeliveryReceipt {
  readonly recipient: MemberRef
  readonly state: DeliveryState
  /** Set when a resident thread accepted the envelope. */
  readonly mode?: DeliveryMode | undefined
  /** Resident session that accepted the envelope. */
  readonly sessionId?: string | undefined
  /** Inbox item created for a human recipient. */
  readonly inboxItemId?: string | undefined
  /** Failure text when `state` is `failed`. */
  readonly error?: string | undefined
}

/** Provider tokens from one assistant step, charged to the causing envelope. */
export interface TokenCharge {
  readonly sessionId: string
  readonly turn: number
  readonly step: number
  readonly tokens: number
}

/** Delivery progress and token charges stored with an envelope. */
export interface EnvelopeDelivery {
  readonly receipts: readonly DeliveryReceipt[]
  readonly charges: readonly TokenCharge[]
}

/** Trust a sender's taint gives an envelope: `internal` when the sending Session carried no untrusted input, else `untrusted`. */
export type BusEnvelopeTrust = 'internal' | 'untrusted'

/**
 * Names the taint stamp of a sending Session.
 * @param session - the Session that sent the envelope.
 * @returns the stamp, or undefined when this source does not know the Session.
 */
export type BusTrustSource = (session: SessionId) => BusEnvelopeTrust | undefined

/**
 * Names a higher hop limit a person chose for one thread.
 * @param thread - the thread being sent on.
 * @returns the limit, or undefined when this source holds no choice for the thread.
 */
export type BusHopLimitSource = (thread: BusThread) => number | undefined

/** One stored envelope, including delivery. */
export interface BusEnvelope {
  readonly id: EnvelopeId
  readonly threadId: ThreadId
  readonly from: MemberRef
  /** The caller's target before circle expansion. */
  readonly to: BusTarget
  readonly act: BusAct
  readonly content: string
  readonly refs: readonly BusRef[]
  /** Date string supplied by the caller, when any. */
  readonly deadline?: string | undefined
  readonly priority?: BusPriority | undefined
  /** Hop along the causal chain. The service assigns it. */
  readonly hop: number
  /** Envelope that caused this one, when it is a reply. */
  readonly causedBy?: EnvelopeId | undefined
  readonly budgetRef: string
  /**
   * Taint of the sending Session when the envelope was sent. Absent when no taint service was mounted or the sender
   * was not a Session; an absent stamp reads as `untrusted` to every consumer.
   */
  readonly trust?: BusEnvelopeTrust | undefined
  /** Epoch milliseconds. */
  readonly createdAt: number
  readonly delivery: EnvelopeDelivery
}

/**
 * A send the service accepts. `from`, `hop`, and `causedBy` are rejected when
 * present: the service fills them.
 */
export interface BusDraft {
  readonly to: BusTarget
  readonly act: BusAct
  readonly content: string
  readonly refs?: readonly BusRef[]
  readonly deadline?: string
  readonly priority?: BusPriority
  /** Thread to send on when this session has no causing envelope. */
  readonly threadId?: ThreadId
  /** Rejected. The sender argument is the only from. */
  readonly from?: MemberRef
  /** Rejected. The service assigns hop. */
  readonly hop?: number
  /** Rejected. The service assigns causedBy. */
  readonly causedBy?: EnvelopeId
}

/** Result of a send that was delivered or escalated. */
export type SendReceipt =
  | { readonly disposition: 'delivered'; readonly envelope: BusEnvelope; readonly thread: BusThread }
  | {
    readonly disposition: 'escalated'
    readonly envelope: BusEnvelope
    readonly thread: BusThread
    readonly target: MemberRef
  }

/** A thread and the envelopes stored on it, oldest first. */
export interface BusThreadTranscript {
  readonly thread: BusThread
  readonly envelopes: readonly BusEnvelope[]
}

/** The latest envelope metadata used for a Host operator's handoff topology. */
export interface BusThreadActivity {
  readonly from: MemberRef
  readonly to: BusTarget
  readonly recipients: readonly MemberRef[]
  readonly act: BusAct
  readonly hop: number
  readonly maxHop: number
  readonly createdAt: number
  readonly delivery: DeliveryState
}

/** The envelope that caused the current session turn, when the sender may reply to it. */
export interface BusTrigger {
  readonly envelopeId: EnvelopeId
  readonly threadId: ThreadId
  readonly act: BusAct
  readonly hop: number
}

/** Receives each envelope after its delivery records are stored. */
export type BusEnvelopeListener = (envelope: BusEnvelope) => void

/**
 * Current circle membership and escalation targets. The organization package
 * registers an implementation; without one, circle sends and coordinator
 * escalation fail at the call.
 */
export interface BusDirectory {
  /**
   * Current members of a circle.
   * @param circleId - circle to expand.
   * @returns members at this moment. Empty means the circle has none.
   */
  members(circleId: CircleId): Promise<readonly MemberRef[]>
  /**
   * Coordinator of the thread starter, when the organization has one.
   * @param starter - member who opened the thread.
   * @returns the coordinator, or `undefined` when the starter has none.
   */
  coordinatorOf(starter: MemberRef): Promise<MemberRef | undefined>
  /**
   * Deployment owner who receives hop escalation when no coordinator exists.
   * @returns the owner, or `undefined` when none is registered.
   */
  owner(): Promise<MemberRef | undefined>
}

/** A session id the bus can attribute. Session objects satisfy it. */
export interface BusSessionRef {
  readonly id: SessionId
}

/** Numeric limits copied from plugin config. */
export interface BusLimits {
  /** Highest hop a reply may carry. A larger hop escalates instead of sending. */
  readonly maxHop: number
  /** Thread token total that freezes the thread when exceeded. */
  readonly perThreadTokenBudget: number
  /** Messages one sender may address to one recipient in a rolling hour. */
  readonly perPairMessagesPerHour: number
}

/**
 * Agent bus Service Definition. The provider stores threads and envelopes and
 * delivers them; tools and hosts call it on behalf of a member.
 */
export interface AgentBusService {
  /**
   * Read whether a resident is barred from new Bus work.
   * @param resident - resident whose current Bus authorization is checked.
   * @returns true when offboarding revoked the resident's access and fresh approval has not restored it.
   */
  isResidentRevoked(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): boolean

  /**
   * Durably deny sends and delivery for a departing resident and remove thread subscriptions.
   * @param resident - identity whose access to revoke; repeating the call is harmless.
   */
  revokeResident(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): Promise<void>
  /**
   * Allow newly approved bus work; historical thread subscriptions stay removed.
   * @param resident - identity covered by a new approval verified by the caller.
   */
  restoreResident(resident: import('@moonweaveai/orsus-experimental-resident/types').ResidentId): Promise<void>
  /**
   * Persist one handoff envelope under a durable operation key before ownership changes.
   * Retry preserves its envelope identity; delivery may repeat after an interrupted receipt write.
   * @param key - durable notification identity.
   * @param sender - trusted coordinator initiating the handoff.
   * @param draft - handoff content on an existing thread.
   * @returns committed notification; conflicting reuse rejects without replacing it.
   */
  handoff(key: string, sender: MemberRef, draft: BusDraft): Promise<BusEnvelope>

  /**
   * Open a thread. Circles in `participants` expand to their current members.
   * @param sender - member opening the thread. Stored as the starter and included in `participants`.
   * @param request - topic, participants, and budget account.
   * @returns the stored thread. Reusing a key returns the same id and rejects a different request.
   * @throws BusError `topic-invalid` when the topic is blank.
   * @throws BusError `budget-invalid` when `budgetRef` is blank.
   * @throws BusError `directory-required` when a circle is named and no directory is registered.
   * @throws BusError `circle-empty` when a circle has no current members.
   * @throws BusError `stopped` when the service has stopped.
   */
  openThread(sender: MemberRef, request: OpenThreadRequest): Promise<BusThread>

  /**
   * Validate and deliver one envelope. Hop and `causedBy` come from the
   * causing envelope on `origin`, never from `draft`.
   * @param sender - member the envelope is from.
   * @param draft - target, act, and content. `from`, `hop`, and `causedBy` are rejected.
   * @param origin - session whose current bus envelope caused this send, when it is a reply.
   * @returns the delivered envelope, or the escalation envelope when hop exceeds the limit.
   * @throws BusError when the send is rejected or delivery fails. A loop or an exhausted token budget freezes the thread first.
   */
  send(sender: MemberRef, draft: BusDraft, origin?: SessionId): Promise<SendReceipt>

  /**
   * Freeze an open thread. A human, the starter, or the starter's coordinator may freeze it.
   * @param threadId - thread to freeze.
   * @param reason - non-empty explanation stored on the thread.
   * @param actor - who is freezing it.
   * @returns the frozen thread.
   * @throws BusError `freeze-forbidden` when `actor` may not freeze it.
   * @throws BusError `thread-frozen` or `thread-closed` when the thread is not open.
   * @throws BusError `thread-not-found` when the id is unknown.
   */
  freeze(threadId: ThreadId, reason: string, actor: MemberRef): Promise<BusThread>

  /**
   * Open a frozen thread again.
   * @param threadId - thread to open.
   * @param actor - who is unfreezing it. The same members who may freeze may unfreeze.
   * @returns the open thread.
   * @throws BusError `not-frozen` when the thread is open.
   * @throws BusError `thread-closed` when the thread is closed.
   */
  unfreeze(threadId: ThreadId, actor: MemberRef): Promise<BusThread>

  /**
   * Read the deployment's hop limit, past which a send is escalated instead of delivered.
   * @returns the configured maximum hop.
   */
  hopLimit(): number

  /**
   * Read one thread.
   * @param threadId - thread to read.
   * @returns the thread, or `undefined` when none has that id.
   */
  thread(threadId: ThreadId): BusThread | undefined

  /**
   * List threads that include a member, newest first.
   * @param participant - member whose threads to list.
   * @returns matching threads.
   */
  threads(participant: MemberRef): readonly BusThread[]

  /**
   * Read a thread and its envelopes for a participant.
   * @param threadId - thread to read.
   * @param reader - member who must be a participant.
   * @returns the thread and its envelopes, oldest first.
   * @throws BusError `not-participant` when `reader` is not on the thread.
   * @throws BusError `thread-not-found` when the id is unknown.
   */
  read(threadId: ThreadId, reader: MemberRef): BusThreadTranscript

  /**
   * Read the most recent envelope metadata on each requested thread. A Host caller serving a user must
   * authorize the thread and every endpoint before disclosure. Results omit message text and delivery errors.
   * @param threadIds - authorized candidate thread ids.
   * @returns the latest recorded activity for threads with envelopes.
   */
  activity(threadIds: ReadonlySet<ThreadId>): ReadonlyMap<ThreadId, BusThreadActivity>

  /**
   * The envelope a session may reply to.
   * An `escalate` envelope is not a reply cause. A session that is not a delivered recipient gets `undefined`.
   * @param sessionId - session that received a bus envelope.
   * @param sender - member who would reply.
   * @returns the cause, or `undefined` when this session should start a new chain.
   */
  triggering(sessionId: SessionId, sender: MemberRef): BusTrigger | undefined

  /**
   * Observe envelopes after delivery records are stored.
   * @param listener - called with the stored envelope. It must not mutate the record.
   * @returns a disposer that removes the listener.
   */
  onEnvelope(listener: BusEnvelopeListener): () => void

  /**
   * Register circle membership and escalation targets.
   * @param directory - directory the organization package supplies.
   * @returns a disposer that restores the previous directory.
   */
  registerDirectory(directory: BusDirectory): () => void

  /**
   * Register the producer of envelope trust stamps. Each sent envelope is stamped with the first answer for its
   * sending Session; an envelope no source answers for carries no stamp and reads as untrusted.
   * @param source - maps the sending Session to its stamp (see {@link BusTrustSource}).
   * @returns a disposer that removes the source.
   */
  registerTrustSource(source: (session: SessionId) => 'internal' | 'untrusted' | undefined): () => void

  /**
   * Register a source of per-thread hop limits. A thread's limit is the highest of the configured `maxHop` and every
   * source's answer, so a source can only extend the threads it answers for.
   * @param source - maps a thread to its chosen limit (see {@link BusHopLimitSource}).
   * @returns a disposer that removes the source.
   */
  registerHopLimit(source: BusHopLimitSource): () => void

  /**
   * Record one committed session event. The plugin registers this on `session/event`.
   * Token charges apply when the turn's user message source is `bus_envelope`.
   * AgentLoop runtime-context snapshots preserve the reply cause and paying envelope.
   * An envelope observed while no turn is open, or while the open turn already has a charged envelope,
   * is charged from the next `turn/start`. Turns whose user message is not a bus envelope are not charged.
   * @param session - session that appended the event.
   * @param event - the appended event.
   */
  observe(session: BusSessionRef, event: SessionEvent): Promise<void>
}
