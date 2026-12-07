/**
 * Telegram adapter: a Bot API webhook that checks the secret-token header, maps the sender, and admits private text
 * messages, plus `sendMessage` for approved replies. The bot token and the secret token come only from
 * `ctx.credentials`.
 * @module @moonweaveai/cantilune-experimental-channels/telegram
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { z } from 'zod'
import type { ResolvedTelegramConfig } from './config.ts'
import { ChannelError } from './errors.ts'
import { requestPlatform, requireCredential, type CredentialSource } from './platform-http.ts'
import type {
  ChannelAdapter,
  ChannelDelivery,
  ChannelHttpClient,
  ChannelLogger,
  ChannelReceipt,
  InboundChannelMessage,
} from './types.ts'
import { guardWebhook, HttpRefusal, parseJson, readBoundedBody, requireMethod, respond, secretsEqual } from './webhook-http.ts'

/** Instance name of the Telegram adapter. */
export const TELEGRAM_ADAPTER_ID = 'telegram'

/** Header in which Telegram echoes the `secret_token` given to `setWebhook`. */
const SECRET_TOKEN_HEADER = 'x-telegram-bot-api-secret-token'

/** Longest text `sendMessage` accepts, from the Bot API. */
const TELEGRAM_MAX_TEXT_LENGTH = 4096

/** Characters Telegram allows in a secret token. */
const SECRET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,256}$/

/** Dependencies of {@link createTelegramAdapter}. */
export interface TelegramAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedTelegramConfig
  /** Credential lookup; the bot token is read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the Bot API request. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout. */
  readonly clock: Clock
}

const sendResponseSchema = z.object({
  ok: z.literal(true),
  result: z.object({ message_id: z.number().int() }),
})

/**
 * Create the Telegram adapter.
 * @param options - settings, credentials, HTTP client, and clock.
 * @returns an adapter whose `send` calls Bot API `sendMessage`.
 */
export function createTelegramAdapter(options: TelegramAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  return {
    id: TELEGRAM_ADAPTER_ID,
    kind: 'telegram',
    maxTextLength: TELEGRAM_MAX_TEXT_LENGTH,
    describe: () => 'Telegram bot',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      const token = await requireCredential(credentials, config.botTokenCredential)
      const response = await requestPlatform({
        http,
        clock,
        timeoutMs: config.requestTimeoutMs,
        failure: 'Telegram sendMessage did not complete',
      }, {
        url: `${config.apiBaseUrl}/bot${token}/sendMessage`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: delivery.conversationId, text: delivery.text }),
      }, signal)
      const parsed = sendResponseSchema.safeParse(parseJson(response.body))
      if (response.status !== 200 || !parsed.success) {
        throw new ChannelError(`Telegram sendMessage was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
      }
      return { messageId: `${delivery.conversationId}:${parsed.data.result.message_id}` }
    },
  }
}

const updateSchema = z.object({
  message: z.object({
    message_id: z.number().int(),
    date: z.number().int().nonnegative(),
    text: z.string().optional(),
    from: z.object({
      id: z.number().int(),
      is_bot: z.boolean(),
      first_name: z.string().optional(),
      last_name: z.string().optional(),
      username: z.string().optional(),
    }).optional(),
    chat: z.object({ id: z.number().int(), type: z.string() }),
  }).optional(),
})

/** Dependencies of {@link createTelegramWebhook}. */
export interface TelegramWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedTelegramConfig
  /** Credential lookup; the secret token is read for each request. */
  readonly credentials: CredentialSource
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

async function requireSecretToken(options: TelegramWebhookOptions, request: IncomingMessage): Promise<void> {
  const presented = request.headersDistinct[SECRET_TOKEN_HEADER]
  const expected = await options.credentials.resolve(options.config.secretTokenCredential)
  if (expected === undefined || !SECRET_TOKEN_PATTERN.test(expected.value)) {
    throw new HttpRefusal(503, 'Telegram secret token is unavailable')
  }
  const token = presented?.length === 1 ? presented[0] : undefined
  if (token === undefined || !secretsEqual(expected.value, token)) {
    throw new HttpRefusal(401, 'invalid secret token')
  }
}

function inboundOf(body: string): InboundChannelMessage | undefined {
  const parsed = updateSchema.safeParse(parseJson(body))
  if (!parsed.success) throw new HttpRefusal(400, 'request body is not a Telegram update')
  const { message } = parsed.data
  if (message === undefined || message.chat.type !== 'private' || message.from === undefined || message.from.is_bot
    || message.text === undefined || message.text.trim() === '') {
    return undefined
  }
  const name = [message.from.first_name, message.from.last_name].filter(part => part !== undefined && part !== '').join(' ')
  const displayName = name === '' ? message.from.username : name
  return {
    messageId: `${message.chat.id}:${message.message_id}`,
    conversationId: String(message.chat.id),
    sender: { externalId: String(message.from.id), ...displayName === undefined || displayName === '' ? {} : { displayName } },
    text: message.text,
    sentAt: message.date * 1000,
  }
}

/**
 * Create the webhook handler for the route of the Telegram adapter. The secret-token header is checked before the
 * body is read. Updates that are not private text messages from a person are acknowledged and dropped, so Telegram
 * does not redeliver them.
 * @param options - settings, credentials, admission, and logger.
 * @returns a route handler that always finishes the response.
 */
export function createTelegramWebhook(
  options: TelegramWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return (request, response) => guardWebhook('telegram', options.logger, response, async () => {
    requireMethod(request, response, 'POST')
    await requireSecretToken(options, request)
    const message = inboundOf(await readBoundedBody(request, options.config.maxBodyBytes))
    if (message !== undefined) await options.ingest(TELEGRAM_ADAPTER_ID, message)
    respond(response, 200)
  })
}
