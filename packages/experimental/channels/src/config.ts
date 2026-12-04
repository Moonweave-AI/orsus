/**
 * Deployment configuration of the channels plugin: the schemas that `cordis.yml` is checked against, the load-time
 * validation, and the `resolve()` step that applies every default.
 * @module @moonweaveai/dsh-experimental-channels/config
 */

import { credentialRef, type CredentialRef } from '@moonweaveai/dsh-credentials'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/dsh-util-time'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import { PRINCIPAL_ROLES, type PrincipalRole } from './ids.ts'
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
}

/** Deployment configuration of `@moonweaveai/dsh-experimental-channels`. */
export interface Config {
  /** Largest accepted message text in UTF-8 bytes of the serialized event data. Absent means 65536. */
  maxMessageBytes?: number | undefined
  /** Adapter settings. Absent means no adapter starts. */
  adapters?: AdaptersConfig | undefined
}

/** Config as written in `cordis.yml`. */
export type ConfigInput = Config

const principalConfig: z<PrincipalConfig> = z.object({
  externalId: z.string().required(),
  role: z.union([z.const('owner'), z.const('member'), z.const('contact'), z.const('unknown')]).required(),
})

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
}

const MAX_POLL_SECONDS = Math.floor(MAX_CLOCK_DELAY_MS / 1000)
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])
const TELEGRAM_USER_ID = /^[1-9][0-9]*$/
const MAIL_ADDRESS = /^[^\s@]+@[^\s@]+$/

const principalSchema = zod.object({
  externalId: zod.string().min(1),
  role: zod.enum(PRINCIPAL_ROLES),
}).strict()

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
  }).strict().optional(),
}).strict()

function fail(adapter: string, problem: string): never {
  throw new Error(`channels: adapters.${adapter} ${problem}`)
}

function requireField<T>(adapter: string, name: string, value: T | undefined): T {
  if (value === undefined) fail(adapter, `needs \`${name}\` when enabled`)
  return value
}

function credentialOf(adapter: string, name: string, value: string): CredentialRef {
  try {
    return credentialRef(value)
  } catch (error: unknown) {
    throw new Error(`channels: adapters.${adapter}.${name} is not a credential reference name`, { cause: error })
  }
}

function seedsOf(
  adapter: string,
  principals: readonly PrincipalConfig[] | undefined,
  valid: (externalId: string) => boolean,
  expectation: string,
): readonly PrincipalSeed[] {
  const seen = new Set<string>()
  for (const principal of principals ?? []) {
    if (!valid(principal.externalId)) fail(adapter, `principals must list ${expectation}`)
    if (seen.has(principal.externalId)) fail(adapter, 'principals list a sender twice')
    seen.add(principal.externalId)
  }
  return (principals ?? []).map(({ externalId, role }) => ({ externalId, role }))
}

function resolveApiBaseUrl(value: string | undefined): string {
  const url = URL.parse(value ?? 'https://api.telegram.org')
  if (url === null || (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)))) {
    fail('telegram', 'apiBaseUrl must be an https URL, or an http URL on a loopback host')
  }
  if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
    fail('telegram', 'apiBaseUrl must not carry credentials, a query, or a fragment')
  }
  return url.href.replace(/\/+$/, '')
}

function resolveTelegram(raw: TelegramConfig): ResolvedTelegramConfig {
  const path = requireField('telegram', 'path', raw.path)
  if (!path.startsWith('/') || path === '/' || path.endsWith('/') || path.includes('?') || path.includes('#')) {
    fail('telegram', 'path must be an absolute non-root pathname without a trailing slash, query, or fragment')
  }
  return {
    path,
    botTokenCredential: credentialOf('telegram', 'botTokenCredential', requireField('telegram', 'botTokenCredential', raw.botTokenCredential)),
    secretTokenCredential: credentialOf('telegram', 'secretTokenCredential', requireField('telegram', 'secretTokenCredential', raw.secretTokenCredential)),
    principals: seedsOf('telegram', raw.principals, id => TELEGRAM_USER_ID.test(id), 'Telegram user ids as decimal strings'),
    apiBaseUrl: resolveApiBaseUrl(raw.apiBaseUrl),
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
 * Validate the configuration and apply every default. This is the only place that defaults exist.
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
  return {
    maxMessageBytes: parsed.data.maxMessageBytes ?? 65_536,
    ...adapters?.telegram?.enabled === true ? { telegram: resolveTelegram(adapters.telegram) } : {},
    ...adapters?.email?.enabled === true ? { email: resolveEmail(adapters.email) } : {},
  }
}
