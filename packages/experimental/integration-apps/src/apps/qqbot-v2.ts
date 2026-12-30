/**
 * Tencent QQ Bot v2: access tokens, the WebSocket gateway that receives messages, reply paths, media and recall.
 * Field names and close codes follow https://bot.q.qq.com/wiki/develop/api-v2/.
 * @module @moonweaveai/orsus-experimental-integration-apps/qqbot-v2
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { buildInboundEvent, parseTimestampMs } from './messaging-protocol.ts'

/** Official Tencent QQ Bot v2 token endpoint (`bots.qq.com`). */
export const QQ_BOT_TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'

/** Official Tencent QQ Bot v2 REST & Gateway API origin (`api.sgroup.qq.com`). */
export const QQ_BOT_API_ORIGIN = 'https://api.sgroup.qq.com'

const INTENT_DIRECT_MESSAGE = 1 << 12
const INTENT_GROUP_AND_C2C = 1 << 25
const INTENT_PUBLIC_GUILD_MESSAGES = 1 << 30

/**
 * Gateway intents, widest first. Guild direct messages need a permission that many bots lack; the gateway then closes
 * with 4014 and the supervisor asks again without them.
 */
export const QQ_BOT_INTENT_SETS = [
  INTENT_GROUP_AND_C2C | INTENT_PUBLIC_GUILD_MESSAGES | INTENT_DIRECT_MESSAGE,
  INTENT_GROUP_AND_C2C | INTENT_PUBLIC_GUILD_MESSAGES,
] as const

/** Tencent hands out a new token only in the last 60 seconds of the old one. */
const TOKEN_REFRESH_LEAD_MS = 60_000

/** Token lifetime Tencent documents, used when an answer omits `expires_in`. */
const DEFAULT_TOKEN_TTL_SECONDS = 7_200

/** Longest wait for the official token endpoint. */
const TOKEN_REQUEST_TIMEOUT_MS = 15_000

/** Shortest time without a poll after which a gateway is closed; three poll gaps apply when they are longer. */
const MIN_IDLE_STOP_MS = 900_000

/** Failed reconnects after which the connection is reported as unreachable. */
const UNREACHABLE_AFTER_ATTEMPTS = 3

/** Common loopback HTTP ports used by silent headless NapCatQQ, LLOneBot (PMHQ), and Lagrange.OneBot. */
export const COMMON_ONEBOT_PORTS = [3000, 3001, 3002, 5700, 5701, 30000] as const

const LOOPBACK_ONEBOT_ORIGIN = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/u

/** One auto-discovered local loopback OneBot v11 HTTP endpoint and its optional local access token. */
export interface LocalOneBotEndpoint {
  readonly baseUrl: string
  readonly token?: string
}

function isAllowedLoopbackOneBotOrigin(origin: string): boolean {
  const match = LOOPBACK_ONEBOT_ORIGIN.exec(origin)
  if (match?.[1] === undefined) return false
  const port = Number(match[1])
  return Number.isSafeInteger(port) && port >= 1024 && port <= 65535
}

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
  /** Set when Tencent refuses the connection and retrying cannot help. */
  readonly refused?: 'signed-out' | 'not-permitted'
}

/** Options configuring {@link QqBotGatewaySupervisor}. */
export interface QqBotGatewaySupervisorOptions {
  readonly socketFactory?: QqGatewaySocketFactory
  readonly initialBackoffMs?: number
  readonly maxBackoffMs?: number
  readonly maxDedupSize?: number
  readonly maxHistoryPerChat?: number
  readonly minIdleStopMs?: number
}

// Tencent reports a refused token request with HTTP 200 and a `code`, so both answers have one schema.
const tokenResponseSchema = z.object({
  access_token: z.string().min(1).optional(),
  expires_in: z.union([z.number(), z.string()]).optional(),
  code: z.number().optional(),
})

function tokenRefused(code: number | undefined): IntegrationError {
  if (code === 100001) {
    return new IntegrationError('QQ Bot token requests are rate limited.', 'INTEGRATION_FAILED', {
      problem: 'rate-limited',
      local: {
        en: 'QQ asked Orsus to slow down. Try again in a minute.',
        zh: 'QQ 要求放慢请求，请一分钟后再试。',
      },
    })
  }
  return new IntegrationError(`QQ Bot token exchange was refused${code === undefined ? '' : ` (code ${code})`}.`, 'INTEGRATION_FAILED', {
    problem: 'signed-out',
    local: {
      en: 'QQ did not accept the AppID or AppSecret. Copy both again from q.qq.com.',
      zh: 'QQ 没有接受 AppID 或 AppSecret，请在 QQ 开放平台（q.qq.com）重新复制。',
    },
  })
}

/**
 * Narrow an unknown value to a plain object record.
 * @param value - candidate JSON value.
 * @returns object record when non-null and non-array, otherwise `undefined`.
 */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * Coerce a JSON string or finite number into a trimmed string.
 * @param value - candidate scalar field.
 * @returns trimmed string representation, or empty string for unsupported types.
 */
export function asStr(value: unknown): string {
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
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)]),
      })
      if (response.status === 401 || response.status === 403) throw tokenRefused(undefined)
      if (!response.ok) {
        throw new IntegrationError(`QQ Bot token exchange failed with HTTP ${response.status}`, 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          local: { en: 'QQ cannot be reached right now. Try again later.', zh: '暂时连不上 QQ，请稍后再试。' },
        })
      }
      parsed = tokenResponseSchema.parse(await response.json())
    } else {
      parsed = await context.http.json(tokenResponseSchema, {
        path: 'app/getAppAccessToken',
        method: 'POST',
        json: { appId, clientSecret: appSecret },
      })
    }
    if (parsed.access_token === undefined) throw tokenRefused(parsed.code)
    const ttlRaw = typeof parsed.expires_in === 'string' ? Number(parsed.expires_in) : parsed.expires_in
    const ttlSec = typeof ttlRaw === 'number' && Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : DEFAULT_TOKEN_TTL_SECONDS
    return { token: parsed.access_token, expiresAtMs: nowMs + ttlSec * 1000 }
  }
}

/**
 * Normalize one QQ Bot v2 gateway dispatch (`t`, `d`) into a {@link QqBotBufferedMessage},
 * preserving quoted `message_reference` context and attachment labels.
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
  ) {
    return undefined
  }
  const authorObj = asRecord(data['author']) ?? {}
  const authorId = asStr(authorObj['user_openid']) || asStr(authorObj['member_openid']) || asStr(authorObj['id']) || 'qq-user'
  const authorName = asStr(authorObj['username']) || undefined
  const isGroup = eventType === 'GROUP_AT_MESSAGE_CREATE' || typeof data['group_openid'] === 'string'
  const groupOpenId = asStr(data['group_openid'])
  const channelId = asStr(data['channel_id'])
  // A guild direct message is answered through its own temporary guild, not through the channel.
  const dmGuild = eventType === 'DIRECT_MESSAGE_CREATE' ? asStr(data['guild_id']) : ''
  const chat = isGroup && groupOpenId !== '' ? `group:${groupOpenId}`
    : dmGuild !== '' ? `dm:${dmGuild}`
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
  readonly gatewayUrl: string
  /** Current `QQBot <token>` value; reconnects ask for it again because tokens expire after two hours. */
  token: () => Promise<string>
  socket?: QqGatewaySocket | undefined
  heartbeatTimer?: ReturnType<typeof setInterval> | undefined
  reconnectTimer?: ReturnType<typeof setTimeout> | undefined
  idleTimer?: ReturnType<typeof setTimeout> | undefined
  askedAt: number
  awaitingAck: boolean
  intentSet: number
  sessionId?: string | undefined
  refused?: 'signed-out' | 'not-permitted' | undefined
  seq: number | null
  connected: boolean
  disposed: boolean
  reconnectAttempts: number
  readonly dedupOrder: string[]
  readonly dedupSet: Set<string>
  readonly pendingEvents: AppEvent[]
  readonly chatHistory: Map<string, QqBotBufferedMessage[]>
}

/** A `CloseEvent` carries `code` on its prototype; a test double carries it as a field. */
function closeCodeOf(event: unknown): number {
  return typeof event === 'object' && event !== null && 'code' in event && typeof event.code === 'number' ? event.code : 0
}

/** Close codes after which the old session cannot be resumed. */
function startsNewSession(code: number): boolean {
  return code === 4006 || code === 4007 || (code >= 4900 && code <= 4913)
}

/**
 * Keeps one gateway connection per watched QQ bot: identify, heartbeat, resume, close codes, and `msg.id`
 * deduplication. A connection that is no longer polled is closed, so removing or unwatching it ends the socket.
 */
export class QqBotGatewaySupervisor {
  private readonly sessions = new Map<string, ManagedGatewaySession>()
  private readonly socketFactory: QqGatewaySocketFactory
  private readonly initialBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly maxDedupSize: number
  private readonly maxHistoryPerChat: number
  private readonly minIdleStopMs: number

  /**
   * Create a new QQ Bot v2 gateway supervisor.
   * @param options - optional WebSocket factory, backoff timings, idle stop, and buffer bounds.
   */
  constructor(options: QqBotGatewaySupervisorOptions = {}) {
    this.socketFactory = options.socketFactory ?? ((url: string) => {
      // PROXY: at merge, open this socket with `proxiedSocket(url, signal)` from @moonweaveai/orsus-http-proxy.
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
    this.minIdleStopMs = options.minIdleStopMs ?? MIN_IDLE_STOP_MS
  }

  /**
   * Make sure the gateway of `context.connection.id` is running, and keep it running until polls stop coming.
   * @param context - integration call context.
   * @param headers - obtains current authorized headers; called again on every reconnect.
   * @returns current gateway status.
   */
  async ensureStarted(context: AppContext, headers: () => Promise<QqBotAuthHeaders>): Promise<QqGatewayStatus> {
    const connId = context.connection.id
    const token = async (): Promise<string> => (await headers()).authorization
    let session = this.sessions.get(connId)
    if (session === undefined) {
      const gateway = await context.http.json(z.object({ url: z.string().min(1) }), { path: 'gateway', headers: await headers() })
      session = {
        connectionId: connId,
        gatewayUrl: gateway.url,
        token,
        askedAt: Date.now(),
        awaitingAck: false,
        intentSet: 0,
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
      this.renewLease(session)
      this.openSocket(session)
    } else {
      session.token = token
      this.renewLease(session)
    }
    return this.statusOf(session)
  }

  /**
   * Take the messages received since the last call.
   * @param connectionId - owning Orsus connection id.
   * @returns events in arrival order.
   */
  drainEvents(connectionId: string): readonly AppEvent[] {
    const session = this.sessions.get(connectionId)
    return session === undefined ? [] : session.pendingEvents.splice(0, session.pendingEvents.length)
  }

  /**
   * Read the messages received for one chat since the gateway started.
   * @param connectionId - owning Orsus connection id.
   * @param chat - `group:<openid>`, `channel:<id>`, `dm:<id>`, or a user openid.
   * @param limit - maximum rows.
   * @returns messages newest first.
   */
  listRecentMessages(connectionId: string, chat: string, limit: number): readonly QqBotBufferedMessage[] {
    const history = this.sessions.get(connectionId)?.chatHistory
    const items = history?.get(chat) ?? history?.get(chat.replace(/^private:/u, '')) ?? []
    return [...items].reverse().slice(0, Math.max(1, limit))
  }

  /**
   * Inspect gateway state for one connection.
   * @param connectionId - owning Orsus connection id.
   * @returns gateway status, or `undefined` when not running.
   */
  status(connectionId: string): QqGatewayStatus | undefined {
    const session = this.sessions.get(connectionId)
    return session === undefined ? undefined : this.statusOf(session)
  }

  /**
   * Say why the gateway of a connection is not receiving.
   * @param connectionId - owning Orsus connection id.
   * @returns the failure to report, or `undefined` while it works or is still connecting.
   */
  failure(connectionId: string): IntegrationError | undefined {
    const status = this.status(connectionId)
    if (status === undefined || status.connected) return undefined
    if (status.refused === 'signed-out') return tokenRefused(undefined)
    if (status.refused === 'not-permitted') {
      return new IntegrationError('QQ refused the gateway connection of this bot.', 'INTEGRATION_FAILED', {
        problem: 'rejected',
        local: {
          en: 'QQ does not let this bot receive messages. Check its status and permissions on q.qq.com.',
          zh: 'QQ 不允许这个机器人接收消息，请在 QQ 开放平台检查机器人状态和权限。',
        },
      })
    }
    if (status.reconnectAttempts < UNREACHABLE_AFTER_ATTEMPTS) return undefined
    return new IntegrationError('The QQ gateway cannot be reached.', 'INTEGRATION_FAILED', {
      problem: 'unreachable',
      local: {
        en: 'Orsus cannot reach QQ right now and keeps trying.',
        zh: '暂时连不上 QQ，Orsus 会继续重试。',
      },
    })
  }

  /**
   * Stop one connection's gateway.
   * @param connectionId - owning Orsus connection id.
   */
  stop(connectionId: string): void {
    const session = this.sessions.get(connectionId)
    if (session === undefined) return
    session.disposed = true
    this.clearTimers(session)
    if (session.idleTimer !== undefined) clearTimeout(session.idleTimer)
    this.closeSocket(session, 1000, 'orsus-stop')
    this.sessions.delete(connectionId)
  }

  /** Stop every gateway; called when the plugin unloads. */
  disposeAll(): void {
    for (const connId of [...this.sessions.keys()]) this.stop(connId)
  }

  private renewLease(session: ManagedGatewaySession): void {
    const now = Date.now()
    const gap = now - session.askedAt
    session.askedAt = now
    if (session.idleTimer !== undefined) clearTimeout(session.idleTimer)
    session.idleTimer = setTimeout(() => { this.stop(session.connectionId) }, Math.max(this.minIdleStopMs, 3 * gap))
    session.idleTimer.unref()
  }

  private statusOf(session: ManagedGatewaySession): QqGatewayStatus {
    return {
      connected: session.connected,
      ...(session.sessionId === undefined ? {} : { sessionId: session.sessionId }),
      ...(session.refused === undefined ? {} : { refused: session.refused }),
      seq: session.seq,
      reconnectAttempts: session.reconnectAttempts,
      bufferedCount: session.pendingEvents.length,
    }
  }

  private clearTimers(session: ManagedGatewaySession): void {
    if (session.heartbeatTimer !== undefined) clearInterval(session.heartbeatTimer)
    if (session.reconnectTimer !== undefined) clearTimeout(session.reconnectTimer)
    session.heartbeatTimer = undefined
    session.reconnectTimer = undefined
  }

  private closeSocket(session: ManagedGatewaySession, code: number, reason: string): void {
    try {
      session.socket?.close(code, reason)
    } catch (_alreadyClosed: unknown) {
      // The socket is closed already, which is what was asked.
    }
  }

  private openSocket(session: ManagedGatewaySession): void {
    if (session.disposed) return
    this.clearTimers(session)
    session.awaitingAck = false
    let socket: QqGatewaySocket
    try {
      socket = this.socketFactory(session.gatewayUrl)
    } catch (_refusedUrl: unknown) {
      // An unusable address or a runtime refusal counts as one failed attempt.
      this.scheduleReconnect(session)
      return
    }
    session.socket = socket

    socket.addEventListener('message', (rawEvent: unknown) => {
      if (session.disposed || session.socket !== socket) return
      const data = typeof rawEvent === 'string' ? rawEvent : asRecord(rawEvent)?.['data']
      if (typeof data !== 'string') return
      let frame: Record<string, unknown> | undefined
      try {
        frame = asRecord(JSON.parse(data))
      } catch (_badJson: unknown) {
        return
      }
      if (frame !== undefined) this.handleFrame(session, socket, frame)
    })
    socket.addEventListener('close', (event: unknown) => {
      if (session.disposed || session.socket !== socket) return
      this.handleClose(session, closeCodeOf(event))
    })
    socket.addEventListener('error', () => {
      // The close event that follows schedules the reconnect.
    })
  }

  private handleClose(session: ManagedGatewaySession, code: number): void {
    session.connected = false
    this.clearTimers(session)
    if (code === 4004) session.refused = 'signed-out'
    if (code === 4914 || code === 4915 || (code >= 4010 && code <= 4013)) session.refused = 'not-permitted'
    if (code === 4014) {
      if (session.intentSet + 1 < QQ_BOT_INTENT_SETS.length) session.intentSet += 1
      else session.refused = 'not-permitted'
    }
    if (session.refused !== undefined) return
    if (startsNewSession(code) || code === 4014 || code === 4001 || code === 4002) {
      session.sessionId = undefined
      session.seq = null
    }
    this.scheduleReconnect(session)
  }

  private handleFrame(session: ManagedGatewaySession, socket: QqGatewaySocket, frame: Readonly<Record<string, unknown>>): void {
    const op = typeof frame['op'] === 'number' ? frame['op'] : -1
    if (typeof frame['s'] === 'number') session.seq = frame['s']

    if (op === 10) {
      const hello = asRecord(frame['d'])?.['heartbeat_interval']
      const interval = typeof hello === 'number' && hello >= 50 ? hello : 30_000
      this.clearTimers(session)
      session.heartbeatTimer = setInterval(() => { this.beat(session, socket) }, interval)
      session.heartbeatTimer.unref()
      void this.signIn(session, socket)
      return
    }
    if (op === 1) {
      socket.send(JSON.stringify({ op: 1, d: session.seq }))
      return
    }
    if (op === 11) {
      session.awaitingAck = false
      return
    }
    if (op === 7 || op === 9) {
      if (op === 9) {
        session.sessionId = undefined
        session.seq = null
      }
      this.closeSocket(session, 4000, 'reconnect')
      return
    }
    if (op !== 0) return
    const eventType = asStr(frame['t'])
    const d = asRecord(frame['d']) ?? {}
    if (eventType === 'READY' || eventType === 'RESUMED') {
      session.connected = true
      session.reconnectAttempts = 0
      const sid = asStr(d['session_id'])
      if (sid !== '') session.sessionId = sid
      return
    }
    this.accept(session, normalizeQqBotDispatch(eventType, d))
  }

  /** Send a heartbeat; a missing acknowledgement of the previous one means the line is dead. */
  private beat(session: ManagedGatewaySession, socket: QqGatewaySocket): void {
    if (session.disposed || session.socket !== socket || socket.readyState !== 1) return
    if (session.awaitingAck) {
      // A dead line may never emit `close`, so the next socket is opened from here.
      this.closeSocket(session, 4000, 'heartbeat-lost')
      if (session.socket === socket && session.reconnectTimer === undefined) {
        session.socket = undefined
        this.handleClose(session, 0)
      }
      return
    }
    session.awaitingAck = true
    socket.send(JSON.stringify({ op: 1, d: session.seq }))
  }

  private async signIn(session: ManagedGatewaySession, socket: QqGatewaySocket): Promise<void> {
    let token: string
    try {
      token = await session.token()
    } catch (_tokenFailed: unknown) {
      // Without a token this socket is useless; the reconnect asks again.
      if (session.socket === socket) this.closeSocket(session, 4000, 'no-token')
      return
    }
    if (session.disposed || session.socket !== socket || socket.readyState !== 1) return
    socket.send(JSON.stringify(session.sessionId !== undefined && session.seq !== null
      ? { op: 6, d: { token, session_id: session.sessionId, seq: session.seq } }
      : { op: 2, d: { token, intents: QQ_BOT_INTENT_SETS[session.intentSet], shard: [0, 1] } }))
  }

  private accept(session: ManagedGatewaySession, msg: QqBotBufferedMessage | undefined): void {
    if (msg === undefined || session.dedupSet.has(msg.id)) return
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

/** `msg_seq` per replied message: Tencent rejects a repeated `msg_id` + `msg_seq` pair. */
export class QqReplySequence {
  private readonly counts = new Map<string, number>()

  /**
   * Take the next number for a reply.
   * @param messageId - message being replied to.
   * @returns 1 for the first reply, then 2 and so on.
   */
  next(messageId: string): number {
    const next = (this.counts.get(messageId) ?? 0) + 1
    const oldest = this.counts.keys().next().value
    if (this.counts.size > 500 && oldest !== undefined) this.counts.delete(oldest)
    this.counts.set(messageId, next)
    return next
  }
}

/** Where one chat's messages are posted. */
export interface QqBotRoute {
  readonly kind: 'group' | 'user' | 'channel' | 'dm'
  readonly path: string
  readonly id: string
}

/**
 * Resolve a chat id as this app reports it to Tencent's message path.
 * @param chat - `group:<openid>`, `channel:<id>`, `dm:<guild>`, `private:<openid>`, or a user openid.
 * @returns route with a `{chat}` placeholder path.
 */
export function qqBotRoute(chat: string): QqBotRoute {
  const match = /^(?:qq:)?(?:(group|private|channel|dm):)?(.*)$/u.exec(chat)
  const id = match?.[2] ?? chat
  switch (match?.[1]) {
    case 'group': return { kind: 'group', path: 'v2/groups/{chat}/messages', id }
    case 'channel': return { kind: 'channel', path: 'channels/{chat}/messages', id }
    case 'dm': return { kind: 'dm', path: 'dms/{chat}/messages', id }
    default: return { kind: 'user', path: 'v2/users/{chat}/messages', id }
  }
}

/**
 * Build the body of one outbound text message.
 * @param route - target chat.
 * @param params - text, Markdown flag, replied message with its `msg_seq`, and quoted message.
 * @returns JSON body.
 */
export function buildQqBotMessagePayload(route: QqBotRoute, params: {
  readonly text: string
  readonly markdown?: boolean
  readonly reply?: { readonly messageId: string; readonly seq: number }
  readonly referenceMessageId?: string
}): Record<string, JsonValue> {
  const guild = route.kind === 'channel' || route.kind === 'dm'
  const payload: Record<string, JsonValue> = params.markdown === true
    ? { markdown: { content: params.text } }
    : { content: params.text }
  if (!guild) payload['msg_type'] = params.markdown === true ? 2 : 0
  if (params.reply !== undefined) {
    payload['msg_id'] = params.reply.messageId
    if (!guild) payload['msg_seq'] = params.reply.seq
  }
  if (params.referenceMessageId !== undefined) payload['message_reference'] = { message_id: params.referenceMessageId }
  return payload
}

function fileRoute(chat: string): QqBotRoute {
  const route = qqBotRoute(chat)
  if (route.kind === 'group' || route.kind === 'user') return route
  throw new IntegrationError('QQ guild chats accept text only through this operation.', 'INTEGRATION_INVALID_INPUT', {
    local: {
      en: 'Files and recall work in QQ groups and private chats, not in guild channels.',
      zh: '文件发送和撤回只适用于 QQ 群和单聊，不适用于频道。',
    },
  })
}

/**
 * Upload a file by URL and send it (`POST …/files`, then `msg_type: 7`).
 * @param context - integration call context.
 * @param headers - authorized headers.
 * @param input - chat, media kind, public URL, optional caption, and replied message with its `msg_seq`.
 * @returns sent message id.
 */
export async function sendQqBotMedia(
  context: AppContext,
  headers: QqBotAuthHeaders,
  input: {
    readonly chat: string
    readonly mediaType: 'image' | 'video' | 'voice' | 'file'
    readonly url: string
    readonly caption?: string
    readonly reply?: { readonly messageId: string; readonly seq: number }
  },
): Promise<string> {
  const route = fileRoute(input.chat)
  const fileType = input.mediaType === 'image' ? 1 : input.mediaType === 'video' ? 2 : input.mediaType === 'voice' ? 3 : 4
  const uploaded = await context.http.json(z.object({ file_info: z.string().min(1) }), {
    method: 'POST',
    headers,
    path: route.kind === 'group' ? 'v2/groups/{chat}/files' : 'v2/users/{chat}/files',
    params: { chat: route.id },
    json: { file_type: fileType, url: input.url, srv_send_msg: false },
  })
  const sent = await context.http.json(z.object({ id: z.string().min(1) }), {
    method: 'POST',
    headers,
    path: route.path,
    params: { chat: route.id },
    json: {
      msg_type: 7,
      content: input.caption ?? ' ',
      media: { file_info: uploaded.file_info },
      ...(input.reply === undefined ? {} : { msg_id: input.reply.messageId, msg_seq: input.reply.seq }),
    },
  })
  return sent.id
}

/**
 * Recall the bot's own message; Tencent allows this for two minutes.
 * @param context - integration call context.
 * @param headers - authorized headers.
 * @param input - chat and message id.
 */
export async function recallQqBotMessage(
  context: AppContext,
  headers: QqBotAuthHeaders,
  input: { readonly chat: string; readonly messageId: string },
): Promise<void> {
  const route = fileRoute(input.chat)
  await context.http.send({
    method: 'DELETE',
    headers,
    path: `${route.path}/{messageId}`,
    params: { chat: route.id, messageId: input.messageId },
  })
}

/**
 * Probe common local OneBot v11 loopback ports (`3000`, `3001`, `3002`, `5700`, `5701`, `30000`) when a OneBot bridge
 * is not found on the configured address, returning the first responsive URL.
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

function isLoopbackHost(host: unknown): boolean {
  if (host === undefined || host === null || host === '') return true
  if (typeof host !== 'string') return false
  const lower = host.trim().toLowerCase()
  return lower === '' || lower === '127.0.0.1' || lower === 'localhost' || lower === '0.0.0.0' || lower === '::1' || lower === '::'
}

function parsePort(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value.trim()) : NaN
  return Number.isSafeInteger(num) && num >= 1024 && num <= 65535 ? num : undefined
}

function extractOneBotEndpointsFromConfig(parsed: unknown): LocalOneBotEndpoint[] {
  const root = asRecord(parsed)
  if (root === undefined) return []
  const found: LocalOneBotEndpoint[] = []
  const push = (portVal: unknown, tokenVal: unknown, hostVal?: unknown, enabledVal?: unknown): void => {
    if (enabledVal === false || !isLoopbackHost(hostVal)) return
    const port = parsePort(portVal)
    if (port === undefined) return
    const token = typeof tokenVal === 'string' && tokenVal.trim() !== '' ? tokenVal.trim() : undefined
    found.push({
      baseUrl: `http://127.0.0.1:${port}`,
      ...(token === undefined ? {} : { token }),
    })
  }
  const network = asRecord(root['network'])
  if (network !== undefined && Array.isArray(network['httpServers'])) {
    for (const item of network['httpServers']) {
      const srv = asRecord(item)
      if (srv !== undefined) push(srv['port'], srv['token'], srv['host'], srv['enable'])
    }
  }
  const http = asRecord(root['http'])
  if (http !== undefined) {
    push(http['port'], http['token'] ?? root['token'], http['host'], http['enable'])
  }
  const ob11 = asRecord(root['ob11'])
  if (ob11 !== undefined) {
    push(ob11['httpPort'], ob11['token'] ?? root['token'], ob11['httpHost'], ob11['enableHttp'])
    if (Array.isArray(ob11['connect'])) {
      for (const item of ob11['connect']) {
        const conn = asRecord(item)
        if (conn !== undefined && conn['type'] === 'http' && conn['enable'] !== false) {
          push(conn['port'], conn['token'] ?? ob11['token'] ?? root['token'], conn['host'], conn['enable'])
        }
      }
    }
  }
  if (Array.isArray(root['Implementations'])) {
    for (const item of root['Implementations']) {
      const impl = asRecord(item)
      if (impl !== undefined && impl['Type'] === 'Http') {
        push(impl['Port'], impl['AccessToken'] ?? root['AccessToken'], impl['Host'])
      }
    }
  }
  return found
}

async function expandSubdirs(parentDir: string, namePrefix?: string): Promise<string[]> {
  let entries: { readonly name: string; isDirectory(): boolean }[]
  try {
    entries = await readdir(parentDir, { withFileTypes: true })
  } catch (_err: unknown) {
    // Parent directory absent or inaccessible on this computer.
    return []
  }
  const prefix = namePrefix?.toLowerCase()
  const out: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (prefix !== undefined && !entry.name.toLowerCase().startsWith(prefix)) continue
    const child = join(parentDir, entry.name)
    out.push(child, join(child, 'config'), join(child, 'data'))
  }
  return out
}

/**
 * Scan standard local NapCat, LLOneBot, and Lagrange config directories to auto-discover loopback HTTP ports and
 * access tokens, so users never have to hunt for generated local OneBot tokens.
 * @param osHome - user home directory (defaults to `os.homedir()`).
 * @param platform - target OS platform (defaults to `process.platform`).
 * @param env - environment variables for resolving platform and Orsus data directories (defaults to `process.env`).
 * @returns deduplicated local loopback endpoints in discovery order.
 */
export async function discoverLocalOneBotEndpoints(
  osHome: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<readonly LocalOneBotEndpoint[]> {
  const winAppData = env['APPDATA']?.trim() || join(osHome, 'AppData', 'Roaming')
  const winLocalAppData = env['LOCALAPPDATA']?.trim() || join(osHome, 'AppData', 'Local')
  const orsusHome = env['ORSUS_HOME']?.trim()

  const wildcardParents: string[] = [
    ...(orsusHome ? [join(orsusHome, 'messages', 'qq-provider')] : []),
    join(osHome, '.orsus', 'messages', 'qq-provider'),
    ...(platform === 'win32' ? [join(winAppData, 'Orsus', 'qq-provider')] : []),
  ]
  const providerDirs = (await Promise.all([
    ...wildcardParents.map(parent => expandSubdirs(parent)),
    ...(platform === 'win32' ? [expandSubdirs(winLocalAppData, 'lagrange')] : []),
  ])).flat()

  const baseDirs = platform === 'darwin'
    ? [
      join(osHome, 'Library', 'Application Support', 'QQ', 'NapCat', 'config'),
      join(osHome, 'Library', 'Containers', 'com.tencent.qq', 'Data', 'Library', 'Application Support', 'QQ', 'NapCat', 'config'),
      join(osHome, 'Library', 'Application Support', 'QQ', 'LLOneBot'),
    ]
    : platform === 'win32'
      ? [
        join(winAppData, 'QQ', 'NapCat', 'config'),
        join(winAppData, 'QQ', 'LLOneBot'),
        join(winAppData, 'LLOneBot'),
        join(osHome, 'AppData', 'Roaming', 'QQ', 'NapCat', 'config'),
        join(osHome, 'AppData', 'Roaming', 'QQ', 'LLOneBot'),
      ]
      : [
        join(osHome, '.config', 'QQ', 'NapCat', 'config'),
        join(osHome, '.config', 'QQ', 'LLOneBot'),
      ]
  const dirs = [...new Set([...baseDirs, ...providerDirs])]

  const byOrigin = new Map<string, LocalOneBotEndpoint>()
  let inspectedFiles = 0
  for (const dir of dirs) {
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch (_err: unknown) {
      // Directory absent or inaccessible on this computer.
      continue
    }
    const matching = entries.filter((name) => {
      const lower = name.toLowerCase()
      return /^(?:onebot11_|config_).+\.json$/iu.test(name)
        || lower === 'onebot11.json'
        || lower === 'config.json'
        || lower === 'appsettings.json'
        || lower === 'default_config.json'
    }).sort()
    for (const name of matching) {
      if (inspectedFiles >= 32) break
      inspectedFiles += 1
      const fullPath = join(dir, name)
      try {
        const info = await stat(fullPath)
        if (!info.isFile() || info.size > 262_144) continue
        const raw = await readFile(fullPath, 'utf8')
        const parsed: unknown = JSON.parse(raw)
        for (const ep of extractOneBotEndpointsFromConfig(parsed)) {
          const existing = byOrigin.get(ep.baseUrl)
          if (existing === undefined || (existing.token === undefined && ep.token !== undefined)) {
            byOrigin.set(ep.baseUrl, ep)
          }
        }
      } catch (_err: unknown) {
        // Ignore malformed or unreadable config file and continue scanning.
      }
    }
  }
  return [...byOrigin.values()]
}

/**
 * Probe active local loopback OneBot v11 bridges (auto-discovered NapCat/LLOneBot configs + common ports), returning
 * the first responsive endpoint together with its login info and auto-discovered token.
 * @param options - optional preferred URL, explicit token override, cancellation signal, home directory, and fetch double.
 * @returns active loopback OneBot endpoint or `undefined` when no local bridge is running.
 */
export async function probeActiveLocalOneBot(options?: {
  readonly expectedUserId?: string | undefined
  readonly preferredUrl?: string | undefined
  readonly explicitToken?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly osHome?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<(LocalOneBotEndpoint & { readonly userId?: string; readonly nickname?: string }) | undefined> {
  const signal = options?.signal
  const fetchImpl = options?.fetchImpl ?? fetch
  const explicitToken = options?.explicitToken?.trim() || undefined
  const discovered = await discoverLocalOneBotEndpoints(options?.osHome, options?.platform, options?.env)
  const seen = new Set<string>()
  const candidates: LocalOneBotEndpoint[] = []
  const addCandidate = (baseUrl: string, token?: string): void => {
    const origin = baseUrl.replace(/\/+$/u, '').replace(/^http:\/\/localhost:/u, 'http://127.0.0.1:')
    if (!isAllowedLoopbackOneBotOrigin(origin) || seen.has(origin)) return
    seen.add(origin)
    const effectiveToken = explicitToken ?? token
    candidates.push({ baseUrl: origin, ...(effectiveToken === undefined ? {} : { token: effectiveToken }) })
  }
  for (const ep of discovered) addCandidate(ep.baseUrl, ep.token)
  if (options?.preferredUrl !== undefined) addCandidate(options.preferredUrl, explicitToken)
  for (const port of COMMON_ONEBOT_PORTS) addCandidate(`http://127.0.0.1:${port}`, explicitToken)

  for (const candidate of candidates) {
    if (signal?.aborted === true) return undefined
    const controller = new AbortController()
    const onAbort = (): void => { controller.abort() }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => { controller.abort() }, 1200)
    timer.unref()
    try {
      const headers: Record<string, string> = {}
      if (candidate.token !== undefined) headers['authorization'] = `Bearer ${candidate.token}`
      const res = await fetchImpl(`${candidate.baseUrl}/get_login_info`, { method: 'GET', headers, redirect: 'error', signal: controller.signal })
      if (!res.ok) continue
      const parsed: unknown = JSON.parse((await res.text()).trim() || '{}')
      const env = asRecord(parsed)
      if (env === undefined) continue
      if (env['status'] === 'ok' || env['retcode'] === 0) {
        const data = asRecord(env['data'])
        const rawUid = data?.['user_id']
        const uid = typeof rawUid === 'string' || typeof rawUid === 'number' ? String(rawUid) : undefined
        if (!uid || !/^[1-9]\d{4,15}$/u.test(uid) || (options?.expectedUserId && uid !== options.expectedUserId)) continue
        const nick = typeof data?.['nickname'] === 'string' && data['nickname'].trim() !== '' ? data['nickname'].trim() : undefined
        return {
          ...candidate,
          userId: uid,
          ...(nick === undefined ? {} : { nickname: nick }),
        }
      }
    } catch (_err: unknown) {
      // Unreachable port or non-OneBot service; try the next loopback port.
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
  return undefined
}

/**
 * Send one OneBot v11 JSON request directly to a discovered loopback bridge port on `127.0.0.1`.
 * Only `http://127.0.0.1:<port>` (`1024..65535`) origins are accepted so arbitrary hosts can never be reached.
 * @param discoveredBaseUrl - loopback origin returned by {@link probeLocalOneBotUrl} or {@link probeActiveLocalOneBot}.
 * @param action - OneBot v11 action path (e.g. `get_login_info`, `get_group_list`).
 * @param params - optional JSON parameters for POST; omitted for GET.
 * @param token - optional OneBot Bearer access token.
 * @param signal - cancellation signal.
 * @param fetchImpl - optional fetch override for deterministic tests.
 * @returns parsed JSON response body.
 */
export async function callDiscoveredLoopbackOneBot(
  discoveredBaseUrl: string,
  action: string,
  params: Readonly<Record<string, JsonValue>> | undefined,
  token: string | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  signal.throwIfAborted()
  const origin = discoveredBaseUrl.replace(/\/+$/u, '')
  if (!isAllowedLoopbackOneBotOrigin(origin)) {
    throw new IntegrationError('Refused non-loopback OneBot discovery target.', 'INTEGRATION_INVALID_INPUT')
  }
  const cleanAction = action.replace(/^\/+/u, '')
  const headers: Record<string, string> = {}
  if (params !== undefined) headers['content-type'] = 'application/json'
  if (token !== undefined && token.trim() !== '') headers['authorization'] = `Bearer ${token.trim()}`
  const controller = new AbortController()
  const onAbort = (): void => { controller.abort() }
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => { controller.abort() }, 10_000)
  timer.unref()
  try {
    const res = await fetchImpl(`${origin}/${cleanAction}`, {
      redirect: 'error',
      method: params === undefined ? 'GET' : 'POST',
      headers,
      ...(params === undefined ? {} : { body: JSON.stringify(params) }),
      signal: controller.signal,
    })
    if (res.status === 401 || res.status === 403) {
      throw new IntegrationError(`OneBot action ${cleanAction} rejected credentials (${res.status})`, 'INTEGRATION_FAILED', {
        problem: 'signed-out',
      })
    }
    if (!res.ok) {
      throw new IntegrationError(`OneBot action ${cleanAction} returned HTTP ${res.status}`, 'INTEGRATION_FAILED', {
        problem: res.status >= 500 ? 'server-error' : 'rejected',
      })
    }
    const text = (await res.text()).trim()
    if (text === '') return {}
    try {
      const parsed: unknown = JSON.parse(text)
      return parsed
    } catch (cause: unknown) {
      throw new IntegrationError(`Invalid JSON from local OneBot action ${cleanAction}`, 'INTEGRATION_BAD_ANSWER', { cause })
    }
  } catch (error: unknown) {
    if (error instanceof IntegrationError) throw error
    throw new IntegrationError(`Could not reach local OneBot bridge at ${origin}`, 'INTEGRATION_FAILED', {
      problem: 'unreachable',
      cause: error,
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}
