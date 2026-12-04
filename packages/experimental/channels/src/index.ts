/**
 * External chat channels for resident agents (`ctx.channels`): adapters verify platform signatures, map senders to
 * principals, and emit CloudEvents into duty admission; replies to the verified owner are routine and every other
 * send waits for approval of its exact text. Ships the `telegram` and `email` adapters, both off by default.
 * @module @moonweaveai/dsh-experimental-channels
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-credentials'
import type {} from '@moonweaveai/dsh-host-webserver'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-user-approval'
import { createCloudEventParser } from '@moonweaveai/dsh-experimental-duty'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { resolveChannelsConfig, Config, type ConfigInput } from './config.ts'
import { createEmailAdapter, EMAIL_ADAPTER_ID, type EmailCursorStore } from './email.ts'
import { fetchHttpClient } from './http-client.ts'
import { openChannelIdentityDomain, openChannelThreadDomain } from './schema.ts'
import { ChannelServiceImpl } from './service.ts'
import { createTelegramAdapter, createTelegramWebhook, TELEGRAM_ADAPTER_ID } from './telegram.ts'
import type { ChannelHttpClient, ChannelService, MailTransport } from './types.ts'

export * from './ids.ts'
export type * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './config.ts'
export * from './service.ts'
export * from './telegram.ts'
export * from './email.ts'
export * from './http-client.ts'
export * from './webhook-http.ts'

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
  const service = new ChannelServiceImpl({
    identityDomain,
    threadDomain,
    duties: ctx.duties,
    approval: ctx.approval,
    parser: createCloudEventParser({ maxDataBytes: resolved.maxMessageBytes }),
    clock: options.clock,
  })
  const telegram = resolved.telegram === undefined ? undefined : createTelegramAdapter({
    config: resolved.telegram,
    credentials: ctx.credentials,
    http: options.httpClient,
    clock: options.clock,
  })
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
    if (resolved.telegram !== undefined) await service.syncPrincipals(TELEGRAM_ADAPTER_ID, resolved.telegram.principals)
    if (resolved.email !== undefined) await service.syncPrincipals(EMAIL_ADAPTER_ID, resolved.email.principals)
    ctx.effect(function* () {
      yield async () => {
        await service.dispose()
        await threadDomain.close()
        await identityDomain.close()
      }
      if (telegram !== undefined) yield service.registerAdapter(telegram)
      if (email !== undefined) {
        yield service.registerAdapter(email)
        yield email.start()
      }
      yield ctx.provide('channels', service)
    }, 'channels.service')
    if (resolved.telegram !== undefined) {
      const route = {
        kind: 'exact' as const,
        path: resolved.telegram.path,
        handler: createTelegramWebhook({
          config: resolved.telegram,
          credentials: ctx.credentials,
          ingest: (adapter, message) => service.ingest(adapter, message),
          logger: ctx.logger,
        }),
      }
      ctx.inject(['webServer'], (webCtx) => {
        webCtx.effect(() => webCtx.webServer.register(route), `channels.telegram:${route.path}`)
      })
    }
  } catch (error: unknown) {
    await service.dispose()
    await threadDomain.close()
    await identityDomain.close()
    throw error
  }
}
