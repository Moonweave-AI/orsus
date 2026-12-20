/**
 * Intervention vocabulary: requests, decisions, stored records, Inner Thoughts reservoir, presence sensing,
 * context ports, and the canonical Social Attention Interrupt Gate (`ctx.intervention`) service interface.
 * @module @moonweaveai/orsus-experimental-intervention/types
 */

import type { HeartbeatWindow, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { FeedbackVerdict, InterventionClass, NotificationId, ThoughtId } from './ids.ts'
import type {
  ActiveHoursPolicy, EnvironmentBusyProbe, InterruptReadiness, PresenceProvider, PresenceSnapshot, PresenceTelemetry,
} from './presence.ts'
import type { ConsumeThoughtsOptions, ThoughtInput, ThoughtQuery, ThoughtRecord } from './reservoir.ts'

export type { FeedbackVerdict, InterventionClass, NotificationId, ThoughtId }

export type { HeartbeatWindow }

/** Whom a notification is for: the resident's owner, or another named member. */
export type NotificationAudience = 'owner' | 'member'

/** What a resident declares about a message it wants to send. Each of the three signals lies in `[0, 1]`. */
export interface NotifySignal {
  /** How much the human gains from the message. */
  readonly value: number
  /** How soon the message loses that value. */
  readonly urgency: number
  /** How sure the resident is that the message is correct and relevant. */
  readonly confidence: number
}

/** One proactive message as the policy receives it. */
export interface NotifyRequest extends NotifySignal {
  /** Resident that wants to send the message. */
  readonly resident: ResidentId
  /** Human that receives it. */
  readonly human: PrincipalId
  /** Whether `human` is the resident's owner or another member. */
  readonly audience: NotificationAudience
  /** Learning class; defaults to `other`. */
  readonly agendaClass?: InterventionClass | undefined
  readonly title: string
  readonly body: string
  /** Links or short citations that support the message. */
  readonly evidence?: readonly string[] | undefined
  /** Epoch milliseconds after which the message is worthless. */
  readonly deadline?: number | undefined
  /** Optional deduplication key suppressing duplicate notifications within `dedupeWindowMs`. */
  readonly dedupeKey?: string | undefined
  /** Calling session excluded from the interactive-turn busy probe so explicit `notify` tool calls do not suppress themselves. */
  readonly sourceSessionId?: SessionId | undefined
}

/** What the policy did with a message. */
export type NotificationOutcome = 'delivered' | 'digest' | 'dropped'

/** Why the policy chose an outcome. */
export type DecisionReason =
  | 'positive-score'
  | 'below-threshold'
  | 'budget-exhausted'
  | 'hourly-cap'
  | 'duplicate'
  | 'backoff'
  | 'low-signal'
  | 'deadline-before-digest'
  | 'environment-busy'
  | 'user-typing'
  | 'outside-active-hours'
  | 'idle-only'
  | 'do-not-disturb'
  | 'focus-window'
  | 'dismissed'

/** Cost terms that make up the interruption cost of one decision, each already multiplied by its weight. */
export interface CostBreakdown {
  readonly quietHours: number
  readonly focus: number
  readonly spent: number
  readonly boundaries: number
  readonly acceptance: number
  readonly total: number
}

/** Result of {@link InterventionService.notify}. */
export interface NotifyResult {
  readonly id: NotificationId
  readonly outcome: NotificationOutcome
  readonly reason: DecisionReason
  /** `value * urgency * confidence - cost`. */
  readonly score: number
  /** Threshold of the resident and class at decision time. */
  readonly threshold: number
  /** Where an immediate message went: `inbox`, and `channel:<thread>` for each channel send. */
  readonly routes: readonly string[]
  /** Epoch milliseconds of the digest that will carry a `digest` message. */
  readonly digestAt?: number | undefined
}

/** Read-only gate evaluation request accepted by {@link InterventionService.evaluateGate}. */
export interface GateEvaluateRequest extends NotifySignal {
  readonly resident: ResidentId
  readonly human: PrincipalId
  readonly audience?: NotificationAudience | undefined
  readonly agendaClass?: InterventionClass | undefined
  readonly title?: string | undefined
  readonly body?: string | undefined
  readonly deadline?: number | undefined
}

/** Read-only gate evaluation verdict returned by {@link InterventionService.evaluateGate}. */
export interface GateEvaluateVerdict {
  readonly action: 'deliver' | 'digest' | 'drop'
  readonly reason: DecisionReason
  readonly score: number
  readonly threshold: number
}

/** Where a human is, as far as a presence source knows. */
export type Presence = 'active' | 'away' | 'unknown'

/** A calendar block in which the human asked not to be interrupted. */
export interface FocusBlock {
  /** Epoch milliseconds at which the block ends. */
  readonly until: number
  /** Short label of the block, for logs. */
  readonly label?: string | undefined
}

/** A boundary the human stated, for example in the user model. */
export interface InterruptionBoundary {
  /** Short statement of the boundary. */
  readonly reason: string
  /** Cost in `[0, 1]` that the boundary adds when the message would cross it. */
  readonly cost: number
}

/**
 * Optional facts about a human's situation. The policy asks the sources registered last first and uses the first
 * answer that is not `undefined`; boundaries from every source add up.
 */
export interface HumanContextSource {
  /**
   * Quiet hours of the human, in the policy's time zone.
   * @param human - principal to read.
   * @returns windows that replace the configured defaults, or `undefined` for no opinion.
   */
  quietHours?(human: PrincipalId): readonly HeartbeatWindow[] | undefined
  /**
   * Focus block that covers an instant.
   * @param human - principal to read.
   * @param at - epoch milliseconds.
   * @returns the block, or `undefined` when none covers `at`.
   */
  focusBlock?(human: PrincipalId, at: number): FocusBlock | undefined
  /**
   * Presence of the human.
   * @param human - principal to read.
   * @param at - epoch milliseconds.
   * @returns the presence, or `undefined` for no opinion.
   */
  presence?(human: PrincipalId, at: number): Presence | undefined
  /**
   * Boundaries that apply to a message.
   * @param human - principal to read.
   * @param request - the message about to be sent.
   * @returns boundaries the message crosses.
   */
  boundaries?(human: PrincipalId, request: NotifyRequest): readonly InterruptionBoundary[]
}

/** Per resident and class: the delivery threshold and the ratings that moved it. */
export interface ThresholdRecord {
  readonly resident: ResidentId
  readonly agendaClass: InterventionClass
  /** A message is delivered now when its score exceeds this value. */
  readonly threshold: number
  readonly accepts: number
  readonly dismisses: number
  readonly snoozes: number
  readonly notUseful: number
  /** Epoch milliseconds of the last change. */
  readonly updatedAt: number
}

/** One decided message as stored. */
export interface NotificationRecord {
  readonly id: NotificationId
  readonly resident: ResidentId
  readonly agendaClass: InterventionClass
  readonly human: PrincipalId
  readonly audience: NotificationAudience
  readonly title: string
  readonly body: string
  readonly evidence: readonly string[]
  readonly signal: NotifySignal
  readonly score: number
  readonly threshold: number
  readonly outcome: NotificationOutcome
  readonly reason: DecisionReason
  /** Epoch milliseconds at which the policy decided. */
  readonly decidedAt: number
  /** Epoch milliseconds of the deadline, when the resident gave one. */
  readonly deadline?: number | undefined
  /** Local day (`YYYY-MM-DD`) of an immediate delivery, which counts against the daily budget. */
  readonly deliveredDay?: string | undefined
  /** Epoch milliseconds at which a digest carried the message. */
  readonly digestedAt?: number | undefined
  readonly routes: readonly string[]
  readonly feedback?: { readonly verdict: FeedbackVerdict; readonly at: number } | undefined
}

/** Bounds for reading stored notifications. */
export interface NotificationRange {
  readonly resident?: ResidentId | undefined
  readonly human?: PrincipalId | undefined
  readonly outcome?: NotificationOutcome | undefined
  /** Maximum number of records; defaults to 100. */
  readonly limit?: number | undefined
}

/** Maps a calling Session to the class its notifications belong to. */
export interface ClassResolver {
  /**
   * Name the class of a notification.
   * @param resident - sending resident.
   * @returns the class, or `undefined` for no opinion.
   */
  classOf(resident: ResidentId): InterventionClass | undefined
}

/** Public service interface provided at `ctx.intervention` — the single canonical Social Attention Interrupt Gate. */
export interface InterventionService {
  /**
   * Evaluate the canonical Social Attention Interrupt Gate without mutating storage or posting to the inbox.
   * @param request - candidate message signal, human, resident, and optional text/deadline.
   * @returns deliver, digest, or drop decision with score and threshold.
   */
  evaluateGate(request: GateEvaluateRequest): GateEvaluateVerdict

  /**
   * Decide a message and deliver it now, queue it for the next digest, or drop it. Calls run one after another, so
   * the daily budget cannot be spent twice.
   * @param request - the message and its signal.
   * @returns the decision and where an immediate message went.
   * @throws InterventionError `INTERVENTION_INVALID_SIGNAL` when the text, a signal field, the evidence, or the deadline is out of range.
   * @throws InterventionError `INTERVENTION_CONTEXT_FAILED` when a registered context source throws.
   * @throws InterventionError `INTERVENTION_DELIVERY_FAILED` when the inbox refuses an immediate message; nothing is stored then.
   */
  notify(request: NotifyRequest): Promise<NotifyResult>

  /**
   * Record a human's rating of a notification and move the threshold of its resident and class by one bounded step.
   * `snooze` also returns an undelivered-again copy to the next digest.
   * @param notification - id from {@link NotifyResult}.
   * @param verdict - the rating.
   * @returns the updated threshold record.
   * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when the id is not stored.
   * @throws InterventionError `INTERVENTION_FEEDBACK_RECORDED` when the notification already has a rating.
   */
  feedback(notification: NotificationId, verdict: FeedbackVerdict): Promise<ThresholdRecord>

  /**
   * Post the digest of every human with pending messages now, as at a digest time.
   * @returns the number of messages that left in a digest.
   */
  runDigest(): Promise<number>

  /**
   * Immediately promote a held digest notification into an alert in the human's inbox.
   * @param id - held notification id.
   * @returns the updated delivered notification record.
   * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
   */
  promoteDigest(id: NotificationId): Promise<NotificationRecord>

  /**
   * Dismiss a held digest notification so it will not be included in future digests.
   * @param id - held notification id.
   * @returns the updated dismissed notification record.
   * @throws InterventionError `INTERVENTION_UNKNOWN_NOTIFICATION` when absent.
   */
  dismissDigest(id: NotificationId): Promise<NotificationRecord>

  /**
   * Add a source of quiet hours, focus blocks, presence, or boundaries.
   * @param source - the source.
   * @returns a disposer that removes it.
   */
  registerContext(source: HumanContextSource): () => void

  /**
   * Add a resolver that names the class of a resident's notifications, for example the agenda class of the running tick.
   * @param resolver - the resolver.
   * @returns a disposer that removes it.
   */
  registerClassResolver(resolver: ClassResolver): () => void

  /**
   * Name the class of a resident's next notification.
   * @param resident - sending resident.
   * @returns the class from the latest resolver that has one, otherwise `other`.
   */
  classOf(resident: ResidentId): InterventionClass

  /**
   * Read a delivery threshold.
   * @param resident - resident to read.
   * @param agendaClass - class to read.
   * @returns the stored record, or the initial one a first rating would change.
   */
  threshold(resident: ResidentId, agendaClass: InterventionClass): ThresholdRecord

  /**
   * Read stored notifications.
   * @param range - optional filters and limit.
   * @returns records newest first.
   */
  notifications(range?: NotificationRange): readonly NotificationRecord[]

  /**
   * Read one stored notification.
   * @param id - notification id.
   * @returns the record, or `undefined` when none is stored.
   */
  notification(id: NotificationId): NotificationRecord | undefined

  /**
   * Push a background observation into the bounded Inner Thoughts priority reservoir.
   * @param input - thought metadata, salience, urgency, decay half-life, and suppression reason.
   * @returns stored thought with live decayed score.
   */
  pushThought(input: ThoughtInput): ThoughtRecord

  /**
   * List thoughts from the Inner Thoughts reservoir ordered by live decayed priority.
   * @param query - optional filter and limit.
   * @returns matching thoughts.
   */
  listThoughts(query?: ThoughtQuery): readonly ThoughtRecord[]

  /**
   * Consume top eligible thoughts when the human is ready (respecting presence, active hours, and busy probes unless bypassed).
   * @param options - filter, threshold, and batch size.
   * @returns consumed thoughts ready for synthesis or delivery.
   */
  consumeEligibleThoughts(options?: ConsumeThoughtsOptions & { readonly ignorePresence?: boolean | undefined }): readonly ThoughtRecord[]

  /**
   * Prune expired or decayed thoughts from the reservoir.
   * @param nowMs - optional instant; defaults to current clock time.
   * @returns count of pruned thoughts.
   */
  pruneExpiredThoughts(nowMs?: number): number

  /**
   * Dismiss a reservoir thought.
   * @param id - thought id.
   * @returns `true` if dismissed.
   */
  dismissThought(id: ThoughtId): boolean

  /**
   * Promote a reservoir thought into a live notification for `human`.
   * @param id - thought id.
   * @param human - recipient principal id.
   * @returns notification delivery result.
   */
  promoteThought(id: ThoughtId, human: PrincipalId): Promise<NotifyResult>

  /**
   * Push real OS/browser idle, visibility, focus, or typing telemetry.
   * @param telemetry - presence sample.
   * @returns resolved presence snapshot.
   */
  reportPresence(telemetry: PresenceTelemetry): PresenceSnapshot

  /**
   * Read the resolved live presence snapshot for `human`.
   * @param human - principal id.
   * @returns presence snapshot.
   */
  getPresence(human: PrincipalId): PresenceSnapshot

  /**
   * Test whether `human` is currently idle and not typing.
   * @param human - principal id.
   * @param minIdleSeconds - optional override for idle duration threshold.
   * @returns `true` when idle.
   */
  isUserIdle(human: PrincipalId, minIdleSeconds?: number): boolean

  /**
   * Test whether `at` lies within active hours for `human`.
   * @param human - principal id.
   * @param at - optional epoch milliseconds; defaults to now.
   * @param policy - optional explicit active-hours override.
   * @returns `true` when inside active hours or unrestricted.
   */
  isWithinActiveHours(human: PrincipalId, at?: number, policy?: ActiveHoursPolicy): boolean

  /**
   * Test whether `human`'s environment is busy (environment takeover, active interactive chat turn, or active typing).
   * @param human - principal id.
   * @param options - optional session id to exclude from the interactive-turn probe.
   * @returns busy state and probe reasons.
   */
  isEnvironmentBusy(
    human: PrincipalId,
    options?: { readonly excludeSessionId?: SessionId | undefined },
  ): { readonly busy: boolean; readonly reasons: readonly string[] }

  /**
   * Register a pull-based {@link PresenceProvider}.
   * @param provider - provider implementation.
   * @returns idempotent disposer.
   */
  registerPresenceProvider(provider: PresenceProvider): () => void

  /**
   * Register an {@link EnvironmentBusyProbe}.
   * @param probe - probe implementation.
   * @returns idempotent disposer.
   */
  registerBusyProbe(probe: EnvironmentBusyProbe): () => void

  /**
   * Configure or clear a per-human {@link ActiveHoursPolicy}.
   * @param human - principal id.
   * @param policy - validated policy, or `undefined` to revert to defaults.
   */
  setActiveHours(human: PrincipalId, policy: ActiveHoursPolicy | undefined): void

  /**
   * Read the effective {@link ActiveHoursPolicy} for `human`.
   * @param human - principal id.
   * @returns active-hours policy, or `undefined` when unrestricted.
   */
  getActiveHours(human: PrincipalId): ActiveHoursPolicy | undefined

  /**
   * Evaluate whether a proactive interruption is permitted right now for `human`.
   * @param human - principal id.
   * @param options - optional urgency, instant, and calling session id excluded from the interactive-turn probe.
   * @returns combined readiness verdict.
   */
  canInterruptNow(
    human: PrincipalId,
    options?: {
      readonly urgency?: number | undefined
      readonly at?: number | undefined
      readonly excludeSessionId?: SessionId | undefined
    },
  ): InterruptReadiness

  /**
   * Subscribe to changes across notifications, digests, thought reservoir, and presence.
   * @param listener - callback invoked on change.
   * @returns idempotent disposer.
   */
  onChange(listener: () => void): () => void
}
