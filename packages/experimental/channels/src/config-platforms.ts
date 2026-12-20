/**
 * Configuration of the WeCom WeChat, QQ, Slack, and Discord adapters: the `cordis.yml` schemas, the load-time
 * validation schemas, and the `resolve()` step that applies each default.
 * @module @moonweaveai/orsus-experimental-channels/config-platforms
 */

import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import { z as zod } from 'zod'
import type { PrincipalConfig } from './config.ts'
import { credentialOf, fail, principalConfig, principalSchema, requireField, resolveBaseUrl, resolvePath, seedsOf } from './config-support.ts'
import type { PrincipalSeed } from './service.ts'

/** Settings of the WeCom WeChat adapter: a WeCom self-built app that reaches members through the WeChat plugin. */
export interface WecomWechatConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the corp id. Required when enabled. */
  corpIdCredential?: string | undefined
  /** Credential reference holding the numeric agent id of the app. Required when enabled. */
  agentIdCredential?: string | undefined
  /** Credential reference holding the app secret. Required when enabled. */
  secretCredential?: string | undefined
  /** Credential reference holding the callback Token. Required when enabled. */
  tokenCredential?: string | undefined
  /** Credential reference holding the callback EncodingAESKey. Required when enabled. */
  encodingAesKeyCredential?: string | undefined
  /** Members that may write to the app: WeCom user ids with the role `owner` or `member`. Absent means nobody. */
  principals?: PrincipalConfig[] | undefined
  /** WeCom API base URL: `https`, or `http` on a loopback host. Absent means `https://qyapi.weixin.qq.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a WeCom API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the callback timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the QQ bot adapter (QQ Bot open platform webhook). */
export interface QqConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot app id. Required when enabled. */
  appIdCredential?: string | undefined
  /** Credential reference holding the bot secret; it derives the signing keys. Required when enabled. */
  appSecretCredential?: string | undefined
  /** Senders with a standing above `unknown`: QQ user openids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** QQ bot API base URL: `https`, or `http` on a loopback host. Absent means `https://api.sgroup.qq.com`. */
  apiBaseUrl?: string | undefined
  /** URL that issues access tokens. Absent means `https://bots.qq.com/app/getAppAccessToken`. */
  tokenUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before an API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the Slack adapter (Events API). */
export interface SlackConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the events route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the signing secret. Required when enabled. */
  signingSecretCredential?: string | undefined
  /** Senders with a standing above `unknown`: Slack member ids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Slack Web API base URL: `https`, or `http` on a loopback host. Absent means `https://slack.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted request body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a Web API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the Discord adapter (interactions endpoint). */
export interface DiscordConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the interactions route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the bot token. Required when enabled. */
  botTokenCredential?: string | undefined
  /** Credential reference holding the application public key as 64 hex characters. Required when enabled. */
  publicKeyCredential?: string | undefined
  /** Senders with a standing above `unknown`: Discord user ids. Absent means none: nobody is the owner. */
  principals?: PrincipalConfig[] | undefined
  /** Discord REST API base URL: `https`, or `http` on a loopback host. Absent means `https://discord.com/api/v10`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted request body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a REST request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the signed timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
  /** Text of the private acknowledgement shown to a user who invoked the command. Absent means `Received.`. */
  acknowledgementText?: string | undefined
}

/** Settings of the WeChat Official Account (公众号) callback and custom-message adapter. */
export interface WechatOfficialAccountConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the Official Account AppID. Required when enabled. */
  appIdCredential?: string | undefined
  /** Credential reference holding the Official Account AppSecret. Required when enabled. */
  appSecretCredential?: string | undefined
  /** Credential reference holding the callback Token. Required when enabled. */
  tokenCredential?: string | undefined
  /** Credential reference holding the callback EncodingAESKey. Required when `requireEncrypted` is `true` (default). */
  encodingAesKeyCredential?: string | undefined
  /** Require AES-256-CBC encrypted POST callbacks (`encrypt_type=aes`). Absent means `true`. */
  requireEncrypted?: boolean | undefined
  /** Allowlisted Official Account user OpenIDs. Absent means nobody is admitted. */
  principals?: PrincipalConfig[] | undefined
  /** Official Account API base URL: `https`, or `http` on a loopback host. Absent means `https://api.weixin.qq.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before an API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the callback timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
}

/** Settings of the WeChat Customer Service (微信客服, via WeCom Kf APIs) adapter. */
export interface WechatCustomerServiceConfig {
  /** Whether the adapter starts. Absent means `false`. */
  enabled?: boolean | undefined
  /** Exact absolute path of the callback route on the web server. Required when enabled. */
  path?: string | undefined
  /** Credential reference holding the corp id. Required when enabled. */
  corpIdCredential?: string | undefined
  /** Credential reference holding the WeChat Customer Service app secret. Required when enabled. */
  secretCredential?: string | undefined
  /** Credential reference holding the callback Token. Required when enabled. */
  tokenCredential?: string | undefined
  /** Credential reference holding the callback EncodingAESKey. Required when enabled. */
  encodingAesKeyCredential?: string | undefined
  /** Optional single `open_kfid` accepted by this adapter instance. */
  openKfid?: string | undefined
  /** Allowlisted external customer user ids (`external_userid`). Absent means nobody is admitted. */
  principals?: PrincipalConfig[] | undefined
  /** WeCom Kf API base URL: `https`, or `http` on a loopback host. Absent means `https://qyapi.weixin.qq.com`. */
  apiBaseUrl?: string | undefined
  /** Largest accepted callback body in bytes. Absent means 262144. */
  maxBodyBytes?: number | undefined
  /** Milliseconds before a Kf API request is aborted. Absent means 15000. */
  requestTimeoutMs?: number | undefined
  /** Largest accepted difference in seconds between the callback timestamp and the clock. Absent means 300. */
  replayWindowSeconds?: number | undefined
  /** Messages requested per `sync_msg` call (1 to 1000). Absent means 100. */
  syncPageLimit?: number | undefined
  /** Maximum `sync_msg` pages pulled per callback trigger (1 to 100). Absent means 20. */
  maxSyncPages?: number | undefined
}

const credentialField = z.union([z.string().role('credential-ref'), z.const(undefined)])
const optionalPositive = z.union([z.number().step(1).min(1), z.const(undefined)])
const optionalPrincipals = z.union([z.array(principalConfig), z.const(undefined)])
const optionalString = z.union([z.string(), z.const(undefined)])

/** `cordis.yml` schema of the WeCom WeChat adapter. */
export const wecomWechatConfig: z<WecomWechatConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  corpIdCredential: credentialField,
  agentIdCredential: credentialField,
  secretCredential: credentialField,
  tokenCredential: credentialField,
  encodingAesKeyCredential: credentialField,
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
})

/** `cordis.yml` schema of the QQ bot adapter. */
export const qqConfig: z<QqConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  appIdCredential: credentialField,
  appSecretCredential: credentialField,
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  tokenUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
})

/** `cordis.yml` schema of the Slack adapter. */
export const slackConfig: z<SlackConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  botTokenCredential: credentialField,
  signingSecretCredential: credentialField,
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
})

/** `cordis.yml` schema of the Discord adapter. */
export const discordConfig: z<DiscordConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  botTokenCredential: credentialField,
  publicKeyCredential: credentialField,
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
  acknowledgementText: optionalString,
})

/** `cordis.yml` schema of the WeChat Official Account adapter. */
export const wechatOfficialAccountConfig: z<WechatOfficialAccountConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  appIdCredential: credentialField,
  appSecretCredential: credentialField,
  tokenCredential: credentialField,
  encodingAesKeyCredential: credentialField,
  requireEncrypted: z.union([z.boolean(), z.const(undefined)]),
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
})

/** `cordis.yml` schema of the WeChat Customer Service adapter. */
export const wechatCustomerServiceConfig: z<WechatCustomerServiceConfig> = z.object({
  enabled: z.union([z.boolean(), z.const(undefined)]),
  path: optionalString,
  corpIdCredential: credentialField,
  secretCredential: credentialField,
  tokenCredential: credentialField,
  encodingAesKeyCredential: credentialField,
  openKfid: optionalString,
  principals: optionalPrincipals,
  apiBaseUrl: optionalString,
  maxBodyBytes: optionalPositive,
  requestTimeoutMs: optionalPositive,
  replayWindowSeconds: optionalPositive,
  syncPageLimit: optionalPositive,
  maxSyncPages: optionalPositive,
})

const bodyBytes = zod.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
const timeoutMs = zod.number().int().positive().max(MAX_CLOCK_DELAY_MS).optional()
const windowSeconds = zod.number().int().positive().max(Math.floor(MAX_CLOCK_DELAY_MS / 1000)).optional()

/** Load-time validation schema of the WeCom WeChat adapter. */
export const wecomWechatSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  corpIdCredential: zod.string().optional(),
  agentIdCredential: zod.string().optional(),
  secretCredential: zod.string().optional(),
  tokenCredential: zod.string().optional(),
  encodingAesKeyCredential: zod.string().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
}).strict()

/** Load-time validation schema of the QQ bot adapter. */
export const qqSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  appIdCredential: zod.string().optional(),
  appSecretCredential: zod.string().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  tokenUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
}).strict()

/** Load-time validation schema of the Slack adapter. */
export const slackSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  botTokenCredential: zod.string().optional(),
  signingSecretCredential: zod.string().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
}).strict()

/** Load-time validation schema of the Discord adapter. */
export const discordSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  botTokenCredential: zod.string().optional(),
  publicKeyCredential: zod.string().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
  acknowledgementText: zod.string().optional(),
}).strict()

/** Load-time validation schema of the WeChat Official Account adapter. */
export const wechatOfficialAccountSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  appIdCredential: zod.string().optional(),
  appSecretCredential: zod.string().optional(),
  tokenCredential: zod.string().optional(),
  encodingAesKeyCredential: zod.string().optional(),
  requireEncrypted: zod.boolean().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
}).strict()

/** Load-time validation schema of the WeChat Customer Service adapter. */
export const wechatCustomerServiceSchema = zod.object({
  enabled: zod.boolean().optional(),
  path: zod.string().optional(),
  corpIdCredential: zod.string().optional(),
  secretCredential: zod.string().optional(),
  tokenCredential: zod.string().optional(),
  encodingAesKeyCredential: zod.string().optional(),
  openKfid: zod.string().optional(),
  principals: zod.array(principalSchema).optional(),
  apiBaseUrl: zod.string().optional(),
  maxBodyBytes: bodyBytes,
  requestTimeoutMs: timeoutMs,
  replayWindowSeconds: windowSeconds,
  syncPageLimit: zod.number().int().min(1).max(1000).optional(),
  maxSyncPages: zod.number().int().min(1).max(100).optional(),
}).strict()

/** Settings every webhook adapter resolves. */
export interface ResolvedWebhookConfig {
  /** Callback route path. */
  readonly path: string
  /** Configured standings. */
  readonly principals: readonly PrincipalSeed[]
  /** Platform API base URL without a trailing slash. */
  readonly apiBaseUrl: string
  /** Largest callback body in bytes. */
  readonly maxBodyBytes: number
  /** Milliseconds before a platform API request is aborted. */
  readonly requestTimeoutMs: number
  /** Largest accepted difference in seconds between a signed timestamp and the clock. */
  readonly replayWindowSeconds: number
}

/** Settings of an enabled WeCom WeChat adapter after defaults. */
export interface ResolvedWecomWechatConfig extends ResolvedWebhookConfig {
  /** Credential that holds the corp id. */
  readonly corpIdCredential: CredentialRef
  /** Credential that holds the agent id. */
  readonly agentIdCredential: CredentialRef
  /** Credential that holds the app secret. */
  readonly secretCredential: CredentialRef
  /** Credential that holds the callback Token. */
  readonly tokenCredential: CredentialRef
  /** Credential that holds the callback EncodingAESKey. */
  readonly encodingAesKeyCredential: CredentialRef
}

/** Settings of an enabled QQ bot adapter after defaults. */
export interface ResolvedQqConfig extends ResolvedWebhookConfig {
  /** Credential that holds the bot app id. */
  readonly appIdCredential: CredentialRef
  /** Credential that holds the bot secret. */
  readonly appSecretCredential: CredentialRef
  /** URL that issues access tokens, without a trailing slash. */
  readonly tokenUrl: string
}

/** Settings of an enabled Slack adapter after defaults. */
export interface ResolvedSlackConfig extends ResolvedWebhookConfig {
  /** Credential that holds the bot token. */
  readonly botTokenCredential: CredentialRef
  /** Credential that holds the signing secret. */
  readonly signingSecretCredential: CredentialRef
}

/** Settings of an enabled Discord adapter after defaults. */
export interface ResolvedDiscordConfig extends ResolvedWebhookConfig {
  /** Credential that holds the bot token. */
  readonly botTokenCredential: CredentialRef
  /** Credential that holds the application public key. */
  readonly publicKeyCredential: CredentialRef
  /** Text of the private acknowledgement. */
  readonly acknowledgementText: string
}

/** Settings of an enabled WeChat Official Account adapter after defaults. */
export interface ResolvedWechatOfficialAccountConfig extends ResolvedWebhookConfig {
  /** Credential that holds the Official Account AppID. */
  readonly appIdCredential: CredentialRef
  /** Credential that holds the Official Account AppSecret. */
  readonly appSecretCredential: CredentialRef
  /** Credential that holds the callback Token. */
  readonly tokenCredential: CredentialRef
  /** Credential that holds the callback EncodingAESKey; always present when `requireEncrypted` is `true`. */
  readonly encodingAesKeyCredential?: CredentialRef | undefined
  /** Whether encrypted POST mode (`encrypt_type=aes`) is required. */
  readonly requireEncrypted: boolean
}

/** Settings of an enabled WeChat Customer Service adapter after defaults. */
export interface ResolvedWechatCustomerServiceConfig extends ResolvedWebhookConfig {
  /** Credential that holds the corp id. */
  readonly corpIdCredential: CredentialRef
  /** Credential that holds the WeChat Customer Service secret. */
  readonly secretCredential: CredentialRef
  /** Credential that holds the callback Token. */
  readonly tokenCredential: CredentialRef
  /** Credential that holds the callback EncodingAESKey. */
  readonly encodingAesKeyCredential: CredentialRef
  /** Optional `open_kfid` restriction for this adapter instance. */
  readonly openKfid?: string | undefined
  /** Messages requested per `sync_msg` page (1 to 1000). */
  readonly syncPageLimit: number
  /** Maximum `sync_msg` pages pulled per callback trigger (1 to 100). */
  readonly maxSyncPages: number
}

const WECOM_USER_ID = /^[A-Za-z0-9_.@-]{1,64}$/
const WECHAT_OPENID = /^[A-Za-z0-9_-]{8,64}$/
const WECHAT_KF_ID = /^[A-Za-z0-9_-]{4,64}$/
const WECHAT_KF_EXTERNAL_USER_ID = /^[A-Za-z0-9_.-]{4,64}$/
const QQ_OPENID = /^[A-Za-z0-9_-]{8,64}$/
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,31}$/
const DISCORD_SNOWFLAKE = /^[0-9]{15,25}$/
const MAX_ACKNOWLEDGEMENT_LENGTH = 2000

interface WebhookFields {
  readonly path?: string | undefined
  readonly principals?: PrincipalConfig[] | undefined
  readonly apiBaseUrl?: string | undefined
  readonly maxBodyBytes?: number | undefined
  readonly requestTimeoutMs?: number | undefined
  readonly replayWindowSeconds?: number | undefined
}

function webhookOf(
  adapter: string,
  raw: WebhookFields,
  defaultApiBaseUrl: string,
  valid: (externalId: string) => boolean,
  expectation: string,
  roles?: readonly PrincipalConfig['role'][],
): ResolvedWebhookConfig {
  return {
    path: resolvePath(adapter, raw.path),
    principals: seedsOf(adapter, raw.principals, valid, expectation, roles),
    apiBaseUrl: resolveBaseUrl(adapter, 'apiBaseUrl', raw.apiBaseUrl ?? defaultApiBaseUrl),
    maxBodyBytes: raw.maxBodyBytes ?? 262_144,
    requestTimeoutMs: raw.requestTimeoutMs ?? 15_000,
    replayWindowSeconds: raw.replayWindowSeconds ?? 300,
  }
}

/**
 * Resolve an enabled WeCom WeChat adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, a credential reference, a URL, or a sender is invalid.
 */
export function resolveWecomWechat(raw: WecomWechatConfig): ResolvedWecomWechatConfig {
  const key = 'wecomWechat'
  const credential = (name: keyof WecomWechatConfig & `${string}Credential`): CredentialRef => credentialOf(key, name, requireField(key, name, raw[name]))
  return {
    ...webhookOf(key, raw, 'https://qyapi.weixin.qq.com', id => WECOM_USER_ID.test(id), 'WeCom user ids', ['owner', 'member']),
    corpIdCredential: credential('corpIdCredential'),
    agentIdCredential: credential('agentIdCredential'),
    secretCredential: credential('secretCredential'),
    tokenCredential: credential('tokenCredential'),
    encodingAesKeyCredential: credential('encodingAesKeyCredential'),
  }
}

/**
 * Resolve an enabled QQ bot adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, a credential reference, a URL, or a sender is invalid.
 */
export function resolveQq(raw: QqConfig): ResolvedQqConfig {
  return {
    ...webhookOf('qq', raw, 'https://api.sgroup.qq.com', id => QQ_OPENID.test(id), 'QQ user openids'),
    appIdCredential: credentialOf('qq', 'appIdCredential', requireField('qq', 'appIdCredential', raw.appIdCredential)),
    appSecretCredential: credentialOf('qq', 'appSecretCredential', requireField('qq', 'appSecretCredential', raw.appSecretCredential)),
    tokenUrl: resolveBaseUrl('qq', 'tokenUrl', raw.tokenUrl ?? 'https://bots.qq.com/app/getAppAccessToken'),
  }
}

/**
 * Resolve an enabled Slack adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, a credential reference, a URL, or a sender is invalid.
 */
export function resolveSlack(raw: SlackConfig): ResolvedSlackConfig {
  return {
    ...webhookOf('slack', raw, 'https://slack.com', id => SLACK_USER_ID.test(id), 'Slack member ids'),
    botTokenCredential: credentialOf('slack', 'botTokenCredential', requireField('slack', 'botTokenCredential', raw.botTokenCredential)),
    signingSecretCredential: credentialOf('slack', 'signingSecretCredential', requireField('slack', 'signingSecretCredential', raw.signingSecretCredential)),
  }
}

/**
 * Resolve an enabled Discord adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, a credential reference, a URL, a sender, or the acknowledgement is invalid.
 */
export function resolveDiscord(raw: DiscordConfig): ResolvedDiscordConfig {
  const acknowledgementText = raw.acknowledgementText ?? 'Received.'
  if (acknowledgementText.trim() === '' || acknowledgementText.length > MAX_ACKNOWLEDGEMENT_LENGTH) {
    fail('discord', `acknowledgementText must be 1 to ${MAX_ACKNOWLEDGEMENT_LENGTH} characters`)
  }
  return {
    ...webhookOf('discord', raw, 'https://discord.com/api/v10', id => DISCORD_SNOWFLAKE.test(id), 'Discord user ids'),
    botTokenCredential: credentialOf('discord', 'botTokenCredential', requireField('discord', 'botTokenCredential', raw.botTokenCredential)),
    publicKeyCredential: credentialOf('discord', 'publicKeyCredential', requireField('discord', 'publicKeyCredential', raw.publicKeyCredential)),
    acknowledgementText,
  }
}

/**
 * Resolve an enabled WeChat Official Account adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, credential reference, URL, or sender is invalid.
 */
export function resolveWechatOfficialAccount(raw: WechatOfficialAccountConfig): ResolvedWechatOfficialAccountConfig {
  const key = 'wechatOfficialAccount'
  const requireEncrypted = raw.requireEncrypted ?? true
  const credential = (name: keyof WechatOfficialAccountConfig & `${string}Credential`): CredentialRef => (
    credentialOf(key, name, requireField(key, name, raw[name]))
  )
  const encodingAesKeyCredential = requireEncrypted
    ? credential('encodingAesKeyCredential')
    : raw.encodingAesKeyCredential === undefined
      ? undefined
      : credentialOf(key, 'encodingAesKeyCredential', raw.encodingAesKeyCredential)
  return {
    ...webhookOf(key, raw, 'https://api.weixin.qq.com', id => WECHAT_OPENID.test(id), 'WeChat OpenIDs'),
    appIdCredential: credential('appIdCredential'),
    appSecretCredential: credential('appSecretCredential'),
    tokenCredential: credential('tokenCredential'),
    ...encodingAesKeyCredential === undefined ? {} : { encodingAesKeyCredential },
    requireEncrypted,
  }
}

/**
 * Resolve an enabled WeChat Customer Service adapter.
 * @param raw - validated settings.
 * @returns settings with every default applied.
 * @throws Error naming the offending key when a required field, credential reference, URL, `openKfid`, or sender is invalid.
 */
export function resolveWechatCustomerService(raw: WechatCustomerServiceConfig): ResolvedWechatCustomerServiceConfig {
  const key = 'wechatCustomerService'
  if (raw.openKfid !== undefined && !WECHAT_KF_ID.test(raw.openKfid)) {
    fail(key, 'openKfid must be 4 to 64 letters, digits, underscores, or hyphens')
  }
  const credential = (name: keyof WechatCustomerServiceConfig & `${string}Credential`): CredentialRef => (
    credentialOf(key, name, requireField(key, name, raw[name]))
  )
  return {
    ...webhookOf(key, raw, 'https://qyapi.weixin.qq.com', id => WECHAT_KF_EXTERNAL_USER_ID.test(id), 'WeChat Customer Service external user ids'),
    corpIdCredential: credential('corpIdCredential'),
    secretCredential: credential('secretCredential'),
    tokenCredential: credential('tokenCredential'),
    encodingAesKeyCredential: credential('encodingAesKeyCredential'),
    ...raw.openKfid === undefined ? {} : { openKfid: raw.openKfid },
    syncPageLimit: raw.syncPageLimit ?? 100,
    maxSyncPages: raw.maxSyncPages ?? 20,
  }
}
