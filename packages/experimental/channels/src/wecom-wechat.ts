/**
 * WeCom WeChat adapter: the callback of a WeCom self-built app (SHA-1 `msg_signature` check, AES-256-CBC decryption
 * with receive-id check, URL verification echo) and the app message API for replies. Only listed WeCom members are
 * admitted; external contacts are never reached. The corp id, agent id, app secret, Token, and EncodingAESKey come
 * only from `ctx.credentials`.
 * @module @moonweaveai/cantilune-experimental-channels/wecom-wechat
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/cantilune-util-time'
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
  guardWebhook,
  HttpRefusal,
  parseDecimal,
  parseJson,
  readBoundedBody,
  respond,
  secretsEqual,
  withinReplayWindow,
} from './webhook-http.ts'

/** Instance name of the WeCom WeChat adapter. */
export const WECOM_WECHAT_ADAPTER_ID = 'wecom-wechat'

/**
 * Longest text in UTF-16 code units that stays within the 2048-byte limit of an app text message: a code unit takes
 * at most three UTF-8 bytes.
 */
const WECOM_MAX_TEXT_LENGTH = 682

const AGENT_ID = /^[0-9]{1,12}$/

/** Dependencies of {@link createWecomWechatAdapter}. */
export interface WecomWechatAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedWecomWechatConfig
  /** Credential lookup; secrets are read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the app API requests. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout. */
  readonly clock: Clock
}

const tokenResponseSchema = z.object({ errcode: z.literal(0), access_token: z.string().min(1) })
const sendResponseSchema = z.object({ errcode: z.literal(0), msgid: z.string().min(1), invaliduser: z.string().optional() })

/**
 * Create the WeCom WeChat adapter.
 * @param options - settings, credentials, HTTP client, and clock.
 * @returns an adapter whose `send` calls the WeCom app message API to a member.
 */
export function createWecomWechatAdapter(options: WecomWechatAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  const request = (failure: string) => ({ http, clock, timeoutMs: config.requestTimeoutMs, failure })
  return {
    id: WECOM_WECHAT_ADAPTER_ID,
    kind: 'wecom-wechat',
    maxTextLength: WECOM_MAX_TEXT_LENGTH,
    describe: () => 'WeCom WeChat app',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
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
      if (response.status !== 200 || !parsed.success || (parsed.data.invaliduser ?? '') !== '') {
        throw new ChannelError(`WeCom message send was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
      return { messageId: `${delivery.recipient.externalId}:${parsed.data.msgid}` }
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
  return (request, response) => guardWebhook('wecom-wechat', options.logger, response, async () => {
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.setHeader('allow', 'GET, POST')
      throw new HttpRefusal(405, 'method not allowed')
    }
    const query = queryOf(request)
    const secrets = await loadSecrets(options)
    if (request.method === 'GET') {
      if (query.echostr === undefined) throw new HttpRefusal(400, 'callback query is incomplete')
      respond(response, 200, verifyCallback(options, secrets, query, query.echostr))
      return
    }
    const body = await readBoundedBody(request, options.config.maxBodyBytes)
    const encrypted = xmlField(body, 'Encrypt')
    if (encrypted === undefined) throw new HttpRefusal(400, 'request body is not a WeCom callback')
    const message = inboundOf(verifyCallback(options, secrets, query, encrypted), secrets, members)
    if (message !== undefined) await options.ingest(WECOM_WECHAT_ADAPTER_ID, message)
    respond(response, 200)
  })
}
