/**
 * Discord adapter: an interactions endpoint that verifies the ed25519 request signature, answers PING, and admits
 * slash-command text from people, plus bot REST replies delivered as direct messages. The bot token and the
 * application public key come only from `ctx.credentials`.
 * @module @moonweaveai/dsh-experimental-channels/discord
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { z } from 'zod'
import type { ResolvedDiscordConfig } from './config-platforms.ts'
import { ChannelError } from './errors.ts'
import { requestPlatform, requireCredential, type CredentialSource } from './platform-http.ts'
import { ed25519PublicKeyFromHex, verifyEd25519 } from './signatures.ts'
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

/** Instance name of the Discord adapter. */
export const DISCORD_ADAPTER_ID = 'discord'

/** Longest message content the Discord REST API accepts. */
const DISCORD_MAX_TEXT_LENGTH = 2000

const SIGNATURE_HEADER = 'x-signature-ed25519'
const TIMESTAMP_HEADER = 'x-signature-timestamp'

/** Discord requires bots to identify themselves in `User-Agent`. */
const USER_AGENT = 'DiscordBot (https://github.com/Moonweave-AI/cantilune, 1)'

/** Milliseconds from the Unix epoch to the first second of 2015, the Discord snowflake epoch. */
const DISCORD_EPOCH_MS = 1_420_070_400_000n

const PING = 1
const APPLICATION_COMMAND = 2
const CHANNEL_MESSAGE_WITH_SOURCE = 4
const PONG = 1
const EPHEMERAL = 64
const STRING_OPTION = 3

/** Dependencies of {@link createDiscordAdapter}. */
export interface DiscordAdapterOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedDiscordConfig
  /** Credential lookup; the bot token is read for each send and never kept. */
  readonly credentials: CredentialSource
  /** Sends the REST requests. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout. */
  readonly clock: Clock
}

const idResponseSchema = z.object({ id: z.string().min(1) })

/**
 * Create the Discord adapter.
 * @param options - settings, credentials, HTTP client, and clock.
 * @returns an adapter whose `send` opens a direct-message channel with the user and posts the text there, so a reply
 * never appears in a shared channel.
 */
export function createDiscordAdapter(options: DiscordAdapterOptions): ChannelAdapter {
  const { config, credentials, http, clock } = options
  const call = async (token: string, path: string, body: unknown, failure: string, signal: AbortSignal): Promise<string> => {
    const response = await requestPlatform({ http, clock, timeoutMs: config.requestTimeoutMs, failure: `${failure} did not complete` }, {
      url: `${config.apiBaseUrl}${path}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bot ${token}`, 'user-agent': USER_AGENT },
      body: JSON.stringify(body),
    }, signal)
    const parsed = idResponseSchema.safeParse(parseJson(response.body))
    if (response.status !== 200 && response.status !== 201 || !parsed.success) {
      throw new ChannelError(`${failure} was refused with HTTP status ${response.status}`, 'CHANNEL_SEND_FAILED')
    }
    return parsed.data.id
  }
  return {
    id: DISCORD_ADAPTER_ID,
    kind: 'discord',
    maxTextLength: DISCORD_MAX_TEXT_LENGTH,
    describe: () => 'Discord bot',
    async send(delivery: ChannelDelivery, signal: AbortSignal): Promise<ChannelReceipt> {
      const token = await requireCredential(credentials, config.botTokenCredential)
      const channelId = await call(token, '/users/@me/channels', { recipient_id: delivery.recipient.externalId }, 'Discord direct-message channel request', signal)
      const messageId = await call(token, `/channels/${encodeURIComponent(channelId)}/messages`, {
        content: delivery.text,
        allowed_mentions: { parse: [] },
      }, 'Discord message send', signal)
      return { messageId: `${delivery.recipient.externalId}:${messageId}` }
    },
  }
}

/** Dependencies of {@link createDiscordWebhook}. */
export interface DiscordWebhookOptions {
  /** Settings of the enabled adapter. */
  readonly config: ResolvedDiscordConfig
  /** Credential lookup; the public key is read for each request. */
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

interface CommandOption {
  readonly type: number
  readonly value?: unknown
  readonly options?: readonly CommandOption[] | undefined
}

const optionSchema: z.ZodType<CommandOption> = z.lazy(() => z.object({
  type: z.number().int(),
  value: z.unknown().optional(),
  options: z.array(optionSchema).optional(),
}))

const userSchema = z.object({
  id: z.string(),
  bot: z.boolean().optional(),
  username: z.string().optional(),
  global_name: z.string().nullish(),
})

const interactionSchema = z.object({
  id: z.string().regex(/^[0-9]{15,25}$/),
  type: z.number().int(),
  data: z.object({ options: z.array(optionSchema).optional() }).optional(),
  member: z.object({ user: userSchema }).optional(),
  user: userSchema.optional(),
})

function firstString(options: readonly CommandOption[] | undefined): string | undefined {
  for (const option of options ?? []) {
    if (option.type === STRING_OPTION && typeof option.value === 'string') return option.value
    const nested = firstString(option.options)
    if (nested !== undefined) return nested
  }
  return undefined
}

function inboundOf(interaction: z.infer<typeof interactionSchema>): InboundChannelMessage | undefined {
  const user = interaction.member?.user ?? interaction.user
  const text = firstString(interaction.data?.options)
  if (user === undefined || user.bot === true || text === undefined || text.trim() === '') return undefined
  const displayName = user.global_name ?? user.username
  return {
    messageId: interaction.id,
    conversationId: user.id,
    sender: { externalId: user.id, ...displayName === undefined || displayName === '' ? {} : { displayName } },
    text,
    sentAt: Number((BigInt(interaction.id) >> 22n) + DISCORD_EPOCH_MS),
  }
}

async function requireSignature(options: DiscordWebhookOptions, request: IncomingMessage, body: string, timestamp: string): Promise<void> {
  const credential = await options.credentials.resolve(options.config.publicKeyCredential)
  const publicKey = credential === undefined ? undefined : ed25519PublicKeyFromHex(credential.value)
  if (publicKey === undefined) throw new HttpRefusal(503, 'Discord public key is unavailable')
  const presented = request.headersDistinct[SIGNATURE_HEADER]
  const signature = presented?.length === 1 ? presented[0] : undefined
  if (signature === undefined || !verifyEd25519(publicKey, `${timestamp}${body}`, signature)) {
    throw new HttpRefusal(401, 'invalid request signature')
  }
}

/**
 * Create the interactions handler for the route of the Discord adapter. The signature headers and the timestamp
 * window are checked, and the ed25519 signature over the timestamp and raw body is verified, before the body is
 * parsed; a failed check answers 401 as Discord requires. PING answers PONG. A command invocation that carries a
 * text option is admitted and answered with a private acknowledgement; other interactions are acknowledged and
 * dropped.
 * @param options - settings, credentials, clock, admission, and logger.
 * @returns a route handler that always finishes the response.
 */
export function createDiscordWebhook(
  options: DiscordWebhookOptions,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return (request, response) => guardWebhook('discord', options.logger, response, async () => {
    requireMethod(request, response, 'POST')
    const timestampHeader = request.headersDistinct[TIMESTAMP_HEADER]
    const timestamp = timestampHeader?.length === 1 ? timestampHeader[0] : undefined
    const seconds = parseDecimal(timestamp)
    if (timestamp === undefined || seconds === undefined || request.headersDistinct[SIGNATURE_HEADER] === undefined) {
      throw new HttpRefusal(401, 'invalid request signature')
    }
    if (!withinReplayWindow(seconds, options.clock.now().getTime(), options.config.replayWindowSeconds)) {
      throw new HttpRefusal(401, 'timestamp is outside the replay window')
    }
    const body = await readBoundedBody(request, options.config.maxBodyBytes)
    await requireSignature(options, request, body, timestamp)
    const interaction = interactionSchema.safeParse(parseJson(body))
    if (!interaction.success) throw new HttpRefusal(400, 'request body is not a Discord interaction')
    if (interaction.data.type === PING) {
      respondJson(response, 200, { type: PONG })
      return
    }
    if (interaction.data.type !== APPLICATION_COMMAND) throw new HttpRefusal(400, 'interaction type is not supported')
    const message = inboundOf(interaction.data)
    if (message !== undefined) await options.ingest(DISCORD_ADAPTER_ID, message)
    respondJson(response, 200, {
      type: CHANNEL_MESSAGE_WITH_SOURCE,
      data: { content: options.config.acknowledgementText, flags: EPHEMERAL },
    })
  })
}
