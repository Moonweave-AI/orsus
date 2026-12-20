/**
 * WeChat Official Account (公众号) adapter: GET SHA-1 URL verification, POST signature + optional/required AES-256-CBC
 * callback decryption with AppID receiver check, XXE-safe flat XML parsing, encrypted passive XML reply builder,
 * immediate HTTP 200 `'success'` ACK over a bounded async queue, durable deduplication, single-flight access-token
 * caching, 48h/5-msg and 1m/3-msg reply-window enforcement, rate-limit backoff, and unbind/revocation guards.
 * Strictly isolated from WeCom self-built apps, WeChat Customer Service, and Personal WeChat (`PLATFORM_RESTRICTED`).
 * @module @moonweaveai/orsus-experimental-channels/wechat-official-account
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { z } from 'zod'
import type { ResolvedWechatOfficialAccountConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requireCredential, type CredentialSource } from './platform-http.ts'
import { decryptWecom, encryptWecom, sha1Hex, wecomAesKey } from './signatures.ts'
import type {
  ChannelAdapter,
  ChannelDelivery,
  ChannelHttpClient,
  ChannelLogger,
  ChannelReceipt,
  InboundChannelMessage,
} from './types.ts'
import {
  assertSafeFlatXml,
  createAsyncWebhookQueue,
  createMemoryDedupStore,
  guardWebhook,
  HttpRefusal,
  parseDecimal,
  parseJson,
  readBoundedBody,
  respond,
  safeFlatXmlField,
  secretsEqual,
  withinReplayWindow,
  type WebhookDedupStore,
} from './webhook-http.ts'
import {
  consumeWindowQuota,
  createMemoryWechatWindowStore,
  createWechatTokenCache,
  DEFAULT_WECHAT_DEDUP_MAX_ENTRIES,
  DEFAULT_WECHAT_DEDUP_TTL_SECONDS,
  DEFAULT_WECHAT_MAX_PENDING_INGEST,
  DEFAULT_WECHAT_RATE_LIMIT_RETRIES,
  DEFAULT_WECHAT_RETRY_BASE_DELAY_MS,
  escapeXmlCdata,
  exhaustWindowQuota,
  requireActiveWindow,
  runWechatJsonPost,
  WECHAT_MAX_TEXT_LENGTH,
  WECHAT_WINDOW_1M_MAX_MESSAGES,
  WECHAT_WINDOW_1M_MS,
  WECHAT_WINDOW_48H_MAX_MESSAGES,
  WECHAT_WINDOW_48H_MS,
  type WechatWindowStore,
} from './wechat-shared.ts'

/** Instance name of the WeChat Official Account adapter. */
export const WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID = 'wechat-official-account'

/** Official Account errcodes that indicate expired reply window (`45015`) or exhausted quota (`45047`). */
const OA_WINDOW_EXPIRED_CODES: ReadonlySet<number> = new Set([45015, 45047])

/** Official Account event names that open a 1-minute / 3-message customer-service reply window. */
const OA_SHORT_WINDOW_EVENTS: ReadonlySet<string> = new Set(['subscribe', 'SCAN', 'CLICK', 'VIEW'])

const customSendResponseSchema = z.object({ errcode: z.literal(0) })

/** Options of {@link buildWechatOaPassiveReplyXml}. */
export interface WechatOaPassiveReplyOptions {
  /** Recipient OpenID (`ToUserName` in the reply XML). */
  readonly toUserName: string
  /** Official Account original id (`FromUserName` in the reply XML). */
  readonly fromUserName: string
  /** Reply creation timestamp in Unix seconds. */
  readonly createTimeSeconds: number
  /** Plain-text reply content. */
  readonly content: string
  /** Encryption settings; when supplied, wraps the reply in the WeChat encrypted envelope. */
  readonly encryption?: {
    readonly token: string
    readonly aesKey: Buffer
    readonly appId: string
    readonly nonce: string
    readonly randomPrefix?: Buffer | undefined
  } | undefined
}

/**
 * Build a WeChat Official Account passive text reply XML payload, optionally encrypted with AES-256-CBC and signed
 * with `MsgSignature`.
 * @param options - recipient, sender, timestamp, content, and optional encryption parameters.
 * @returns XML string safe to return as the HTTP `200` callback body.
 */
export function buildWechatOaPassiveReplyXml(options: WechatOaPassiveReplyOptions): string {
  const inner = '<xml>'
    + `<ToUserName>${escapeXmlCdata(options.toUserName)}</ToUserName>`
    + `<FromUserName>${escapeXmlCdata(options.fromUserName)}</FromUserName>`
    + `<CreateTime>${String(options.createTimeSeconds)}</CreateTime>`
    + `<MsgType>${escapeXmlCdata('text')}</MsgType>`
    + `<Content>${escapeXmlCdata(options.content)}</Content>`
    + '</xml>'
  if (options.encryption === undefined) return inner
  const { token, aesKey, appId, nonce, randomPrefix } = options.encryption
  const encrypt = encryptWecom(aesKey, inner, appId, randomPrefix)
  const timestamp = String(options.createTimeSeconds)
  const msgSignature = sha1Hex([token, timestamp, nonce, encrypt].sort().join(''))
  return '<xml>'
    + `<Encrypt>${escapeXmlCdata(encrypt)}</Encrypt>`
    + `<MsgSignature>${escapeXmlCdata(msgSignature)}</MsgSignature>`
    + `<TimeStamp>${timestamp}</TimeStamp>`
    + `<Nonce>${escapeXmlCdata(nonce)}</Nonce>`
    + '</xml>'
}

/** Dependencies of {@link createWechatOfficialAccountAdapter}. */
export interface WechatOfficialAccountAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWechatOfficialAccountConfig
  /** Credential lookup; secrets are read only on token refresh and never stored. */
  readonly credentials: CredentialSource
  /** Sends Official Account API requests. */
  readonly http: ChannelHttpClient
  /** Time source for token caching, reply windows, timeouts, and retry backoff. */
  readonly clock: Clock
  /** Optional reply-window/quota store shared with the webhook; defaults to a bounded in-memory store. */
  readonly windowStore?: WechatWindowStore | undefined
  /** Optional unbind/revocation check; returning `false` refuses outbound sends and clears cached tokens. */
  readonly isActive?: (() => boolean) | undefined
  /** Maximum retries on HTTP `429` or errcodes `45009`, `45011`, `-1`; defaults to `2`. */
  readonly maxRateLimitRetries?: number | undefined
  /** Base exponential backoff delay in milliseconds; defaults to `100`. */
  readonly retryBaseDelayMs?: number | undefined
}

/** Extended Official Account adapter exposing token-cache invalidation for revocation and rotation. */
export interface WechatOfficialAccountAdapter extends ChannelAdapter {
  /** Clear any cached access token (call on credential rotation, unbind, or shutdown). */
  invalidateTokenCache(): void
}

/**
 * Create the WeChat Official Account outbound adapter using `/cgi-bin/message/custom/send`.
 * Enforces the 48h/5-msg and 1m/3-msg interaction windows locally before contacting WeChat and maps `45015`/`45047`
 * refusals to explicit `CHANNEL_SEND_FAILED` errors while exhausting stored quota.
 * @param options - settings, credentials, HTTP client, clock, window store, and retry/revocation hooks.
 * @returns {@link WechatOfficialAccountAdapter}.
 */
export function createWechatOfficialAccountAdapter(
  options: WechatOfficialAccountAdapterOptions,
): WechatOfficialAccountAdapter {
  const { config, credentials, http, clock } = options
  const windows = options.windowStore ?? createMemoryWechatWindowStore(DEFAULT_WECHAT_DEDUP_MAX_ENTRIES, clock)
  const maxRateLimitRetries = Math.max(0, options.maxRateLimitRetries ?? DEFAULT_WECHAT_RATE_LIMIT_RETRIES)
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_WECHAT_RETRY_BASE_DELAY_MS)
  const tokenCache = createWechatTokenCache({
    label: 'WeChat Official Account',
    http,
    clock,
    timeoutMs: config.requestTimeoutMs,
    isActive: options.isActive,
    buildUrl: async () => {
      const appId = await requireCredential(credentials, config.appIdCredential)
      const secret = await requireCredential(credentials, config.appSecretCredential)
      return `${config.apiBaseUrl}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(secret)}`
    },
  })
  return {
    id: WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID,
    kind: 'wechat-official-account',
    maxTextLength: WECHAT_MAX_TEXT_LENGTH,
    describe: () => 'WeChat Official Account',
    invalidateTokenCache(): void {
      tokenCache.invalidate()
    },
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      if (options.isActive?.() === false) {
        tokenCache.invalidate()
        throw new ChannelError('WeChat Official Account adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      const nowMs = clock.now().getTime()
      requireActiveWindow(windows, delivery.recipient.externalId, nowMs, 'WeChat Official Account')
      const result = await runWechatJsonPost({
        label: 'WeChat Official Account message send',
        http,
        clock,
        timeoutMs: config.requestTimeoutMs,
        tokenCache,
        buildUrl: token => `${config.apiBaseUrl}/cgi-bin/message/custom/send?access_token=${encodeURIComponent(token)}`,
        body: {
          touser: delivery.recipient.externalId,
          msgtype: 'text',
          text: { content: delivery.text },
        },
        isActive: options.isActive,
        maxRateLimitRetries,
        retryBaseDelayMs,
      }, signal)
      const parsed = customSendResponseSchema.safeParse(parseJson(result.body))
      if (result.status === 200 && parsed.success) {
        consumeWindowQuota(windows, delivery.recipient.externalId, clock.now().getTime())
        return { messageId: `${delivery.recipient.externalId}:${String(clock.now().getTime())}` }
      }
      if (result.errCode !== undefined && OA_WINDOW_EXPIRED_CODES.has(result.errCode)) {
        exhaustWindowQuota(windows, delivery.recipient.externalId)
        throw new ChannelError(
          `WeChat Official Account reply window or quota rejected (errcode ${String(result.errCode)})`,
          'CHANNEL_SEND_FAILED',
        )
      }
      if (result.rateLimited) {
        const detail = result.errCode === undefined
          ? `HTTP status ${String(result.status)}`
          : `HTTP status ${String(result.status)}, errcode ${String(result.errCode)}`
        throw new ChannelError(`WeChat Official Account message send was rate limited (${detail})`, 'CHANNEL_SEND_FAILED')
      }
      const errDetail = result.errCode === undefined ? '' : `, errcode ${String(result.errCode)}`
      throw new ChannelError(
        `WeChat Official Account message send was refused with HTTP status ${String(result.status)}${errDetail}`,
        'CHANNEL_SEND_FAILED',
      )
    },
  }
}

/** Dependencies of {@link createWechatOfficialAccountWebhook}. */
export interface WechatOfficialAccountWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWechatOfficialAccountConfig
  /** Credential lookup; secrets are read on every request. */
  readonly credentials: CredentialSource
  /** Time source for replay checks and window tracking. */
  readonly clock: Clock
  /**
   * Admit one verified inbound text message.
   * @param adapter - adapter instance id.
   * @param message - verified inbound message.
   * @returns resolution once duty admission finishes.
   */
  readonly ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>
  /** Secret-free diagnostic logger. */
  readonly logger: ChannelLogger
  /** Optional persistent deduplication store; defaults to a bounded in-memory TTL store. */
  readonly dedupStore?: WebhookDedupStore | undefined
  /** Optional reply-window/quota store shared with the outbound adapter. */
  readonly windowStore?: WechatWindowStore | undefined
  /** Deduplication retention window in seconds; defaults to `86400`. */
  readonly dedupTtlSeconds?: number | undefined
  /** Maximum queued/in-flight async admissions before returning HTTP `503`; defaults to `256`. */
  readonly maxPendingIngest?: number | undefined
  /** Optional unbind/revocation check; returning `false` refuses callbacks with HTTP `503`. */
  readonly isActive?: (() => boolean) | undefined
  /** Optional async settlement observer for hosts and tests. */
  readonly onAsyncSettled?: ((result: { readonly messageId: string; readonly status: 'admitted' | 'rejected' | 'error' }) => void) | undefined
}

interface OaSecrets {
  readonly appId: string
  readonly token: string
  readonly aesKey: Buffer | undefined
}

async function loadOaSecrets(options: WechatOfficialAccountWebhookOptions): Promise<OaSecrets> {
  const { config, credentials } = options
  const [appId, token, encodingAesKey] = await Promise.all([
    credentials.resolve(config.appIdCredential),
    credentials.resolve(config.tokenCredential),
    config.encodingAesKeyCredential === undefined ? Promise.resolve(undefined) : credentials.resolve(config.encodingAesKeyCredential),
  ])
  if (appId === undefined || appId.value === '' || token === undefined || token.value === '') {
    throw new HttpRefusal(503, 'WeChat Official Account callback credentials are unavailable')
  }
  const aesKey = encodingAesKey === undefined ? undefined : wecomAesKey(encodingAesKey.value)
  if (config.encodingAesKeyCredential !== undefined && aesKey === undefined) {
    throw new HttpRefusal(503, 'WeChat Official Account callback credentials are unavailable')
  }
  return { appId: appId.value, token: token.value, aesKey }
}

interface OaQuery {
  readonly signature: string
  readonly timestamp: string
  readonly nonce: string
  readonly echostr: string | undefined
  readonly encryptType: string | undefined
  readonly msgSignature: string | undefined
}

function queryOf(request: IncomingMessage): OaQuery {
  const params = new URL(request.url ?? '/', 'http://callback.invalid').searchParams
  const single = (name: string): string | undefined => {
    const values = params.getAll(name)
    return values.length === 1 ? values[0] : undefined
  }
  const signature = single('signature')
  const timestamp = single('timestamp')
  const nonce = single('nonce')
  if (signature === undefined || timestamp === undefined || nonce === undefined) {
    throw new HttpRefusal(400, 'callback query is incomplete')
  }
  return {
    signature,
    timestamp,
    nonce,
    echostr: single('echostr'),
    encryptType: single('encrypt_type'),
    msgSignature: single('msg_signature'),
  }
}

function verifyOaBaseSignature(options: WechatOfficialAccountWebhookOptions, secrets: OaSecrets, query: OaQuery): void {
  const expected = sha1Hex([secrets.token, query.timestamp, query.nonce].sort().join(''))
  if (!secretsEqual(expected, query.signature.toLowerCase())) {
    throw new HttpRefusal(401, 'invalid signature')
  }
  const timestamp = parseDecimal(query.timestamp)
  if (timestamp === undefined || !withinReplayWindow(timestamp, options.clock.now().getTime(), options.config.replayWindowSeconds)) {
    throw new HttpRefusal(401, 'timestamp is outside the replay window')
  }
}

function decryptOaBody(secrets: OaSecrets, query: OaQuery, encrypted: string): string {
  if (query.msgSignature === undefined || secrets.aesKey === undefined) {
    throw new HttpRefusal(401, 'encrypted callback credentials or msg_signature missing')
  }
  const expectedMsgSig = sha1Hex([secrets.token, query.timestamp, query.nonce, encrypted].sort().join(''))
  if (!secretsEqual(expectedMsgSig, query.msgSignature.toLowerCase())) {
    throw new HttpRefusal(401, 'invalid message signature')
  }
  const plain = decryptWecom(secrets.aesKey, encrypted)
  if (plain === undefined) throw new HttpRefusal(400, 'callback payload could not be decrypted')
  if (plain.receiveId !== secrets.appId) throw new HttpRefusal(401, 'callback payload is for another receiver')
  return plain.message
}

function recordWindowForInbound(
  windows: WechatWindowStore,
  sender: string,
  nowMs: number,
  kind: '48h' | '1m',
): void {
  const existing = windows.get(sender)
  if (kind === '1m' && existing !== undefined && existing.kind === '48h' && nowMs < existing.expiresAt && existing.remaining > 0) {
    return
  }
  windows.set(sender, {
    lastInboundAt: nowMs,
    expiresAt: nowMs + (kind === '48h' ? WECHAT_WINDOW_48H_MS : WECHAT_WINDOW_1M_MS),
    kind,
    remaining: kind === '48h' ? WECHAT_WINDOW_48H_MAX_MESSAGES : WECHAT_WINDOW_1M_MAX_MESSAGES,
  })
}

function dedupKeyOf(xml: string, sender: string, createdAt: number, msgType: string, event: string | undefined): string {
  const msgId = safeFlatXmlField(xml, 'MsgId')
  if (msgId !== undefined && msgId !== '') return msgId
  return `${sender}:${String(createdAt)}:${event ?? msgType}`
}

/**
 * Create the callback handler for the WeChat Official Account route.
 * `GET` verifies SHA-1 `signature` (`token`, `timestamp`, `nonce`) and replay window, then echoes plain `echostr`.
 * `POST` enforces SHA-1 `signature`, XXE rejection (`<!DOCTYPE`/`<!ENTITY`), and AES-256-CBC `msg_signature` +
 * trailing `appId` verification when `encrypt_type=aes` (or rejects plaintext when `requireEncrypted` is `true`),
 * updates 48h/1m reply windows for allowlisted OpenIDs, enqueues text messages into a bounded async queue, and
 * responds HTTP `200` with literal `'success'` before admission completes.
 * @param options - settings, credentials, clock, admission, logger, and optional durable stores.
 * @returns HTTP request handler that always completes the response.
 */
export function createWechatOfficialAccountWebhook(
  options: WechatOfficialAccountWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const members = new Set(options.config.principals.map(principal => principal.externalId))
  const dedup = options.dedupStore ?? createMemoryDedupStore(DEFAULT_WECHAT_DEDUP_MAX_ENTRIES, options.clock)
  const windows = options.windowStore ?? createMemoryWechatWindowStore(DEFAULT_WECHAT_DEDUP_MAX_ENTRIES, options.clock)
  const dedupTtlMs = Math.max(1, options.dedupTtlSeconds ?? DEFAULT_WECHAT_DEDUP_TTL_SECONDS) * 1000
  const maxPending = Math.max(1, options.maxPendingIngest ?? DEFAULT_WECHAT_MAX_PENDING_INGEST)
  const queue = createAsyncWebhookQueue({
    label: WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID,
    dedup,
    dedupTtlMs,
    maxPending,
    logger: options.logger,
    ingest: options.ingest,
    isActive: options.isActive,
    onAsyncSettled: options.onAsyncSettled,
  })
  return (request, response) => guardWebhook(WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID, options.logger, response, async () => {
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.setHeader('allow', 'GET, POST')
      throw new HttpRefusal(405, 'method not allowed')
    }
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeChat Official Account adapter is unbound')
    const query = queryOf(request)
    const secrets = await loadOaSecrets(options)
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeChat Official Account adapter is unbound')
    verifyOaBaseSignature(options, secrets, query)
    if (request.method === 'GET') {
      if (query.echostr === undefined) throw new HttpRefusal(400, 'callback query is incomplete')
      respond(response, 200, query.echostr)
      return
    }
    const rawBody = await readBoundedBody(request, options.config.maxBodyBytes)
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeChat Official Account adapter is unbound')
    assertSafeFlatXml(rawBody)
    const isEncrypted = query.encryptType === 'aes'
    if (query.encryptType !== undefined && query.encryptType !== 'raw' && query.encryptType !== 'aes') {
      throw new HttpRefusal(400, 'unsupported encrypt_type')
    }
    if (options.config.requireEncrypted && !isEncrypted) {
      throw new HttpRefusal(401, 'encrypted callback mode is required')
    }
    const xml = isEncrypted
      ? (() => {
        const encrypted = safeFlatXmlField(rawBody, 'Encrypt')
        if (encrypted === undefined) throw new HttpRefusal(400, 'request body is not an encrypted WeChat callback')
        return decryptOaBody(secrets, query, encrypted)
      })()
      : rawBody
    assertSafeFlatXml(xml)
    const sender = safeFlatXmlField(xml, 'FromUserName')
    const msgType = safeFlatXmlField(xml, 'MsgType')
    const createdAt = parseDecimal(safeFlatXmlField(xml, 'CreateTime'))
    const nowMs = options.clock.now().getTime()
    if (sender !== undefined && msgType !== undefined && createdAt !== undefined && members.has(sender)) {
      if (msgType === 'event') {
        const event = safeFlatXmlField(xml, 'Event')
        const eventDedupKey = dedupKeyOf(xml, sender, createdAt, msgType, event)
        if (event !== undefined && OA_SHORT_WINDOW_EVENTS.has(event) && !dedup.has(eventDedupKey, nowMs)) {
          recordWindowForInbound(windows, sender, nowMs, '1m')
          dedup.add(eventDedupKey, nowMs + dedupTtlMs)
        }
      } else {
        const messageId = dedupKeyOf(xml, sender, createdAt, msgType, undefined)
        const alreadySeen = dedup.has(messageId, nowMs)
        if (msgType === 'text') {
          const content = safeFlatXmlField(xml, 'Content')
          if (content !== undefined && content.trim() !== '') {
            const message: InboundChannelMessage = {
              messageId,
              conversationId: sender,
              sender: { externalId: sender },
              text: content,
              sentAt: createdAt * 1000,
            }
            if (!queue.enqueue(message, nowMs)) {
              throw new HttpRefusal(503, 'WeChat Official Account inbound queue is full')
            }
            if (!alreadySeen) recordWindowForInbound(windows, sender, nowMs, '48h')
          }
        } else if (!alreadySeen) {
          recordWindowForInbound(windows, sender, nowMs, '48h')
          dedup.add(messageId, nowMs + dedupTtlMs)
        }
      }
    }
    respond(response, 200, 'success')
  })
}
