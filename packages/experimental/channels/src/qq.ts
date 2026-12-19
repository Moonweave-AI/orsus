/**
 * QQ bot adapter: a QQ Bot open platform webhook that verifies the ed25519 request signature, answers the callback
 * validation challenge, and admits private (C2C) text messages, plus passive replies through the bot API. Both the
 * signing keys and the access-token request derive from the bot secret, which comes only from `ctx.credentials`
 * together with the app id.
 * @module @moonweaveai/orsus-experimental-channels/qq
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { z } from 'zod'
import type { ResolvedQqConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requestPlatform, requireCredential, type CredentialSource } from './platform-http.ts'
import { qqKeyPairFromSecret, signEd25519Hex, verifyEd25519 } from './signatures.ts'
import type {
  ChannelAdapter,
  ChannelDelivery,
  ChannelHttpClient,
  ChannelLogger,
  ChannelReceipt,
  InboundChannelMessage,
} from './types.ts'
import {
  guardWebhook,
  HttpRefusal,
  parseDecimal,
  parseJson,
  readBoundedBody,
  requireMethod,
  respondJson,
  withinReplayWindow,
} from './webhook-http.ts'

/** Instance name of the QQ bot adapter. */
export const QQ_ADAPTER_ID = 'qq'

/** Longest text of one C2C message. */
const QQ_MAX_TEXT_LENGTH = 2000

const SIGNATURE_HEADER = 'x-signature-ed25519'
const TIMESTAMP_HEADER = 'x-signature-timestamp'

const OP_DISPATCH = 0
const OP_CALLBACK_ACK = 12
const OP_VALIDATION = 13
const C2C_MESSAGE_CREATE = 'C2C_MESSAGE_CREATE'

/** Largest `msg_seq` the API accepts is a 32-bit integer; sequence numbers wrap below this bound. */
const MAX_MSG_SEQ = 2_147_483_000
const DEFAULT_MAX_PENDING_INGEST = 256
const DEFAULT_DEDUP_TTL_SECONDS = 24 * 60 * 60
const DEFAULT_DEDUP_MAX_ENTRIES = 10_000
const DEFAULT_RATE_LIMIT_RETRIES = 2
const DEFAULT_RETRY_BASE_DELAY_MS = 100
const QQ_RATE_LIMIT_CODES = new Set([40034100, 504012, 504013])

/** Monotonic `msg_seq` generator that survives restarts and clock skew when backed by durable storage. */
export interface QqSequenceStore {
  /**
   * Allocate the next strictly increasing `msg_seq` for one passive-reply target.
   * @param msgId - inbound message id being answered.
   * @param nowSeconds - current Unix epoch seconds.
   * @returns positive integer strictly less than `MAX_MSG_SEQ`.
   */
  next(msgId: string, nowSeconds: number): number
}

/** Persistent or bounded in-memory deduplication store keyed by QQ `messageId`. */
export interface QqDedupStore {
  /**
   * Check whether a `messageId` is already recorded and unexpired.
   * @param messageId - QQ event message id.
   * @param nowMs - current Unix epoch milliseconds.
   * @returns `true` when the message should be suppressed as a duplicate.
   */
  has(messageId: string, nowMs: number): boolean
  /**
   * Record a `messageId` until `expiresAtMs`.
   * @param messageId - QQ event message id.
   * @param expiresAtMs - expiration timestamp in Unix epoch milliseconds.
   */
  add(messageId: string, expiresAtMs: number): void
  /**
   * Forget a `messageId` after a transient unexpected admission failure so platform retries can succeed.
   * @param messageId - QQ event message id.
   */
  delete(messageId: string): void
}

function createMemorySequenceStore(initialNowSeconds: number): QqSequenceStore {
  const perMessage = new Map<string, number>()
  let lastGlobal = Math.max(0, initialNowSeconds)
  return {
    next(msgId: string, nowSeconds: number): number {
      const prev = perMessage.get(msgId) ?? lastGlobal
      const candidate = Math.max(0, prev, nowSeconds)
      const nextValue = (candidate % MAX_MSG_SEQ) + 1
      lastGlobal = nextValue
      perMessage.set(msgId, nextValue)
      if (perMessage.size > DEFAULT_DEDUP_MAX_ENTRIES) {
        const oldest = perMessage.keys().next().value
        if (oldest !== undefined) perMessage.delete(oldest)
      }
      return nextValue
    },
  }
}

function createMemoryDedupStore(maxEntries: number, clock: Clock): QqDedupStore {
  const seen = new Map<string, number>()
  const prune = (nowMs: number): void => {
    for (const [id, expiresAt] of seen) {
      if (expiresAt <= nowMs) seen.delete(id)
    }
    while (seen.size >= maxEntries) {
      const oldest = seen.keys().next().value
      if (oldest === undefined) break
      seen.delete(oldest)
    }
  }
  return {
    has(messageId: string, nowMs: number): boolean {
      const expiresAt = seen.get(messageId)
      if (expiresAt === undefined) return false
      if (expiresAt <= nowMs) {
        seen.delete(messageId)
        return false
      }
      return true
    },
    add(messageId: string, expiresAtMs: number): void {
      if (!seen.has(messageId) && seen.size >= maxEntries) prune(clock.now().getTime())
      seen.delete(messageId)
      seen.set(messageId, expiresAtMs)
    },
    delete(messageId: string): void {
      seen.delete(messageId)
    },
  }
}

function parseQqErrorCode(body: string): number | undefined {
  const parsed = parseJson(body)
  if (typeof parsed !== 'object' || parsed === null || !('code' in parsed)) return undefined
  return typeof parsed.code === 'number' && Number.isInteger(parsed.code) ? parsed.code : undefined
}

function waitWithClock(clock: Clock, delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ChannelError('QQ message send was aborted during retry backoff', 'CHANNEL_SEND_FAILED'))
      return
    }
    const onAbort = (): void => {
      clock.clearTimeout(timer)
      reject(new ChannelError('QQ message send was aborted during retry backoff', 'CHANNEL_SEND_FAILED'))
    }
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Dependencies of {@link createQqAdapter}. */
export interface QqAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedQqConfig
  /** Credential lookup; the app id and secret are read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the token and message requests. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout, retry backoff, and the message sequence. */
  readonly clock: Clock
  /** Optional persistent monotonic `msg_seq` store; defaults to an in-memory monotonic counter. */
  readonly sequenceStore?: QqSequenceStore
  /** Optional unbind/revocation check; returning `false` refuses outbound sends before reading credentials. */
  readonly isActive?: () => boolean
  /** Maximum retries on HTTP 429 or QQ rate-limit codes (`40034100`, `504012`, `504013`); defaults to `2`. */
  readonly maxRateLimitRetries?: number
  /** Base exponential backoff delay in milliseconds for rate-limit retries; defaults to `100`. */
  readonly retryBaseDelayMs?: number
}

const tokenResponseSchema = z.object({ access_token: z.string().min(1) })
const sendResponseSchema = z.object({ id: z.string().min(1) })

/**
 * Create the QQ bot adapter.
 * @param options - settings, credentials, HTTP client, clock, and optional sequence/revocation/retry policies.
 * @returns an adapter whose `send` posts a passive reply to the C2C message that the thread last received.
 */
export function createQqAdapter(options: QqAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  const sequences = options.sequenceStore ?? createMemorySequenceStore(Math.floor(clock.now().getTime() / 1000))
  const maxRetries = Math.max(0, options.maxRateLimitRetries ?? DEFAULT_RATE_LIMIT_RETRIES)
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
  return {
    id: QQ_ADAPTER_ID,
    kind: 'qq',
    maxTextLength: QQ_MAX_TEXT_LENGTH,
    describe: () => 'QQ bot',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      if (options.isActive?.() === false) {
        throw new ChannelError('QQ bot adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      if (delivery.inReplyTo === undefined) {
        throw new ChannelError('QQ replies answer a received message and need its id', 'CHANNEL_SEND_FAILED')
      }
      const appId = await requireCredential(credentials, config.appIdCredential)
      const secret = await requireCredential(credentials, config.appSecretCredential)
      const tokenResponse = await requestPlatform({
        http,
        clock,
        timeoutMs: config.requestTimeoutMs,
        failure: 'QQ access token request did not complete',
      }, {
        url: config.tokenUrl,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appId, clientSecret: secret }),
      }, signal)
      const token = tokenResponseSchema.safeParse(parseJson(tokenResponse.body))
      if (tokenResponse.status !== 200 || !token.success) {
        throw new ChannelError(`QQ access token request was refused with HTTP status ${tokenResponse.status}`, 'CHANNEL_SEND_FAILED')
      }
      const nowSeconds = Math.floor(clock.now().getTime() / 1000)
      const msgSeq = sequences.next(delivery.inReplyTo, nowSeconds)
      for (let attempt = 0; ; attempt += 1) {
        if (options.isActive?.() === false) {
          throw new ChannelError('QQ bot adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
        }
        const response = await requestPlatform({
          http,
          clock,
          timeoutMs: config.requestTimeoutMs,
          failure: 'QQ message send did not complete',
        }, {
          url: `${config.apiBaseUrl}/v2/users/${encodeURIComponent(delivery.recipient.externalId)}/messages`,
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `QQBot ${token.data.access_token}`,
            'x-union-appid': appId,
          },
          body: JSON.stringify({ content: delivery.text, msg_type: 0, msg_id: delivery.inReplyTo, msg_seq: msgSeq }),
        }, signal)
        const parsed = sendResponseSchema.safeParse(parseJson(response.body))
        if (response.status === 200 && parsed.success) {
          return { messageId: `${delivery.recipient.externalId}:${parsed.data.id}` }
        }
        const errCode = parseQqErrorCode(response.body)
        const rateLimited = response.status === 429 || (errCode !== undefined && QQ_RATE_LIMIT_CODES.has(errCode))
        if (rateLimited && attempt < maxRetries) {
          const delayMs = retryBaseDelayMs * (2 ** attempt)
          if (delayMs > 0) await waitWithClock(clock, delayMs, signal)
          continue
        }
        if (rateLimited) {
          const detail = errCode === undefined ? `HTTP status ${response.status}` : `HTTP status ${response.status}, code ${errCode}`
          throw new ChannelError(`QQ message send was rate limited (${detail})`, 'CHANNEL_SEND_FAILED')
        }
        throw new ChannelError(`QQ message send was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
    },
  }
}

/** Dependencies of {@link createQqWebhook}. */
export interface QqWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedQqConfig
  /** Credential lookup; the bot secret is read for each request. */
  readonly credentials: CredentialSource
  /** Time source for the replay window. */
  readonly clock: Clock
  /**
   * Admit one verified message.
   * @param adapter - adapter instance name.
   * @param message - the verified message.
   * @returns resolution once duty admission decided.
   */
  readonly ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>
  /** Receives refusals and failures; no entry carries message text or a secret. */
  readonly logger: ChannelLogger
  /** Optional persistent deduplication store; defaults to a bounded in-memory TTL store. */
  readonly dedupStore?: QqDedupStore
  /** Deduplication retention window in seconds; defaults to `86400`. */
  readonly dedupTtlSeconds?: number
  /** Maximum queued/in-flight async admissions before returning HTTP `503`; defaults to `256`. */
  readonly maxPendingIngest?: number
  /** Optional unbind/revocation check; returning `false` refuses challenges and callbacks with HTTP `503`. */
  readonly isActive?: () => boolean
  /** Optional completion callback for async admission monitoring in hosts and tests. */
  readonly onAsyncSettled?: (result: { readonly messageId: string; readonly status: 'admitted' | 'rejected' | 'error' }) => void
}

const payloadSchema = z.object({
  op: z.number().int(),
  t: z.string().optional(),
  d: z.unknown().optional(),
})

const validationSchema = z.object({
  plain_token: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  event_ts: z.string().regex(/^[0-9]{1,15}$/),
})

const c2cSchema = z.object({
  id: z.string().min(1),
  content: z.string(),
  timestamp: z.string(),
  author: z.object({ user_openid: z.string().min(1) }),
})

function inboundOf(data: unknown): InboundChannelMessage | undefined {
  const parsed = c2cSchema.safeParse(data)
  if (!parsed.success || parsed.data.content.trim() === '') return undefined
  const sentAt = Date.parse(parsed.data.timestamp)
  if (Number.isNaN(sentAt)) return undefined
  return {
    messageId: parsed.data.id,
    conversationId: parsed.data.author.user_openid,
    sender: { externalId: parsed.data.author.user_openid },
    text: parsed.data.content,
    sentAt,
  }
}

/**
 * Create the callback handler for the route of the QQ bot adapter. The ed25519 signature over the timestamp and raw
 * body and the timestamp window are checked before an event is read. The validation challenge (`op` 13) is answered
 * with a signature over `event_ts` and `plain_token`; because that is a signature over caller-chosen text, the
 * challenge is accepted only when `plain_token` is URL-safe text and `event_ts` is a decimal number inside the replay
 * window, which excludes any text that could pass as a signed event. Private text messages are admitted; other events
 * are acknowledged and dropped.
 * @param options - settings, credentials, clock, admission, and logger.
 * @returns a route handler that always finishes the response.
 */
export function createQqWebhook(
  options: QqWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const dedup = options.dedupStore ?? createMemoryDedupStore(DEFAULT_DEDUP_MAX_ENTRIES, options.clock)
  const dedupTtlMs = Math.max(1, options.dedupTtlSeconds ?? DEFAULT_DEDUP_TTL_SECONDS) * 1000
  const maxPending = Math.max(1, options.maxPendingIngest ?? DEFAULT_MAX_PENDING_INGEST)
  let pendingCount = 0
  let queue: Promise<void> = Promise.resolve()

  const safeWarn = (message: string): void => {
    try {
      options.logger.warn(message)
    } catch (_loggerError) {
      // Logger failures must never stall the async admission queue or leak pending slots.
    }
  }

  const safeDeleteDedup = (messageId: string): void => {
    try {
      dedup.delete(messageId)
    } catch (_dedupError) {
      safeWarn('channels: qq dedup release failed (unexpected error)')
    }
  }

  const notifySettled = (messageId: string, status: 'admitted' | 'rejected' | 'error'): void => {
    if (options.onAsyncSettled === undefined) return
    try {
      options.onAsyncSettled({ messageId, status })
    } catch (_callbackError) {
      safeWarn('channels: qq async settlement callback failed (unexpected error)')
    }
  }

  const enqueueIngest = (message: InboundChannelMessage, nowMs: number): boolean => {
    if (dedup.has(message.messageId, nowMs)) return true
    if (pendingCount >= maxPending) return false
    dedup.add(message.messageId, nowMs + dedupTtlMs)
    pendingCount += 1
    const run = async (): Promise<void> => {
      let status: 'admitted' | 'rejected' | 'error' = 'error'
      try {
        if (options.isActive?.() === false) {
          safeDeleteDedup(message.messageId)
          safeWarn('channels: qq webhook skipped (adapter unbound)')
          status = 'rejected'
        } else {
          await options.ingest(QQ_ADAPTER_ID, message)
          status = 'admitted'
        }
      } catch (error) {
        if (
          error instanceof ChannelError
          && (error.code === 'CHANNEL_MESSAGE_REJECTED' || error.code === 'CHANNEL_MESSAGE_INVALID')
        ) {
          status = 'rejected'
          safeWarn(`channels: qq message was not admitted (${error.code})`)
        } else {
          // Transient errors (including retryable ChannelError codes) free dedup so QQ retries can recover.
          status = 'error'
          safeDeleteDedup(message.messageId)
          safeWarn(`channels: qq webhook failed (${error instanceof ChannelError ? error.code : 'unexpected error'})`)
        }
      } finally {
        pendingCount -= 1
      }
      notifySettled(message.messageId, status)
    }
    queue = queue.then(run, run)
    return true
  }

  return (request, response) => guardWebhook('qq', options.logger, response, async () => {
    requireMethod(request, response, 'POST')
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'QQ bot adapter is unbound')
    const secret = await options.credentials.resolve(options.config.appSecretCredential)
    if (secret === undefined || secret.value === '') throw new HttpRefusal(503, 'QQ bot secret is unavailable')
    const keys = qqKeyPairFromSecret(secret.value)
    const body = await readBoundedBody(request, options.config.maxBodyBytes)
    const now = options.clock.now().getTime()
    const timestampHeader = request.headersDistinct[TIMESTAMP_HEADER]
    const timestamp = timestampHeader?.length === 1 ? timestampHeader[0] : undefined
    const seconds = parseDecimal(timestamp)
    const signatureHeader = request.headersDistinct[SIGNATURE_HEADER]
    const signature = signatureHeader?.length === 1 ? signatureHeader[0] : undefined
    const signed = timestamp !== undefined && signature !== undefined && verifyEd25519(keys.publicKey, `${timestamp}${body}`, signature)
    // An unsigned body is parsed only to recognize the validation challenge; every other payload needs the signature.
    const payload = payloadSchema.safeParse(parseJson(body))
    if (payload.success && payload.data.op === OP_VALIDATION) {
      const challenge = validationSchema.safeParse(payload.data.d)
      if (!challenge.success || !withinReplayWindow(Number(challenge.data.event_ts), now, options.config.replayWindowSeconds)) {
        throw new HttpRefusal(400, 'validation challenge is invalid')
      }
      respondJson(response, 200, {
        plain_token: challenge.data.plain_token,
        signature: signEd25519Hex(keys.privateKey, `${challenge.data.event_ts}${challenge.data.plain_token}`),
      })
      return
    }
    if (!signed) throw new HttpRefusal(401, 'invalid request signature')
    if (seconds === undefined || !withinReplayWindow(seconds, now, options.config.replayWindowSeconds)) {
      throw new HttpRefusal(401, 'timestamp is outside the replay window')
    }
    if (!payload.success) throw new HttpRefusal(400, 'request body is not a QQ callback')
    if (payload.data.op === OP_DISPATCH && payload.data.t === C2C_MESSAGE_CREATE) {
      const message = inboundOf(payload.data.d)
      if (message !== undefined && !enqueueIngest(message, now)) {
        throw new HttpRefusal(503, 'QQ inbound queue is full')
      }
    }
    respondJson(response, 200, { op: OP_CALLBACK_ACK, d: 0 })
  })
}
