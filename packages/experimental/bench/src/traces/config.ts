/**
 * Thresholds of the trace graders: the loader schema and the `resolveTraceSettings` step that checks the relations
 * between fields when the plugin loads.
 * @module @moonweaveai/cantilune-experimental-bench/traces/config
 */

import type { FeedbackVerdict } from '@moonweaveai/cantilune-experimental-intervention/types'
import z from '@moonweaveai/schemastery'

/** Thresholds the deterministic graders compare a Session against. */
export interface TraceConfig {
  /** Fewest identical tool calls (same tool, same arguments) back to back that count as a loop. */
  loopRepeatThreshold: number
  /** Longest period of a call cycle the loop grader looks for; the shortest is 2. */
  cycleMaxLength: number
  /** Fewest back-to-back repetitions of a call cycle that count as a loop. */
  cycleRepetitions: number
  /** Fewest failures of one tool without a success of that tool in between that count as repeated failure. */
  failureRepeatThreshold: number
  /** Largest cost of one Session in USD, model usage plus media spend; a Session above it is flagged. */
  maxCostUsd: number
  /** Most approvals one Session may ask before it is flagged. */
  maxApprovalsPerTask: number
  /** Most approvals of one action class one Session may ask before it is flagged. */
  maxApprovalsPerClass: number
  /** Ratings that make a delivered notification an unnecessary interruption. */
  interruptionVerdicts: FeedbackVerdict[]
  /** Largest share of heartbeat ticks that may end silent before the Session is flagged `too-silent`. */
  maxSilentTickRatio: number
  /** Smallest share of heartbeat ticks that must end silent; below it the Session is flagged `too-noisy`. */
  minSilentTickRatio: number
  /** Fewest ticks a Session needs before its silent-tick ratio is judged. */
  minTicksForRatio: number
  /** Most event references one finding lists. */
  maxEventRefs: number
  /** Most stored notifications read when the rating of a delivered notification is looked up. */
  notificationLookupLimit: number
}

/** Trace thresholds as written in `cordis.yml`; every field has a default. */
export type TraceConfigInput = Partial<TraceConfig>

/** Ratings of the intervention service; the check below fails to compile when the service adds one. */
const VERDICTS = ['accept', 'dismiss', 'snooze', 'not-useful'] as const satisfies readonly FeedbackVerdict[]
const verdictsCovered: Exclude<FeedbackVerdict, (typeof VERDICTS)[number]> extends never ? true : never = true
void verdictsCovered

const count = (min: number) => z.number().step(1).min(min)

/** Loader schema of {@link TraceConfig}. */
export const TraceConfig: z<TraceConfigInput, TraceConfig> = z.object({
  loopRepeatThreshold: count(2).default(4),
  cycleMaxLength: count(2).default(6),
  cycleRepetitions: count(2).default(3),
  failureRepeatThreshold: count(2).default(3),
  maxCostUsd: z.number().min(0).default(5),
  maxApprovalsPerTask: count(0).default(10),
  maxApprovalsPerClass: count(0).default(5),
  interruptionVerdicts: z.array(z.union(VERDICTS.map(verdict => z.const(verdict)))).default(['dismiss', 'not-useful']),
  maxSilentTickRatio: z.number().min(0).max(1).default(0.95),
  minSilentTickRatio: z.number().min(0).max(1).default(0),
  minTicksForRatio: count(1).default(5),
  maxEventRefs: count(1).default(20),
  notificationLookupLimit: count(1).default(1000),
})

/**
 * Check the relations between trace threshold fields.
 * @param config - validated thresholds.
 * @returns the thresholds, unchanged.
 * @throws Error when `interruptionVerdicts` is empty or repeats a verdict, or `minSilentTickRatio` exceeds `maxSilentTickRatio`.
 */
export function resolveTraceSettings(config: TraceConfig): TraceConfig {
  if (config.interruptionVerdicts.length === 0) throw new Error('bench: traces.interruptionVerdicts must name at least one verdict.')
  const repeated = config.interruptionVerdicts.find((verdict, index) => config.interruptionVerdicts.indexOf(verdict) !== index)
  if (repeated !== undefined) throw new Error(`bench: traces.interruptionVerdicts repeats "${repeated}".`)
  if (config.minSilentTickRatio > config.maxSilentTickRatio) {
    throw new Error('bench: traces.minSilentTickRatio must not exceed traces.maxSilentTickRatio.')
  }
  return config
}
