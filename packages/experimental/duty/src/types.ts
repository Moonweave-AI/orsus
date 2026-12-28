/**
 * Duty admission vocabulary: branded ids, trigger events, admission decisions,
 * and ledger types for resident agents.
 * @module @moonweaveai/orsus-experimental-duty/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { ContentBlock, UserMessage } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { ResidentIdentityFields } from '@moonweaveai/orsus-experimental-resident'
import type {
  AutonomyLevel, DutyId, MemberRef, ResidentId, TopicKey,
} from '@moonweaveai/orsus-experimental-resident/types'
import type { SocialAttentionGateDelegate } from './interruption-types.ts'

export type { DutyId, MemberRef, ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'

/** The permission of triggered work: "Ask for approval", "Approve for me", or "Full access". */
export type TriggerPermission = 'ask' | 'auto' | 'full'

/** Identifies one trigger event submitted to the admission pipeline. */
export type TriggerEventId = Branded<'TriggerEventId'>

/**
 * Brand a trigger event id.
 * @param value - id string minted by the event producer or caller.
 * @returns the same string with its compile-time brand.
 */
export function TriggerEventId(value: string): TriggerEventId {
  return value as TriggerEventId
}

/** Identifies the authenticated human principal who authored a `chat` or `owner` trigger event. */
export type TriggerPrincipalId = Branded<'TriggerPrincipalId'>

/**
 * Brand a trigger principal id.
 * @param value - principal id authenticated by the caller or Host.
 * @returns the same string with its compile-time brand.
 */
export function TriggerPrincipalId(value: string): TriggerPrincipalId {
  return value as TriggerPrincipalId
}

/** Origin details of a trigger event. */
export interface TriggerEventOrigin {
  /** Machine-readable name of the producing source. */
  readonly source: string
  /** Optional source-relative reference, such as a webhook delivery id or space page id. */
  readonly ref?: string | undefined
}

/**
 * How far the origin of a trigger event is trusted.
 * - `verified`: confirmed by a human or trusted system.
 * - `internal`: produced by the harness or local platform.
 * - `untrusted`: external input (webhooks, internet feeds, external messages).
 */
export type TriggerTrust = 'verified' | 'internal' | 'untrusted'

/** One event submitted to the duty admission pipeline. */
export interface TriggerEvent {
  /** Unique id for this event instance. */
  readonly id: TriggerEventId
  /** Category or trigger kind matching duty trigger specifications. */
  readonly kind: string
  /** Producing source details. */
  readonly origin: TriggerEventOrigin
  /**
   * Trust level the producer claims. Admission assigns the level by `kind` ({@link admissionTrustFor}); the claim
   * can only lower it.
   */
  readonly trust: TriggerTrust
  /**
   * Authenticated human principal who authored an item of kind `chat` or `owner`.
   * Admission verifies active owner standing before allowing `verified`; otherwise the trigger is `untrusted`.
   */
  readonly principal?: TriggerPrincipalId | undefined
  /**
   * Authenticated peer resident who authored an internal `chat` trigger.
   * Admission verifies that the resident exists and is not archived before allowing `internal`.
   */
  readonly authorResident?: ResidentId | undefined
  /** Deduplication key checked within duty cooldown windows. */
  readonly dedupeKey: string
  /** When the event occurred in the outside world or at source. */
  readonly occurredAt: Date
  /** Message blocks carried by this trigger event. */
  readonly payload: readonly ContentBlock[]
  /** Exact duty to evaluate. Requires exactly one explicit resident target; other duties are excluded. */
  readonly targetDutyId?: DutyId
  /** Optional explicit recipient residents; omission routes by subscriptions and duties. */
  readonly targets?: readonly ResidentId[] | undefined
  /** Optional hint used when deriving thread topic keys. */
  readonly topicHint?: string | undefined
  /**
   * Ceilings the producer requires before the resident runs. Duty admission drops the event when the budget
   * allows no further spend, and installs the autonomy ceiling before follow-up.
   */
  readonly limits?: {
    readonly autonomyCap: AutonomyLevel
    readonly budgetCap: number
    /** Permission a person chose for this work; with it the duty's level does not limit the work. */
    readonly permission?: TriggerPermission | undefined
  } | undefined
}

/** Options controlling who retries quiet-hours deferrals. */
export interface DutyDeliveryOptions {
  /** `caller` suppresses Duty timers; omission leaves redelivery with Duty. */
  readonly deferredRedelivery?: 'caller' | undefined
  /** Aborted when the caller no longer wants the turn; admission then queues nothing. */
  readonly signal?: AbortSignal | undefined
}

/**
 * An event producer that registers with the duty service as an effect.
 */
export interface TriggerSource {
  /** Trigger kind emitted by this source. */
  readonly kind: string
  /** Human-readable description of this source instance. */
  describe(): string
  /**
   * Start producing events.
   * @param emit - sink to deliver emitted events to the admission pipeline.
   * @returns unregister / stop disposer.
   */
  start(emit: (event: TriggerEvent) => void): () => void
}

/** Reasons why an event or duty activation was dropped during admission. */
export type DropReason =
  | 'invalid-event'
  | 'no-route'
  | 'duplicate'
  | 'cooldown'
  | 'daily-cap'
  | 'token-cap'
  | 'concurrency-limit'
  | 'paused'
  | 'triage-noop'
  | 'lifecycle'
  | 'admission-hook'
  | 'autonomy-cap'

/** Ceilings an automation trigger asks duty admission to install. */
export interface TriggerLimitBinding {
  readonly dutyId: DutyId
  readonly dutyAutonomy: AutonomyLevel
  readonly autonomyCap: AutonomyLevel
  readonly budgetCap: number
  readonly permission?: TriggerPermission | undefined
}

/** Admitted trigger activated an idle thread. */
export interface ActivatedDecision {
  readonly decision: 'activated'
  readonly eventId: TriggerEventId
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly topicKey: TopicKey
  readonly sessionId: SessionId
  /** Memory did not answer within the budget, so the turn starts without recalled memory. Not in the ledger. */
  readonly withoutMemory?: true | undefined
}

/** Admitted trigger coalesced into an already-running thread's inbox. */
export interface CoalescedDecision {
  readonly decision: 'coalesced'
  readonly eventId: TriggerEventId
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly topicKey: TopicKey
  readonly sessionId: SessionId
  /** See {@link ActivatedDecision.withoutMemory}. */
  readonly withoutMemory?: true | undefined
}

/** Trigger was deferred due to active quiet hours; will be re-evaluated at `until`. */
export interface DeferredDecision {
  readonly decision: 'deferred'
  readonly eventId: TriggerEventId
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly until: Date
  readonly reason: 'quiet-hours'
}

/** Trigger was dropped at validation, routing, rule filtering, triage, or admission. */
export interface DroppedDecision {
  readonly decision: 'dropped'
  readonly eventId: TriggerEventId
  readonly residentId?: ResidentId | undefined
  readonly dutyId?: DutyId | undefined
  readonly reason: DropReason
  readonly message?: string | undefined
}

/** One of the four admission pipeline outcomes. */
export type AdmissionDecision =
  | ActivatedDecision
  | CoalescedDecision
  | DeferredDecision
  | DroppedDecision

/** Admission stage name. */
export type StageName = 'normalize' | 'route' | 'rule-filter' | 'triage' | 'admission' | 'execute'

/** Outcome status for a single pipeline stage. */
export type StageStatus = 'pass' | 'skip' | 'drop' | 'defer' | 'coalesce'

/** Record of one stage's evaluation. */
export interface StageRecord {
  readonly status: StageStatus
  readonly detail?: string | undefined
}

/**
 * A person's message to one resident in a direct conversation, admitted by the built-in direct-message
 * route. It needs no stored duty. It is not a {@link TriggerEvent}, so trigger sources and webhooks cannot
 * express it, and `sender` admits no agent.
 */
export interface DirectMessage {
  /** Ledger id of this delivery. */
  readonly eventId: TriggerEventId
  readonly residentId: ResidentId
  /** The person who wrote the message. The caller authenticates this person. */
  readonly sender: Extract<MemberRef, { readonly kind: 'human' }>
  /** Direct message, or channel that mentions the resident. Its work thread topic is `chat:<conversationId>`. */
  readonly conversationId: string
  /** Stable message id. One id reaches one resident once per process. */
  readonly messageId: string
  readonly occurredAt: Date
  /** Message text, used for memory recall. */
  readonly content: string
  /** The exact user message queued on the work thread; its `source` identifies the conversation. */
  readonly message: UserMessage
  /** Aborted when the caller no longer wants the turn; admission then queues nothing. */
  readonly signal?: AbortSignal | undefined
}

/** Fields every decision of the built-in direct-message route carries instead of a duty id. */
export interface DirectMessageRoute {
  readonly route: 'direct-message'
  readonly dutyId?: undefined
  readonly eventId: TriggerEventId
}

/** Work thread that received a direct message. */
export interface DirectMessageThread extends DirectMessageRoute {
  readonly residentId: ResidentId
  readonly topicKey: TopicKey
  readonly sessionId: SessionId
}

/** The message started an idle work thread. */
export interface DirectMessageActivated extends DirectMessageThread {
  readonly decision: 'activated'
  /** See {@link ActivatedDecision.withoutMemory}. */
  readonly withoutMemory?: true | undefined
}

/** The message joined a work thread that was already running. */
export interface DirectMessageCoalesced extends DirectMessageThread {
  readonly decision: 'coalesced'
  /** See {@link ActivatedDecision.withoutMemory}. */
  readonly withoutMemory?: true | undefined
}

/** The resident is in quiet hours. Nothing is queued or retried; the sender sends again after `until`. */
export interface DirectMessageDeferred extends DirectMessageRoute {
  readonly decision: 'deferred'
  readonly residentId: ResidentId
  readonly until: Date
  readonly reason: 'quiet-hours'
}

/** Admission refused the message. Nothing is queued. */
export interface DirectMessageDropped extends DirectMessageRoute {
  readonly decision: 'dropped'
  readonly residentId: ResidentId
  readonly reason: DropReason
  readonly message?: string | undefined
}

/** Result of {@link DutyService.deliverDirectMessage}. */
export type DirectMessageDecision =
  | DirectMessageActivated | DirectMessageCoalesced | DirectMessageDeferred | DirectMessageDropped

/** Model usage that one turn of a resident work thread, or of a Session descended from it, recorded. */
export interface DutyTurnUsage {
  /** Session that ran the turn. */
  readonly sessionId: SessionId
  readonly turn: number
  /** Time of the latest usage sample (epoch milliseconds). */
  readonly at: number
  /** Provider-reported uncached input, cache read, cache write, and output tokens. */
  readonly tokens: number
  /** Provider-reported fee in US dollars; absent when no sample of the turn reports one. */
  readonly costUsd?: number | undefined
}

/** Stored duty admission record in the duty ledger. */
export interface DutyLedgerRecord {
  /** Unique id for this ledger entry. */
  readonly id: string
  /** Trigger event id. */
  readonly eventId: TriggerEventId
  /** Resident evaluated, when routed. */
  readonly residentId?: ResidentId | undefined
  /** Duty evaluated, when routed. */
  readonly dutyId?: DutyId | undefined
  /** Instant the event occurred (epoch milliseconds). */
  readonly occurredAt: number
  /** Individual stage outcomes in order. */
  readonly stageOutcomes: Readonly<Record<string, StageRecord>>
  /** Processing timings. */
  readonly timings: {
    readonly receivedAt: number
    readonly completedAt: number
    readonly durationMs: number
  }
  /** Reference or session id from triage, when evaluated. */
  readonly triageRef?: string | undefined
  /** Final admission decision. A direct-message decision carries `route` and no duty id. */
  readonly decision: AdmissionDecision | DirectMessageDecision
  /** Sum in US dollars of the fees in `usage`; absent while none of them reports a fee. */
  readonly cost?: number | undefined
  /**
   * Turns charged to this delivery: each turn of its work thread and of that thread's descendants is
   * charged to the latest delivery recorded for the thread when the turn first reports usage.
   */
  readonly usage?: readonly DutyTurnUsage[] | undefined
  /** When this ledger record was written (epoch milliseconds). */
  readonly createdAt: number
}

/** Query range for reading duty ledger records. */
export interface DutyLedgerRange {
  /** Read records occurred at or after this date. */
  readonly since?: Date | undefined
  /** Read records occurred at or before this date. */
  readonly until?: Date | undefined
  /** Maximum number of records to return. */
  readonly limit?: number | undefined
  /** Also return direct-message route records. Omit it to read duty records only. */
  readonly directMessages?: boolean | undefined
}

/** Target scope that can be paused or resumed. */
export type PauseTarget =
  | 'all'
  | ResidentId
  | { readonly kind: 'resident'; readonly id: ResidentId }
  | { readonly kind: 'circle'; readonly id: string }

/** Durable pause record stored in the paused_targets table. */
export interface StoredPauseRecord {
  readonly targetKey: string
  readonly target: PauseTarget
  readonly reason: string
  readonly actor: MemberRef
  readonly pausedAt: number
}

/** Candidate (resident, duty) pair submitted to triage. */
export interface TriageCandidate {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  readonly event: TriggerEvent
}

/** Decision from the triage stage for one candidate. */
export interface TriageDecision {
  readonly eventId: TriggerEventId
  readonly act: boolean
  readonly dutyId: DutyId
  readonly priority?: 'low' | 'normal' | 'high' | 'urgent' | undefined
  readonly topicKey?: TopicKey | undefined
  readonly reason?: string | undefined
  /** Reference to the recorded triage assistant event when one was available. */
  readonly triageRef?: string | undefined
}

/** Handler invoked during stage 4 (triage) to evaluate candidate triggers. */
export type TriageHandler = (candidates: readonly TriageCandidate[]) => Promise<readonly TriageDecision[]>

/**
 * Check consulted before routing and again for the selected resident, before the rule filter.
 * Distinct from any later per-delivery hook. An empty string is a denial.
 */
export interface DutyLifecycleAdmission {
  /**
   * Refuse every delivery until this check can decide.
   * @returns a denial reason, or undefined when delivery may continue to per-resident checks.
   * An empty string is a denial. Omit the method to decide per resident only.
   */
  denyAll?(): string | undefined
  /**
   * Refuse delivery for one resident after routing selects that resident.
   * @param residentId - resident the event would activate.
   * @returns a denial reason, or undefined when this check allows the resident.
   * An empty string is a denial.
   */
  deny(residentId: ResidentId): string | undefined
}


/**
 * Charter fields of the experiment version assigned to one trigger.
 * Delivery copies this onto the queued `duty-trigger` message.
 */
export interface DutyTriggerExperiment extends ResidentIdentityFields {
  readonly variant: 'a' | 'b'
}

/** A trigger that passed admission and has not been delivered. */
export interface AdmittedTrigger {
  readonly residentId: ResidentId
  readonly dutyId: DutyId
  /** The event whose id the queued trigger message will carry. */
  readonly event: TriggerEvent
  /**
   * Identity of the experiment version assigned to this trigger.
   * A hook may set it before returning. Absent when the trigger has no assignment.
   */
  experiment?: DutyTriggerExperiment | undefined
}

/**
 * Runs after admission checks pass and before the trigger is delivered.
 * @param trigger - the admitted trigger.
 * @returns a promise that settles before delivery. Rejection skips delivery.
 */
export type DutyAdmissionHook = (trigger: AdmittedTrigger) => Promise<void>

/** High-priority interactive user activity observed by duty admission (used to pause conflicting background tasks). */
export interface DutyUserActivity {
  readonly residentId?: ResidentId | undefined
  readonly conversationId?: string | undefined
  readonly principal?: string | undefined
  readonly at: number
}

/** Public service interface provided at `ctx.duties`. */
export interface DutyService {
  /**
   * Register a trigger source as an effect.
   * @param source - source instance to start and observe.
   * @returns unregister disposer that stops the source.
   */
  registerSource(source: TriggerSource): () => void

  /**
   * Submit an event to the admission pipeline.
   * @param event - incoming trigger event.
   * @param options - caller-owned deferred retries; omit for Duty-owned timers.
   * @returns final admission decision.
   */
  deliver(event: TriggerEvent, options?: DutyDeliveryOptions): Promise<AdmissionDecision>

  /**
   * Admit and queue a person's direct message to one resident through the built-in route. It runs the
   * duty pipeline's resident, workforce, pause, freeze, work-thread, concurrency and token checks and
   * writes the ledger. It skips triage, duty cooldowns and `beforeDelivery` hooks, which need a duty.
   * Quiet hours defer without a retry. A per-resident daily limit and the deployment daily activation
   * cap apply. The Session's autonomy limits apply to the turn like any other unverified input.
   * @param message - the message and the exact user message to queue.
   * @returns the decision the sender is told.
   */
  deliverDirectMessage(message: DirectMessage): Promise<DirectMessageDecision>

  /**
   * Read duty ledger records for a resident within a date range.
   * @param resident - resident whose ledger to query.
   * @param range - optional time bounds and result limit.
   * @returns matching ledger records, ordered newest first.
   */
  ledger(resident: ResidentId, range?: DutyLedgerRange): Promise<readonly DutyLedgerRecord[]>

  /**
   * Read the turn usage recorded on a resident's ledger rows, direct-message rows included, by the time the
   * usage was reported rather than the time of the triggering event.
   * @param resident - resident whose usage to read.
   * @param since - earliest usage time to return.
   * @returns matching turn usage in no particular order.
   */
  usageSince(resident: ResidentId, since: Date): Promise<readonly DutyTurnUsage[]>

  /**
   * How many automation runs a resident took today (UTC) and the most it takes in a day. `own` marks the limit of
   * the resident's own automation duty. A provider without a daily limit omits the method or returns nothing.
   * @param resident - resident to read.
   * @returns the count and the limit.
   */
  automationUseToday?(resident: ResidentId): { readonly used: number; readonly limit: number; readonly own?: true } | undefined

  /**
   * Read the work topics of a resident's admissions that reserved an activation and have not yet queued their trigger.
   * @param resident - resident to read.
   * @returns the topic keys, one per in-flight admission, in no particular order.
   */
  pendingTopics(resident: ResidentId): readonly TopicKey[]

  /**
   * Pause admissions for a target.
   * @param target - resident, circle, or 'all'.
   * @param reason - human-readable pause reason.
   * @param actor - member who commanded the pause.
   */
  pause(target: PauseTarget, reason: string, actor: MemberRef): Promise<void>

  /**
   * Resume admissions for a paused target.
   * @param target - resident, circle, or 'all'.
   * @param actor - member who commanded the resume.
   */
  resume(target: PauseTarget, actor: MemberRef): Promise<void>

  /**
   * Check whether admissions are paused for a resident.
   * @param target - resident to check.
   * @returns true if paused individually or via 'all'.
   */
  isPaused(target: ResidentId): boolean

  /**
   * Configure an optional triage handler (expanded in P2-B2).
   * @param handler - custom triage evaluation function, or undefined for default pass-through.
   */
  setTriageHandler(handler?: TriageHandler): void

  /**
   * Register a check that can refuse delivery before routing, and refuse one resident before the rule filter.
   * This is not a per-delivery hook. The first denial wins. No registration leaves delivery unchanged.
   * @param check - the check. An empty denial string is still a denial.
   * @returns a disposer that removes this registration.
   * @throws DutyError with `DUTY_CLOSED` when the service has disposed.
   */
  registerLifecycleAdmission(check: DutyLifecycleAdmission): () => void

  /**
   * Register a hook that runs after admission checks pass and before the trigger is delivered.
   * Hooks for one resident and duty finish one delivery before the next hook starts.
   * After the hooks return, pause, token budget, concurrency, quiet hours, dedupe, cooldown,
   * activation caps, and the presence of the resident and duty are checked again.
   * A charter revision change by itself does not drop the trigger.
   * The same checks run once more after the thread is open and memory is recalled, immediately before the trigger is queued.
   * A trigger that fails that last check is dropped or deferred and is not queued.
   * A hook may set `trigger.experiment`; the queued message source keeps that identity.
   * A rejection drops the event with `admission-hook` and does not open a thread.
   * A failed recheck drops or defers the event and does not open a thread.
   * @param hook - called with the admitted trigger. Resolve before the trigger may be delivered.
   * @returns a disposer that removes the hook.
   */
  beforeDelivery(hook: DutyAdmissionHook): () => void

  /**
   * Register the canonical Social Attention Interrupt Gate (`ctx.intervention`) so duty components delegate to one gate.
   * @param gate - canonical gate delegate.
   * @returns idempotent disposer detaching the gate if it is still current.
   */
  setInterruptGate(gate: SocialAttentionGateDelegate): () => void

  /**
   * Read the currently registered canonical Social Attention Interrupt Gate, if any.
   * @returns canonical gate delegate or `undefined`.
   */
  interruptGate(): SocialAttentionGateDelegate | undefined

  /**
   * Subscribe to interactive human activity admitted through direct messages or `chat`/`owner` triggers so background
   * proactive tasks can pause cleanly without cross-talk.
   * @param listener - invoked with interactive activity details.
   * @returns idempotent disposer.
   */
  onUserActivity(listener: (activity: DutyUserActivity) => void): () => void
}
