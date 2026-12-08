/**
 * Deployment configuration of the intervention plugin: the loader schema and the `resolve()` step that checks the
 * relations between fields.
 * @module @moonweaveai/orsus-experimental-intervention/config
 */

import { canonicalClientTimeZone } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import { InterventionError } from './errors.ts'
import type { HeartbeatWindow } from './types.ts'

/** Deployment configuration. Every tunable of the policy lives here. */
export interface Config {
  /** Most immediate messages one human receives per local day. */
  dailyInterruptions: number
  /** Optional rolling 60-minute cap on immediate messages per human; absent falls back to `dailyInterruptions`. */
  hourlyInterruptions?: number | undefined
  /** Deduplication window in milliseconds for notifications carrying identical `dedupeKey` values. */
  dedupeWindowMs: number
  /** Initial exponential backoff in milliseconds after consecutive dismissals or `not-useful` ratings (0 disables). */
  backoffBaseMs: number
  /** Maximum exponential backoff duration in milliseconds. */
  backoffMaxMs: number
  /** Local `HH:MM` times at which pending messages are posted as one brief per resident. */
  digestTimes: string[]
  /** IANA zone in which quiet hours, digest times and the daily budget are read. */
  timeZone: string
  /** Windows in which an immediate message costs `quietCost`; a context source may replace them per human. */
  quietHours: HeartbeatWindow[]
  /** Threshold a resident and class start with: a message is delivered now when its score exceeds it. */
  baseThreshold: number
  /** Lowest threshold feedback can reach. */
  thresholdMin: number
  /** Highest threshold feedback can reach. */
  thresholdMax: number
  /** Largest change of a threshold from one rating. */
  thresholdStep: number
  /** Cost of an immediate message inside quiet hours. */
  quietCost: number
  /** Cost of an immediate message inside a focus block. */
  focusCost: number
  /** Cost per message already delivered to the human today. */
  sentCost: number
  /** Cost of an immediate message when the human is certain to reject it; scales with the calibrated rejection probability. */
  rejectCost: number
  /** Acceptance probability assumed before any rating. */
  acceptancePrior: number
  /** Weight of that assumption, counted as this many ratings. */
  acceptancePriorWeight: number
  /** Smallest `value * urgency * confidence` that is worth a digest entry; lower messages are dropped. */
  digestMinSignal: number
  /** Channel threads that receive urgent immediate messages; needs `@moonweaveai/orsus-experimental-channels`. */
  channelThreads: string[]
  /** Smallest urgency that sends an immediate message to the channel threads when the human is not active. */
  channelMinUrgency: number
  /** Smallest urgency that sends to the channel threads inside quiet hours. */
  quietOverrideUrgency: number
  /** Most messages one brief lists; the rest stay pending for the next digest. */
  digestMaxEntries: number
  /** Days that stored notifications are kept. */
  retentionDays: number
  /** Longest notification title in characters. */
  titleMaxChars: number
  /** Longest notification body in characters. */
  bodyMaxChars: number
  /** Most evidence entries of one notification. */
  evidenceMaxItems: number
  /** Longest evidence entry in characters. */
  evidenceMaxChars: number
  /** Idle seconds threshold above which a human counts as idle. */
  idleThresholdSeconds: number
  /** Milliseconds before pushed presence telemetry is treated as stale. */
  presenceStaleMs: number
  /** Optional first local active hour (0..23); paired with `activeHoursEnd`. */
  activeHoursStart?: number | undefined
  /** Optional exclusive end local active hour (1..24); paired with `activeHoursStart`. */
  activeHoursEnd?: number | undefined
  /** When true, routine proactive notifications wait until the human is idle. */
  idleOnly: boolean
  /** Maximum active observations retained in the Inner Thoughts thought reservoir. */
  thoughtReservoirMaxItems: number
  /** Default exponential decay half-life in milliseconds for reservoir thoughts. */
  thoughtDefaultHalfLifeMs: number
  /** Minimum decayed score below which thoughts are pruned from the reservoir. */
  thoughtMinEffectiveScore: number
  /** Default score floor for `consumeEligibleThoughts`. */
  thoughtEligibleThreshold: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
const unit = () => z.number().min(0).max(1)
const count = () => z.number().step(1).min(1)

const windowSchema: z<HeartbeatWindow> = z.object({
  start: z.string().pattern(clockTime).required(),
  end: z.string().pattern(clockTime).required(),
})

/** Loader config validator; {@link resolveInterventionSpec} checks the relations between fields. */
export const Config: z<ConfigInput, Config> = z.object({
  dailyInterruptions: z.number().step(1).min(0).default(6),
  hourlyInterruptions: z.union([z.number().step(1).min(0), z.const(undefined)]),
  dedupeWindowMs: z.number().step(1).min(0).default(300_000),
  backoffBaseMs: z.number().step(1).min(0).default(0),
  backoffMaxMs: z.number().step(1).min(1000).default(3_600_000),
  digestTimes: z.array(z.string().pattern(clockTime)).default(['08:00', '18:00']),
  timeZone: z.string().min(1).default('UTC'),
  quietHours: z.array(windowSchema).default([{ start: '22:00', end: '07:00' }]),
  baseThreshold: unit().default(0),
  thresholdMin: unit().default(0),
  thresholdMax: unit().default(0.5),
  thresholdStep: unit().default(0.05),
  quietCost: z.number().min(0).default(0.4),
  focusCost: z.number().min(0).default(0.3),
  sentCost: z.number().min(0).default(0.04),
  rejectCost: z.number().min(0).default(0.3),
  acceptancePrior: unit().default(0.5),
  acceptancePriorWeight: z.number().min(0).default(4),
  digestMinSignal: unit().default(0.05),
  channelThreads: z.array(z.string().min(1)).default([]),
  channelMinUrgency: unit().default(0.8),
  quietOverrideUrgency: unit().default(0.95),
  digestMaxEntries: count().default(30),
  retentionDays: count().default(30),
  titleMaxChars: count().default(120),
  bodyMaxChars: count().default(2000),
  evidenceMaxItems: count().default(8),
  evidenceMaxChars: count().default(300),
  idleThresholdSeconds: z.number().step(1).min(1).default(60),
  presenceStaleMs: z.number().step(1).min(1000).default(120_000),
  activeHoursStart: z.union([z.number().step(1).min(0).max(23), z.const(undefined)]),
  activeHoursEnd: z.union([z.number().step(1).min(1).max(24), z.const(undefined)]),
  idleOnly: z.boolean().default(false),
  thoughtReservoirMaxItems: count().default(64),
  thoughtDefaultHalfLifeMs: z.number().step(1).min(1000).default(6 * 3_600_000),
  thoughtMinEffectiveScore: unit().default(0.1),
  thoughtEligibleThreshold: unit().default(0.35),
})

function invalid(message: string): never {
  throw new InterventionError(message, 'INTERVENTION_INVALID_CONFIG')
}

/**
 * Check the relations between configuration fields.
 * @param config - validated plugin config.
 * @returns the same config.
 * @throws InterventionError `INTERVENTION_INVALID_CONFIG` when the time zone is not a canonical IANA zone, the digest
 * times are empty or repeat, the thresholds are out of order, or the channel urgencies are out of order.
 */
export function resolveInterventionSpec(config: Config): Config {
  if (canonicalClientTimeZone(config.timeZone) !== config.timeZone) {
    invalid(`intervention timeZone '${config.timeZone}' is not a canonical IANA time zone`)
  }
  if (config.digestTimes.length === 0) invalid('intervention digestTimes needs at least one time')
  if (new Set(config.digestTimes).size !== config.digestTimes.length) invalid('intervention digestTimes repeats a time')
  if (config.thresholdMin > config.thresholdMax) invalid('intervention thresholdMin exceeds thresholdMax')
  if (config.baseThreshold < config.thresholdMin || config.baseThreshold > config.thresholdMax) {
    invalid('intervention baseThreshold lies outside thresholdMin and thresholdMax')
  }
  if (config.channelMinUrgency > config.quietOverrideUrgency) {
    invalid('intervention channelMinUrgency exceeds quietOverrideUrgency')
  }
  if ((config.activeHoursStart === undefined) !== (config.activeHoursEnd === undefined)) {
    invalid('intervention activeHoursStart and activeHoursEnd must be set together')
  }
  if (config.activeHoursStart !== undefined && config.activeHoursStart === config.activeHoursEnd) {
    invalid('intervention activeHoursStart and activeHoursEnd must be distinct')
  }
  return config
}
