/**
 * Validated configuration of the daily-life pack: ledger limits, heartbeat check windows, and commerce guard patterns.
 * @module @moonweaveai/cantilune-experimental-pack-life/config
 */

import z from '@moonweaveai/schemastery'
import { PackLifeError } from './errors.ts'
import type { SlashDateOrder } from './money.ts'

/** Deployment configuration as written in `cordis.yml`; every field has a default. */
export interface Config {
  /** Title of the Space database that holds the ledger. */
  databaseTitle: string
  /** ISO 4217 code used when a document names no currency. */
  defaultCurrency: string
  /** IANA time zone of the calendar day a ledger check uses for a resident whose charter has no heartbeat section. */
  timeZone: string
  /** Meaning of a date written `01/02/2026`. */
  slashDateOrder: SlashDateOrder
  /** Largest text one import accepts, in characters. */
  maxImportChars: number
  /** Most ledger rows one import writes. */
  maxImportRows: number
  /** Most ledger rows one check pass reads. */
  maxLedgerRows: number
  /** Days ahead in which a renewal is reported. */
  renewalWindowDays: number
  /** Days ahead in which a trial about to convert is reported. */
  trialWindowDays: number
  /** Days ahead in which a due date is reported; overdue bills are always reported. */
  dueWindowDays: number
  /** Days within which two equal charges of one merchant count as duplicates. */
  duplicateWindowDays: number
  /** Increase, in percent, above which a recurring charge counts as a price increase. */
  priceIncreasePercent: number
  /** Days after a charge during which a price increase or duplicate is still reported. */
  recentChargeDays: number
  /** Charges of one merchant at one interval before the charge counts as recurring. */
  minRecurrences: number
  /** Most agenda items the ledger adds to one heartbeat tick. */
  maxAgendaItems: number
  /** Longest agenda summary, in characters. */
  summaryChars: number
  /** Tool-name patterns (regular expression sources) whose calls click a page control. */
  clickToolPatterns: string[]
  /** Argument names that describe the control a click tool acts on. */
  controlArguments: string[]
  /** Case-insensitive patterns added to the built-in final purchase and confirmation labels. */
  extraFinalPurchasePatterns: string[]
  /** Host patterns (`shop.example.com` or `*.example.com`) of merchants with one-click purchase on a stored method. */
  oneClickMerchants: string[]
  /** Most item lines in one checkout handoff. */
  maxCheckoutItems: number
  /** Days simulated by a daily-life trial run. */
  trialDays: number
  /** Total spend cap in US dollars for a daily-life trial run (D1 cap). */
  trialSpendCapUsd: number
  /** Per-resident daily budget in US dollars whose idle share bounds daily idle heartbeat spend in a trial. */
  trialDailyBudgetUsd: number
  /** Minimum useful intervention rate (`accepted / totalDelivered`) required for a trial run to pass. */
  trialMinUsefulRate: number
  /** Maximum immediate notifications delivered per local day during a trial run. */
  trialDailyInterruptions: number
  /** Local `HH:MM` digest delivery times during a trial run. */
  trialDigestTimes: string[]
  /** Deterministic pseudo-random seed for a simulated trial run. */
  trialSeed: number
}

/** Config as written in `cordis.yml`: every field may be omitted. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  databaseTitle: z.string().default('Bills and Subscriptions'),
  defaultCurrency: z.string().default('USD'),
  timeZone: z.string().default('UTC'),
  slashDateOrder: z.union([z.const('mdy'), z.const('dmy')]).default('mdy'),
  maxImportChars: z.number().step(1).default(1_000_000),
  maxImportRows: z.number().step(1).default(2000),
  maxLedgerRows: z.number().step(1).default(20_000),
  renewalWindowDays: z.number().step(1).default(7),
  trialWindowDays: z.number().step(1).default(3),
  dueWindowDays: z.number().step(1).default(5),
  duplicateWindowDays: z.number().step(1).default(3),
  priceIncreasePercent: z.number().default(3),
  recentChargeDays: z.number().step(1).default(45),
  minRecurrences: z.number().step(1).default(2),
  maxAgendaItems: z.number().step(1).default(10),
  summaryChars: z.number().step(1).default(160),
  clickToolPatterns: z.array(z.string()).default(['(^|[_.:-])(double_)?click$', '(^|[_.:-])act$', '(^|[_.:-])tap$', '(^|[_.:-])submit$']),
  controlArguments: z.array(z.string()).default(['element', 'description', 'text', 'name', 'label', 'selector', 'instruction', 'action', 'target']),
  extraFinalPurchasePatterns: z.array(z.string()).default([]),
  oneClickMerchants: z.array(z.string()).default([]),
  maxCheckoutItems: z.number().step(1).default(50),
  trialDays: z.number().step(1).default(14),
  trialSpendCapUsd: z.number().default(10),
  trialDailyBudgetUsd: z.number().default(1),
  trialMinUsefulRate: z.number().default(0.75),
  trialDailyInterruptions: z.number().step(1).default(6),
  trialDigestTimes: z.array(z.string()).default(['08:00', '18:00']),
  trialSeed: z.number().step(1).default(20261205),
})

/** Configuration after validation, with compiled patterns. */
export interface ResolvedConfig extends Config {
  /** Compiled {@link Config.clickToolPatterns}. */
  readonly clickTools: readonly RegExp[]
  /** Compiled {@link Config.extraFinalPurchasePatterns}. */
  readonly extraFinal: readonly RegExp[]
  /** Compiled {@link Config.oneClickMerchants} host matchers. */
  readonly oneClickHosts: readonly RegExp[]
}

function fail(key: string, rule: string): never {
  throw new PackLifeError(`pack-life: ${key} ${rule}`, 'PACK_LIFE_CONFIG')
}

const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

function positive(key: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) fail(key, 'must be a positive integer')
}

function nonNegativeInt(key: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) fail(key, 'must be a non-negative integer')
}

function positiveAmount(key: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) fail(key, 'must be a positive finite number')
}

function compile(source: string, key: string): RegExp {
  try {
    return new RegExp(source, 'iu')
  } catch (error: unknown) {
    throw new PackLifeError(`pack-life: ${key} entry is not a valid pattern: ${source}`, 'PACK_LIFE_CONFIG', { cause: error })
  }
}

function hostMatcher(pattern: string): RegExp {
  if (!/^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/iu.test(pattern)) fail('oneClickMerchants', `entry "${pattern}" must be a host name or *.host pattern`)
  const escaped = pattern.replace(/^\*\./u, '').replaceAll('.', String.raw`\.`)
  return new RegExp(pattern.startsWith('*.') ? `^([a-z0-9-]+\\.)+${escaped}$` : `^${escaped}$`, 'iu')
}

/**
 * Validate a configuration and compile its patterns.
 * @param config - configuration with defaults applied.
 * @returns the validated configuration with compiled patterns.
 * @throws PackLifeError `PACK_LIFE_CONFIG` for an empty title, a malformed currency, a non-positive limit, or an invalid pattern.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  if (config.databaseTitle.trim() === '') fail('databaseTitle', 'must not be empty')
  if (!Intl.supportedValuesOf('timeZone').includes(config.timeZone) && config.timeZone !== 'UTC') fail('timeZone', 'must be an IANA time zone')
  if (!/^[A-Z]{3}$/u.test(config.defaultCurrency)) fail('defaultCurrency', 'must be an upper-case ISO 4217 code')
  for (const key of [
    'maxImportChars', 'maxImportRows', 'maxLedgerRows', 'renewalWindowDays', 'trialWindowDays', 'dueWindowDays', 'duplicateWindowDays',
    'recentChargeDays', 'minRecurrences', 'maxAgendaItems', 'summaryChars', 'maxCheckoutItems', 'trialDays',
  ] as const) positive(key, config[key])
  positiveAmount('trialSpendCapUsd', config.trialSpendCapUsd)
  positiveAmount('trialDailyBudgetUsd', config.trialDailyBudgetUsd)
  if (!Number.isFinite(config.trialMinUsefulRate) || config.trialMinUsefulRate < 0 || config.trialMinUsefulRate > 1) {
    fail('trialMinUsefulRate', 'must be between 0 and 1')
  }
  nonNegativeInt('trialDailyInterruptions', config.trialDailyInterruptions)
  nonNegativeInt('trialSeed', config.trialSeed)
  if (config.trialDigestTimes.length === 0) fail('trialDigestTimes', 'must list at least one HH:MM time')
  if (config.trialDigestTimes.some(entry => !CLOCK_TIME.test(entry))) fail('trialDigestTimes', 'entries must be 24-hour HH:MM times')
  if (new Set(config.trialDigestTimes).size !== config.trialDigestTimes.length) fail('trialDigestTimes', 'must not repeat a time')
  if (!(config.priceIncreasePercent >= 0) || config.priceIncreasePercent > 1000) fail('priceIncreasePercent', 'must be between 0 and 1000')
  if (config.clickToolPatterns.length === 0) fail('clickToolPatterns', 'must list at least one pattern')
  if (config.controlArguments.length === 0) fail('controlArguments', 'must list at least one argument name')
  return Object.assign({}, config, {
    clickTools: config.clickToolPatterns.map(source => compile(source, 'clickToolPatterns')),
    extraFinal: config.extraFinalPurchasePatterns.map(source => compile(source, 'extraFinalPurchasePatterns')),
    oneClickHosts: config.oneClickMerchants.map(hostMatcher),
  })
}
