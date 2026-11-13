/**
 * Watchdog Host side: the restricted control interface, read-only queries, and incident log used by
 * the independent monitor process, provided as `ctx.watchdog`.
 * @module @moonweaveai/dsh-experimental-watchdog
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-storage-domain'
import type {} from '@moonweaveai/dsh-typert-protocol'
import { installWatchdogCredential, readWatchdogToken, WatchdogTokenEnv } from './credential.ts'
import { WatchdogHostController } from './controller.ts'
import { watchdogDomainSpec } from './schema.ts'
import { WatchdogHostServiceImpl } from './service.ts'
import type { WatchdogHostService, WatchdogIncidentId, WatchdogNotificationItem } from './types.ts'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './rules.ts'
export * from './service.ts'
export * from './tracker.ts'
export * from './controller.ts'
export * from './runner.ts'
export * from './loops.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host-side watchdog queries, restricted controls, and incident log. */
    watchdog: WatchdogHostService
  }

  interface Events {
    /**
     * A watchdog incident needs a person. The inbox plugin turns it into an `alert` item.
     * @param item - the notification, with its incident id.
     * @mode emit
     */
    'watchdog/alert'(item: WatchdogNotificationItem & { incidentId: WatchdogIncidentId }): void
    /**
     * The watchdog froze a thread; owners of that thread must start no further turns on it.
     * @param threadId - frozen thread or topic key.
     * @param reason - why it was frozen.
     * @mode emit
     */
    'watchdog/thread-frozen'(threadId: string, reason: string): void
    /**
     * The watchdog clamped a resident to autonomy level 1; autonomy enforcement must honor the cap.
     * @param residentId - clamped resident.
     * @param reason - why it was clamped.
     * @mode emit
     */
    'watchdog/autonomy-lowered'(residentId: ResidentId, reason: string): void
  }
}

/** Cordis plugin name. */
export const name = 'watchdog'

/** Cordis injected services. */
export const inject = ['typert', 'storageDomain', 'connection', 'sessionQuery', 'sessions']

/** Configuration for the Host-side watchdog plugin. */
export interface Config {
  /** Tool names counted as external sends. */
  externalSendTools: string[]
  /** Uppercase DSH_WATCHDOG_ variable holding the dedicated watchdog credential. */
  tokenEnv: string
  /** Host environment variable containing the credential's Unix expiry in milliseconds. */
  tokenExpiresAtEnv: string
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  externalSendTools: z.array(z.string()).default([]),
  tokenEnv: WatchdogTokenEnv,
  tokenExpiresAtEnv: z.string().default('DSH_WATCHDOG_TOKEN_EXPIRES_AT'),
})

/** Same-process dependencies of the plugin. */
export interface WatchdogPluginOptions {
  /** Clock source for timestamps. */
  readonly clock?: Clock | undefined
  /** Environment holding the dedicated credential and expiry. */
  readonly env?: NodeJS.ProcessEnv | undefined
}

/** Cordis plugin object. */
export interface WatchdogPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/**
 * Build the plugin over explicit dependencies; the module itself is the plugin over the system clock.
 * @param options - clock and environment.
 * @returns Cordis plugin object.
 */
export function createWatchdogPlugin(options: WatchdogPluginOptions = {}): WatchdogPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => start(ctx, config, options),
  }
}

/**
 * Start the plugin with the system clock and process environment.
 * @param ctx - owning context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}

async function start(ctx: Context, config: Config, options: WatchdogPluginOptions): Promise<void> {
  const clock = options.clock ?? systemClock
  const env = options.env ?? process.env
  const token = readWatchdogToken(env, config.tokenEnv)
  const isWatchdogPeer = installWatchdogCredential(ctx, token, env[config.tokenExpiresAtEnv], clock)
  const domain = await ctx.storageDomain.open(watchdogDomainSpec)
  ctx.effect(() => () => domain.close(), 'watchdog: incident storage')
  const service = new WatchdogHostServiceImpl(ctx, domain, { clock, externalSendTools: config.externalSendTools })
  new WatchdogHostController(ctx, service, isWatchdogPeer)
  ctx.provide('watchdog', service)
}
