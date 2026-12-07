/**
 * Intervention vocabulary: requests, decisions, stored records, context ports, and the service interface.
 * @module @moonweaveai/cantilune-experimental-intervention/types
 */

import type { HeartbeatWindow, PrincipalId, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { FeedbackVerdict, InterventionClass, NotificationId } from './ids.ts'

export type { FeedbackVerdict, InterventionClass, NotificationId }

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
}

/** What the policy did with a message. */
export type NotificationOutcome = 'delivered' | 'digest' | 'dropped'

/** Why the policy chose an outcome. */
export type DecisionReason =
  | 'positive-score'
  | 'below-threshold'
  | 'budget-exhausted'
  | 'low-signal'
  | 'deadline-before-digest'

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

/** Public service interface provided at `ctx.intervention`. */
export interface InterventionService {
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
}
