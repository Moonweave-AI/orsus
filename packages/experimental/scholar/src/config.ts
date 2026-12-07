/**
 * Deployment configuration of the scholar service and its resolution into a validated spec.
 * @module @moonweaveai/cantilune-experimental-scholar/config
 */

import z from '@moonweaveai/schemastery'
import { SCHOLAR_SOURCES, isScholarSource, type ScholarSource } from './ids.ts'

/** Longest delay, in milliseconds, any configured wait may name; keeps every timer inside the platform's range. */
const MAX_WAIT_MS = 3_600_000

/** Longest timer delay the platform accepts; a larger `AbortSignal.timeout` fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Longest cache freshness, 100 years, which keeps `storedAt + cacheTtlMs` a safe integer in the durable row. */
const MAX_CACHE_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1000

/** Deployment configuration of `@moonweaveai/cantilune-experimental-scholar`. */
export interface Config {
  /**
   * Email address the polite pools of OpenAlex, Crossref, NCBI, and Unpaywall ask for. Sent in `mailto` query
   * parameters and in the `User-Agent` header. Required; there is no default.
   */
  contact: string
  /** Sources the service may query; a request to any other source fails with `SCHOLAR_SOURCE_DISABLED`. */
  enabledSources: string[]
  /** Minimum milliseconds between two requests to the same source, keyed by source id; absent sources keep the built-in spacing. */
  minIntervalMs: Record<string, number>
  /** Milliseconds before one request is abandoned. */
  requestTimeoutMs: number
  /** Largest JSON, Atom, or XML response body, in bytes. */
  maxResponseBytes: number
  /** Largest arXiv source archive, in bytes. */
  maxArchiveBytes: number
  /** Retries after a 429 or 503 answer before the request fails with `SCHOLAR_RATE_LIMITED`. */
  maxRetries: number
  /** Backoff before the first retry when the source sends no `Retry-After`; each retry doubles it. */
  baseBackoffMs: number
  /** Longest wait the service accepts, from `Retry-After` or backoff; a longer request fails with `SCHOLAR_RATE_LIMITED`. */
  maxBackoffMs: number
  /** Redirects followed per request, each inside the source's hosts. */
  maxRedirects: number
  /** Milliseconds a cached result stays fresh; `0` disables the cache. */
  cacheTtlMs: number
  /** Most `scholar_cache` rows kept; the oldest rows are evicted first. */
  cacheMaxEntries: number
  /** Records returned when a request names no limit. */
  defaultLimit: number
  /** Largest limit a request may name. */
  maxLimit: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}, except `contact`. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  contact: z.string().required(),
  enabledSources: z.array(z.string()).default([...SCHOLAR_SOURCES]),
  minIntervalMs: z.dict(z.number().step(1).min(0).max(MAX_WAIT_MS)).default({}),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxResponseBytes: z.number().step(1).min(1).default(5 * 1024 * 1024),
  maxArchiveBytes: z.number().step(1).min(1).default(50 * 1024 * 1024),
  maxRetries: z.number().step(1).min(0).default(3),
  baseBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(1000),
  maxBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(60_000),
  maxRedirects: z.number().step(1).min(0).default(3),
  cacheTtlMs: z.number().step(1).min(0).max(MAX_CACHE_TTL_MS).default(24 * 60 * 60 * 1000),
  cacheMaxEntries: z.number().step(1).min(1).default(5000),
  defaultLimit: z.number().step(1).min(1).default(10),
  maxLimit: z.number().step(1).min(1).default(50),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'contact',
  'enabledSources',
  'minIntervalMs',
  'requestTimeoutMs',
  'maxResponseBytes',
  'maxArchiveBytes',
  'maxRetries',
  'baseBackoffMs',
  'maxBackoffMs',
  'maxRedirects',
  'cacheTtlMs',
  'cacheMaxEntries',
  'defaultLimit',
  'maxLimit',
]

/**
 * Spacing between requests to one source when `minIntervalMs` does not name it. Each value follows the
 * source's published polite-use guidance: arXiv asks for one request every three seconds, NCBI allows
 * three per second without a key, Semantic Scholar shares one request per second between anonymous callers.
 */
export const DEFAULT_MIN_INTERVAL_MS: Readonly<Record<ScholarSource, number>> = {
  openalex: 100,
  'semantic-scholar': 1000,
  crossref: 100,
  arxiv: 3000,
  'europe-pmc': 100,
  pubmed: 340,
  openreview: 200,
  dblp: 1000,
  huggingface: 200,
  unpaywall: 100,
}

const CONTACT_PATTERN = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]+$/

/** Validated, defaulted settings the service runs with. */
export interface ScholarSpec {
  /** Contact email sent to polite pools. */
  readonly contact: string
  /** Enabled sources in canonical order. */
  readonly enabledSources: readonly ScholarSource[]
  /** Minimum milliseconds between two requests, for every source. */
  readonly minIntervalMs: Readonly<Record<ScholarSource, number>>
  /** Per-request timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Response body limit in bytes. */
  readonly maxResponseBytes: number
  /** Archive body limit in bytes. */
  readonly maxArchiveBytes: number
  /** Retries after 429 or 503. */
  readonly maxRetries: number
  /** First retry backoff in milliseconds. */
  readonly baseBackoffMs: number
  /** Longest accepted wait in milliseconds. */
  readonly maxBackoffMs: number
  /** Redirects followed per request. */
  readonly maxRedirects: number
  /** Cache freshness in milliseconds; `0` disables caching. */
  readonly cacheTtlMs: number
  /** Cache row limit. */
  readonly cacheMaxEntries: number
  /** Limit applied when a request names none. */
  readonly defaultLimit: number
  /** Largest accepted limit. */
  readonly maxLimit: number
}

/**
 * Validate a configuration and fill the per-source defaults.
 * @param config - schema-validated plugin configuration.
 * @returns the settings the service runs with.
 * @throws Error naming the offending key when the contact is not an email address, a source id is unknown,
 *   no source is enabled, or a limit or backoff pair is inconsistent.
 */
export function resolveScholarSpec(config: Config): ScholarSpec {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`scholar: unknown config key "${unknownKey}"`)
  if (!CONTACT_PATTERN.test(config.contact)) throw new Error('scholar: "contact" must be an email address for polite-pool requests')
  const enabled = new Set<ScholarSource>()
  for (const name of config.enabledSources) {
    if (!isScholarSource(name)) throw new Error(`scholar: "enabledSources" names unknown source "${name}"`)
    enabled.add(name)
  }
  if (enabled.size === 0) throw new Error('scholar: "enabledSources" must name at least one source')
  const intervals: Record<ScholarSource, number> = { ...DEFAULT_MIN_INTERVAL_MS }
  for (const [name, interval] of Object.entries(config.minIntervalMs)) {
    if (!isScholarSource(name)) throw new Error(`scholar: "minIntervalMs" names unknown source "${name}"`)
    intervals[name] = interval
  }
  if (config.defaultLimit > config.maxLimit) throw new Error('scholar: "defaultLimit" must not exceed "maxLimit"')
  if (config.baseBackoffMs > config.maxBackoffMs) throw new Error('scholar: "baseBackoffMs" must not exceed "maxBackoffMs"')
  return {
    contact: config.contact,
    enabledSources: SCHOLAR_SOURCES.filter(source => enabled.has(source)),
    minIntervalMs: intervals,
    requestTimeoutMs: config.requestTimeoutMs,
    maxResponseBytes: config.maxResponseBytes,
    maxArchiveBytes: config.maxArchiveBytes,
    maxRetries: config.maxRetries,
    baseBackoffMs: config.baseBackoffMs,
    maxBackoffMs: config.maxBackoffMs,
    maxRedirects: config.maxRedirects,
    cacheTtlMs: config.cacheTtlMs,
    cacheMaxEntries: config.cacheMaxEntries,
    defaultLimit: config.defaultLimit,
    maxLimit: config.maxLimit,
  }
}
