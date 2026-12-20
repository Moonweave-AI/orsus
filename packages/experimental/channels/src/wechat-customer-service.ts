/**
 * WeChat Customer Service (微信客服, via WeCom Kf APIs) adapter: encrypted GET verification and POST
 * `kf_msg_or_event` callback with immediate HTTP `200` ACK, coalesced serialized bounded `sync_msg` loop persisting
 * `next_cursor` via {@link WechatKfCursorStore} only after page admission/dedup succeeds, single-flight access-token
 * cache, 48h/5-msg reply-window tracking (`95001`/`95002`/`95010`/`95011` explicit mapping), `send_msg_on_event`
 * welcome-code helper (20s TTL, outside 5-msg quota), `recall_msg` (2-min window, quota preserved), rate-limit
 * backoff, and unbind/revocation guards. Strictly separated from WeCom self-built apps and Personal WeChat.
 * @module @moonweaveai/orsus-experimental-channels/wechat-customer-service
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { z } from 'zod'
import type { ResolvedWechatCustomerServiceConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requireCredential, type CredentialSource } from './platform-http.ts'
import { decryptWecom, sha1Hex, wecomAesKey } from './signatures.ts'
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
  exhaustWindowQuota,
  requireActiveWindow,
  runWechatJsonPost,
  WECHAT_KF_RECALL_WINDOW_MS,
  WECHAT_KF_WELCOME_TTL_MS,
  WECHAT_MAX_TEXT_LENGTH,
  WECHAT_WINDOW_48H_MAX_MESSAGES,
  WECHAT_WINDOW_48H_MS,
  type WechatWindowStore,
} from './wechat-shared.ts'

/** Instance name of the WeChat Customer Service adapter. */
export const WECHAT_CUSTOMER_SERVICE_ADAPTER_ID = 'wechat-customer-service'

const KF_SPECIFIC_ERRORS: Readonly<Record<number, string>> = {
  95001: 'customer service account or API unavailable (errcode 95001)',
  95002: 'customer service reply window/quota exceeded or welcome code invalid (errcode 95002)',
  95010: 'customer service session state error (errcode 95010)',
  95011: 'customer service recipient state unavailable (errcode 95011)',
}

const KF_QUOTA_ERRORS: ReadonlySet<number> = new Set([95002])

const kfSendResponseSchema = z.object({ errcode: z.literal(0), msgid: z.string().min(1) })
const kfRecallResponseSchema = z.object({ errcode: z.literal(0) })
const kfSyncItemSchema = z.object({
  msgid: z.string().min(1),
  open_kfid: z.string().min(1).optional(),
  external_userid: z.string().min(1).optional(),
  send_time: z.number().int().nonnegative().optional(),
  origin: z.number().int().optional(),
  msgtype: z.string().min(1),
  text: z.object({ content: z.string() }).optional(),
  event: z.object({
    event_type: z.string().min(1),
    welcome_code: z.string().min(1).optional(),
    open_kfid: z.string().min(1).optional(),
    external_userid: z.string().min(1).optional(),
  }).optional(),
})
const kfSyncResponseSchema = z.object({
  errcode: z.literal(0),
  next_cursor: z.string().optional(),
  has_more: z.number().int().optional(),
  msg_list: z.array(kfSyncItemSchema).optional(),
})

/** Persistent `sync_msg` cursor storage keyed per `open_kfid`. */
export interface WechatKfCursorStore {
  /**
   * Read the last durably processed cursor for `openKfid`.
   * @param openKfid - WeChat Customer Service account id.
   * @returns stored cursor string, or `undefined` to start from the beginning.
   */
  read(openKfid: string): string | undefined
  /**
   * Persist `cursor` for `openKfid` after its page has been durably enqueued/deduped.
   * @param openKfid - WeChat Customer Service account id.
   * @param cursor - `next_cursor` returned by `sync_msg`.
   */
  write(openKfid: string, cursor: string): void
}

/**
 * Create an in-memory {@link WechatKfCursorStore} for isolated unit tests.
 * @returns in-memory cursor store.
 */
export function createMemoryWechatKfCursorStore(): WechatKfCursorStore {
  const cursors = new Map<string, string>()
  return {
    read: openKfid => cursors.get(openKfid),
    write(openKfid, cursor): void {
      cursors.set(openKfid, cursor)
    },
  }
}

/** Stored one-time `enter_session` welcome code entry. */
export interface WechatKfWelcomeEntry {
  readonly code: string
  readonly expiresAtMs: number
}

/**
 * Encode a Kf conversation id pairing `open_kfid` and `external_userid`.
 * @param openKfid - customer service account id.
 * @param externalUserId - customer `external_userid`.
 * @returns compound conversation id.
 */
export function wechatKfConversationId(openKfid: string, externalUserId: string): string {
  return `${openKfid}:${externalUserId}`
}

function parseKfConversationId(conversationId: string, defaultOpenKfid: string | undefined): {
  readonly openKfid: string
  readonly externalUserId: string
} {
  const sep = conversationId.indexOf(':')
  if (sep > 0 && sep < conversationId.length - 1) {
    return { openKfid: conversationId.slice(0, sep), externalUserId: conversationId.slice(sep + 1) }
  }
  if (defaultOpenKfid !== undefined) {
    return { openKfid: defaultOpenKfid, externalUserId: conversationId }
  }
  throw new ChannelError('WeChat Customer Service send requires `open_kfid:external_userid` or configured `openKfid`', 'CHANNEL_MESSAGE_INVALID')
}

function kfErrorMessage(prefix: string, status: number, errCode: number | undefined, rateLimited: boolean): string {
  if (errCode !== undefined && errCode in KF_SPECIFIC_ERRORS) {
    return `${prefix}: ${KF_SPECIFIC_ERRORS[errCode] as string}`
  }
  if (rateLimited) {
    const detail = errCode === undefined ? `HTTP status ${String(status)}` : `HTTP status ${String(status)}, errcode ${String(errCode)}`
    return `${prefix} was rate limited (${detail})`
  }
  const errDetail = errCode === undefined ? '' : `, errcode ${String(errCode)}`
  return `${prefix} was refused with HTTP status ${String(status)}${errDetail}`
}

function pruneBoundedMap<V>(map: Map<string, V>, maxEntries: number, isExpired: (value: V) => boolean): void {
  for (const [key, value] of map) {
    if (isExpired(value)) map.delete(key)
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function setSentTimestamp(shared: WechatKfSharedState, msgId: string, nowMs: number, maxEntries: number): void {
  if (!shared.sentAt.has(msgId) && shared.sentAt.size >= maxEntries) {
    pruneBoundedMap(shared.sentAt, maxEntries, sentAtMs => nowMs - sentAtMs > WECHAT_KF_RECALL_WINDOW_MS)
  }
  shared.sentAt.delete(msgId)
  shared.sentAt.set(msgId, nowMs)
}

function setWelcomeCode(shared: WechatKfSharedState, key: string, entry: WechatKfWelcomeEntry, nowMs: number, maxEntries: number): void {
  if (!shared.welcomeCodes.has(key) && shared.welcomeCodes.size >= maxEntries) {
    pruneBoundedMap(shared.welcomeCodes, maxEntries, current => nowMs >= current.expiresAtMs)
  }
  shared.welcomeCodes.delete(key)
  shared.welcomeCodes.set(key, entry)
}

/** Shared state between the WeChat Customer Service adapter and webhook handler. */
export interface WechatKfSharedState {
  readonly windows: WechatWindowStore
  readonly sentAt: Map<string, number>
  readonly welcomeCodes: Map<string, WechatKfWelcomeEntry>
  /** Maximum retained entries in `sentAt` and `welcomeCodes`. */
  readonly maxTrackedEntries: number
}

/**
 * Create mutable runtime coordination state shared by the Kf webhook sync loop and outbound adapter.
 * @param clock - clock driving window pruning.
 * @param maxTrackedEntries - optional upper bound for `sentAt` and `welcomeCodes` maps.
 * @returns {@link WechatKfSharedState}.
 */
export function createWechatKfSharedState(clock: Clock, maxTrackedEntries = DEFAULT_WECHAT_DEDUP_MAX_ENTRIES): WechatKfSharedState {
  const limit = Math.max(1, maxTrackedEntries)
  return {
    windows: createMemoryWechatWindowStore(limit, clock),
    sentAt: new Map(),
    welcomeCodes: new Map(),
    maxTrackedEntries: limit,
  }
}

/** Dependencies of {@link createWechatCustomerServiceAdapter}. */
export interface WechatCustomerServiceAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWechatCustomerServiceConfig
  /** Credential lookup; secrets are read only on token refresh. */
  readonly credentials: CredentialSource
  /** Sends WeCom Kf API requests. */
  readonly http: ChannelHttpClient
  /** Time source for token cache, 48h window, 2-min recall window, timeouts, and retry backoff. */
  readonly clock: Clock
  /** Optional reply-window/quota store shared with the webhook. */
  readonly windowStore?: WechatWindowStore | undefined
  /** Optional shared coordination state for `welcome_code` and `recall_msg` timestamps. */
  readonly sharedState?: WechatKfSharedState | undefined
  /** Optional unbind/revocation check; returning `false` refuses API calls and clears cached tokens. */
  readonly isActive?: (() => boolean) | undefined
  /** Maximum retries on HTTP `429` or errcodes `45009`, `45011`, `-1`; defaults to `2`. */
  readonly maxRateLimitRetries?: number | undefined
  /** Base exponential backoff delay in milliseconds; defaults to `100`. */
  readonly retryBaseDelayMs?: number | undefined
}

/** Extended WeChat Customer Service adapter with `sendMsgOnEvent`, `recallMsg`, and token cache invalidation. */
export interface WechatCustomerServiceAdapter extends ChannelAdapter {
  /** Clear any cached access token (call on rotation, unbind, or shutdown). */
  invalidateTokenCache(): void
  /**
   * Send a one-time welcome message for an `enter_session` event code (outside the 5-msg reply quota).
   * @param openKfid - customer service account id.
   * @param externalUserId - customer `external_userid`.
   * @param text - welcome text (at most {@link WECHAT_MAX_TEXT_LENGTH} UTF-16 code units).
   * @param signal - cancellation signal.
   * @param explicitCode - optional event `welcome_code`; defaults to the latest unexpired code seen on `sync_msg`.
   * @returns platform receipt carrying `msgid`.
   */
  sendMsgOnEvent(
    openKfid: string,
    externalUserId: string,
    text: string,
    signal: AbortSignal,
    explicitCode?: string,
  ): Promise<ChannelReceipt>
  /**
   * Recall a previously sent Kf message within its 2-minute window. Preserves consumed 5-msg quota count.
   * @param openKfid - customer service account id.
   * @param msgId - platform `msgid` returned by `send` or `sendMsgOnEvent`.
   * @param signal - cancellation signal.
   */
  recallMsg(openKfid: string, msgId: string, signal: AbortSignal): Promise<void>
  /**
   * Run one `sync_msg` POST with the shared token cache and backoff policy (used by the webhook drain loop).
   * @param params - `openKfid`, callback `token`, and durable `cursor`.
   * @param signal - cancellation signal.
   * @returns parsed `sync_msg` page response.
   */
  syncPage(
    params: { readonly openKfid: string; readonly token: string; readonly cursor: string | undefined },
    signal: AbortSignal,
  ): Promise<z.infer<typeof kfSyncResponseSchema>>
}

/**
 * Create the WeChat Customer Service adapter calling `qyapi.weixin.qq.com/cgi-bin/kf/*`.
 * @param options - settings, credentials, HTTP client, clock, shared stores, and retry/revocation hooks.
 * @returns {@link WechatCustomerServiceAdapter}.
 */
export function createWechatCustomerServiceAdapter(
  options: WechatCustomerServiceAdapterOptions,
): WechatCustomerServiceAdapter {
  const { config, credentials, http, clock } = options
  const shared = options.sharedState ?? createWechatKfSharedState(clock)
  const windows = options.windowStore ?? shared.windows
  const maxRateLimitRetries = Math.max(0, options.maxRateLimitRetries ?? DEFAULT_WECHAT_RATE_LIMIT_RETRIES)
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_WECHAT_RETRY_BASE_DELAY_MS)
  const tokenCache = createWechatTokenCache({
    label: 'WeChat Customer Service',
    http,
    clock,
    timeoutMs: config.requestTimeoutMs,
    isActive: options.isActive,
    buildUrl: async () => {
      const corpId = await requireCredential(credentials, config.corpIdCredential)
      const secret = await requireCredential(credentials, config.secretCredential)
      return `${config.apiBaseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(secret)}`
    },
  })
  const assertActive = (): void => {
    if (options.isActive?.() === false) {
      tokenCache.invalidate()
      throw new ChannelError('WeChat Customer Service adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
    }
  }
  const postKf = (label: string, endpoint: string, body: unknown, signal: AbortSignal) => runWechatJsonPost({
    label,
    http,
    clock,
    timeoutMs: config.requestTimeoutMs,
    tokenCache,
    buildUrl: token => `${config.apiBaseUrl}${endpoint}?access_token=${encodeURIComponent(token)}`,
    body,
    isActive: options.isActive,
    maxRateLimitRetries,
    retryBaseDelayMs,
  }, signal)

  return {
    id: WECHAT_CUSTOMER_SERVICE_ADAPTER_ID,
    kind: 'wechat-customer-service',
    maxTextLength: WECHAT_MAX_TEXT_LENGTH,
    describe: () => 'WeChat Customer Service (Kf)',
    invalidateTokenCache(): void {
      tokenCache.invalidate()
    },
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      assertActive()
      const { openKfid, externalUserId } = parseKfConversationId(delivery.conversationId, config.openKfid)
      const windowKey = wechatKfConversationId(openKfid, externalUserId)
      requireActiveWindow(windows, windowKey, clock.now().getTime(), 'WeChat Customer Service')
      const result = await postKf('WeChat Customer Service send_msg', '/cgi-bin/kf/send_msg', {
        touser: externalUserId,
        open_kfid: openKfid,
        msgtype: 'text',
        text: { content: delivery.text },
      }, signal)
      const parsed = kfSendResponseSchema.safeParse(parseJson(result.body))
      if (result.status === 200 && parsed.success) {
        const nowMs = clock.now().getTime()
        consumeWindowQuota(windows, windowKey, nowMs)
        setSentTimestamp(shared, parsed.data.msgid, nowMs, shared.maxTrackedEntries)
        return { messageId: parsed.data.msgid }
      }
      if (result.errCode !== undefined && KF_QUOTA_ERRORS.has(result.errCode)) {
        exhaustWindowQuota(windows, windowKey)
      }
      throw new ChannelError(kfErrorMessage('WeChat Customer Service send_msg', result.status, result.errCode, result.rateLimited), 'CHANNEL_SEND_FAILED')
    },
    async sendMsgOnEvent(
      openKfid: string,
      externalUserId: string,
      text: string,
      signal: AbortSignal,
      explicitCode?: string,
    ): Promise<ChannelReceipt> {
      assertActive()
      if (text.trim() === '' || text.length > WECHAT_MAX_TEXT_LENGTH) {
        throw new ChannelError('WeChat Customer Service welcome text is empty or too long', 'CHANNEL_MESSAGE_INVALID')
      }
      const key = wechatKfConversationId(openKfid, externalUserId)
      const nowMs = clock.now().getTime()
      const stored = shared.welcomeCodes.get(key)
      const code = explicitCode ?? stored?.code
      if (code === undefined) {
        throw new ChannelError('WeChat Customer Service welcome code is unavailable', 'CHANNEL_SEND_FAILED')
      }
      if (explicitCode === undefined && stored !== undefined && nowMs >= stored.expiresAtMs) {
        shared.welcomeCodes.delete(key)
        throw new ChannelError('WeChat Customer Service welcome code expired', 'CHANNEL_SEND_FAILED')
      }
      // Welcome codes are single-use; clear before POST so a failed/replayed send cannot silently reuse it.
      if (explicitCode === undefined) shared.welcomeCodes.delete(key)
      const result = await postKf('WeChat Customer Service send_msg_on_event', '/cgi-bin/kf/send_msg_on_event', {
        code,
        msgtype: 'text',
        text: { content: text },
      }, signal)
      const parsed = kfSendResponseSchema.safeParse(parseJson(result.body))
      if (result.status === 200 && parsed.success) {
        setSentTimestamp(shared, parsed.data.msgid, clock.now().getTime(), shared.maxTrackedEntries)
        return { messageId: parsed.data.msgid }
      }
      throw new ChannelError(kfErrorMessage('WeChat Customer Service send_msg_on_event', result.status, result.errCode, result.rateLimited), 'CHANNEL_SEND_FAILED')
    },
    async recallMsg(openKfid: string, msgId: string, signal: AbortSignal): Promise<void> {
      assertActive()
      const sentAtMs = shared.sentAt.get(msgId)
      if (sentAtMs !== undefined && clock.now().getTime() - sentAtMs > WECHAT_KF_RECALL_WINDOW_MS) {
        throw new ChannelError('WeChat Customer Service recall_msg refused: 2-minute recall window expired', 'CHANNEL_SEND_FAILED')
      }
      const result = await postKf('WeChat Customer Service recall_msg', '/cgi-bin/kf/recall_msg', {
        msgid: msgId,
        open_kfid: openKfid,
      }, signal)
      const parsed = kfRecallResponseSchema.safeParse(parseJson(result.body))
      if (result.status === 200 && parsed.success) {
        shared.sentAt.delete(msgId)
        // Recalled messages intentionally remain counted against the 5-message 48h quota.
        return
      }
      throw new ChannelError(kfErrorMessage('WeChat Customer Service recall_msg', result.status, result.errCode, result.rateLimited), 'CHANNEL_SEND_FAILED')
    },
    async syncPage(params, signal): Promise<z.infer<typeof kfSyncResponseSchema>> {
      assertActive()
      const result = await postKf('WeChat Customer Service sync_msg', '/cgi-bin/kf/sync_msg', {
        ...params.cursor === undefined || params.cursor === '' ? {} : { cursor: params.cursor },
        token: params.token,
        limit: config.syncPageLimit,
        open_kfid: params.openKfid,
      }, signal)
      const parsed = kfSyncResponseSchema.safeParse(parseJson(result.body))
      if (result.status === 200 && parsed.success) return parsed.data
      throw new ChannelError(kfErrorMessage('WeChat Customer Service sync_msg', result.status, result.errCode, result.rateLimited), 'CHANNEL_SEND_FAILED')
    },
  }
}

/** Dependencies of {@link createWechatCustomerServiceWebhook}. */
export interface WechatCustomerServiceWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWechatCustomerServiceConfig
  /** Adapter instance whose `syncPage` pulls messages after fast ACK. */
  readonly adapter: WechatCustomerServiceAdapter
  /** Credential lookup; secrets are read on every request. */
  readonly credentials: CredentialSource
  /** Time source for replay window checks and window tracking. */
  readonly clock: Clock
  /**
   * Admit one verified inbound Kf text message.
   * @param adapter - adapter instance id.
   * @param message - verified inbound message.
   * @returns resolution once duty admission finishes.
   */
  readonly ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>
  /** Secret-free diagnostic logger. */
  readonly logger: ChannelLogger
  /** Persistent cursor store keyed by `open_kfid`; defaults to an in-memory store. */
  readonly cursorStore?: WechatKfCursorStore | undefined
  /** Optional persistent deduplication store; defaults to a bounded in-memory TTL store. */
  readonly dedupStore?: WebhookDedupStore | undefined
  /** Optional reply-window/quota store shared with the adapter. */
  readonly windowStore?: WechatWindowStore | undefined
  /** Optional shared coordination state for `welcome_code` tracking. */
  readonly sharedState?: WechatKfSharedState | undefined
  /** Deduplication retention window in seconds; defaults to `86400`. */
  readonly dedupTtlSeconds?: number | undefined
  /** Maximum queued/in-flight async admissions before halting cursor advancement; defaults to `256`. */
  readonly maxPendingIngest?: number | undefined
  /** Optional unbind/revocation check; returning `false` refuses callbacks with HTTP `503`. */
  readonly isActive?: (() => boolean) | undefined
  /** Optional observer invoked after a `sync_msg` drain settles for hosts and tests. */
  readonly onSyncSettled?: ((result: { readonly openKfid: string; readonly ok: boolean; readonly pages: number }) => void) | undefined
  /** Optional observer invoked after an inbound message admission settles. */
  readonly onAsyncSettled?: ((result: { readonly messageId: string; readonly status: 'admitted' | 'rejected' | 'error' }) => void) | undefined
}

interface KfSecrets {
  readonly corpId: string
  readonly token: string
  readonly aesKey: Buffer
}

async function loadKfSecrets(options: WechatCustomerServiceWebhookOptions): Promise<KfSecrets> {
  const { config, credentials } = options
  const [corpId, token, encodingAesKey] = await Promise.all([
    credentials.resolve(config.corpIdCredential),
    credentials.resolve(config.tokenCredential),
    credentials.resolve(config.encodingAesKeyCredential),
  ])
  const aesKey = encodingAesKey === undefined ? undefined : wecomAesKey(encodingAesKey.value)
  if (corpId === undefined || corpId.value === '' || token === undefined || token.value === '' || aesKey === undefined) {
    throw new HttpRefusal(503, 'WeChat Customer Service callback credentials are unavailable')
  }
  return { corpId: corpId.value, token: token.value, aesKey }
}

interface KfQuery {
  readonly signature: string
  readonly timestamp: string
  readonly nonce: string
  readonly echostr: string | undefined
}

function queryOf(request: IncomingMessage): KfQuery {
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
  return { signature, timestamp, nonce, echostr: single('echostr')?.replaceAll(' ', '+') }
}

function verifyKfCallback(options: WechatCustomerServiceWebhookOptions, secrets: KfSecrets, query: KfQuery, encrypted: string): string {
  const expected = sha1Hex([secrets.token, query.timestamp, query.nonce, encrypted].sort().join(''))
  if (!secretsEqual(expected, query.signature.toLowerCase())) throw new HttpRefusal(401, 'invalid signature')
  const timestamp = parseDecimal(query.timestamp)
  if (timestamp === undefined || !withinReplayWindow(timestamp, options.clock.now().getTime(), options.config.replayWindowSeconds)) {
    throw new HttpRefusal(401, 'timestamp is outside the replay window')
  }
  const plain = decryptWecom(secrets.aesKey, encrypted)
  if (plain === undefined) throw new HttpRefusal(400, 'callback payload could not be decrypted')
  if (plain.receiveId !== secrets.corpId) throw new HttpRefusal(401, 'callback payload is for another receiver')
  return plain.message
}

/** HTTP callback handler returned by {@link createWechatCustomerServiceWebhook}, exposing graceful drain disposal. */
export interface WechatCustomerServiceWebhookHandler {
  (request: IncomingMessage, response: ServerResponse): Promise<void>
  /** Abort in-flight `sync_msg` drains, clear pending triggers, and await drain completion before domain close. */
  dispose(): Promise<void>
}

/**
 * Create the callback handler for WeChat Customer Service (`kf_msg_or_event`).
 * `GET` answers URL verification with the decrypted `echostr`. `POST` verifies `msg_signature`, replay window,
 * AES-256-CBC decryption, `corpId`, and DTD/ENTITY rejection, then responds HTTP `200` immediately while scheduling a
 * coalesced serialized `sync_msg` drain loop per `open_kfid`. Cursor advancement happens strictly after every eligible
 * message on a page is durably enqueued (or already deduplicated). Call `handler.dispose()` before closing storage
 * domains so active `sync_msg` drains abort and settle cleanly.
 * @param options - settings, adapter, credentials, clock, cursor/dedup/window stores, and logger.
 * @returns {@link WechatCustomerServiceWebhookHandler}.
 */
export function createWechatCustomerServiceWebhook(
  options: WechatCustomerServiceWebhookOptions,
): WechatCustomerServiceWebhookHandler {
  const members = new Set(options.config.principals.map(principal => principal.externalId))
  const cursors = options.cursorStore ?? createMemoryWechatKfCursorStore()
  const dedup = options.dedupStore ?? createMemoryDedupStore(DEFAULT_WECHAT_DEDUP_MAX_ENTRIES, options.clock)
  const shared = options.sharedState ?? createWechatKfSharedState(options.clock)
  const windows = options.windowStore ?? shared.windows
  const dedupTtlMs = Math.max(1, options.dedupTtlSeconds ?? DEFAULT_WECHAT_DEDUP_TTL_SECONDS) * 1000
  const maxPending = Math.max(1, options.maxPendingIngest ?? DEFAULT_WECHAT_MAX_PENDING_INGEST)
  const queue = createAsyncWebhookQueue({
    label: WECHAT_CUSTOMER_SERVICE_ADAPTER_ID,
    dedup,
    dedupTtlMs,
    maxPending,
    logger: options.logger,
    ingest: options.ingest,
    isActive: options.isActive,
    onAsyncSettled: options.onAsyncSettled,
  })
  const running = new Set<string>()
  const pendingTokens = new Map<string, string>()
  const activeDrains = new Map<string, Promise<void>>()
  const drainControllers = new Map<string, AbortController>()
  let disposed = false

  const safeWarn = (message: string): void => {
    try {
      options.logger.warn(message)
    } catch (_loggerError) {
      // Logger failures must never stall the serialized Kf cursor drain loop.
    }
  }

  const isClosed = (): boolean => disposed || options.isActive?.() === false

  const isUnavailable = (controller: AbortController): boolean => (
    isClosed() || controller.signal.aborted
  )

  const drain = async (openKfid: string, initialToken: string, controller: AbortController): Promise<void> => {
    let token = initialToken
    let pages = 0
    let ok = true
    try {
      for (;;) {
        for (let pageIndex = 0; pageIndex < options.config.maxSyncPages; pageIndex += 1) {
          if (isUnavailable(controller)) {
            ok = false
            return
          }
          const currentCursor = cursors.read(openKfid)
          const page = await options.adapter.syncPage({ openKfid, token, cursor: currentCursor }, controller.signal)
          if (isUnavailable(controller)) {
            ok = false
            return
          }
          pages += 1
          const nowMs = options.clock.now().getTime()
          let backpressured = false
          for (const item of page.msg_list ?? []) {
            if (isUnavailable(controller)) {
              ok = false
              return
            }
            const itemKfid = item.open_kfid ?? item.event?.open_kfid ?? openKfid
            if (options.config.openKfid !== undefined && itemKfid !== options.config.openKfid) continue
            if (item.msgtype === 'event' && item.event?.event_type === 'enter_session') {
              const user = item.event.external_userid ?? item.external_userid
              if (user !== undefined && members.has(user) && item.event.welcome_code !== undefined) {
                setWelcomeCode(
                  shared,
                  wechatKfConversationId(itemKfid, user),
                  { code: item.event.welcome_code, expiresAtMs: nowMs + WECHAT_KF_WELCOME_TTL_MS },
                  nowMs,
                  shared.maxTrackedEntries,
                )
              }
              continue
            }
            if (item.origin !== 3 || item.msgtype !== 'text') continue
            const sender = item.external_userid
            const content = item.text?.content
            if (sender === undefined || !members.has(sender) || content === undefined || content.trim() === '') continue
            const alreadySeen = dedup.has(item.msgid, nowMs)
            const message: InboundChannelMessage = {
              messageId: item.msgid,
              conversationId: wechatKfConversationId(itemKfid, sender),
              sender: { externalId: sender },
              text: content,
              sentAt: (item.send_time ?? Math.floor(nowMs / 1000)) * 1000,
            }
            if (!queue.enqueue(message, nowMs)) {
              backpressured = true
              break
            }
            if (!alreadySeen) {
              windows.set(wechatKfConversationId(itemKfid, sender), {
                lastInboundAt: nowMs,
                expiresAt: nowMs + WECHAT_WINDOW_48H_MS,
                kind: '48h',
                remaining: WECHAT_WINDOW_48H_MAX_MESSAGES,
              })
            }
          }
          if (backpressured || isUnavailable(controller)) {
            ok = false
            if (backpressured) {
              safeWarn(`channels: ${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID} inbound queue is full; cursor held for retry`)
            }
            return
          }
          const nextCursor = page.next_cursor
          if (nextCursor !== undefined && nextCursor !== '') {
            cursors.write(openKfid, nextCursor)
          }
          if (page.has_more !== 1 || nextCursor === undefined || nextCursor === '' || nextCursor === currentCursor) {
            break
          }
          if (pageIndex === options.config.maxSyncPages - 1) {
            safeWarn(`channels: ${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID} reached maxSyncPages; cursor saved at last completed page`)
          }
        }
        if (isUnavailable(controller)) {
          ok = false
          return
        }
        const queuedToken = pendingTokens.get(openKfid)
        if (queuedToken === undefined) break
        pendingTokens.delete(openKfid)
        token = queuedToken
      }
    } catch (error: unknown) {
      ok = false
      const code = error instanceof ChannelError ? error.code : 'unexpected error'
      safeWarn(`channels: ${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID} sync_msg failed (${code})`)
    } finally {
      running.delete(openKfid)
      if (drainControllers.get(openKfid) === controller) drainControllers.delete(openKfid)
      activeDrains.delete(openKfid)
      try {
        options.onSyncSettled?.({ openKfid, ok, pages })
      } catch (_callbackError) {
        safeWarn(`channels: ${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID} sync settlement callback failed`)
      }
    }
  }

  const scheduleSync = (openKfid: string, token: string): void => {
    if (isClosed()) return
    if (running.has(openKfid)) {
      pendingTokens.set(openKfid, token)
      return
    }
    const controller = new AbortController()
    running.add(openKfid)
    drainControllers.set(openKfid, controller)
    const promise = drain(openKfid, token, controller)
    activeDrains.set(openKfid, promise)
  }

  const handler = (request: IncomingMessage, response: ServerResponse): Promise<void> =>
    guardWebhook(WECHAT_CUSTOMER_SERVICE_ADAPTER_ID, options.logger, response, async () => {
      if (request.method !== 'GET' && request.method !== 'POST') {
        response.setHeader('allow', 'GET, POST')
        throw new HttpRefusal(405, 'method not allowed')
      }
      if (isClosed()) throw new HttpRefusal(503, 'WeChat Customer Service adapter is unbound')
      const query = queryOf(request)
      const secrets = await loadKfSecrets(options)
      if (isClosed()) throw new HttpRefusal(503, 'WeChat Customer Service adapter is unbound')
      if (request.method === 'GET') {
        if (query.echostr === undefined) throw new HttpRefusal(400, 'callback query is incomplete')
        respond(response, 200, verifyKfCallback(options, secrets, query, query.echostr))
        return
      }
      const rawBody = await readBoundedBody(request, options.config.maxBodyBytes)
      if (isClosed()) throw new HttpRefusal(503, 'WeChat Customer Service adapter is unbound')
      assertSafeFlatXml(rawBody)
      const encrypted = safeFlatXmlField(rawBody, 'Encrypt')
      if (encrypted === undefined) throw new HttpRefusal(400, 'request body is not a WeChat Customer Service callback')
      const xml = verifyKfCallback(options, secrets, query, encrypted)
      assertSafeFlatXml(xml)
      const msgType = safeFlatXmlField(xml, 'MsgType')
      const event = safeFlatXmlField(xml, 'Event')
      const syncToken = safeFlatXmlField(xml, 'Token')
      const eventOpenKfid = safeFlatXmlField(xml, 'OpenKfId') ?? options.config.openKfid
      if (msgType === 'event' && event === 'kf_msg_or_event' && syncToken !== undefined && syncToken !== '' && eventOpenKfid !== undefined) {
        if (options.config.openKfid === undefined || eventOpenKfid === options.config.openKfid) {
          scheduleSync(eventOpenKfid, syncToken)
        }
      }
      respond(response, 200)
    })

  return Object.assign(handler, {
    async dispose(): Promise<void> {
      disposed = true
      pendingTokens.clear()
      for (const controller of drainControllers.values()) controller.abort()
      while (activeDrains.size > 0) {
        await Promise.allSettled([...activeDrains.values()])
      }
    },
  })
}
