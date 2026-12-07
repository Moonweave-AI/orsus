/**
 * Interruption configuration, scoring, per-human settings, local-time helpers, and threshold learning.
 * All functions are pure.
 * @module @moonweaveai/cantilune-experimental-duty/interruption-score
 */

import z from '@moonweaveai/schemastery'
import { canonicalClientTimeZone } from '@moonweaveai/cantilune-util-time'
import { InterruptionError } from './interruption-errors.ts'
import type {
  FeedbackVerdict, HumanInterruptionOverrides, HumanInterruptionSettings, InterruptionSignal,
} from './interruption-types.ts'

/** Tunables of the interruption gate and brief routine. */
export interface InterruptionConfig {
  /** Threshold a human starts with. */
  baseThreshold: number
  /** Lowest threshold learning can reach. */
  thresholdMin: number
  /** Highest threshold learning can reach. */
  thresholdMax: number
  /** Largest threshold change in one learning step. */
  thresholdStep: number
  /** Days between learning steps for one human. */
  feedbackIntervalDays: number
  /** Days after creation during which a resident sends no immediate item except an approval. */
  digestOnlyDays: number
  /** Default IANA zone for humans without an override. */
  timeZone: string
  /** Default local `HH:MM` brief time. */
  digestTime: string
  /** Default first local working hour. */
  workHoursStart: number
  /** Default local hour the working day ends. */
  workHoursEnd: number
  /** Default cost of an item outside working hours. */
  offHoursCost: number
  /** Default cost per item already sent today. */
  sentCost: number
  /** Most entries listed in one brief; the rest are counted. */
  briefMaxEntries: number
  /** Most characters of an entry's body shown in a brief. */
  briefExcerptChars: number
}

/** Interruption config input as written in cordis.yml. */
export type InterruptionConfigInput = Partial<InterruptionConfig>

/** Loader validator for {@link InterruptionConfig}; call {@link assertInterruptionConfig} for cross-field checks. */
export const interruptionConfigSchema: z<InterruptionConfigInput, InterruptionConfig> = z.object({
  baseThreshold: z.number().min(0).max(1).default(0.25),
  thresholdMin: z.number().min(0).max(1).default(0.05),
  thresholdMax: z.number().min(0).max(1).default(0.8),
  thresholdStep: z.number().min(0).max(1).default(0.05),
  feedbackIntervalDays: z.number().step(1).min(1).default(7),
  digestOnlyDays: z.number().step(1).min(0).default(14),
  timeZone: z.string().default('UTC'),
  digestTime: z.string().default('09:00'),
  workHoursStart: z.number().step(1).min(0).max(23).default(9),
  workHoursEnd: z.number().step(1).min(1).max(24).default(18),
  offHoursCost: z.number().min(0).default(0.3),
  sentCost: z.number().min(0).default(0.04),
  briefMaxEntries: z.number().step(1).min(1).default(30),
  briefExcerptChars: z.number().step(1).min(0).default(160),
})

const DIGEST_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function invalid(message: string): never {
  throw new InterruptionError(message, 'INTERRUPTION_CONFIG_INVALID')
}

/**
 * Build the interruption check's config from the duty plugin's `digestOnlyDays`.
 * An explicit `digestOnlyDays` in `input` wins, including `0`; otherwise the plugin value is used.
 * @param duty - duty plugin config. Only `digestOnlyDays` is read.
 * @param input - optional overrides of the interruption defaults.
 * @returns the validated config.
 * @throws InterruptionError `INTERRUPTION_CONFIG_INVALID` when the merged config is inconsistent.
 * A field outside its own range throws the schema error instead.
 */
export function interruptionConfigForDuty(
  duty: { readonly digestOnlyDays: number },
  input: InterruptionConfigInput = {},
): InterruptionConfig {
  return assertInterruptionConfig(interruptionConfigSchema({
    ...input,
    digestOnlyDays: input.digestOnlyDays ?? duty.digestOnlyDays,
  }))
}

/**
 * Check the constraints between configuration fields and the validity of the default settings.
 * @param config - configuration to check.
 * @returns the same configuration.
 * @throws InterruptionError `INTERRUPTION_CONFIG_INVALID` when thresholds are out of order, the working
 * hours are empty, the time zone is not canonical, or `digestTime` is not `HH:MM`.
 */
export function assertInterruptionConfig(config: InterruptionConfig): InterruptionConfig {
  if (config.thresholdMin > config.thresholdMax) invalid('interruption thresholdMin exceeds thresholdMax')
  if (config.baseThreshold < config.thresholdMin || config.baseThreshold > config.thresholdMax) {
    invalid('interruption baseThreshold lies outside thresholdMin and thresholdMax')
  }
  resolveHumanSettings(undefined, config)
  return config
}

/**
 * Merge a human's overrides over the configured defaults and validate the result.
 * @param overrides - the human's overrides, if any.
 * @param config - configured defaults.
 * @returns complete settings.
 * @throws InterruptionError `INTERRUPTION_CONFIG_INVALID` when the zone is not a canonical IANA zone,
 * `digestTime` is not `HH:MM`, the working hours are not integers with `0 <= start < end <= 24`, or a cost is negative or not finite.
 */
export function resolveHumanSettings(
  overrides: HumanInterruptionOverrides | undefined,
  config: InterruptionConfig,
): HumanInterruptionSettings {
  const settings: HumanInterruptionSettings = {
    timeZone: overrides?.timeZone ?? config.timeZone,
    digestTime: overrides?.digestTime ?? config.digestTime,
    workHoursStart: overrides?.workHoursStart ?? config.workHoursStart,
    workHoursEnd: overrides?.workHoursEnd ?? config.workHoursEnd,
    offHoursCost: overrides?.offHoursCost ?? config.offHoursCost,
    sentCost: overrides?.sentCost ?? config.sentCost,
  }
  if (canonicalClientTimeZone(settings.timeZone) !== settings.timeZone) {
    invalid(`interruption timeZone "${settings.timeZone}" is not a canonical IANA zone`)
  }
  if (!DIGEST_TIME.test(settings.digestTime)) invalid(`interruption digestTime "${settings.digestTime}" is not HH:MM`)
  const { workHoursStart: start, workHoursEnd: end } = settings
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > 24 || start >= end) {
    invalid('interruption working hours must be integers with 0 <= start < end <= 24')
  }
  for (const cost of [settings.offHoursCost, settings.sentCost]) {
    if (!Number.isFinite(cost) || cost < 0) invalid('interruption costs must be finite and not negative')
  }
  return settings
}

/**
 * Check that a signal's fields are numbers in `[0, 1]`.
 * @param signal - the resident's declared signal.
 * @returns the same signal.
 * @throws InterruptionError `INTERRUPTION_SIGNAL_INVALID` naming the offending field.
 */
export function assertInterruptionSignal(signal: InterruptionSignal): InterruptionSignal {
  for (const field of ['value', 'urgency', 'confidence'] as const) {
    const number = signal[field]
    if (!Number.isFinite(number) || number < 0 || number > 1) {
      throw new InterruptionError(`interruption signal ${field} must be a number in [0, 1]`, 'INTERRUPTION_SIGNAL_INVALID')
    }
  }
  return signal
}

/**
 * Cost of interrupting a human now.
 * @param settings - the human's resolved settings.
 * @param hour - local hour of day, 0 to 23.
 * @param sentToday - items already sent to the human today.
 * @returns `offHoursCost` outside working hours plus `sentCost` per item sent today.
 */
export function interruptionCost(settings: HumanInterruptionSettings, hour: number, sentToday: number): number {
  const offHours = hour < settings.workHoursStart || hour >= settings.workHoursEnd
  return (offHours ? settings.offHoursCost : 0) + settings.sentCost * sentToday
}

/**
 * Interruption score: `value * urgency * confidence - cost`.
 * @param signal - validated signal.
 * @param cost - result of {@link interruptionCost}.
 * @returns the score; negative when the cost exceeds the signal.
 */
export function interruptionScore(signal: InterruptionSignal, cost: number): number {
  return signal.value * signal.urgency * signal.confidence - cost
}

/** Local calendar position of an instant. */
export interface LocalTime {
  /** Local date as `YYYY-MM-DD`. */
  readonly day: string
  readonly year: number
  readonly month: number
  readonly dayOfMonth: number
  /** 0 to 23. */
  readonly hour: number
  readonly minute: number
}

/**
 * Read an instant in a time zone.
 * @param at - epoch milliseconds.
 * @param timeZone - canonical IANA zone.
 * @returns the local date and time of day.
 */
export function localTime(at: number, timeZone: string): LocalTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const value = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find(part => part.type === type)
    /* v8 ignore next 4 -- Intl formatToParts includes every field localTime requests for a canonical zone. */
    if (found === undefined) {
      throw new InterruptionError(
        `interruption time zone "${timeZone}" did not yield a ${type}`,
        'INTERRUPTION_CONFIG_INVALID',
      )
    }
    return Number(found.value)
  }
  const year = value('year')
  const month = value('month')
  const dayOfMonth = value('day')
  return {
    day: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`,
    year, month, dayOfMonth, hour: value('hour'), minute: value('minute'),
  }
}

function instantOf(year: number, month: number, dayOfMonth: number, hour: number, minute: number, timeZone: string): number {
  const wanted = Date.UTC(year, month - 1, dayOfMonth, hour, minute)
  let guess = wanted
  // The zone offset depends on the instant, so two corrections settle every offset change except a skipped hour.
  for (let step = 0; step < 2; step++) {
    const local = localTime(guess, timeZone)
    guess += wanted - Date.UTC(local.year, local.month - 1, local.dayOfMonth, local.hour, local.minute)
  }
  return guess
}

/**
 * First instant strictly after `after` at which the local clock reads `time` in `timeZone`.
 * @param after - epoch milliseconds the result must exceed.
 * @param timeZone - canonical IANA zone.
 * @param time - local `HH:MM`.
 * @returns epoch milliseconds.
 */
export function nextLocalOccurrence(after: number, timeZone: string, time: string): number {
  const hour = Number(time.slice(0, 2))
  const minute = Number(time.slice(3))
  const today = localTime(after, timeZone)
  for (let offset = 0; ; offset++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.dayOfMonth + offset))
    const candidate = instantOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, timeZone)
    if (candidate > after) return candidate
  }
}

/**
 * Whether today's occurrence of `time` has passed.
 * @param at - epoch milliseconds.
 * @param timeZone - canonical IANA zone.
 * @param time - local `HH:MM`.
 * @returns true when the local clock at `at` reads `time` or later.
 */
export function localTimePassed(at: number, timeZone: string, time: string): boolean {
  const local = localTime(at, timeZone)
  return local.hour * 60 + local.minute >= Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}

/**
 * Move a threshold by one learning step. Verdicts `not-useful` and `too-frequent` count against interrupting
 * and `useful` for it; the move is `thresholdStep` scaled by their balance in `[-1, 1]`, so one step never
 * exceeds `thresholdStep`.
 * @param threshold - current threshold.
 * @param verdicts - verdicts collected since the last step.
 * @param config - bounds and step size.
 * @returns the new threshold within `[thresholdMin, thresholdMax]`; unchanged without verdicts.
 */
export function learnThreshold(
  threshold: number,
  verdicts: readonly FeedbackVerdict[],
  config: Pick<InterruptionConfig, 'thresholdMin' | 'thresholdMax' | 'thresholdStep'>,
): number {
  if (verdicts.length === 0) return threshold
  const against = verdicts.filter(verdict => verdict !== 'useful').length
  const balance = (against - (verdicts.length - against)) / verdicts.length
  return Math.min(config.thresholdMax, Math.max(config.thresholdMin, threshold + config.thresholdStep * balance))
}

/**
 * Map a message-feedback rating on an item's message to a verdict.
 * @param rating - `positive` or `negative` rating from message feedback.
 * @returns `useful` for a positive rating, `not-useful` for a negative one.
 */
export function verdictFromRating(rating: 'positive' | 'negative'): FeedbackVerdict {
  return rating === 'positive' ? 'useful' : 'not-useful'
}
