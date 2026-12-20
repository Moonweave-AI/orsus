/**
 * Deployment configuration of the channels plugin: the schemas that `cordis.yml` is checked against, the load-time
 * validation, and the `resolve()` step that applies every default.
 * @module @moonweaveai/orsus-experimental-channels/config
 */

import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import type { PrincipalRole } from './ids.ts'
import {
  credentialOf,
  fail,
  principalConfig,
  principalSchema,
  requireField,
  resolveBaseUrl,
  resolvePath,
  seedsOf,
} from './config-support.ts'
import {
  discordConfig,
  discordSchema,
  qqConfig,
  qqSchema,
  resolveDiscord,
  resolveQq,
  resolveSlack,
  resolveWechatCustomerService,
  resolveWechatOfficialAccount,
  resolveWecomWechat,
  slackConfig,
  slackSchema,
  wechatCustomerServiceConfig,
  wechatCustomerServiceSchema,
  wechatOfficialAccountConfig,
  wechatOfficialAccountSchema,
  wecomWechatConfig,
  wecomWechatSchema,
  type DiscordConfig,
  type QqConfig,
  type ResolvedDiscordConfig,
  type ResolvedQqConfig,
  type ResolvedSlackConfig,
  type ResolvedWechatCustomerServiceConfig,
  type ResolvedWechatOfficialAccountConfig,
  type ResolvedWecomWechatConfig,
  type SlackConfig,
  type WechatCustomerServiceConfig,
  type WechatOfficialAccountConfig,
  type WecomWechatConfig,
} from './config-platforms.ts'
import type { PrincipalSeed } from './service.ts'
import type { MailAccount } from './types.ts'

/** Standing that configuration assigns to one sender. */
export interface PrincipalConfig {
  /** Platform sender id: a Telegram user id, or a lowercase mail address. */
  externalId: string
  /** Standing; `owner` is assigned only here. */
  role: PrincipalRole
}

/** Settings of the Telegram adapter. */
export interface TelegramConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the webhook route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the webhook secret token that Telegram echoes in a header. Required when enabled. */
  secretTokenCredential?: string | undefined
  /** Senders with a standing above `unknown`. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Bot API base URL: `https`, or `http` on a loopback host. Absent means `https://api.telegram.org`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted webhook body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a Bot API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
}

/** One mail server of the email adapter. */
export interface MailServerConfig {
  /** Server host name. */
  host: string
  /** TCP port. */
  port: number
  /** Whether TLS starts with the connection. Absent means `true`. */
  secure?: boolean | undefined
  /** Login name. */
  user: string
  /** Credential reference holding the password. */
  passwordCredential: string
}

/** Settings of the email adapter. */
export interface EmailConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Mailbox address; replies are sent from it. Required when enabled. */
  address?: string | undefined
  /** Incoming server. Required when enabled. */
  imap?: MailServerConfig | undefined
  /** Outgoing server. Required when enabled. */
  smtp?: MailServerConfig | undefined
  /** Senders with a standing above `unknown`. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Seconds between polls. Absent means 60. */
  pollSeconds?: number | undefined
  /** Largest number of messages per poll. Absent means 20. */
  fetchLimit?: number | undefined
  /** Whether a message without a passing DKIM result is refused. Absent means `true`. */
  requireDkim?: boolean | undefined
}

/** Adapters that can start. Every adapter is off unless its `enabled` is `true`. */
export interface AdaptersConfig {
  /** The email adapter. */
  email?: EmailConfig | undefined
  /** The Telegram adapter. */
  telegram?: TelegramConfig | undefined
  /** The WeCom WeChat adapter. */
  wecomWechat?: WecomWechatConfig | undefined
  /** The WeChat Official Account adapter. */
  wechatOfficialAccount?: WechatOfficialAccountConfig | undefined
  /** The WeChat Customer Service adapter. */
  wechatCustomerService?: WechatCustomerServiceConfig | undefined
  /** The QQ bot adapter. */
  qq?: QqConfig | undefined
  /** The Slack adapter. */
  slack?: SlackConfig | undefined
  /** The Discord adapter. */
  discord?: DiscordConfig | undefined
}

/** Deployment configuration of `@moonweaveai/orsus-experimental-channels`. */
export interface Config {
  /** Largest accepted message text in UTF-8 bytes of the serialized event data. Absent means 65536. */
  maxMessageBytes?: number | undefined
  /** Adapter settings. Absent means no adapter starts. */
  adapters?: AdaptersConfig | undefined
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

const mailServerConfig: z<MailServerConfig> = z.object({
  host: z.string().required(),
  port: z.number().step(1).required(),
  secure: z.union([z.boolean(), z.const(undefined)]),
  user: z.string().required(),
  passwordCredential: z.string().role('credential-ref').required(),
})

const emailConfig: z<EmailConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  address: z.union([z.string(), z.const(undefined)]),
  imap: z.union([mailServerConfig, z.const(undefined)]),
  smtp: z.union([mailServerConfig, z.const(undefined)]),
  principals: z.union([z.array(principalConfig), z.const(undefined)]),
  pollSeconds: z.union([z.number().step(1).min(1), z.const(undefined)]),
  fetchLimit: z.union([z.number().step(1).min(1), z.const(undefined)]),
  requireDkim: z.union([z.boolean(), z.const(undefined)]),
})

const telegramConfig: z<TelegramConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: z.union([z.string(), z.const(undefined)]),
  botTokenCredential: z.union([z.string().role('credential-ref'), z.const(undefined)]),
  secretTokenCredential: z.union([z.string().role('credential-ref'), z.const(undefined)]),
  principals: z.union([z.array(principalConfig), z.const(undefined)]),
  apiBaseUrl: z.union([z.string(), z.const(undefined)]),
  maxBodyBytes: z.union([z.number().step(1).min(1), z.const(undefined)]),
  requestTimeoutMs: z.union([z.number().step(1).min(1), z.const(undefined)]),
})

const adaptersConfig: z<AdaptersConfig> = z.object({
  email: z.union([emailConfig, z.const(undefined)]),
  telegram: z.union([telegramConfig, z.const(undefined)]),
  wecomWechat: z.union([wecomWechatConfig, z.const(undefined)]),
  wechatOfficialAccount: z.union([wechatOfficialAccountConfig, z.const(undefined)]),
  wechatCustomerService: z.union([wechatCustomerServiceConfig, z.const(undefined)]),
  qq: z.union([qqConfig, z.const(undefined)]),
  slack: z.union([slackConfig, z.const(undefined)]),
  discord: z.union([discordConfig, z.const(undefined)]),
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxMessageBytes: z.union([z.number().step(1).min(1), z.const(undefined)]),
  adapters: z.union([adaptersConfig, z.const(undefined)]),
})

/** Settings of an enabled Telegram adapter after defaults. */
export interface ResolvedTelegramConfig {
  /** Webhook route path. */
  readonly path: string
  /** Credential that holds the bot token. */
  readonly botTokenCredential: CredentialRef
  /** Credential that holds the webhook secret token. */
  readonly secretTokenCredential: CredentialRef
  /** Configured standings. */
  readonly principals: readonly PrincipalSeed[]
  /** Bot API base URL without a trailing slash. */
  readonly apiBaseUrl: string
  /** Largest webhook body in bytes. */
  readonly maxBodyBytes: number
  /** Milliseconds before a Bot API request is aborted. */
  readonly requestTimeoutMs: number
}

/** Settings of an enabled email adapter after defaults. */
export interface ResolvedEmailConfig {
  /** Mailbox and servers handed to the mail transport. */
  readonly account: MailAccount
  /** Credential that holds the IMAP password. */
  readonly imapPasswordCredential: CredentialRef
  /** Credential that holds the SMTP password. */
  readonly smtpPasswordCredential: CredentialRef
  /** Configured standings. */
  readonly principals: readonly PrincipalSeed[]
  /** Seconds between polls. */
  readonly pollSeconds: number
  /** Largest number of messages per poll. */
  readonly fetchLimit: number
  /** Whether a message without a passing DKIM result is refused. */
  readonly requireDkim: boolean
}

/** Configuration after validation and defaults; an adapter is present only when it is enabled. */
export interface ResolvedChannelsConfig {
  /** Largest serialized event data in bytes. */
  readonly maxMessageBytes: number
  /** Enabled Telegram adapter, if any. */
  readonly telegram?: ResolvedTelegramConfig | undefined
  /** Enabled email adapter, if any. */
  readonly email?: ResolvedEmailConfig | undefined
  /** Enabled WeCom WeChat adapter, if any. */
  readonly wecomWechat?: ResolvedWecomWechatConfig | undefined
  /** Enabled WeChat Official Account adapter, if any. */
  readonly wechatOfficialAccount?: ResolvedWechatOfficialAccountConfig | undefined
  /** Enabled WeChat Customer Service adapter, if any. */
  readonly wechatCustomerService?: ResolvedWechatCustomerServiceConfig | undefined
  /** Enabled QQ bot adapter, if any. */
  readonly qq?: ResolvedQqConfig | undefined
  /** Enabled Slack adapter, if any. */
  readonly slack?: ResolvedSlackConfig | undefined
  /** Enabled Discord adapter, if any. */
  readonly discord?: ResolvedDiscordConfig | undefined
}

const MAX_POLL_SECONDS = Math.floor(MAX_CLOCK_DELAY_MS / 1000)
const TELEGRAM_USER_ID = /^[1-9][0-9]*$/
const MAIL_ADDRESS = /^[^\s@]+@[^\s@]+$/

const mailServerSchema = zod.object({
  host: zod.string().min(1),
  port: zod.number().int().min(1).max(65535),
  secure: zod.boolean().optional(),
  user: zod.string().min(1),
  passwordCredential: zod.string().min(1),
}).strict()

const configSchema = zod.object({
  maxMessageBytes: zod.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  adapters: zod.object({
    email: zod.object({
      enabled: zod.boolean().optional(),
      address: zod.string().optional(),
      imap: mailServerSchema.optional(),
      smtp: mailServerSchema.optional(),
      principals: zod.array(principalSchema).optional(),
      pollSeconds: zod.number().int().min(1).max(MAX_POLL_SECONDS).optional(),
      fetchLimit: zod.number().int().min(1).max(1000).optional(),
      requireDkim: zod.boolean().optional(),
    }).strict().optional(),
    telegram: zod.object({
      enabled: zod.boolean().optional(),
      path: zod.string().optional(),
      botTokenCredential: zod.string().optional(),
      secretTokenCredential: zod.string().optional(),
      principals: zod.array(principalSchema).optional(),
      apiBaseUrl: zod.string().optional(),
      maxBodyBytes: zod.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      requestTimeoutMs: zod.number().int().positive().max(MAX_CLOCK_DELAY_MS).optional(),
    }).strict().optional(),
    wecomWechat: wecomWechatSchema.optional(),
    wechatOfficialAccount: wechatOfficialAccountSchema.optional(),
    wechatCustomerService: wechatCustomerServiceSchema.optional(),
    qq: qqSchema.optional(),
    slack: slackSchema.optional(),
    discord: discordSchema.optional(),
  }).strict().optional(),
}).strict()

function resolveTelegram(raw: TelegramConfig): ResolvedTelegramConfig {
  return {
    path: resolvePath('telegram', raw.path),
    botTokenCredential: credentialOf('telegram', 'botTokenCredential', requireField('telegram', 'botTokenCredential', raw.botTokenCredential)),
    secretTokenCredential: credentialOf('telegram', 'secretTokenCredential', requireField('telegram', 'secretTokenCredential', raw.secretTokenCredential)),
    principals: seedsOf('telegram', raw.principals, id => TELEGRAM_USER_ID.test(id), 'Telegram user ids as decimal strings'),
    apiBaseUrl: resolveBaseUrl('telegram', 'apiBaseUrl', raw.apiBaseUrl ?? 'https://api.telegram.org'),
    maxBodyBytes: raw.maxBodyBytes ?? 262_144,
    requestTimeoutMs: raw.requestTimeoutMs ?? 15_000,
  }
}

function resolveEmail(raw: EmailConfig): ResolvedEmailConfig {
  const address = requireField('email', 'address', raw.address)
  if (!MAIL_ADDRESS.test(address)) fail('email', 'address must be a mail address')
  const imap = requireField('email', 'imap', raw.imap)
  const smtp = requireField('email', 'smtp', raw.smtp)
  const server = ({ host, port, secure, user }: MailServerConfig): MailAccount['imap'] => ({ host, port, secure: secure ?? true, user })
  return {
    account: { address, imap: server(imap), smtp: server(smtp) },
    imapPasswordCredential: credentialOf('email', 'imap.passwordCredential', imap.passwordCredential),
    smtpPasswordCredential: credentialOf('email', 'smtp.passwordCredential', smtp.passwordCredential),
    principals: seedsOf('email', raw.principals, id => MAIL_ADDRESS.test(id) && id === id.toLowerCase(), 'lowercase mail addresses'),
    pollSeconds: raw.pollSeconds ?? 60,
    fetchLimit: raw.fetchLimit ?? 20,
    requireDkim: raw.requireDkim ?? true,
  }
}

/**
 * Validate the configuration and apply every default. The per-adapter resolvers of the chat platforms live in
 * `config-platforms.ts` and run from here.
 * @param config - the loader's configuration.
 * @returns the settings of each enabled adapter; a disabled or absent adapter is omitted.
 * @throws Error naming the offending key when a key is unknown, a value is out of range, or an enabled adapter lacks
 * a required field, a credential reference name, a loopback or https `apiBaseUrl`, or valid sender ids.
 */
export function resolveChannelsConfig(config: Config): ResolvedChannelsConfig {
  const parsed = configSchema.safeParse(config)
  if (!parsed.success) {
    const issue = parsed.error.issues[0] as (typeof parsed.error.issues)[number]
    const where = issue.path.join('.')
    const keys = issue.code === 'unrecognized_keys' ? `unknown key ${issue.keys.map(key => `"${key}"`).join(', ')}` : issue.message
    throw new Error(`channels: ${where === '' ? '' : `\`${where}\` `}${keys}`)
  }
  const { adapters } = parsed.data
  const resolved = resolveEnabled(parsed.data.maxMessageBytes, adapters)
  const paths = new Set<string>()
  const routed = [
    ['telegram', resolved.telegram],
    ['wecomWechat', resolved.wecomWechat],
    ['wechatOfficialAccount', resolved.wechatOfficialAccount],
    ['wechatCustomerService', resolved.wechatCustomerService],
    ['qq', resolved.qq],
    ['slack', resolved.slack],
    ['discord', resolved.discord],
  ] as const
  for (const [adapter, settings] of routed) {
    if (settings === undefined) continue
    if (paths.has(settings.path)) fail(adapter, 'path is already used by another adapter')
    paths.add(settings.path)
  }
  return resolved
}

function resolveEnabled(maxMessageBytes: number | undefined, adapters: AdaptersConfig | undefined): ResolvedChannelsConfig {
  return {
    maxMessageBytes: maxMessageBytes ?? 65_536,
    ...adapters?.telegram?.enabled === true ? { telegram: resolveTelegram(adapters.telegram) } : {},
    ...adapters?.email?.enabled === true ? { email: resolveEmail(adapters.email) } : {},
    ...adapters?.wecomWechat?.enabled === true ? { wecomWechat: resolveWecomWechat(adapters.wecomWechat) } : {},
    ...adapters?.wechatOfficialAccount?.enabled === true
      ? { wechatOfficialAccount: resolveWechatOfficialAccount(adapters.wechatOfficialAccount) }
      : {},
    ...adapters?.wechatCustomerService?.enabled === true
      ? { wechatCustomerService: resolveWechatCustomerService(adapters.wechatCustomerService) }
      : {},
    ...adapters?.qq?.enabled === true ? { qq: resolveQq(adapters.qq) } : {},
    ...adapters?.slack?.enabled === true ? { slack: resolveSlack(adapters.slack) } : {},
    ...adapters?.discord?.enabled === true ? { discord: resolveDiscord(adapters.discord) } : {},
  }
}
