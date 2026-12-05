/**
 * Validated loader configuration schema and explicit settings resolution for `@moonweaveai/dsh-experimental-research-loop`.
 * Every deployment-varying limit, timeout, prefix list, and inbox parameter is configured here rather than hardcoded.
 * @module @moonweaveai/dsh-experimental-research-loop/config
 */

import z from '@moonweaveai/schemastery'
import { ResearchLoopError } from './errors.ts'

/** Deployment configuration of `@moonweaveai/dsh-experimental-research-loop`. */
export interface Config {
  /** Maximum number of nodes stored in one campaign graph. */
  maxNodesPerCampaign: number
  /** Maximum number of edges stored in one campaign graph. */
  maxEdgesPerCampaign: number
  /** Maximum concurrent experiment executions admitted per campaign suite. */
  maxActiveExperiments: number
  /** Cooperative timeout budget for one experiment run, in milliseconds. */
  experimentTimeoutMs: number
  /** Maximum sources examined by one `targeted_literature_probe`. */
  probeMaxSources: number
  /** Cooperative timeout budget for one `targeted_literature_probe`, in milliseconds. */
  probeTimeoutMs: number
  /** Minutes before an unanswered checkpoint inbox item expires. */
  checkpointTtlMinutes: number
  /** Fallback human principal ids notified for checkpoints when a request names no recipients. */
  defaultFallbackApprovers: string[]
  /** Inbox section name used when posting checkpoint approval items. */
  checkpointInboxSection: string
  /** Maximum nodes summarized in one `campaign` `status` tool response. */
  maxStatusNodes: number
  /** Allowed web archive URL prefixes accepted by `web_fetch` when `frame.asOf` is active. */
  archiveUrlPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as market-data tools under `frame.asOf`. */
  marketDataToolPrefixes: string[]
  /** Case-insensitive tool name prefixes treated as scholarly literature tools under `frame.asOf`. */
  scholarToolPrefixes: string[]
  /** Exact tool names treated as memory recall tools under `frame.asOf`. */
  memoryToolNames: string[]
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Resolved, immutable deployment settings after explicit validation. */
export interface ResearchLoopSettings {
  readonly maxNodesPerCampaign: number
  readonly maxEdgesPerCampaign: number
  readonly maxActiveExperiments: number
  readonly experimentTimeoutMs: number
  readonly probeMaxSources: number
  readonly probeTimeoutMs: number
  readonly checkpointTtlMinutes: number
  readonly defaultFallbackApprovers: readonly string[]
  readonly checkpointInboxSection: string
  readonly maxStatusNodes: number
  readonly archiveUrlPrefixes: readonly string[]
  readonly marketDataToolPrefixes: readonly string[]
  readonly scholarToolPrefixes: readonly string[]
  readonly memoryToolNames: readonly string[]
}

/** Every configuration key accepted by {@link Config}. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxNodesPerCampaign',
  'maxEdgesPerCampaign',
  'maxActiveExperiments',
  'experimentTimeoutMs',
  'probeMaxSources',
  'probeTimeoutMs',
  'checkpointTtlMinutes',
  'defaultFallbackApprovers',
  'checkpointInboxSection',
  'maxStatusNodes',
  'archiveUrlPrefixes',
  'marketDataToolPrefixes',
  'scholarToolPrefixes',
  'memoryToolNames',
]

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxNodesPerCampaign: z.number().step(1).min(1).default(500),
  maxEdgesPerCampaign: z.number().step(1).min(1).default(2000),
  maxActiveExperiments: z.number().step(1).min(1).default(4),
  experimentTimeoutMs: z.number().step(1).min(1).default(300_000),
  probeMaxSources: z.number().step(1).min(1).default(8),
  probeTimeoutMs: z.number().step(1).min(1).default(120_000),
  checkpointTtlMinutes: z.number().step(1).min(1).default(1440),
  defaultFallbackApprovers: z.array(z.string().min(1)).default([]),
  checkpointInboxSection: z.string().min(1).default('research-checkpoint'),
  maxStatusNodes: z.number().step(1).min(1).default(50),
  archiveUrlPrefixes: z.array(z.string().min(1)).default([
    'https://web.archive.org/web/',
    'http://web.archive.org/web/',
    'https://archive.is/',
    'https://archive.ph/',
    'https://archive.today/',
  ]),
  marketDataToolPrefixes: z.array(z.string().min(1)).default([
    'market_',
    'finance_',
    'edgar_',
    'fred_',
    'polygon_',
    'databento_',
    'ccxt_',
    'akshare_',
    'baostock_',
    'tushare_',
  ]),
  scholarToolPrefixes: z.array(z.string().min(1)).default([
    'scholar',
    'literature_',
  ]),
  memoryToolNames: z.array(z.string().min(1)).default([
    'memory_recall',
  ]),
})

function configInvalid(message: string): ResearchLoopError {
  return new ResearchLoopError(`research-loop: ${message}`, 'RESEARCH_LOOP_CONFIG_INVALID')
}

function assertPositiveInt(field: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw configInvalid(`${field} must be a positive integer`)
  }
}

function normalizeUniqueStrings(field: string, values: readonly string[], lowercase: boolean): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) throw configInvalid(`${field} entries must be non-empty`)
    const item = lowercase ? trimmed.toLowerCase() : trimmed
    if (seen.has(item)) throw configInvalid(`${field} contains duplicate entry "${trimmed}"`)
    seen.add(item)
    result.push(item)
  }
  return result
}

/**
 * Validate plugin configuration loudly before opening storage or registering services.
 * @param config - schemastery-populated configuration object.
 * @returns validated, normalized immutable settings.
 * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` on unknown keys, invalid bounds, or malformed prefixes.
 */
export function resolveResearchLoopSettings(config: Config): ResearchLoopSettings {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) {
    throw configInvalid(`unknown config key "${unknownKey}"`)
  }
  assertPositiveInt('maxNodesPerCampaign', config.maxNodesPerCampaign)
  assertPositiveInt('maxEdgesPerCampaign', config.maxEdgesPerCampaign)
  assertPositiveInt('maxActiveExperiments', config.maxActiveExperiments)
  assertPositiveInt('experimentTimeoutMs', config.experimentTimeoutMs)
  assertPositiveInt('probeMaxSources', config.probeMaxSources)
  assertPositiveInt('probeTimeoutMs', config.probeTimeoutMs)
  assertPositiveInt('checkpointTtlMinutes', config.checkpointTtlMinutes)
  assertPositiveInt('maxStatusNodes', config.maxStatusNodes)
  const checkpointInboxSection = config.checkpointInboxSection.trim()
  if (checkpointInboxSection.length === 0) {
    throw configInvalid('checkpointInboxSection must be non-empty')
  }
  const archiveUrlPrefixes = normalizeUniqueStrings('archiveUrlPrefixes', config.archiveUrlPrefixes, true)
  for (const prefix of archiveUrlPrefixes) {
    if (!prefix.startsWith('https://') && !prefix.startsWith('http://')) {
      throw configInvalid(`archiveUrlPrefixes entry "${prefix}" must start with http:// or https://`)
    }
  }
  const marketDataToolPrefixes = normalizeUniqueStrings('marketDataToolPrefixes', config.marketDataToolPrefixes, true)
  const scholarToolPrefixes = normalizeUniqueStrings('scholarToolPrefixes', config.scholarToolPrefixes, true)
  const memoryToolNames = normalizeUniqueStrings('memoryToolNames', config.memoryToolNames, true)
  const defaultFallbackApprovers = normalizeUniqueStrings('defaultFallbackApprovers', config.defaultFallbackApprovers, false)

  return {
    maxNodesPerCampaign: config.maxNodesPerCampaign,
    maxEdgesPerCampaign: config.maxEdgesPerCampaign,
    maxActiveExperiments: config.maxActiveExperiments,
    experimentTimeoutMs: config.experimentTimeoutMs,
    probeMaxSources: config.probeMaxSources,
    probeTimeoutMs: config.probeTimeoutMs,
    checkpointTtlMinutes: config.checkpointTtlMinutes,
    defaultFallbackApprovers,
    checkpointInboxSection,
    maxStatusNodes: config.maxStatusNodes,
    archiveUrlPrefixes,
    marketDataToolPrefixes,
    scholarToolPrefixes,
    memoryToolNames,
  }
}
