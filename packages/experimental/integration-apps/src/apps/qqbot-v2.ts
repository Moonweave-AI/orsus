/**
 * Official Tencent QQ Bot v2 runtime (`openclaw-qqbot`, `qqbot-nodejs`, `nanobot`) and zero-effort OneBot auto-probe:
 * single-flight access-token caching with 5-minute early refresh, effect-scoped auto-reconnecting WebSocket Gateway
 * supervisor (`Hello`/`Identify`/`Heartbeat`/`Resume`/`msg.id` dedup), quoted message context, rich media upload,
 * 2-minute message recall, and Ed25519 webhook verification.
 * @module @moonweaveai/orsus-experimental-integration-apps/qqbot-v2
 */

import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, WebhookDelivery } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { buildInboundEvent, parseTimestampMs } from './messaging-protocol.ts'

/** Official Tencent QQ Bot v2 token endpoint (`bots.qq.com`). */
export const QQ_BOT_TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

/** Official Tencent QQ Bot v2 REST & Gateway API origin (`api.sgroup.qq.com`). */
export const QQ_BOT_API_ORIGIN = 'https://api.sgroup.qq.com'

/** Official QQ Bot v2 Gateway intents covering C2C, Group @, Guild @, Direct Messages, and Guild metadata. */
export const QQ_BOT_INTENTS = (1 << 30) | (1 << 12) | (1 << 25) | (1 << 0) | (1 << 1)

/** Refresh QQ Bot access tokens 5 minutes before expiry to avoid mid-request 401s. */
const TOKEN_REFRESH_LEAD_MS = 300_000

/** Default fallback token TTL (7200s) when the server omits `expires_in`. */
const DEFAULT_TOKEN_TTL_SECONDS = 7_200

/** Common loopback HTTP ports used by NapCatQQ, LLOneBot, and Lagrange.OneBot. */
export const COMMON_ONEBOT_PORTS = [3000, 3001, 5700, 30000] as const

/** Authorized headers required by QQ Bot v2 REST endpoints. */
export type QqBotAuthHeaders = {
  readonly authorization: string
  readonly 'x-union-appid': string
}

/** Minimal structural WebSocket interface compatible with Node's built-in `WebSocket` and deterministic test doubles. */
export interface QqGatewaySocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void
}

/** Factory creating one {@link QqGatewaySocket} for a gateway `ws://` or `wss://` URL. */
export type QqGatewaySocketFactory = (url: string) => QqGatewaySocket

/** Normalized inbound QQ Bot v2 message stored in the gateway ring buffer. */
export interface QqBotBufferedMessage {
  readonly id: string
  readonly chat: string
  readonly chatName?: string
  readonly author: string
  readonly authorName?: string
  readonly text: string
  readonly messageType: string
  readonly at: number
  readonly isoAt: string
  readonly group: boolean
  readonly quotedMessageId?: string
}

/** Snapshot of one supervised QQ Bot v2 WebSocket Gateway connection. */
export interface QqGatewayStatus {
  readonly connected: boolean
  readonly sessionId?: string
  readonly seq: number | null
  readonly reconnectAttempts: number
  readonly bufferedCount: number
}

/** Options configuring {@link QqBotGatewaySupervisor}. */
export interface QqBotGatewaySupervisorOptions {
  readonly socketFactory?: QqGatewaySocketFactory
  readonly initialBackoffMs?: number
  readonly maxBackoffMs?: number
  readonly maxDedupSize?: number
  readonly maxHistoryPerChat?: number
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.union([z.number(), z.string()]).optional(),
})

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asStr(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function isOfficialQqApiOrigin(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'api.sgroup.qq.com' || host === 'sandbox.api.sgroup.qq.com'
  } catch (_badUrl: unknown) {
    return false
  }
}

/**
 * Single-flight access-token cache for Tencent QQ Bot v2 (`appId` + `appSecret`).
 * Exchanges tokens against `https://bots.qq.com/app/getAppAccessToken` when talking to official `api.sgroup.qq.com`,
 * or against `<baseUrl>/app/getAppAccessToken` for `api.bot.qq.com` and local stand-in test servers.
 */
export class QqBotTokenCache {
  private readonly cache = new Map<string, { readonly token: string; readonly expiresAtMs: number }>()
  private readonly inflight = new Map<string, Promise<string>>()

  /**
   * Obtain valid `Authorization: QQBot <token>` headers, refreshing 5 minutes before expiry.
   * @param context - integration call context holding `appId` and `appSecret`.
   * @param nowMs - current Unix milliseconds timestamp.
   * @returns authorized HTTP headers for QQ Bot v2 calls.
   */
  async getHeaders(context: AppContext, nowMs = Date.now()): Promise<QqBotAuthHeaders> {
    const appId = context.secret('appId')?.trim()
    const appSecret = context.secret('appSecret')?.trim()
    if (!appId || !appSecret) {
      throw new IntegrationError('Missing QQ Bot AppID or AppSecret.', 'INTEGRATION_INVALID_INPUT', {
        local: {
          en: 'Enter both your QQ Bot AppID and AppSecret to connect.',
          zh: '请填写 QQ 官方机器人的 AppID 和 AppSecret 后再连接。',
        },
      })
    }
    const key = `${context.connection.id}\0${context.connection.baseUrl}\0${appId}`
    const cached = this.cache.get(key)
    if (cached !== undefined && cached.expiresAtMs - TOKEN_REFRESH_LEAD_MS > nowMs) {
      return { authorization: `QQBot ${cached.token}`, 'x-union-appid': appId }
    }
    let pending = this.inflight.get(key)
    if (pending === undefined) {
      pending = this.fetchToken(context, appId, appSecret, nowMs).then((entry) => {
        this.cache.set(key, entry)
        return entry.token
      }).finally(() => {
        this.inflight.delete(key)
      })
      this.inflight.set(key, pending)
    }
    const token = await pending
    return { authorization: `QQBot ${token}`, 'x-union-appid': appId }
  }

  /**
   * Drop cached token(s), e.g. after a 401 response or plugin disposal.
   * @param connectionId - optional connection to invalidate; clears all entries when omitted.
   */
  clear(connectionId?: string): void {
    if (connectionId === undefined) {
      this.cache.clear()
      this.inflight.clear()
      return
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${connectionId}\0`)) this.cache.delete(key)
    }
  }

  private async fetchToken(
    context: AppContext,
    appId: string,
    appSecret: string,
    nowMs: number,
  ): Promise<{ readonly token: string; readonly expiresAtMs: number }> {
    let parsed: z.infer<typeof tokenResponseSchema>
    if (isOfficialQqApiOrigin(context.connection.baseUrl)) {
      const response = await fetch(QQ_BOT_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appId, clientSecret: appSecret }),
        signal: context.signal,
      })
      if (!response.ok) {
        throw new IntegrationError(
          `QQ Bot token exchange failed with HTTP ${response.status}`,
          'INTEGRATION_FAILED',
          {
            problem: response.status === 401 || response.status === 403 ? 'signed-out' : 'unreachable',
            local: {
              en: 'QQ Bot AppID or AppSecret was not accepted. Check both credentials on q.qq.com and try again.',
              zh: 'QQ 官方机器人 AppID 或 AppSecret 未通过校验，请在 QQ 开放平台核对后重试。',
            },
          },
        )
      }
      parsed = tokenResponseSchema.parse(await response.json())
    } else {
      parsed = await context.http.json(tokenResponseSchema, {
        path: 'app/getAppAccessToken',
        method: 'POST',
        json: { appId, clientSecret: appSecret },
      })
    }
    const ttlRaw = typeof parsed.expires_in === 'string' ? Number(parsed.expires_in) : parsed.expires_in
    const ttlSec = typeof ttlRaw === 'number' && Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : DEFAULT_TOKEN_TTL_SECONDS
    return { token: parsed.access_token, expiresAtMs: nowMs + ttlSec * 1000 }
  }
}

/**
 * Derive a 32-byte Ed25519 seed from a QQ Bot AppSecret per Tencent QQ Bot v2 webhook specification.
 * @param secret - QQ Bot AppSecret string.
 * @returns 32-byte seed Buffer.
 */
function qqEd25519Seed(secret: string): Buffer {
  let repeated = secret
  while (Buffer.byteLength(repeated, 'utf8') < 32) {
    repeated += secret
  }
  return Buffer.from(repeated, 'utf8').subarray(0, 32)
}

/** PKCS#8 ASN.1 prefix for a 32-byte raw Ed25519 private key seed. */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

/**
 * Sign a QQ Bot v2 `op: 13` webhook URL validation challenge (`event_ts + plain_token`) with Ed25519.
 * @param plainToken - `d.plain_token` from the webhook validation payload.
 * @param eventTs - `d.event_ts` from the webhook validation payload.
 * @param appSecret - QQ Bot AppSecret.
 * @returns lowercase hex-encoded 64-byte Ed25519 signature.
 */
export function signQqBotWebhookChallenge(plainToken: string, eventTs: string, appSecret: string): string {
  const key = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, qqEd25519Seed(appSecret)]),
    format: 'der',
    type: 'pkcs8',
  })
  return cryptoSign(null, Buffer.from(`${eventTs}${plainToken}`, 'utf8'), key).toString('hex')
}

/**
 * Verify an inbound Tencent QQ Bot v2 Ed25519 webhook signature (`x-signature-ed25519` + `x-signature-timestamp`).
 * @param delivery - inbound HTTP webhook delivery.
 * @param appSecret - QQ Bot AppSecret used to derive the Ed25519 public key.
 * @returns true when the signature is valid.
 */
export function verifyQqBotEd25519Webhook(delivery: WebhookDelivery, appSecret: string): boolean {
  const signatureHex = delivery.headers['x-signature-ed25519']?.trim()
  const timestamp = delivery.headers['x-signature-timestamp']?.trim()
  if (!signatureHex || !timestamp || !/^[0-9a-f]{128}$/iu.test(signatureHex) || appSecret.trim() === '') {
    return false
  }
  try {
    const priv = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, qqEd25519Seed(appSecret)]),
      format: 'der',
      type: 'pkcs8',
    })
    const pub = createPublicKey(priv)
    const message = Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.from(delivery.body)])
    return cryptoVerify(null, message, pub, Buffer.from(signatureHex, 'hex'))
  } catch (_cryptoErr: unknown) {
    return false
  }
}

/**
 * Normalize one QQ Bot v2 Gateway or Webhook dispatch (`t`, `d`) into a {@link QqBotBufferedMessage},
 * preserving quoted `message_reference` context and attachment labels (`openclaw-qqbot` / `nanobot`).
 * @param eventType - QQ Bot v2 event name (`C2C_MESSAGE_CREATE`, `GROUP_AT_MESSAGE_CREATE`, `AT_MESSAGE_CREATE`, `DIRECT_MESSAGE_CREATE`).
 * @param data - dispatch `d` object.
 * @returns normalized message, or `undefined` when the event is not an inbound user message.
 */
export function normalizeQqBotDispatch(
  eventType: string,
  data: Readonly<Record<string, unknown>>,
): QqBotBufferedMessage | undefined {
  if (
    eventType !== 'C2C_MESSAGE_CREATE'
    && eventType !== 'GROUP_AT_MESSAGE_CREATE'
    && eventType !== 'AT_MESSAGE_CREATE'
    && eventType !== 'DIRECT_MESSAGE_CREATE'
    && eventType !== 'MESSAGE_CREATE'
  ) {
    return undefined
  }
  const authorObj = asRecord(data['author']) ?? {}
  const authorId = asStr(authorObj['user_openid']) || asStr(authorObj['member_openid']) || asStr(authorObj['id']) || 'qq-user'
  const authorName = asStr(authorObj['username']) || undefined
  const isGroup = eventType === 'GROUP_AT_MESSAGE_CREATE' || typeof data['group_openid'] === 'string'
  const groupOpenId = asStr(data['group_openid'])
  const channelId = asStr(data['channel_id'])
  const chat = isGroup && groupOpenId !== '' ? `group:${groupOpenId}`
    : channelId !== '' ? `channel:${channelId}` : authorId
  const msgId = asStr(data['id'])
  if (msgId === '') return undefined

  const refObj = asRecord(data['message_reference'])
  const quotedMessageId = asStr(refObj?.['message_id']) || undefined

  const parts: string[] = []
  let messageType = 'text'
  if (quotedMessageId !== undefined) parts.push(`[引用消息 #${quotedMessageId}]`)
  const rawContent = asStr(data['content']).replace(/<@!?\d+>/gu, '').trim()
  if (rawContent !== '') parts.push(rawContent)

  const attachments = Array.isArray(data['attachments']) ? data['attachments'] : []
  for (const rawAtt of attachments) {
    const att = asRecord(rawAtt)
    if (att === undefined) continue
    const ct = asStr(att['content_type']).toLowerCase()
    const kind = ct.startsWith('image/') ? 'image'
      : ct.startsWith('audio/') ? 'voice'
        : ct.startsWith('video/') ? 'video'
          : 'file'
    if (messageType === 'text') messageType = kind
    const label = kind === 'image' ? '图片' : kind === 'voice' ? '语音' : kind === 'video' ? '视频' : '文件'
    const detail = asStr(att['filename']) || asStr(att['url'])
    parts.push(detail !== '' ? `[${label}: ${detail}]` : `[${label}]`)
  }

  const at = parseTimestampMs(data['timestamp'])
  return {
    id: msgId,
    chat,
    ...(isGroup ? { chatName: `QQ群 ${groupOpenId}` } : authorName === undefined ? {} : { chatName: authorName }),
    author: authorId,
    ...(authorName === undefined ? {} : { authorName }),
    text: parts.join(' ').trim() || '[QQ消息]',
    messageType,
    at,
    isoAt: new Date(at).toISOString(),
    group: isGroup,
    ...(quotedMessageId === undefined ? {} : { quotedMessageId }),
  }
}

interface ManagedGatewaySession {
  readonly connectionId: string
  gatewayUrl: string
  token: string
  socket?: QqGatewaySocket | undefined
  heartbeatTimer?: ReturnType<typeof setInterval> | undefined
  reconnectTimer?: ReturnType<typeof setTimeout> | undefined
  sessionId?: string | undefined
  seq: number | null
  connected: boolean
  disposed: boolean
  reconnectAttempts: number
  readonly dedupOrder: string[]
  readonly dedupSet: Set<string>
  readonly pendingEvents: AppEvent[]
  readonly chatHistory: Map<string, QqBotBufferedMessage[]>
}

/**
 * Effect-scoped supervisor managing persistent auto-reconnecting Tencent QQ Bot v2 WebSocket Gateways
 * (`op: 10 Hello`, `op: 2 Identify`, `op: 1/11 Heartbeat`, `op: 6 Resume`, `op: 7 Reconnect`, `op: 9 Invalid Session`,
 * and sliding-window `msg.id` deduplication).
 */
export class QqBotGatewaySupervisor {
  private readonly sessions = new Map<string, ManagedGatewaySession>()
  private readonly socketFactory: QqGatewaySocketFactory
  private readonly initialBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly maxDedupSize: number
  private readonly maxHistoryPerChat: number

  /**
   * Create a new QQ Bot v2 Gateway supervisor.
   * @param options - optional WebSocket factory, backoff timings, and buffer bounds.
   */
  constructor(options: QqBotGatewaySupervisorOptions = {}) {
    this.socketFactory = options.socketFactory ?? ((url: string) => {
      const ws = new WebSocket(url)
      return {
        get readyState() { return ws.readyState },
        send(data: string) { ws.send(data) },
        close(code?: number, reason?: string) { ws.close(code, reason) },
        addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void) {
          ws.addEventListener(type, listener)
        },
      }
    })
    this.initialBackoffMs = Math.max(10, options.initialBackoffMs ?? 1_000)
    this.maxBackoffMs = Math.max(this.initialBackoffMs, options.maxBackoffMs ?? 30_000)
    this.maxDedupSize = Math.max(10, options.maxDedupSize ?? 1_000)
    this.maxHistoryPerChat = Math.max(10, options.maxHistoryPerChat ?? 100)
  }

  /**
   * Ensure a persistent WebSocket Gateway session is active for `context.connection.id`, obtaining the gateway URL
   * from `GET /gateway` when not yet started.
   * @param context - integration call context.
   * @param headers - authorized `QQBot <token>` headers.
   * @returns current gateway status snapshot.
   */
  async ensureStarted(context: AppContext, headers: QqBotAuthHeaders): Promise<QqGatewayStatus> {
    const connId = context.connection.id
    const existing = this.sessions.get(connId)
    if (existing !== undefined && !existing.disposed) {
      existing.token = headers.authorization
      return this.statusOf(existing)
    }
    const gw = await context.http.json(z.object({ url: z.string().min(1) }), { path: 'gateway', headers })
    const session: ManagedGatewaySession = {
      connectionId: connId,
      gatewayUrl: gw.url,
      token: headers.authorization,
      seq: null,
      connected: false,
      disposed: false,
      reconnectAttempts: 0,
      dedupOrder: [],
      dedupSet: new Set(),
      pendingEvents: [],
      chatHistory: new Map(),
    }
    this.sessions.set(connId, session)
    this.openSocket(session)
    return this.statusOf(session)
  }

  /**
   * Drain newly received inbound QQ Bot v2 `AppEvent` entries for one connection.
   * @param connectionId - owning Orsus connection id.
   * @returns drained events in arrival order.
   */
  drainEvents(connectionId: string): readonly AppEvent[] {
    const session = this.sessions.get(connectionId)
    if (session === undefined || session.pendingEvents.length === 0) return []
    return session.pendingEvents.splice(0, session.pendingEvents.length)
  }

  /**
   * Read recent buffered messages observed on the gateway for one chat (or across all chats if `chat` is empty).
   * @param connectionId - owning Orsus connection id.
   * @param chat - target `group:<openid>`, `channel:<id>`, or user openid.
   * @param limit - maximum rows to return.
   * @returns messages newest-first.
   */
  listRecentMessages(connectionId: string, chat: string, limit: number): readonly QqBotBufferedMessage[] {
    const session = this.sessions.get(connectionId)
    if (session === undefined) return []
    const items = session.chatHistory.get(chat) ?? session.chatHistory.get(chat.replace(/^group:/u, '')) ?? []
    return [...items].reverse().slice(0, Math.max(1, limit))
  }

  /**
   * Inspect gateway state for one connection.
   * @param connectionId - owning Orsus connection id.
   * @returns gateway snapshot, or `undefined` when not started.
   */
  status(connectionId: string): QqGatewayStatus | undefined {
    const session = this.sessions.get(connectionId)
    return session === undefined ? undefined : this.statusOf(session)
  }

  /**
   * Stop and dispose one connection's gateway session.
   * @param connectionId - owning Orsus connection id.
   */
  stop(connectionId: string): void {
    const session = this.sessions.get(connectionId)
    if (session === undefined) return
    session.disposed = true
    this.clearTimers(session)
    try { session.socket?.close(1000, 'orsus-stop') } catch (_closeErr: unknown) {
      // Socket may already be closed.
    }
    this.sessions.delete(connectionId)
  }

  /** Dispose every managed gateway socket and timer (called on Cordis plugin unload). */
  disposeAll(): void {
    for (const connId of [...this.sessions.keys()]) {
      this.stop(connId)
    }
  }

  private statusOf(session: ManagedGatewaySession): QqGatewayStatus {
    return {
      connected: session.connected,
      ...(session.sessionId === undefined ? {} : { sessionId: session.sessionId }),
      seq: session.seq,
      reconnectAttempts: session.reconnectAttempts,
      bufferedCount: session.pendingEvents.length,
    }
  }

  private clearTimers(session: ManagedGatewaySession): void {
    if (session.heartbeatTimer !== undefined) {
      clearInterval(session.heartbeatTimer)
      session.heartbeatTimer = undefined
    }
    if (session.reconnectTimer !== undefined) {
      clearTimeout(session.reconnectTimer)
      session.reconnectTimer = undefined
    }
  }

  private openSocket(session: ManagedGatewaySession): void {
    if (session.disposed) return
    this.clearTimers(session)
    const socket = this.socketFactory(session.gatewayUrl)
    session.socket = socket

    socket.addEventListener('message', (rawEvent: unknown) => {
      if (session.disposed || session.socket !== socket) return
      const payloadText = typeof rawEvent === 'string'
        ? rawEvent
        : typeof asRecord(rawEvent)?.['data'] === 'string'
          ? String(asRecord(rawEvent)?.['data'])
          : ''
      if (payloadText === '') return
      let frame: Record<string, unknown> | undefined
      try {
        frame = asRecord(JSON.parse(payloadText))
      } catch (_badJson: unknown) {
        return
      }
      if (frame === undefined) return
      this.handleFrame(session, socket, frame)
    })

    socket.addEventListener('close', () => {
      if (session.disposed || session.socket !== socket) return
      session.connected = false
      if (session.heartbeatTimer !== undefined) {
        clearInterval(session.heartbeatTimer)
        session.heartbeatTimer = undefined
      }
      this.scheduleReconnect(session)
    })

    socket.addEventListener('error', () => {
      // Close event handles reconnect scheduling.
    })
  }

  private handleFrame(session: ManagedGatewaySession, socket: QqGatewaySocket, frame: Readonly<Record<string, unknown>>): void {
    const op = typeof frame['op'] === 'number' ? frame['op'] : -1
    if (typeof frame['s'] === 'number') session.seq = frame['s']

    if (op === 10) {
      const d = asRecord(frame['d'])
      const interval = typeof d?.['heartbeat_interval'] === 'number' && d['heartbeat_interval'] >= 50
        ? d['heartbeat_interval']
        : 30_000
      if (session.heartbeatTimer !== undefined) clearInterval(session.heartbeatTimer)
      session.heartbeatTimer = setInterval(() => {
        if (!session.disposed && session.socket === socket && socket.readyState === 1) {
          socket.send(JSON.stringify({ op: 1, d: session.seq }))
        }
      }, interval)
      session.heartbeatTimer.unref()

      if (session.sessionId !== undefined && session.seq !== null) {
        socket.send(JSON.stringify({
          op: 6,
          d: { token: session.token, session_id: session.sessionId, seq: session.seq },
        }))
      } else {
        socket.send(JSON.stringify({
          op: 2,
          d: { token: session.token, intents: QQ_BOT_INTENTS, shard: [0, 1] },
        }))
      }
      return
    }

    if (op === 7) {
      try { socket.close(4000, 'reconnect-requested') } catch (_err: unknown) {
        // Reconnect scheduled by close listener.
      }
      return
    }

    if (op === 9) {
      session.sessionId = undefined
      session.seq = null
      if (socket.readyState === 1) {
        socket.send(JSON.stringify({
          op: 2,
          d: { token: session.token, intents: QQ_BOT_INTENTS, shard: [0, 1] },
        }))
      }
      return
    }

    if (op === 0) {
      const eventType = asStr(frame['t'])
      const d = asRecord(frame['d']) ?? {}
      if (eventType === 'READY') {
        session.connected = true
        session.reconnectAttempts = 0
        const sid = asStr(d['session_id'])
        if (sid !== '') session.sessionId = sid
        return
      }
      if (eventType === 'RESUMED') {
        session.connected = true
        session.reconnectAttempts = 0
        return
      }
      const msg = normalizeQqBotDispatch(eventType, d)
      if (msg === undefined) return
      if (session.dedupSet.has(msg.id)) return
      session.dedupSet.add(msg.id)
      session.dedupOrder.push(msg.id)
      if (session.dedupOrder.length > this.maxDedupSize) {
        const oldest = session.dedupOrder.shift()
        if (oldest !== undefined) session.dedupSet.delete(oldest)
      }

      const history = session.chatHistory.get(msg.chat) ?? []
      history.push(msg)
      if (history.length > this.maxHistoryPerChat) history.shift()
      session.chatHistory.set(msg.chat, history)

      session.pendingEvents.push(...buildInboundEvent({
        id: `qqbot:${msg.id}`,
        chat: msg.chat,
        ...(msg.chatName === undefined ? {} : { chatName: msg.chatName }),
        author: msg.author,
        ...(msg.authorName === undefined ? {} : { authorName: msg.authorName }),
        text: msg.text,
        messageType: msg.messageType,
        at: msg.at,
        messageId: msg.id,
        group: msg.group,
      }))
    }
  }

  private scheduleReconnect(session: ManagedGatewaySession): void {
    if (session.disposed || session.reconnectTimer !== undefined) return
    const delay = Math.min(this.maxBackoffMs, this.initialBackoffMs * 2 ** session.reconnectAttempts)
    session.reconnectAttempts += 1
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = undefined
      this.openSocket(session)
    }, delay)
    session.reconnectTimer.unref()
  }
}

/** Counter generating monotonic `msg_seq` per passive `msg_id` (Tencent QQ Bot v2 rejects duplicate `msg_seq`). */
const passiveSeqByMsgId = new Map<string, number>()

function nextMsgSeq(messageId: string): number {
  const next = (passiveSeqByMsgId.get(messageId) ?? 0) + 1
  if (passiveSeqByMsgId.size > 500) {
    const firstKey = passiveSeqByMsgId.keys().next().value
    if (firstKey !== undefined) passiveSeqByMsgId.delete(firstKey)
  }
  passiveSeqByMsgId.set(messageId, next)
  return next
}

/**
 * Build a QQ Bot v2 C2C or Group message request body supporting plain text, Markdown, passive `msg_id` + monotonic
 * `msg_seq`, and quoted `message_reference`.
 * @param params - outbound message options.
 * @returns JSON body for `POST /v2/users/{openid}/messages` or `/v2/groups/{group_openid}/messages`.
 */
export function buildQqBotMessagePayload(params: {
  readonly text: string
  readonly markdown?: boolean
  readonly messageId?: string
  readonly referenceMessageId?: string
}): Record<string, unknown> {
  const payload: Record<string, unknown> = params.markdown === true
    ? { msg_type: 2, markdown: { content: params.text } }
    : { msg_type: 0, content: params.text }
  if (params.messageId !== undefined && params.messageId.trim() !== '') {
    payload['msg_id'] = params.messageId.trim()
    payload['msg_seq'] = nextMsgSeq(params.messageId.trim())
  }
  if (params.referenceMessageId !== undefined && params.referenceMessageId.trim() !== '') {
    payload['message_reference'] = { message_id: params.referenceMessageId.trim() }
  }
  return payload
}

/**
 * Upload and deliver an image, video, voice, or file media message through Tencent QQ Bot v2
 * (`POST /v2/(users|groups)/{chat}/files` followed by `msg_type: 7` media dispatch).
 * @param context - integration call context.
 * @param headers - authorized QQ Bot v2 headers.
 * @param input - target chat, media kind, public URL, optional caption, and optional passive `messageId`.
 * @returns sent message receipt ID.
 */
export async function sendQqBotMedia(
  context: AppContext,
  headers: QqBotAuthHeaders,
  input: {
    readonly chat: string
    readonly isGroup: boolean
    readonly mediaType: 'image' | 'video' | 'voice' | 'file'
    readonly url: string
    readonly caption?: string
    readonly messageId?: string
  },
): Promise<string> {
  const fileType = input.mediaType === 'image' ? 1 : input.mediaType === 'video' ? 2 : input.mediaType === 'voice' ? 3 : 4
  const cleanChat = input.chat.replace(/^(?:qq:)?(?:group|private):/u, '')
  const uploaded = await context.http.json(z.object({ file_info: z.string().min(1) }), {
    method: 'POST',
    headers,
    path: input.isGroup ? 'v2/groups/{chat}/files' : 'v2/users/{chat}/files',
    params: { chat: cleanChat },
    json: { file_type: fileType, url: input.url, srv_send_msg: false },
  })
  const sent = await context.http.json(z.object({ id: z.string().min(1) }), {
    method: 'POST',
    headers,
    path: input.isGroup ? 'v2/groups/{chat}/messages' : 'v2/users/{chat}/messages',
    params: { chat: cleanChat },
    json: {
      msg_type: 7,
      content: input.caption ?? ' ',
      media: { file_info: uploaded.file_info },
      ...(input.messageId ? { msg_id: input.messageId, msg_seq: nextMsgSeq(input.messageId) } : {}),
    },
  })
  return sent.id
}

/**
 * Recall a recently sent QQ Bot v2 message within Tencent's 2-minute recall window
 * (`DELETE /v2/(users|groups)/{chat}/messages/{messageId}`).
 * @param context - integration call context.
 * @param headers - authorized QQ Bot v2 headers.
 * @param input - target chat, group flag, and message ID to recall.
 */
export async function recallQqBotMessage(
  context: AppContext,
  headers: QqBotAuthHeaders,
  input: { readonly chat: string; readonly isGroup: boolean; readonly messageId: string },
): Promise<void> {
  const cleanChat = input.chat.replace(/^(?:qq:)?(?:group|private):/u, '')
  await context.http.send({
    method: 'DELETE',
    headers,
    path: input.isGroup ? 'v2/groups/{chat}/messages/{messageId}' : 'v2/users/{chat}/messages/{messageId}',
    params: { chat: cleanChat, messageId: input.messageId },
  })
}

/**
 * Probe common local OneBot v11 loopback ports (`3000`, `3001`, `5700`, `30000`) when a OneBot bridge is not found
 * on the configured address, returning the first responsive URL.
 * @param configuredUrl - user or default URL.
 * @param signal - cancellation signal.
 * @param probe - optional probe override for deterministic tests.
 * @returns discovered responsive OneBot base URL, or `undefined` when none responded.
 */
export async function probeLocalOneBotUrl(
  configuredUrl: string,
  signal: AbortSignal,
  probe?: (candidateUrl: string, signal: AbortSignal) => Promise<boolean>,
): Promise<string | undefined> {
  const check = probe ?? (async (candidate: string, sig: AbortSignal): Promise<boolean> => {
    try {
      const controller = new AbortController()
      const onAbort = (): void => { controller.abort() }
      sig.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => { controller.abort() }, 600)
      timer.unref()
      try {
        const res = await fetch(`${candidate}/get_status`, { method: 'GET', signal: controller.signal })
        return res.status >= 200 && res.status < 500
      } finally {
        clearTimeout(timer)
        sig.removeEventListener('abort', onAbort)
      }
    } catch (_err: unknown) {
      return false
    }
  })

  const normalized = configuredUrl.replace(/\/+$/u, '')
  const candidates = [
    normalized,
    ...COMMON_ONEBOT_PORTS.map(port => `http://127.0.0.1:${port}`).filter(url => url !== normalized),
  ]
  for (const candidate of candidates) {
    if (signal.aborted) return undefined
    if (await check(candidate, signal)) return candidate
  }
  return undefined
}
