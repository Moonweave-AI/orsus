/**
 * Validated Cordis configuration schema for `@moonweaveai/orsus-experimental-screen-session`.
 * Every pacing delay, takeover threshold, stillness resume window, stop-chord window,
 * teach-mark lifetime, and preference recall limit is declared here as a validated Config
 * field with no hardcoded runtime tunables.
 * @module @moonweaveai/orsus-experimental-screen-session/config
 */

import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import { SPEED_PRESETS, VERIFY_CADENCES, type SpeedPreset, type VerifyCadence } from './types.ts'

/** Per-preset pacing configuration validated by {@link Config}. */
export interface SpeedProfileConfig {
  /** Milliseconds to wait between consecutive actions (`0`..`MAX_CLOCK_DELAY_MS`). */
  readonly interStepDelayMs: number
  /** Post-action verification cadence for this preset. */
  readonly verifyCadence: VerifyCadence
}

/** Validated speed profile table keyed by every {@link SpeedPreset}. */
export interface SpeedProfilesConfig {
  /** Slow, high-verification profile (default 600 ms / every step). */
  readonly deliberate: SpeedProfileConfig
  /** Default balanced profile (default 250 ms / commits and every third step). */
  readonly balanced: SpeedProfileConfig
  /** Fast profile (default 0 ms / screen change or commit). */
  readonly fast: SpeedProfileConfig
}

/** Validated person-takeover sensitivity and auto-resume configuration. */
export interface TakeoverConfig {
  /** Accumulated pointer travel in logical pixels required to pause the agent (default 40). */
  readonly thresholdPx: number
  /** Milliseconds of person stillness before auto-resume unless pinned (default 2500). */
  readonly resumeAfterMs: number
  /** Milliseconds after `resolveReview` resumes working during which pointer moves are ignored (default 1500). */
  readonly afterReviewGraceMs: number
  /** Milliseconds without pointer movement after which accumulated pointer travel resets (default 500). */
  readonly travelResetMs: number
}

/** Validated memory-backed "How you like things done" preference storage and recall configuration. */
export interface PreferencesConfig {
  /** Global memory scope identifier (`{ layer: 'global', id }`, default `'default'`). */
  readonly scopeId: string
  /** Maximum active global preference facts recalled per listing or session open (default `32`). */
  readonly maxFacts: number
  /** Include the global `profile` Mental Model summary alongside preferences at session open (default `true`). */
  readonly includeProfileSummary: boolean
}

/** Validated deployment configuration of `@moonweaveai/orsus-experimental-screen-session`. */
export interface Config {
  /** Default speed preset filled by `resolve()` when a request omits `speed`. */
  readonly defaultSpeed: SpeedPreset
  /** Per-preset inter-step delays and verification cadences. */
  readonly speedProfiles: SpeedProfilesConfig
  /** Person-input takeover threshold and auto-resume stillness window. */
  readonly takeover: TakeoverConfig
  /** Double-Escape stop chord window in milliseconds (default 1000). */
  readonly stopChordMs: number
  /** Automatic lifetime in milliseconds for `cua.annotate` teach marks before clearing (default 20000). */
  readonly teachMarkLifetimeMs: number
  /** Global pinned preference storage and session-open recall configuration. */
  readonly preferences: PreferencesConfig
  /** Default resident agent id filled by `resolve()` when a request omits `agent`. */
  readonly defaultAgent: string
  /** Computer-use provider name bound to opened full-screen sessions. */
  readonly computerUseProvider: string
}

/** Partial speed-profile input accepted from `cordis.yml`. */
export type SpeedProfilesConfigInput = {
  readonly deliberate?: Partial<SpeedProfileConfig>
  readonly balanced?: Partial<SpeedProfileConfig>
  readonly fast?: Partial<SpeedProfileConfig>
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export interface ConfigInput {
  readonly defaultSpeed?: SpeedPreset
  readonly speedProfiles?: SpeedProfilesConfigInput
  readonly takeover?: Partial<TakeoverConfig>
  readonly stopChordMs?: number
  readonly teachMarkLifetimeMs?: number
  readonly preferences?: Partial<PreferencesConfig>
  readonly defaultAgent?: string
  readonly computerUseProvider?: string
}

const MAX_PREFERENCE_FACTS_LIMIT = 256

const verifyCadenceSchema: z<VerifyCadence, VerifyCadence> = z.union(
  VERIFY_CADENCES.map(cadence => z.const(cadence)),
)

const speedPresetSchema: z<SpeedPreset, SpeedPreset> = z.union(
  SPEED_PRESETS.map(preset => z.const(preset)),
)

function speedProfileSchema(
  defaultDelayMs: number,
  defaultCadence: VerifyCadence,
): z<Partial<SpeedProfileConfig>, SpeedProfileConfig> {
  return z.object({
    interStepDelayMs: z.number().step(1).min(0).max(MAX_CLOCK_DELAY_MS).default(defaultDelayMs),
    verifyCadence: verifyCadenceSchema.default(defaultCadence),
  }).default({ interStepDelayMs: defaultDelayMs, verifyCadence: defaultCadence })
}

/** Validated Schemastery configuration schema for `screen-session`. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultSpeed: speedPresetSchema.default('balanced'),
  speedProfiles: z.object({
    deliberate: speedProfileSchema(600, 'every-step'),
    balanced: speedProfileSchema(250, 'commit-and-every-third'),
    fast: speedProfileSchema(0, 'change-or-commit'),
  }).default({
    deliberate: { interStepDelayMs: 600, verifyCadence: 'every-step' },
    balanced: { interStepDelayMs: 250, verifyCadence: 'commit-and-every-third' },
    fast: { interStepDelayMs: 0, verifyCadence: 'change-or-commit' },
  }),
  takeover: z.object({
    thresholdPx: z.number().min(1).default(40),
    resumeAfterMs: z.number().step(1).min(1).max(MAX_CLOCK_DELAY_MS).default(2500),
    afterReviewGraceMs: z.number().step(1).min(0).max(MAX_CLOCK_DELAY_MS).default(1500),
    travelResetMs: z.number().step(1).min(0).max(MAX_CLOCK_DELAY_MS).default(500),
  }).default({ thresholdPx: 40, resumeAfterMs: 2500, afterReviewGraceMs: 1500, travelResetMs: 500 }),
  stopChordMs: z.number().step(1).min(1).max(MAX_CLOCK_DELAY_MS).default(1000),
  teachMarkLifetimeMs: z.number().step(1).min(1).max(MAX_CLOCK_DELAY_MS).default(20_000),
  preferences: z.object({
    scopeId: z.string().min(1).default('default'),
    maxFacts: z.number().step(1).min(1).max(MAX_PREFERENCE_FACTS_LIMIT).default(32),
    includeProfileSummary: z.boolean().default(true),
  }).default({ scopeId: 'default', maxFacts: 32, includeProfileSummary: true }),
  defaultAgent: z.string().min(1).default('default'),
  computerUseProvider: z.string().min(1).default('computer-use-host-screen'),
})

const KNOWN_TOP_KEYS: ReadonlySet<string> = new Set([
  'defaultSpeed',
  'speedProfiles',
  'takeover',
  'stopChordMs',
  'teachMarkLifetimeMs',
  'preferences',
  'defaultAgent',
  'computerUseProvider',
])

const KNOWN_PROFILE_KEYS: ReadonlySet<string> = new Set(['interStepDelayMs', 'verifyCadence'])
const KNOWN_TAKEOVER_KEYS: ReadonlySet<string> = new Set([
  'thresholdPx',
  'resumeAfterMs',
  'afterReviewGraceMs',
  'travelResetMs',
])
const KNOWN_PREFERENCES_KEYS: ReadonlySet<string> = new Set(['scopeId', 'maxFacts', 'includeProfileSummary'])

/**
 * Enforce strict load-time config invariants beyond Schemastery coercion: reject unknown keys,
 * non-finite numbers, and blank strings so misconfiguration fails loud at startup.
 * @param config - schema-parsed configuration object.
 * @throws Error when an unknown key, non-finite threshold, or blank identifier is present.
 */
export function validateConfigAtLoad(config: Config): void {
  for (const key of Object.keys(config)) {
    if (!KNOWN_TOP_KEYS.has(key)) {
      throw new Error(`screen-session: unknown config key "${key}"`)
    }
  }
  for (const key of Object.keys(config.speedProfiles)) {
    if (!(SPEED_PRESETS as readonly string[]).includes(key)) {
      throw new Error(`screen-session: unknown speed profile "${key}"`)
    }
  }
  for (const preset of SPEED_PRESETS) {
    const profile = config.speedProfiles[preset]
    for (const key of Object.keys(profile)) {
      if (!KNOWN_PROFILE_KEYS.has(key)) {
        throw new Error(`screen-session: unknown config key "speedProfiles.${preset}.${key}"`)
      }
    }
    if (!Number.isSafeInteger(profile.interStepDelayMs) || profile.interStepDelayMs < 0 || profile.interStepDelayMs > MAX_CLOCK_DELAY_MS) {
      throw new Error(`screen-session: "speedProfiles.${preset}.interStepDelayMs" must be an integer between 0 and ${MAX_CLOCK_DELAY_MS}`)
    }
  }
  for (const key of Object.keys(config.takeover)) {
    if (!KNOWN_TAKEOVER_KEYS.has(key)) {
      throw new Error(`screen-session: unknown config key "takeover.${key}"`)
    }
  }
  if (!Number.isFinite(config.takeover.thresholdPx) || config.takeover.thresholdPx < 1) {
    throw new Error('screen-session: "takeover.thresholdPx" must be a finite number >= 1')
  }
  if (!Number.isSafeInteger(config.takeover.resumeAfterMs)
    || config.takeover.resumeAfterMs < 1
    || config.takeover.resumeAfterMs > MAX_CLOCK_DELAY_MS) {
    throw new Error(`screen-session: "takeover.resumeAfterMs" must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}`)
  }
  if (!Number.isSafeInteger(config.takeover.afterReviewGraceMs)
    || config.takeover.afterReviewGraceMs < 0
    || config.takeover.afterReviewGraceMs > MAX_CLOCK_DELAY_MS) {
    throw new Error(`screen-session: "takeover.afterReviewGraceMs" must be an integer between 0 and ${MAX_CLOCK_DELAY_MS}`)
  }
  if (!Number.isSafeInteger(config.takeover.travelResetMs)
    || config.takeover.travelResetMs < 0
    || config.takeover.travelResetMs > MAX_CLOCK_DELAY_MS) {
    throw new Error(`screen-session: "takeover.travelResetMs" must be an integer between 0 and ${MAX_CLOCK_DELAY_MS}`)
  }
  if (!Number.isSafeInteger(config.stopChordMs) || config.stopChordMs < 1 || config.stopChordMs > MAX_CLOCK_DELAY_MS) {
    throw new Error(`screen-session: "stopChordMs" must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}`)
  }
  if (!Number.isSafeInteger(config.teachMarkLifetimeMs)
    || config.teachMarkLifetimeMs < 1
    || config.teachMarkLifetimeMs > MAX_CLOCK_DELAY_MS) {
    throw new Error(`screen-session: "teachMarkLifetimeMs" must be an integer between 1 and ${MAX_CLOCK_DELAY_MS}`)
  }
  for (const key of Object.keys(config.preferences)) {
    if (!KNOWN_PREFERENCES_KEYS.has(key)) {
      throw new Error(`screen-session: unknown config key "preferences.${key}"`)
    }
  }
  if (config.preferences.scopeId.trim().length === 0) {
    throw new Error('screen-session: "preferences.scopeId" must be a non-blank string')
  }
  if (!Number.isSafeInteger(config.preferences.maxFacts)
    || config.preferences.maxFacts < 1
    || config.preferences.maxFacts > MAX_PREFERENCE_FACTS_LIMIT) {
    throw new Error(`screen-session: "preferences.maxFacts" must be an integer between 1 and ${MAX_PREFERENCE_FACTS_LIMIT}`)
  }
  if (config.defaultAgent.trim().length === 0) {
    throw new Error('screen-session: "defaultAgent" must be a non-blank string')
  }
  if (config.computerUseProvider.trim().length === 0) {
    throw new Error('screen-session: "computerUseProvider" must be a non-blank string')
  }
}
