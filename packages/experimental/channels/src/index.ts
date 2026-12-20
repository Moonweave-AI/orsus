/**
 * External chat channels for resident agents (`ctx.channels`): adapters verify platform signatures, map senders to
 * principals, and emit CloudEvents into duty admission; replies to the verified owner are routine and every other
 * send waits for approval of its exact text. Ships the `telegram`, `email`, `wecom-wechat`, `qq`, `slack`, and `discord`
 * adapters, all off by default.
 * @module @moonweaveai/orsus-experimental-channels
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-host-webserver'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-user-approval'
import { createCloudEventParser } from '@moonweaveai/orsus-experimental-duty'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { resolveChannelsConfig, Config, type ConfigInput, type ResolvedChannelsConfig } from './config.ts'
import { createDiscordAdapter, createDiscordWebhook } from './discord.ts'
import { createEmailAdapter, EMAIL_ADAPTER_ID, type EmailCursorStore } from './email.ts'
import { fetchHttpClient } from './http-client.ts'
import { createQqAdapter, createQqWebhook, QQ_ADAPTER_ID, type QqSequenceStore } from './qq.ts'
import { openChannelIdentityDomain, openChannelThreadDomain, type ChannelThreadDomain } from './schema.ts'
import { ChannelServiceImpl } from './service.ts'
import { createSlackAdapter, createSlackWebhook } from './slack.ts'
import { createTelegramAdapter, createTelegramWebhook } from './telegram.ts'
import type {
  ChannelAdapter,
  ChannelHttpClient,
  ChannelInterruptGate,
  ChannelProactiveEventSink,
  ChannelService,
  InboundChannelMessage,
  MailTransport,
} from './types.ts'
import { createWecomWechatAdapter, createWecomWechatWebhook, WECOM_WECHAT_ADAPTER_ID } from './wecom-wechat.ts'
import {
  createWechatCustomerServiceAdapter,
  createWechatCustomerServiceWebhook,
  createWechatKfSharedState,
  WECHAT_CUSTOMER_SERVICE_ADAPTER_ID,
  type WechatKfCursorStore,
} from './wechat-customer-service.ts'
import {
  createWechatOfficialAccountAdapter,
  createWechatOfficialAccountWebhook,
  WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID,
} from './wechat-official-account.ts'
import { type WechatWindowRecord, type WechatWindowStore } from './wechat-shared.ts'
import type { WebhookDedupStore } from './webhook-http.ts'

export * from './ids.ts'
export type * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './config.ts'
export * from './config-platforms.ts'
export * from './service.ts'
export * from './telegram.ts'
export * from './email.ts'
export * from './http-client.ts'
export * from './webhook-http.ts'
export * from './platform-http.ts'
export * from './signatures.ts'
export * from './wecom-wechat.ts'
export * from './wecom-readiness.ts'
export * from './wechat-shared.ts'
export * from './wechat-official-account.ts'
export * from './wechat-customer-service.ts'
export * from './qq.ts'
export * from './slack.ts'
export * from './discord.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** External chat channels: adapters, senders, threads, admission, and gated sends. */
    channels: ChannelService
  }
}

/** Cordis plugin name. */
export const name = 'channels'

/** Services required before `ctx.channels` starts. */
export const inject = ['storageDomain', 'duties', 'approval', 'credentials']

export { Config, type ConfigInput }

/** Same-process dependencies accepted by {@link createChannelsPlugin}. */
export interface ChannelsPluginOptions {
  /** Time source for record timestamps, poll timers, and request timeouts. */
  readonly clock: Clock
  /** Sends Bot API requests for the Telegram adapter. */
  readonly httpClient: ChannelHttpClient
  /**
   * IMAP and SMTP access for the email adapter. The package bundles no mail client; enabling `adapters.email`
   * without one fails at load.
   */
  readonly mailTransport?: MailTransport | undefined
}

/** Cordis plugin object providing `ctx.channels`. */
export interface ChannelsPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Start the service and every enabled adapter.
   * @param ctx - Host Cordis context with its required services.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.channels` is mounted.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the channels plugin over explicit dependencies; the module itself is the plugin over the system clock, `fetch`,
 * and no mail transport.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createChannelsPlugin(options: ChannelsPluginOptions): ChannelsPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Validate the configuration, open both storage domains, and mount `ctx.channels` with every enabled adapter.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.channels` is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock, httpClient: fetchHttpClient })
}
/* jscpd:ignore-end */

/** One adapter that listens on a webhook route. */
interface WebhookPlan {
  readonly adapter: ChannelAdapter
  readonly principals: Parameters<ChannelServiceImpl['syncPrincipals']>[1]
  readonly path: string
  readonly handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>
  readonly onDispose?: (() => void | Promise<void>) | undefined
}

const DURABLE_DEDUP_MAX_ENTRIES = 1_000
const QQ_SEQ_MAX = 2_147_483_000

function createSerializedCursorWriter(
  domain: ChannelThreadDomain,
  key: string,
  label: 'dedup' | 'sequence',
  readLatest: () => string,
  clock: Clock,
  pendingWrites: Set<Promise<void>>,
  warn: (message: string) => void,
): () => void {
  const table = domain.table('cursors')
  let writeChain: Promise<void> = Promise.resolve()
  return () => {
    const task = (): Promise<void> => {
      try {
        return Promise.resolve(table.put(key, { cursor: readLatest(), updatedAt: clock.now().getTime() })).catch(() => {
          warn(`channels: failed to persist durable ${label} cursor '${key}'`)
        })
      } catch (_syncError) {
        warn(`channels: failed to persist durable ${label} cursor '${key}'`)
        return Promise.resolve()
      }
    }
    const next = writeChain.then(task, task)
    writeChain = next
    pendingWrites.add(next)
    void next.finally(() => { pendingWrites.delete(next) })
  }
}

function createDurableDedupStore(
  domain: ChannelThreadDomain,
  key: string,
  clock: Clock,
  pendingWrites: Set<Promise<void>>,
  warn: (message: string) => void,
): WebhookDedupStore {
  const entries = new Map<string, number>()
  const raw = domain.table('cursors').get(key)?.cursor
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number' && Number.isFinite(item[1])) {
            entries.set(item[0], item[1])
          }
        }
      } else {
        warn(`channels: ignored non-array durable dedup cursor '${key}'`)
      }
    } catch (_corruptCursor) {
      warn(`channels: ignored unreadable durable dedup cursor '${key}'`)
    }
  }
  const persist = createSerializedCursorWriter(
    domain,
    key,
    'dedup',
    () => JSON.stringify([...entries.entries()]),
    clock,
    pendingWrites,
    warn,
  )
  const prune = (nowMs: number): void => {
    for (const [id, expiresAt] of entries) {
      if (expiresAt <= nowMs) entries.delete(id)
    }
    while (entries.size >= DURABLE_DEDUP_MAX_ENTRIES) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }
  return {
    has(messageId: string, nowMs: number): boolean {
      const expiresAt = entries.get(messageId)
      if (expiresAt === undefined) return false
      if (expiresAt <= nowMs) {
        entries.delete(messageId)
        persist()
        return false
      }
      return true
    },
    add(messageId: string, expiresAtMs: number): void {
      if (!entries.has(messageId) && entries.size >= DURABLE_DEDUP_MAX_ENTRIES) prune(clock.now().getTime())
      entries.delete(messageId)
      entries.set(messageId, expiresAtMs)
      persist()
    },
    delete(messageId: string): void {
      if (!entries.delete(messageId)) return
      persist()
    },
  }
}

function createDurableSequenceStore(
  domain: ChannelThreadDomain,
  key: string,
  clock: Clock,
  pendingWrites: Set<Promise<void>>,
  warn: (message: string) => void,
): QqSequenceStore {
  const raw = domain.table('cursors').get(key)?.cursor
  let last = Math.max(0, Math.floor(clock.now().getTime() / 1000))
  if (raw !== undefined) {
    const saved = Number(raw)
    if (Number.isInteger(saved) && saved > 0 && saved <= QQ_SEQ_MAX) {
      last = saved
    } else {
      warn(`channels: ignored invalid durable sequence cursor '${key}'`)
    }
  }
  const persist = createSerializedCursorWriter(domain, key, 'sequence', () => String(last), clock, pendingWrites, warn)
  return {
    next(_msgId: string, nowSeconds: number): number {
      const candidate = Math.max(0, last, nowSeconds)
      const nextValue = (candidate % QQ_SEQ_MAX) + 1
      last = nextValue
      persist()
      return nextValue
    },
  }
}

function createDurableWindowStore(
  domain: ChannelThreadDomain,
  key: string,
  clock: Clock,
  pendingWrites: Set<Promise<void>>,
  warn: (message: string) => void,
): WechatWindowStore {
  const entries = new Map<string, WechatWindowRecord>()
  const raw = domain.table('cursors').get(key)?.cursor
  if (raw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (
            Array.isArray(item)
            && typeof item[0] === 'string'
            && typeof item[1] === 'object'
            && item[1] !== null
          ) {
            const candidate = item[1] as { lastInboundAt?: unknown; expiresAt?: unknown; kind?: unknown; remaining?: unknown }
            if (
              typeof candidate.lastInboundAt === 'number'
              && Number.isFinite(candidate.lastInboundAt)
              && typeof candidate.expiresAt === 'number'
              && Number.isFinite(candidate.expiresAt)
              && (candidate.kind === '48h' || candidate.kind === '1m')
              && typeof candidate.remaining === 'number'
              && Number.isInteger(candidate.remaining)
              && candidate.remaining >= 0
            ) {
              entries.set(item[0], {
                lastInboundAt: candidate.lastInboundAt,
                expiresAt: candidate.expiresAt,
                kind: candidate.kind,
                remaining: candidate.remaining,
              })
            }
          }
        }
      } else {
        warn(`channels: ignored non-array durable window cursor '${key}'`)
      }
    } catch (_corruptWindow) {
      warn(`channels: ignored unreadable durable window cursor '${key}'`)
    }
  }
  const persist = createSerializedCursorWriter(
    domain,
    key,
    'dedup',
    () => JSON.stringify([...entries.entries()]),
    clock,
    pendingWrites,
    warn,
  )
  const prune = (nowMs: number): void => {
    for (const [entryKey, record] of entries) {
      if (record.expiresAt <= nowMs) entries.delete(entryKey)
    }
    while (entries.size >= DURABLE_DEDUP_MAX_ENTRIES) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }
  return {
    get: entryKey => entries.get(entryKey),
    set(entryKey, record): void {
      if (!entries.has(entryKey) && entries.size >= DURABLE_DEDUP_MAX_ENTRIES) prune(clock.now().getTime())
      entries.delete(entryKey)
      entries.set(entryKey, record)
      persist()
    },
    delete(entryKey): void {
      if (!entries.delete(entryKey)) return
      persist()
    },
  }
}

function createDurableKfCursorStore(
  domain: ChannelThreadDomain,
  clock: Clock,
  pendingWrites: Set<Promise<void>>,
  warn: (message: string) => void,
): WechatKfCursorStore {
  const latest = new Map<string, string>()
  const writers = new Map<string, () => void>()
  const writerFor = (openKfid: string): (() => void) => {
    let persist = writers.get(openKfid)
    if (persist === undefined) {
      persist = createSerializedCursorWriter(
        domain,
        `kf_cursor:${openKfid}`,
        'sequence',
        () => latest.get(openKfid) ?? '',
        clock,
        pendingWrites,
        warn,
      )
      writers.set(openKfid, persist)
    }
    return persist
  }
  return {
    read(openKfid: string): string | undefined {
      const cached = latest.get(openKfid)
      if (cached !== undefined) return cached
      const persisted = domain.table('cursors').get(`kf_cursor:${openKfid}`)?.cursor
      if (persisted !== undefined && persisted !== '') latest.set(openKfid, persisted)
      return persisted === '' ? undefined : persisted
    },
    write(openKfid: string, cursor: string): void {
      if (cursor === '') return
      latest.set(openKfid, cursor)
      writerFor(openKfid)()
    },
  }
}

function webhookPlans(
  resolved: ResolvedChannelsConfig,
  ctx: Context,
  options: ChannelsPluginOptions,
  threadDomain: ChannelThreadDomain,
  isActive: () => boolean,
  pendingWrites: Set<Promise<void>>,
  ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>,
): readonly WebhookPlan[] {
  const { clock, httpClient: http } = options
  const credentials = ctx.credentials
  const logger = ctx.logger
  const warn = (message: string): void => { logger.warn(message) }
  const plans: WebhookPlan[] = []
  const { telegram, wecomWechat, wechatOfficialAccount, wechatCustomerService, qq, slack, discord } = resolved
  if (telegram !== undefined) {
    plans.push({
      adapter: createTelegramAdapter({ config: telegram, credentials, http, clock }),
      principals: telegram.principals,
      path: telegram.path,
      handler: createTelegramWebhook({ config: telegram, credentials, ingest, logger }),
    })
  }
  if (wecomWechat !== undefined) {
    const dedupStore = createDurableDedupStore(threadDomain, `dedup:${WECOM_WECHAT_ADAPTER_ID}`, clock, pendingWrites, warn)
    plans.push({
      adapter: createWecomWechatAdapter({ config: wecomWechat, credentials, http, clock, isActive }),
      principals: wecomWechat.principals,
      path: wecomWechat.path,
      handler: createWecomWechatWebhook({ config: wecomWechat, credentials, clock, ingest, logger, dedupStore, isActive }),
    })
  }
  if (wechatOfficialAccount !== undefined) {
    const dedupStore = createDurableDedupStore(threadDomain, `dedup:${WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID}`, clock, pendingWrites, warn)
    const windowStore = createDurableWindowStore(threadDomain, `window:${WECHAT_OFFICIAL_ACCOUNT_ADAPTER_ID}`, clock, pendingWrites, warn)
    const adapter = createWechatOfficialAccountAdapter({ config: wechatOfficialAccount, credentials, http, clock, windowStore, isActive })
    plans.push({
      adapter,
      principals: wechatOfficialAccount.principals,
      path: wechatOfficialAccount.path,
      onDispose: () => { adapter.invalidateTokenCache() },
      handler: createWechatOfficialAccountWebhook({
        config: wechatOfficialAccount,
        credentials,
        clock,
        ingest,
        logger,
        dedupStore,
        windowStore,
        isActive,
      }),
    })
  }
  if (wechatCustomerService !== undefined) {
    const dedupStore = createDurableDedupStore(threadDomain, `dedup:${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID}`, clock, pendingWrites, warn)
    const windowStore = createDurableWindowStore(threadDomain, `window:${WECHAT_CUSTOMER_SERVICE_ADAPTER_ID}`, clock, pendingWrites, warn)
    const cursorStore = createDurableKfCursorStore(threadDomain, clock, pendingWrites, warn)
    const sharedState = createWechatKfSharedState(clock)
    const adapter = createWechatCustomerServiceAdapter({
      config: wechatCustomerService,
      credentials,
      http,
      clock,
      windowStore,
      sharedState,
      isActive,
    })
    const handler = createWechatCustomerServiceWebhook({
      config: wechatCustomerService,
      adapter,
      credentials,
      clock,
      ingest,
      logger,
      cursorStore,
      dedupStore,
      windowStore,
      sharedState,
      isActive,
    })
    plans.push({
      adapter,
      principals: wechatCustomerService.principals,
      path: wechatCustomerService.path,
      onDispose: async () => {
        adapter.invalidateTokenCache()
        await handler.dispose()
      },
      handler,
    })
  }
  if (qq !== undefined) {
    const sequenceStore = createDurableSequenceStore(threadDomain, `seq:${QQ_ADAPTER_ID}`, clock, pendingWrites, warn)
    const dedupStore = createDurableDedupStore(threadDomain, `dedup:${QQ_ADAPTER_ID}`, clock, pendingWrites, warn)
    plans.push({
      adapter: createQqAdapter({ config: qq, credentials, http, clock, sequenceStore, isActive }),
      principals: qq.principals,
      path: qq.path,
      handler: createQqWebhook({ config: qq, credentials, clock, ingest, logger, dedupStore, isActive }),
    })
  }
  if (slack !== undefined) {
    plans.push({
      adapter: createSlackAdapter({ config: slack, credentials, http, clock }),
      principals: slack.principals,
      path: slack.path,
      handler: createSlackWebhook({ config: slack, credentials, clock, ingest, logger }),
    })
  }
  if (discord !== undefined) {
    plans.push({
      adapter: createDiscordAdapter({ config: discord, credentials, http, clock }),
      principals: discord.principals,
      path: discord.path,
      handler: createDiscordWebhook({ config: discord, credentials, clock, ingest, logger }),
    })
  }
  return plans
}

/** Optional soft-wired Host services read without hard plugin dependencies. */
interface OptionalChannelProactiveContext {
  get(key: 'heartbeat'): ChannelProactiveEventSink | undefined
  get(key: 'intervention'): ChannelInterruptGate | undefined
}

async function start(ctx: Context, config: Config, options: ChannelsPluginOptions): Promise<void> {
  const resolved = resolveChannelsConfig(config)
  if (resolved.email !== undefined && options.mailTransport === undefined) {
    throw new Error('channels: adapters.email is enabled but no mail transport is composed; pass `mailTransport` to createChannelsPlugin')
  }
  const identityDomain = await openChannelIdentityDomain(ctx.storageDomain)
  const threadDomain = await openChannelThreadDomain(ctx.storageDomain).catch(async (error: unknown) => {
    await identityDomain.close()
    throw error
  })
  const proactiveCtx: OptionalChannelProactiveContext = ctx
  const service = new ChannelServiceImpl({
    identityDomain,
    threadDomain,
    duties: ctx.duties,
    approval: ctx.approval,
    parser: createCloudEventParser({ maxDataBytes: resolved.maxMessageBytes }),
    clock: options.clock,
    proactiveEvents: () => {
      const candidate = proactiveCtx.get('heartbeat')
      return candidate !== undefined && typeof candidate.enqueueEvent === 'function' ? candidate : undefined
    },
    interruptGate: () => {
      const candidate = proactiveCtx.get('intervention')
      return candidate !== undefined && typeof candidate.canInterruptNow === 'function' ? candidate : undefined
    },
    warn: (message, error) => { ctx.logger.warn(message, error) },
  })
  let active = true
  const pendingWrites = new Set<Promise<void>>()
  const plans = webhookPlans(
    resolved,
    ctx,
    options,
    threadDomain,
    () => active,
    pendingWrites,
    (adapter, message) => service.ingest(adapter, message),
  )
  const cursors: EmailCursorStore = {
    read: () => threadDomain.table('cursors').get(EMAIL_ADAPTER_ID)?.cursor,
    write: cursor => threadDomain.table('cursors').put(EMAIL_ADAPTER_ID, { cursor, updatedAt: options.clock.now().getTime() }),
  }
  const email = resolved.email === undefined || options.mailTransport === undefined ? undefined : createEmailAdapter({
    config: resolved.email,
    maxTextLength: resolved.maxMessageBytes,
    credentials: ctx.credentials,
    transport: options.mailTransport,
    clock: options.clock,
    cursors,
    ingest: (adapter, message) => service.ingest(adapter, message),
    logger: ctx.logger,
  })

  // Everything between opening the domains and registering teardown can fail or find the fiber already disposed;
  // the service and the domains must not outlive that.
  try {
    for (const plan of plans) await service.syncPrincipals(plan.adapter.id, plan.principals)
    if (resolved.email !== undefined) await service.syncPrincipals(EMAIL_ADAPTER_ID, resolved.email.principals)
    ctx.effect(function* () {
      yield async () => {
        active = false
        await Promise.allSettled(plans.map(plan => Promise.resolve().then(() => plan.onDispose?.())))
        await service.dispose()
        while (pendingWrites.size > 0) await Promise.allSettled([...pendingWrites])
        await threadDomain.close()
        await identityDomain.close()
      }
      for (const plan of plans) yield service.registerAdapter(plan.adapter)
      if (email !== undefined) {
        yield service.registerAdapter(email)
        yield email.start()
      }
      yield ctx.provide('channels', service)
    }, 'channels.service')
    for (const plan of plans) {
      const route = { kind: 'exact' as const, path: plan.path, handler: plan.handler }
      ctx.inject(['webServer'], (webCtx) => {
        webCtx.effect(() => webCtx.webServer.register(route), `channels.${plan.adapter.id}:${route.path}`)
      })
    }
  } catch (error: unknown) {
    active = false
    await Promise.allSettled(plans.map(plan => Promise.resolve().then(() => plan.onDispose?.())))
    await service.dispose()
    while (pendingWrites.size > 0) await Promise.allSettled([...pendingWrites])
    await threadDomain.close()
    await identityDomain.close()
    throw error
  }
}
