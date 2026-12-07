/**
 * QQ bot adapter: a QQ Bot open platform webhook that verifies the ed25519 request signature, answers the callback
 * validation challenge, and admits private (C2C) text messages, plus passive replies through the bot API. Both the
 * signing keys and the access-token request derive from the bot secret, which comes only from `ctx.credentials`
 * together with the app id.
 * @module @moonweaveai/cantilune-experimental-channels/qq
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/cantilune-util-time'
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

/** Dependencies of {@link createQqAdapter}. */
export interface QqAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedQqConfig
  /** Credential lookup; the app id and secret are read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the token and message requests. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout and the message sequence. */
  readonly clock: Clock
}

const tokenResponseSchema = z.object({ access_token: z.string().min(1) })
const sendResponseSchema = z.object({ id: z.string().min(1) })

/**
 * Create the QQ bot adapter.
 * @param options - settings, credentials, HTTP client, and clock.
 * @returns an adapter whose `send` posts a passive reply to the C2C message that the thread last received.
 */
export function createQqAdapter(options: QqAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  let sequence = Math.floor(clock.now().getTime() / 1000)
  return {
    id: QQ_ADAPTER_ID,
    kind: 'qq',
    maxTextLength: QQ_MAX_TEXT_LENGTH,
    describe: () => 'QQ bot',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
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
      sequence = sequence % MAX_MSG_SEQ + 1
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
        body: JSON.stringify({ content: delivery.text, msg_type: 0, msg_id: delivery.inReplyTo, msg_seq: sequence }),
      }, signal)
      const parsed = sendResponseSchema.safeParse(parseJson(response.body))
      if (response.status !== 200 || !parsed.success) {
        throw new ChannelError(`QQ message send was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
      return { messageId: `${delivery.recipient.externalId}:${parsed.data.id}` }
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
  return (request, response) => guardWebhook('qq', options.logger, response, async () => {
    requireMethod(request, response, 'POST')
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
      if (message !== undefined) await options.ingest(QQ_ADAPTER_ID, message)
    }
    respondJson(response, 200, { op: OP_CALLBACK_ACK, d: 0 })
  })
}
