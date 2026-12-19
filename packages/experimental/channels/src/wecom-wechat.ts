/**
 * WeCom WeChat adapter: the callback of a WeCom self-built app (SHA-1 `msg_signature` check, AES-256-CBC decryption
 * with receive-id check, URL verification echo) and the app message API for replies. Only listed WeCom members are
 * admitted; external contacts are never reached. The corp id, agent id, app secret, Token, and EncodingAESKey come
 * only from `ctx.credentials`.
 * @module @moonweaveai/orsus-experimental-channels/wecom-wechat
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { z } from 'zod'
import type { ResolvedWecomWechatConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requestPlatform, requireCredential, type CredentialSource } from './platform-http.ts'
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
  createAsyncWebhookQueue,
  createMemoryDedupStore,
  guardWebhook,
  HttpRefusal,
  parseDecimal,
  parseJson,
  readBoundedBody,
  respond,
  secretsEqual,
  waitWithClock,
  withinReplayWindow,
  type WebhookDedupStore,
} from './webhook-http.ts'

/** Instance name of the WeCom WeChat adapter. */
export const WECOM_WECHAT_ADAPTER_ID = 'wecom-wechat'

/** Distinct WeChat platform surfaces; WeCom never substitutes for Official Account, Customer Service, or Personal WeChat. */
export type WechatSurface = 'wecom' | 'official-account' | 'customer-service' | 'personal'

/** Explicit onboarding and support status per WeChat surface. */
export const WECHAT_SURFACE_STATUS: Readonly<Record<WechatSurface, 'supported' | 'adapter-required' | 'PLATFORM_RESTRICTED'>> = {
  wecom: 'supported',
  'official-account': 'adapter-required',
  'customer-service': 'adapter-required',
  personal: 'PLATFORM_RESTRICTED',
}

/**
 * Guard WeCom onboarding so non-WeCom surfaces (especially Personal WeChat) can never reuse the WeCom adapter.
 * @param surface - requested WeChat surface.
 * @throws ChannelError `CHANNEL_ADAPTER_INVALID` for any surface other than `'wecom'`.
 */
export function assertWechatSurfaceSupported(surface: WechatSurface): void {
  if (surface === 'wecom') return
  if (surface === 'personal') {
    throw new ChannelError(
      'Personal WeChat is PLATFORM_RESTRICTED; grey automation, hooks, and borrowed cookies are forbidden',
      'CHANNEL_ADAPTER_INVALID',
    )
  }
  throw new ChannelError(
    `WeChat surface '${surface}' requires its own dedicated adapter and cannot use '${WECOM_WECHAT_ADAPTER_ID}'`,
    'CHANNEL_ADAPTER_INVALID',
  )
}

/**
 * Longest text in UTF-16 code units that stays within the 2048-byte limit of an app text message: a code unit takes
 * at most three UTF-8 bytes.
 */
const WECOM_MAX_TEXT_LENGTH = 682
const DEFAULT_MAX_PENDING_INGEST = 256
const DEFAULT_DEDUP_TTL_SECONDS = 24 * 60 * 60
const DEFAULT_DEDUP_MAX_ENTRIES = 10_000
const DEFAULT_RATE_LIMIT_RETRIES = 2
const DEFAULT_RETRY_BASE_DELAY_MS = 100
const WECOM_RATE_LIMIT_CODES = new Set([45009, 45011])

const AGENT_ID = /^[0-9]{1,12}$/

function parseWecomErrCode(body: string): number | undefined {
  const parsed = parseJson(body)
  if (typeof parsed !== 'object' || parsed === null || !('errcode' in parsed)) return undefined
  return typeof parsed.errcode === 'number' && Number.isInteger(parsed.errcode) ? parsed.errcode : undefined
}

/** Dependencies of {@link createWecomWechatAdapter}. */
export interface WecomWechatAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWecomWechatConfig
  /** Credential lookup; secrets are read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the app API requests. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout and retry backoff. */
  readonly clock: Clock
  /** Optional unbind/revocation check; returning `false` refuses outbound sends before reading credentials. */
  readonly isActive?: () => boolean
  /** Maximum retries on HTTP 429 or WeCom rate-limit codes (`45009`, `45011`); defaults to `2`. */
  readonly maxRateLimitRetries?: number
  /** Base exponential backoff delay in milliseconds for rate-limit retries; defaults to `100`. */
  readonly retryBaseDelayMs?: number
}

const tokenResponseSchema = z.object({ errcode: z.literal(0), access_token: z.string().min(1) })
const sendResponseSchema = z.object({ errcode: z.literal(0), msgid: z.string().min(1), invaliduser: z.string().optional() })

/**
 * Create the WeCom WeChat adapter.
 * @param options - settings, credentials, HTTP client, clock, and optional revocation/retry policies.
 * @returns an adapter whose `send` calls the WeCom app message API to a member.
 */
export function createWecomWechatAdapter(options: WecomWechatAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  const maxRetries = Math.max(0, options.maxRateLimitRetries ?? DEFAULT_RATE_LIMIT_RETRIES)
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS)
  const request = (failure: string) => ({ http, clock, timeoutMs: config.requestTimeoutMs, failure })
  return {
    id: WECOM_WECHAT_ADAPTER_ID,
    kind: 'wecom-wechat',
    maxTextLength: WECOM_MAX_TEXT_LENGTH,
    describe: () => 'WeCom WeChat app',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      if (options.isActive?.() === false) {
        throw new ChannelError('WeCom adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      const corpId = await requireCredential(credentials, config.corpIdCredential)
      const secret = await requireCredential(credentials, config.secretCredential)
      const agentId = await requireCredential(credentials, config.agentIdCredential)
      if (!AGENT_ID.test(agentId)) {
        throw new ChannelError(`credential '${config.agentIdCredential}' is not a numeric agent id`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
      }
      const tokenResponse = await requestPlatform(request('WeCom access token request did not complete'), {
        url: `${config.apiBaseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(secret)}`,
        method: 'GET',
        headers: {},
      }, signal)
      const token = tokenResponseSchema.safeParse(parseJson(tokenResponse.body))
      if (tokenResponse.status !== 200 || !token.success) {
        throw new ChannelError(`WeCom access token request was refused with HTTP status ${tokenResponse.status}`, 'CHANNEL_SEND_FAILED')
      }
      for (let attempt = 0; ; attempt += 1) {
        if (options.isActive?.() === false) {
          throw new ChannelError('WeCom adapter is unbound', 'CHANNEL_CREDENTIAL_UNAVAILABLE')
        }
        const response = await requestPlatform(request('WeCom message send did not complete'), {
          url: `${config.apiBaseUrl}/cgi-bin/message/send?access_token=${encodeURIComponent(token.data.access_token)}`,
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            touser: delivery.recipient.externalId,
            msgtype: 'text',
            agentid: Number(agentId),
            text: { content: delivery.text },
          }),
        }, signal)
        const parsed = sendResponseSchema.safeParse(parseJson(response.body))
        if (response.status === 200 && parsed.success && (parsed.data.invaliduser ?? '') === '') {
          return { messageId: `${delivery.recipient.externalId}:${parsed.data.msgid}` }
        }
        const errCode = parseWecomErrCode(response.body)
        const rateLimited = response.status === 429 || (errCode !== undefined && WECOM_RATE_LIMIT_CODES.has(errCode))
        if (rateLimited && attempt < maxRetries) {
          const delayMs = retryBaseDelayMs * (2 ** attempt)
          if (delayMs > 0) await waitWithClock(clock, delayMs, signal, 'WeCom message send was aborted during retry backoff')
          continue
        }
        if (rateLimited) {
          const detail = errCode === undefined ? `HTTP status ${response.status}` : `HTTP status ${response.status}, errcode ${errCode}`
          throw new ChannelError(`WeCom message send was rate limited (${detail})`, 'CHANNEL_SEND_FAILED')
        }
        throw new ChannelError(`WeCom message send was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
    },
  }
}

/** Dependencies of {@link createWecomWechatWebhook}. */
export interface WecomWechatWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWecomWechatConfig
  /** Credential lookup; secrets are read for each request. */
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
  /** Optional persistent deduplication store; defaults to a bounded clock-driven in-memory TTL store. */
  readonly dedupStore?: WebhookDedupStore
  /** Deduplication retention window in seconds; defaults to `86400`. */
  readonly dedupTtlSeconds?: number
  /** Maximum queued/in-flight async admissions before returning HTTP `503`; defaults to `256`. */
  readonly maxPendingIngest?: number
  /** Optional unbind/revocation check; returning `false` refuses verification and callbacks with HTTP `503`. */
  readonly isActive?: () => boolean
  /** Optional completion callback for async admission monitoring in hosts and tests. */
  readonly onAsyncSettled?: (result: { readonly messageId: string; readonly status: 'admitted' | 'rejected' | 'error' }) => void
}

interface CallbackSecrets {
  readonly token: string
  readonly aesKey: Buffer
  readonly corpId: string
  readonly agentId: string
}

async function loadSecrets(options: WecomWechatWebhookOptions): Promise<CallbackSecrets> {
  const { config, credentials } = options
  const [token, encodingAesKey, corpId, agentId] = await Promise.all([
    credentials.resolve(config.tokenCredential),
    credentials.resolve(config.encodingAesKeyCredential),
    credentials.resolve(config.corpIdCredential),
    credentials.resolve(config.agentIdCredential),
  ])
  const aesKey = encodingAesKey === undefined ? undefined : wecomAesKey(encodingAesKey.value)
  if (token === undefined || token.value === '' || aesKey === undefined || corpId === undefined || corpId.value === ''
    || agentId === undefined || !AGENT_ID.test(agentId.value)) {
    throw new HttpRefusal(503, 'WeCom callback credentials are unavailable')
  }
  return { token: token.value, aesKey, corpId: corpId.value, agentId: agentId.value }
}

/** Query parameters that every callback request carries. */
interface CallbackQuery {
  readonly signature: string
  readonly timestamp: string
  readonly nonce: string
  readonly echostr: string | undefined
}

function queryOf(request: IncomingMessage): CallbackQuery {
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

function verifyCallback(options: WecomWechatWebhookOptions, secrets: CallbackSecrets, query: CallbackQuery, encrypted: string): string {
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

/**
 * Read one field of the flat XML that WeCom sends. The extractor expands no entity and follows no DTD, and it reads
 * only the first element of that name.
 */
function xmlField(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))</${tag}>`).exec(xml)
  return match === null ? undefined : match[1] ?? match[2]
}

function inboundOf(xml: string, secrets: CallbackSecrets, members: ReadonlySet<string>): InboundChannelMessage | undefined {
  const sender = xmlField(xml, 'FromUserName')
  const content = xmlField(xml, 'Content')
  const messageId = xmlField(xml, 'MsgId')
  const createdAt = parseDecimal(xmlField(xml, 'CreateTime'))
  if (xmlField(xml, 'MsgType') !== 'text' || sender === undefined || !members.has(sender) || content === undefined
    || content.trim() === '' || messageId === undefined || messageId === '' || createdAt === undefined
    || xmlField(xml, 'AgentID') !== secrets.agentId) {
    return undefined
  }
  return {
    messageId,
    conversationId: sender,
    sender: { externalId: sender },
    text: content,
    sentAt: createdAt * 1000,
  }
}

/**
 * Create the callback handler for the route of the WeCom WeChat adapter. A `GET` is the URL verification: it answers
 * the decrypted `echostr`. A `POST` checks `msg_signature` over the Token, timestamp, nonce, and encrypted body, then
 * the replay window, then decrypts and checks the receive id before it reads the message. Messages that are not text
 * from a listed member for the configured agent are acknowledged and dropped, so WeCom does not redeliver them.
 * @param options - settings, credentials, clock, admission, and logger.
 * @returns a route handler that always finishes the response.
 */
export function createWecomWechatWebhook(
  options: WecomWechatWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const members = new Set(options.config.principals.map(principal => principal.externalId))
  const dedup = options.dedupStore ?? createMemoryDedupStore(DEFAULT_DEDUP_MAX_ENTRIES, options.clock)
  const dedupTtlMs = Math.max(1, options.dedupTtlSeconds ?? DEFAULT_DEDUP_TTL_SECONDS) * 1000
  const maxPending = Math.max(1, options.maxPendingIngest ?? DEFAULT_MAX_PENDING_INGEST)
  const queue = createAsyncWebhookQueue({
    label: WECOM_WECHAT_ADAPTER_ID,
    dedup,
    dedupTtlMs,
    maxPending,
    logger: options.logger,
    ingest: options.ingest,
    isActive: options.isActive,
    onAsyncSettled: options.onAsyncSettled,
  })
  return (request, response) => guardWebhook('wecom-wechat', options.logger, response, async () => {
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.setHeader('allow', 'GET, POST')
      throw new HttpRefusal(405, 'method not allowed')
    }
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeCom adapter is unbound')
    const query = queryOf(request)
    const secrets = await loadSecrets(options)
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeCom adapter is unbound')
    if (request.method === 'GET') {
      if (query.echostr === undefined) throw new HttpRefusal(400, 'callback query is incomplete')
      respond(response, 200, verifyCallback(options, secrets, query, query.echostr))
      return
    }
    const body = await readBoundedBody(request, options.config.maxBodyBytes)
    if (options.isActive?.() === false) throw new HttpRefusal(503, 'WeCom adapter is unbound')
    const encrypted = xmlField(body, 'Encrypt')
    if (encrypted === undefined) throw new HttpRefusal(400, 'request body is not a WeCom callback')
    const message = inboundOf(verifyCallback(options, secrets, query, encrypted), secrets, members)
    if (message !== undefined && !queue.enqueue(message, options.clock.now().getTime())) {
      throw new HttpRefusal(503, 'WeCom inbound queue is full')
    }
    respond(response, 200)
  })
}
