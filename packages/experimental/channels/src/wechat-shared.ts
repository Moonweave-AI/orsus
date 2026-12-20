/**
 * Shared helpers for WeChat Official Account, WeChat Customer Service, and WeCom adapters: errcode parsing,
 * conservative UTF-16 text cap, single-flight access-token caching, reply-window/quota tracking, and secret-free
 * rate-limit backoff.
 * @module @moonweaveai/orsus-experimental-channels/wechat-shared
 */

import type { IncomingMessage } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { z } from 'zod'
import { ChannelError } from './errors.ts'
import { requestPlatform } from './platform-http.ts'
import { decryptWecom, sha1Hex } from './signatures.ts'
import type { ChannelHttpClient } from './types.ts'
import { HttpRefusal, parseDecimal, parseJson, secretsEqual, waitWithClock, withinReplayWindow } from './webhook-http.ts'

/**
 * Longest text in UTF-16 code units guaranteed to stay within WeChat/WeCom's 2048-byte UTF-8 text limit
 * (each UTF-16 code unit encodes to at most three UTF-8 bytes).
 */
export const WECHAT_MAX_TEXT_LENGTH = 682

/** WeChat/WeCom transient rate-limit and system-busy error codes safe to retry with backoff. */
export const WECHAT_RATE_LIMIT_CODES: ReadonlySet<number> = new Set([45009, 45011, -1])

/** WeChat/WeCom expired or invalid access-token error codes triggering one cache refresh. */
export const WECHAT_TOKEN_EXPIRED_CODES: ReadonlySet<number> = new Set([40001, 40014, 42001])

/** Default maximum rate-limit retry attempts after the initial request. */
export const DEFAULT_WECHAT_RATE_LIMIT_RETRIES = 2

/** Default base exponential backoff delay in milliseconds for rate-limit retries. */
export const DEFAULT_WECHAT_RETRY_BASE_DELAY_MS = 100

/** Default maximum queued/in-flight async admissions before returning HTTP `503`. */
export const DEFAULT_WECHAT_MAX_PENDING_INGEST = 256

/** Default deduplication TTL in seconds (`24h`). */
export const DEFAULT_WECHAT_DEDUP_TTL_SECONDS = 24 * 60 * 60

/** Default bounded in-memory deduplication table size. */
export const DEFAULT_WECHAT_DEDUP_MAX_ENTRIES = 10_000

/** 48-hour customer-reply interaction window in milliseconds. */
export const WECHAT_WINDOW_48H_MS = 48 * 60 * 60 * 1000

/** 1-minute Official Account event-reply window in milliseconds. */
export const WECHAT_WINDOW_1M_MS = 60 * 1000

/** 20-second WeCom Customer Service `welcome_code` validity window in milliseconds. */
export const WECHAT_KF_WELCOME_TTL_MS = 20 * 1000

/** 2-minute WeCom Customer Service message recall window in milliseconds. */
export const WECHAT_KF_RECALL_WINDOW_MS = 2 * 60 * 1000

/** Maximum passive/custom messages permitted per Official Account or Kf 48-hour window. */
export const WECHAT_WINDOW_48H_MAX_MESSAGES = 5

/** Maximum Official Account custom messages permitted per 1-minute event window. */
export const WECHAT_WINDOW_1M_MAX_MESSAGES = 3

/**
 * Parse an integer `errcode` from a WeChat or WeCom JSON response body.
 * @param body - raw response body text.
 * @returns integer errcode, or `undefined` when absent or malformed.
 */
export function parseWechatErrCode(body: string): number | undefined {
  const parsed = parseJson(body)
  if (typeof parsed !== 'object' || parsed === null || !('errcode' in parsed)) return undefined
  return typeof parsed.errcode === 'number' && Number.isInteger(parsed.errcode) ? parsed.errcode : undefined
}

const tokenResponseSchema = z.object({
  errcode: z.literal(0).optional(),
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
})

/** Cached access-token manager shared by Official Account and WeChat Customer Service adapters. */
export interface WechatTokenCache {
  /**
   * Return a valid cached token or fetch a fresh one (single-flight across concurrent callers).
   * @param signal - cancellation signal.
   * @returns access token string; callers must never log or persist it.
   */
  get(signal: AbortSignal): Promise<string>
  /** Clear any cached token (e.g. on `40001`/`40014`/`42001`, rotation, unbind, or disposal). */
  invalidate(): void
}

/** Options of {@link createWechatTokenCache}. */
export interface WechatTokenCacheOptions {
  /** Human-readable adapter label used in secret-free errors. */
  readonly label: string
  /** HTTP client executing the token request. */
  readonly http: ChannelHttpClient
  /** Clock governing token expiry and request timeouts. */
  readonly clock: Clock
  /** Timeout per token request in milliseconds. */
  readonly timeoutMs: number
  /** Optional unbind/revocation check; returning `false` refuses token fetch and clears cache. */
  readonly isActive?: (() => boolean) | undefined
  /** Build the token request URL from freshly read credentials. */
  readonly buildUrl: (signal: AbortSignal) => Promise<string>
}

/**
 * Create a single-flight access-token cache with a safety skew before `expires_in`.
 * @param options - transport, clock, revocation hook, and URL builder.
 * @returns {@link WechatTokenCache}.
 */
export function createWechatTokenCache(options: WechatTokenCacheOptions): WechatTokenCache {
  let cached: { readonly token: string; readonly expiresAtMs: number } | undefined
  let inflight: Promise<string> | undefined
  let epoch = 0
  return {
    async get(signal: AbortSignal): Promise<string> {
      if (options.isActive?.() === false) {
        cached = undefined
        throw new ChannelError(`${options.label} adapter is unbound`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      const now = options.clock.now().getTime()
      if (cached !== undefined && now < cached.expiresAtMs) return cached.token
      if (inflight !== undefined) return inflight
      const myEpoch = epoch
      const pending = (async (): Promise<string> => {
        const url = await options.buildUrl(signal)
        if (options.isActive?.() === false) {
          throw new ChannelError(`${options.label} adapter is unbound`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
        }
        const response = await requestPlatform(
          { http: options.http, clock: options.clock, timeoutMs: options.timeoutMs, failure: `${options.label} access token request did not complete` },
          { url, method: 'GET', headers: {} },
          signal,
        )
        const parsed = tokenResponseSchema.safeParse(parseJson(response.body))
        if (response.status !== 200 || !parsed.success) {
          throw new ChannelError(`${options.label} access token request was refused with HTTP status ${String(response.status)}`, 'CHANNEL_SEND_FAILED')
        }
        const ttlSeconds = parsed.data.expires_in ?? 7200
        const skewSeconds = ttlSeconds > 600 ? 300 : Math.floor(ttlSeconds / 2)
        const expiresAtMs = options.clock.now().getTime() + Math.max(1, ttlSeconds - skewSeconds) * 1000
        if (myEpoch === epoch && options.isActive?.() !== false) {
          cached = { token: parsed.data.access_token, expiresAtMs }
        }
        return parsed.data.access_token
      })()
      inflight = pending
      try {
        return await pending
      } finally {
        if (inflight === pending) inflight = undefined
      }
    },
    invalidate(): void {
      epoch += 1
      cached = undefined
    },
  }
}

/** Reply-window kind tracked for outbound quota enforcement. */
export type WechatWindowKind = '48h' | '1m'

/** Durable reply-window and quota state for one external user/conversation key. */
export interface WechatWindowRecord {
  /** Epoch milliseconds of the triggering inbound event or message. */
  readonly lastInboundAt: number
  /** Epoch milliseconds when this window expires. */
  readonly expiresAt: number
  /** Window policy (`48h`/5-msg or `1m`/3-msg). */
  readonly kind: WechatWindowKind
  /** Remaining outbound messages allowed inside this window. */
  readonly remaining: number
}

/** Store holding per-recipient WeChat reply-window and quota state. */
export interface WechatWindowStore {
  /**
   * Read the current window record for `key`.
   * @param key - recipient or `(openKfid, externalUserId)` key.
   * @returns stored record, or `undefined` when absent.
   */
  get(key: string): WechatWindowRecord | undefined
  /**
   * Save or replace the window record for `key`.
   * @param key - recipient or `(openKfid, externalUserId)` key.
   * @param record - new window state.
   */
  set(key: string, record: WechatWindowRecord): void
  /**
   * Remove the window record for `key`.
   * @param key - recipient or `(openKfid, externalUserId)` key.
   */
  delete(key: string): void
}

/**
 * Create a bounded in-memory {@link WechatWindowStore} pruned by `clock`.
 * @param maxEntries - maximum retained recipient entries.
 * @param clock - clock supplying current epoch milliseconds.
 * @returns bounded in-memory window store.
 */
export function createMemoryWechatWindowStore(maxEntries: number, clock: Clock): WechatWindowStore {
  const limit = Math.max(1, maxEntries)
  const map = new Map<string, WechatWindowRecord>()
  const prune = (nowMs: number): void => {
    for (const [key, record] of map) {
      if (record.expiresAt <= nowMs) map.delete(key)
    }
    while (map.size >= limit) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }
  return {
    get: key => map.get(key),
    set(key, record): void {
      if (!map.has(key) && map.size >= limit) prune(clock.now().getTime())
      map.delete(key)
      map.set(key, record)
    },
    delete(key): void {
      map.delete(key)
    },
  }
}

/**
 * Verify that `key` has an active reply window with remaining message quota.
 * @param store - window store.
 * @param key - recipient key.
 * @param nowMs - current epoch milliseconds.
 * @param label - adapter label used in secret-free error messages.
 * @returns the active window record.
 * @throws ChannelError `CHANNEL_SEND_FAILED` when absent, expired, or quota exhausted.
 */
export function requireActiveWindow(
  store: WechatWindowStore,
  key: string,
  nowMs: number,
  label: string,
): WechatWindowRecord {
  const record = store.get(key)
  if (record === undefined) {
    throw new ChannelError(`${label} reply refused: no active customer reply window`, 'CHANNEL_SEND_FAILED')
  }
  if (nowMs >= record.expiresAt) {
    store.delete(key)
    throw new ChannelError(`${label} reply refused: ${record.kind} reply window expired`, 'CHANNEL_SEND_FAILED')
  }
  if (record.remaining <= 0) {
    throw new ChannelError(`${label} reply refused: ${record.kind} reply quota exhausted`, 'CHANNEL_SEND_FAILED')
  }
  return record
}

/**
 * Decrement one message from an active reply window without ever going negative.
 * @param store - window store.
 * @param key - recipient key.
 * @param nowMs - current epoch milliseconds.
 */
export function consumeWindowQuota(store: WechatWindowStore, key: string, nowMs: number): void {
  const record = store.get(key)
  if (record === undefined) return
  if (nowMs >= record.expiresAt) {
    store.delete(key)
    return
  }
  store.set(key, { ...record, remaining: Math.max(0, record.remaining - 1) })
}

/**
 * Exhaust a recipient's stored reply quota after a platform refusal (`45015`/`45047`/`95002`).
 * @param store - window store.
 * @param key - recipient key.
 */
export function exhaustWindowQuota(store: WechatWindowStore, key: string): void {
  const record = store.get(key)
  if (record === undefined) return
  store.set(key, { ...record, remaining: 0 })
}

/** Options of {@link runWechatJsonPost}. */
export interface WechatJsonPostOptions {
  /** Human-readable adapter label used in secret-free error messages. */
  readonly label: string
  /** HTTP client. */
  readonly http: ChannelHttpClient
  /** Clock for timeouts and backoff. */
  readonly clock: Clock
  /** Timeout per attempt in milliseconds. */
  readonly timeoutMs: number
  /** Access-token cache. */
  readonly tokenCache: WechatTokenCache
  /** Build request URL given an access token. */
  readonly buildUrl: (accessToken: string) => string
  /** JSON payload body. */
  readonly body: unknown
  /** Optional unbind/revocation check. */
  readonly isActive?: (() => boolean) | undefined
  /** Maximum retries on rate limit / busy responses. */
  readonly maxRateLimitRetries: number
  /** Base exponential backoff delay in milliseconds. */
  readonly retryBaseDelayMs: number
  /** Rate-limit errcodes safe to retry (defaults to {@link WECHAT_RATE_LIMIT_CODES}). */
  readonly rateLimitCodes?: ReadonlySet<number> | undefined
}

/**
 * Perform a JSON POST against a WeChat or WeCom API with one token refresh on `40001`/`40014`/`42001` and bounded
 * exponential backoff on HTTP `429` or platform rate-limit error codes.
 * @param options - transport, token cache, backoff settings, and request builder.
 * @param signal - cancellation signal.
 * @returns HTTP status, raw body text, and parsed integer `errcode` (if present).
 */
export async function runWechatJsonPost(
  options: WechatJsonPostOptions,
  signal: AbortSignal,
): Promise<{ readonly status: number; readonly body: string; readonly errCode: number | undefined; readonly rateLimited: boolean }> {
  const rateLimitCodes = options.rateLimitCodes ?? WECHAT_RATE_LIMIT_CODES
  let tokenRefreshed = false
  let rateLimitAttempts = 0
  for (;;) {
    if (options.isActive?.() === false) {
      options.tokenCache.invalidate()
      throw new ChannelError(`${options.label} adapter is unbound`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
    }
    const token = await options.tokenCache.get(signal)
    if (options.isActive?.() === false) {
      options.tokenCache.invalidate()
      throw new ChannelError(`${options.label} adapter is unbound`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
    }
    const response = await requestPlatform(
      { http: options.http, clock: options.clock, timeoutMs: options.timeoutMs, failure: `${options.label} request did not complete` },
      {
        url: options.buildUrl(token),
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(options.body),
      },
      signal,
    )
    const errCode = parseWechatErrCode(response.body)
    if (!tokenRefreshed && errCode !== undefined && WECHAT_TOKEN_EXPIRED_CODES.has(errCode)) {
      tokenRefreshed = true
      options.tokenCache.invalidate()
      continue
    }
    const rateLimited = response.status === 429 || (errCode !== undefined && rateLimitCodes.has(errCode))
    if (rateLimited && rateLimitAttempts < options.maxRateLimitRetries) {
      const delayMs = options.retryBaseDelayMs * (2 ** rateLimitAttempts)
      rateLimitAttempts += 1
      if (delayMs > 0) await waitWithClock(options.clock, delayMs, signal, `${options.label} request was aborted during retry backoff`)
      continue
    }
    return { status: response.status, body: response.body, errCode, rateLimited }
  }
}

/**
 * Format an XML CDATA text block without allowing embedded `]]>` to break out of CDATA.
 * @param value - arbitrary text.
 * @returns safely wrapped CDATA literal.
 */
export function escapeXmlCdata(value: string): string {
  return `<![CDATA[${value.replaceAll(']]>', ']]]]><![CDATA[>')}]]>`
}

/** Parsed callback query parameters shared by WeCom and WeChat Customer Service webhooks. */
export interface WecomCallbackQuery {
  readonly signature: string
  readonly timestamp: string
  readonly nonce: string
  readonly echostr: string | undefined
}

/**
 * Parse and validate `msg_signature`, `timestamp`, `nonce`, and optional `echostr` from a WeCom/Kf webhook request.
 * @param request - incoming HTTP callback request.
 * @returns validated callback query parameters.
 */
export function parseWecomCallbackQuery(request: IncomingMessage): WecomCallbackQuery {
  const params = new URL(request.url ?? '/', 'http://callback.invalid').searchParams
  const single = (name: string): string | undefined => {
    const values = params.getAll(name)
    return values.length === 1 ? values[0] : undefined
  }
  const signature = single('msg_signature')
  const timestamp = single('timestamp')
  const nonce = single('nonce')
  if (signature === undefined || timestamp === undefined || nonce === undefined) {
    throw new HttpRefusal(400, 'callback query is incomplete')
  }
  // A base64 `+` that the sender left unencoded reads back as a space; base64 has no spaces of its own.
  return { signature, timestamp, nonce, echostr: single('echostr')?.replaceAll(' ', '+') }
}

/**
 * Verify a WeCom or WeChat Customer Service callback signature, replay window, AES payload, and receiver corp id.
 * @param params - secrets, timing parameters, parsed query, and encrypted payload.
 * @returns decrypted XML message text.
 */
export function verifyWecomCallback(params: {
  readonly token: string
  readonly corpId: string
  readonly aesKey: Buffer
  readonly nowMs: number
  readonly replayWindowSeconds: number
  readonly query: WecomCallbackQuery
  readonly encrypted: string
}): string {
  const expected = sha1Hex([params.token, params.query.timestamp, params.query.nonce, params.encrypted].sort().join(''))
  if (!secretsEqual(expected, params.query.signature.toLowerCase())) throw new HttpRefusal(401, 'invalid signature')
  const timestamp = parseDecimal(params.query.timestamp)
  if (timestamp === undefined || !withinReplayWindow(timestamp, params.nowMs, params.replayWindowSeconds)) {
    throw new HttpRefusal(401, 'timestamp is outside the replay window')
  }
  const plain = decryptWecom(params.aesKey, params.encrypted)
  if (plain === undefined) throw new HttpRefusal(400, 'callback payload could not be decrypted')
  if (plain.receiveId !== params.corpId) throw new HttpRefusal(401, 'callback payload is for another receiver')
  return plain.message
}
