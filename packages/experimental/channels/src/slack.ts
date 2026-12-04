/**
 * Slack adapter: an Events API endpoint that checks the v0 HMAC-SHA256 request signature and its timestamp, answers
 * `url_verification`, and admits direct messages from people, plus `chat.postMessage` for approved replies. The bot
 * token and the signing secret come only from `ctx.credentials`.
 * @module @moonweaveai/dsh-experimental-channels/slack
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { z } from 'zod'
import type { ResolvedSlackConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requestPlatform, requireCredential, type CredentialSource } from './platform-http.ts'
import { hmacSha256Hex } from './signatures.ts'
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
  respond,
  respondJson,
  secretsEqual,
  withinReplayWindow,
} from './webhook-http.ts'

/** Instance name of the Slack adapter. */
export const SLACK_ADAPTER_ID = 'slack'

/** Longest text Slack recommends for `chat.postMessage`. */
const SLACK_MAX_TEXT_LENGTH = 4000

const SIGNATURE_HEADER = 'x-slack-signature'
const TIMESTAMP_HEADER = 'x-slack-request-timestamp'

/** Dependencies of {@link createSlackAdapter}. */
export interface SlackAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedSlackConfig
  /** Credential lookup; the bot token is read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the Web API request. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout. */
  readonly clock: Clock
}

const postResponseSchema = z.object({ ok: z.literal(true), ts: z.string().min(1), channel: z.string().min(1) })

/**
 * Create the Slack adapter.
 * @param options - settings, credentials, HTTP client, and clock.
 * @returns an adapter whose `send` calls Web API `chat.postMessage`.
 */
export function createSlackAdapter(options: SlackAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  return {
    id: SLACK_ADAPTER_ID,
    kind: 'slack',
    maxTextLength: SLACK_MAX_TEXT_LENGTH,
    describe: () => 'Slack app',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      const token = await requireCredential(credentials, config.botTokenCredential)
      const response = await requestPlatform({
        http,
        clock,
        timeoutMs: config.requestTimeoutMs,
        failure: 'Slack chat.postMessage did not complete',
      }, {
        url: `${config.apiBaseUrl}/api/chat.postMessage`,
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${token}` },
        body: JSON.stringify({ channel: delivery.conversationId, text: delivery.text }),
      }, signal)
      const parsed = postResponseSchema.safeParse(parseJson(response.body))
      if (response.status !== 200 || !parsed.success) {
        throw new ChannelError(`Slack chat.postMessage was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
      return { messageId: `${parsed.data.channel}:${parsed.data.ts}` }
    },
  }
}

/** Dependencies of {@link createSlackWebhook}. */
export interface SlackWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedSlackConfig
  /** Credential lookup; the signing secret is read for each request. */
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

const payloadSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('url_verification'), challenge: z.string() }),
  z.object({
    type: z.literal('event_callback'),
    event: z.object({
      type: z.string(),
      channel_type: z.string().optional(),
      subtype: z.string().optional(),
      bot_id: z.string().optional(),
      user: z.string().optional(),
      text: z.string().optional(),
      channel: z.string().optional(),
      ts: z.string().optional(),
    }),
  }),
])

function singleHeader(request: IncomingMessage, name: string): string | undefined {
  const values = request.headersDistinct[name]
  return values?.length === 1 ? values[0] : undefined
}

async function requireSignature(options: SlackWebhookOptions, request: IncomingMessage, body: string, timestamp: string): Promise<void> {
  const secret = await options.credentials.resolve(options.config.signingSecretCredential)
  if (secret === undefined || secret.value === '') throw new HttpRefusal(503, 'Slack signing secret is unavailable')
  const presented = singleHeader(request, SIGNATURE_HEADER)
  if (presented === undefined || !secretsEqual(`v0=${hmacSha256Hex(secret.value, `v0:${timestamp}:${body}`)}`, presented)) {
    throw new HttpRefusal(401, 'invalid signature')
  }
}

function inboundOf(event: Extract<z.infer<typeof payloadSchema>, { type: 'event_callback' }>['event']): InboundChannelMessage | undefined {
  const { channel, user, text, ts } = event
  if (event.type !== 'message' || event.channel_type !== 'im' || event.subtype !== undefined || event.bot_id !== undefined
    || channel === undefined || user === undefined || text === undefined || text.trim() === '' || ts === undefined) {
    return undefined
  }
  const seconds = Number(ts)
  if (!Number.isFinite(seconds)) return undefined
  return {
    messageId: `${channel}:${ts}`,
    conversationId: channel,
    sender: { externalId: user },
    text,
    sentAt: Math.floor(seconds * 1000),
  }
}

/**
 * Create the events handler for the route of the Slack adapter. The signature headers and the timestamp window are
 * checked, and the HMAC over `v0:{timestamp}:{body}` is verified, before the body is parsed. `url_verification`
 * answers its challenge; messages other than direct messages from a person are acknowledged and dropped, so Slack
 * does not redeliver them.
 * @param options - settings, credentials, clock, admission, and logger.
 * @returns a route handler that always finishes the response.
 */
export function createSlackWebhook(
  options: SlackWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return (request, response) => guardWebhook('slack', options.logger, response, async () => {
    requireMethod(request, response, 'POST')
    const timestamp = singleHeader(request, TIMESTAMP_HEADER)
    const seconds = parseDecimal(timestamp)
    if (timestamp === undefined || seconds === undefined || singleHeader(request, SIGNATURE_HEADER) === undefined) {
      throw new HttpRefusal(401, 'invalid signature')
    }
    if (!withinReplayWindow(seconds, options.clock.now().getTime(), options.config.replayWindowSeconds)) {
      throw new HttpRefusal(401, 'timestamp is outside the replay window')
    }
    const body = await readBoundedBody(request, options.config.maxBodyBytes)
    await requireSignature(options, request, body, timestamp)
    const payload = payloadSchema.safeParse(parseJson(body))
    if (!payload.success) throw new HttpRefusal(400, 'request body is not a Slack event')
    if (payload.data.type === 'url_verification') {
      respondJson(response, 200, { challenge: payload.data.challenge })
      return
    }
    const message = inboundOf(payload.data.event)
    if (message !== undefined) await options.ingest(SLACK_ADAPTER_ID, message)
    respond(response, 200)
  })
}
