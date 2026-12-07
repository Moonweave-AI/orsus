/**
 * Pure intervention policy: interruption cost, calibrated acceptance, the deliver-digest-drop decision, and the
 * bounded threshold step. No clock, storage, or service is read here.
 * @module @moonweaveai/cantilune-experimental-intervention/policy
 */

import type { Config } from './config.ts'
import type { FeedbackVerdict } from './ids.ts'
import type {
  CostBreakdown, DecisionReason, NotifySignal, Presence, ThresholdRecord,
} from './types.ts'

/** Situation of the human at decision time. */
export interface Situation {
  readonly inQuietHours: boolean
  readonly inFocusBlock: boolean
  /** Messages already delivered to the human on the current local day. */
  readonly spentToday: number
  /** Sum of the costs of the boundaries the message crosses. */
  readonly boundaryCost: number
  /** Calibrated probability in `[0, 1]` that the human accepts a message of this resident and class. */
  readonly acceptance: number
}

/** Inputs to {@link decide}. */
export interface DecisionInput {
  readonly signal: NotifySignal
  readonly situation: Situation
  /** Delivery threshold of the resident and class. */
  readonly threshold: number
  /** Epoch milliseconds of the decision. */
  readonly now: number
  /** Epoch milliseconds after which the message is worthless. */
  readonly deadline?: number | undefined
  /** Epoch milliseconds of the next digest. */
  readonly nextDigestAt: number
}

/** The policy's choice. */
export interface Decision {
  readonly action: 'deliver' | 'digest' | 'drop'
  readonly reason: DecisionReason
  /** `value * urgency * confidence - cost.total`. */
  readonly score: number
  readonly cost: CostBreakdown
}

/**
 * Probability that a human accepts the next message of a resident and class. Accepts count as acceptance, dismissals
 * and `not-useful` as rejections, and a snooze as half a rejection; the configured prior counts as
 * `acceptancePriorWeight` ratings.
 * @param record - ratings so far.
 * @param config - prior and its weight.
 * @returns the probability in `[0, 1]`.
 */
export function acceptanceProbability(
  record: Pick<ThresholdRecord, 'accepts' | 'dismisses' | 'snoozes' | 'notUseful'>,
  config: Pick<Config, 'acceptancePrior' | 'acceptancePriorWeight'>,
): number {
  const rejects = record.dismisses + record.notUseful + record.snoozes / 2
  const weight = config.acceptancePriorWeight
  const total = record.accepts + rejects + weight
  return total === 0 ? config.acceptancePrior : (record.accepts + config.acceptancePrior * weight) / total
}

/**
 * Interruption cost of delivering now.
 * @param situation - what is known about the human at decision time.
 * @param config - cost weights.
 * @returns each weighted term and their sum.
 */
export function interruptionCost(
  situation: Situation,
  config: Pick<Config, 'quietCost' | 'focusCost' | 'sentCost' | 'rejectCost'>,
): CostBreakdown {
  const quietHours = situation.inQuietHours ? config.quietCost : 0
  const focus = situation.inFocusBlock ? config.focusCost : 0
  const spent = config.sentCost * situation.spentToday
  const boundaries = situation.boundaryCost
  const acceptance = config.rejectCost * (1 - situation.acceptance)
  return { quietHours, focus, spent, boundaries, acceptance, total: quietHours + focus + spent + boundaries + acceptance }
}

/**
 * Decide whether a message is delivered now, queued for the next digest, or dropped. It is delivered when its score
 * exceeds the threshold and the daily budget has room. Otherwise it is queued when it carries enough signal and its
 * deadline lies after the next digest, and dropped when not.
 * @param input - signal, situation, threshold, and timing.
 * @param config - cost weights, daily budget, and the lowest signal worth a digest entry.
 * @returns the action, the reason, the score, and the cost terms.
 */
export function decide(
  input: DecisionInput,
  config: Pick<Config, 'quietCost' | 'focusCost' | 'sentCost' | 'rejectCost' | 'dailyInterruptions' | 'digestMinSignal'>,
): Decision {
  const { signal, situation } = input
  const expected = signal.value * signal.urgency * signal.confidence
  const cost = interruptionCost(situation, config)
  const score = expected - cost.total
  let reason: DecisionReason
  if (score <= input.threshold) reason = 'below-threshold'
  else if (situation.spentToday >= config.dailyInterruptions) reason = 'budget-exhausted'
  else return { action: 'deliver', reason: 'positive-score', score, cost }
  if (expected < config.digestMinSignal) return { action: 'drop', reason: 'low-signal', score, cost }
  if (input.deadline !== undefined && input.deadline <= input.nextDigestAt) {
    return { action: 'drop', reason: 'deadline-before-digest', score, cost }
  }
  return { action: 'digest', reason, score, cost }
}

const VERDICT_WEIGHTS: Readonly<Record<FeedbackVerdict, number>> = {
  accept: -1,
  dismiss: 0.5,
  snooze: 0.5,
  'not-useful': 1,
}

/**
 * Signed share of `thresholdStep` that one rating moves a threshold by: an accept lowers it, a dismissal or a snooze
 * raises it by half a step, and `not-useful` raises it by a full step.
 * @param verdict - the rating.
 * @returns a factor in `[-1, 1]`.
 */
export function verdictWeight(verdict: FeedbackVerdict): number {
  return VERDICT_WEIGHTS[verdict]
}

/**
 * Apply one rating to a threshold record.
 * @param record - current record.
 * @param verdict - the rating.
 * @param config - bounds and step size.
 * @param now - epoch milliseconds of the rating.
 * @returns the new record; its threshold moved by at most `thresholdStep` and stays within `[thresholdMin, thresholdMax]`.
 */
export function applyVerdict(
  record: ThresholdRecord,
  verdict: FeedbackVerdict,
  config: Pick<Config, 'thresholdMin' | 'thresholdMax' | 'thresholdStep'>,
  now: number,
): ThresholdRecord {
  const moved = record.threshold + config.thresholdStep * verdictWeight(verdict)
  return {
    ...record,
    threshold: Math.min(config.thresholdMax, Math.max(config.thresholdMin, moved)),
    accepts: record.accepts + (verdict === 'accept' ? 1 : 0),
    dismisses: record.dismisses + (verdict === 'dismiss' ? 1 : 0),
    snoozes: record.snoozes + (verdict === 'snooze' ? 1 : 0),
    notUseful: record.notUseful + (verdict === 'not-useful' ? 1 : 0),
    updatedAt: now,
  }
}

/**
 * Whether an immediate message also goes to the configured channel threads: the thread list is not empty, the urgency
 * reaches `channelMinUrgency`, the human is not active on the app, and the human is outside quiet hours unless the
 * urgency reaches `quietOverrideUrgency`.
 * @param urgency - the message's urgency.
 * @param inQuietHours - whether the human is in quiet hours.
 * @param presence - the human's presence.
 * @param config - thread list and urgency limits.
 * @returns true when the message is sent to the channel threads.
 */
export function usesChannels(
  urgency: number,
  inQuietHours: boolean,
  presence: Presence,
  config: Pick<Config, 'channelThreads' | 'channelMinUrgency' | 'quietOverrideUrgency'>,
): boolean {
  if (config.channelThreads.length === 0 || presence === 'active' || urgency < config.channelMinUrgency) return false
  return !inQuietHours || urgency >= config.quietOverrideUrgency
}
