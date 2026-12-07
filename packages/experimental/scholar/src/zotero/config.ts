/**
 * Deployment configuration of the Zotero connector and its resolution into a validated spec.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/config
 */

import { isCredentialRefName } from '@moonweaveai/cantilune-credentials'
import z from '@moonweaveai/schemastery'

/** Longest delay, in milliseconds, any configured wait may name; keeps every timer inside the platform's range. */
const MAX_WAIT_MS = 3_600_000

/** Longest timer delay the platform accepts; a larger `AbortSignal.timeout` fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** The Zotero Web API accepts at most this many objects per page. */
const MAX_PAGE_SIZE = 100

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Deployment configuration of the Zotero connector plugin. */
export interface Config {
  /**
   * Origin of the Zotero Web API: `https:` with no path, credentials, query, or fragment. `http:` is accepted for a loopback
   * host only, for local test servers.
   */
  baseUrl: string
  /** Whether the library is the owner's `user` library or a `group` library. */
  libraryType: 'user' | 'group'
  /** Numeric id of the user or group library. */
  libraryId: number
  /**
   * Name of the credential reference that holds the Zotero API key, such as `ZOTERO_API_KEY`; resolved through
   * `ctx.credentials` on every request and never stored here.
   */
  apiKeyRef: string
  /** Objects requested per page; Zotero allows at most 100. */
  pageSize: number
  /** Most objects one read call returns; a longer result is reported as truncated. */
  maxResults: number
  /** Minimum milliseconds between two requests. */
  minIntervalMs: number
  /** Milliseconds before one request is abandoned. */
  requestTimeoutMs: number
  /** Largest response body, in bytes. */
  maxResponseBytes: number
  /** Retries after a 429 or 503 answer before the request fails with `ZOTERO_RATE_LIMITED`. */
  maxRetries: number
  /** Backoff before the first retry when Zotero sends no `Retry-After`; each retry doubles it. */
  baseBackoffMs: number
  /**
   * Longest wait the service accepts, from `Retry-After`, `Backoff`, or retry backoff; a longer request fails with
   * `ZOTERO_RATE_LIMITED`.
   */
  maxBackoffMs: number
  /** Longest write content, in characters, the approval view can show in full; a larger write is refused before approval is asked. */
  maxWriteChars: number
  /** Most tags one write may carry. */
  maxTags: number
  /** Most creators one new item may carry. */
  maxCreators: number
  /** Most collections one new item may be placed in. */
  maxCollections: number
  /** Longest abstract, in characters, a write may carry. */
  maxAbstractChars: number
  /** Longest note text, in characters, a read listing shows per note. */
  notePreviewChars: number
  /** Most `zotero_write` calls per Session awaiting approval; beyond it the oldest fails with `ZOTERO_APPROVAL_REQUIRED`. */
  maxPendingApprovals: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}, except `libraryId` and `apiKeyRef`. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  baseUrl: z.string().default('https://api.zotero.org'),
  libraryType: z.union([z.const('user'), z.const('group')]).default('user'),
  libraryId: z.number().step(1).min(1).required(),
  apiKeyRef: z.string().required(),
  pageSize: z.number().step(1).min(1).max(MAX_PAGE_SIZE).default(50),
  maxResults: z.number().step(1).min(1).default(500),
  minIntervalMs: z.number().step(1).min(0).max(MAX_WAIT_MS).default(200),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxResponseBytes: z.number().step(1).min(1).default(5 * 1024 * 1024),
  maxRetries: z.number().step(1).min(0).default(3),
  baseBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(1000),
  maxBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(60_000),
  maxWriteChars: z.number().step(1).min(1).default(20_000),
  maxTags: z.number().step(1).min(1).default(50),
  maxCreators: z.number().step(1).min(1).default(50),
  maxCollections: z.number().step(1).min(1).default(20),
  maxAbstractChars: z.number().step(1).min(1).default(20_000),
  notePreviewChars: z.number().step(1).min(1).default(300),
  maxPendingApprovals: z.number().step(1).min(1).default(16),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'baseUrl',
  'libraryType',
  'libraryId',
  'apiKeyRef',
  'pageSize',
  'maxResults',
  'minIntervalMs',
  'requestTimeoutMs',
  'maxResponseBytes',
  'maxRetries',
  'baseBackoffMs',
  'maxBackoffMs',
  'maxWriteChars',
  'maxTags',
  'maxCreators',
  'maxCollections',
  'maxAbstractChars',
  'notePreviewChars',
  'maxPendingApprovals',
]

/** Validated, defaulted settings the service runs with. */
export interface ZoteroSpec {
  /** Origin every request must stay on, such as `https://api.zotero.org`. */
  readonly origin: string
  /** Library kind. */
  readonly libraryType: 'user' | 'group'
  /** Library id. */
  readonly libraryId: number
  /** Credential reference of the API key. */
  readonly apiKeyRef: string
  /** Objects per page. */
  readonly pageSize: number
  /** Most objects per read call. */
  readonly maxResults: number
  /** Minimum milliseconds between two requests. */
  readonly minIntervalMs: number
  /** Per-request timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Response body limit in bytes. */
  readonly maxResponseBytes: number
  /** Retries after 429 or 503. */
  readonly maxRetries: number
  /** First retry backoff in milliseconds. */
  readonly baseBackoffMs: number
  /** Longest accepted wait in milliseconds. */
  readonly maxBackoffMs: number
  /** Longest write content the approval view shows. */
  readonly maxWriteChars: number
  /** Most tags per write. */
  readonly maxTags: number
  /** Most creators per new item. */
  readonly maxCreators: number
  /** Most collections per new item. */
  readonly maxCollections: number
  /** Longest abstract per write. */
  readonly maxAbstractChars: number
  /** Longest note text a read listing shows. */
  readonly notePreviewChars: number
  /** Most approvals one Session keeps pending. */
  readonly maxPendingApprovals: number
}

function originOf(baseUrl: string): string {
  // `new URL` errors quote the offending text, which is a URL; the configuration message must not repeat it.
  if (!URL.canParse(baseUrl)) throw new Error('zotero: "baseUrl" must be an absolute URL')
  const url = new URL(baseUrl)
  const loopback = LOOPBACK_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('zotero: "baseUrl" must use https, or http for a loopback host')
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '' || url.pathname !== '/') {
    throw new Error('zotero: "baseUrl" must be an origin with no path, credentials, query, or fragment')
  }
  return url.origin
}

/**
 * Validate a configuration and fill the derived settings.
 * @param config - schema-validated plugin configuration.
 * @returns the settings the service runs with.
 * @throws Error naming the offending key when `baseUrl` is not an allowed origin, `apiKeyRef` is not a credential reference
 *   name, a key is unknown, or the backoff pair or the page size and result limit are inconsistent.
 */
export function resolveZoteroSpec(config: Config): ZoteroSpec {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`zotero: unknown config key "${unknownKey}"`)
  if (!isCredentialRefName(config.apiKeyRef)) throw new Error('zotero: "apiKeyRef" must be a credential reference name such as ZOTERO_API_KEY')
  if (config.baseBackoffMs > config.maxBackoffMs) throw new Error('zotero: "baseBackoffMs" must not exceed "maxBackoffMs"')
  if (config.pageSize > config.maxResults) throw new Error('zotero: "pageSize" must not exceed "maxResults"')
  return {
    origin: originOf(config.baseUrl),
    libraryType: config.libraryType,
    libraryId: config.libraryId,
    apiKeyRef: config.apiKeyRef,
    pageSize: config.pageSize,
    maxResults: config.maxResults,
    minIntervalMs: config.minIntervalMs,
    requestTimeoutMs: config.requestTimeoutMs,
    maxResponseBytes: config.maxResponseBytes,
    maxRetries: config.maxRetries,
    baseBackoffMs: config.baseBackoffMs,
    maxBackoffMs: config.maxBackoffMs,
    maxWriteChars: config.maxWriteChars,
    maxTags: config.maxTags,
    maxCreators: config.maxCreators,
    maxCollections: config.maxCollections,
    maxAbstractChars: config.maxAbstractChars,
    notePreviewChars: config.notePreviewChars,
    maxPendingApprovals: config.maxPendingApprovals,
  }
}
