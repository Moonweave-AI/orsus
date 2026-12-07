/**
 * Watchdog Host side: the restricted control interface, read-only queries, and incident log used by
 * the independent monitor process, provided as `ctx.watchdog`.
 * @module @moonweaveai/cantilune-experimental-watchdog
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-typert-protocol'
import { installWatchdogCredential, readWatchdogToken, WatchdogTokenEnv } from './credential.ts'
import { registerAuditProducers } from './audit-producers.ts'
import { WatchdogHostController } from './controller.ts'
import { watchdogDomainSpec } from './schema.ts'
import { WatchdogHostServiceImpl } from './service.ts'
import type { WatchdogHostService, WatchdogIncidentId, WatchdogNotificationItem } from './types.ts'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-experimental-resident'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './rules.ts'
export * from './service.ts'
export * from './tracker.ts'
export * from './controller.ts'
export * from './runner.ts'
export * from './loops.ts'
export * from './environment-rules.ts'
export * from './environment-activity.ts'
export * from './audit-producers.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host-side watchdog queries, restricted controls, and incident log. */
    watchdog: WatchdogHostService
  }

  interface Events {
    /**
     * The watchdog stored a new incident. Human Inbox delivery is attempted by the watchdog itself, so this
     * event is an observation point and not the delivery path.
     * @param item - the notification, with its incident id.
     * @mode emit
     */
    'watchdog/alert'(item: WatchdogNotificationItem & { incidentId: WatchdogIncidentId }): void
    /**
     * A freeze request was recorded or Resident confirmed a freeze. Use the method acknowledgement for enforcement.
     * @param threadId - frozen Session id or other thread key.
     * @param reason - why it was frozen.
     * @mode emit
     */
    'watchdog/thread-frozen'(threadId: string, reason: string): void
    /**
     * A level 1 cap request was recorded or Autonomy confirmed it. Use the method acknowledgement for enforcement.
     * @param residentId - capped resident.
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
  /** Whether allowed egress requests are written to the inbox audit stream; denials and policy changes always are. */
  auditEgressAllows: boolean
  /** Principals that receive Host-wide alerts after the resident directory confirms them as human members. */
  operators?: string[] | undefined
  /** Seconds between retries of alerts that Human Inbox has not yet confirmed. */
  alertRetrySeconds?: number | undefined
  /** Longest hold reason, in characters, stored on an environment the watchdog suspends; applied after redaction. */
  holdReasonMaxChars: number
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  externalSendTools: z.array(z.string()).default([]),
  tokenEnv: WatchdogTokenEnv,
  tokenExpiresAtEnv: z.string().default('DSH_WATCHDOG_TOKEN_EXPIRES_AT'),
  auditEgressAllows: z.boolean().default(true),
  operators: z.union([z.const(undefined), z.array(z.string().min(1))]),
  alertRetrySeconds: z.union([z.const(undefined), z.number().step(1).min(1)]),
  holdReasonMaxChars: z.number().step(1).min(1).max(2000).default(500),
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
  const service = new WatchdogHostServiceImpl(ctx, domain, {
    clock, externalSendTools: config.externalSendTools, operators: config.operators, holdReasonMaxChars: config.holdReasonMaxChars,
  })
  let retrying: Promise<unknown> | undefined
  const retry = (): void => {
    retrying ??= service.retryPendingAlerts()
      .catch((error: unknown) => { ctx.logger.warn('Watchdog alert retry failed; pending alerts stay pending.', { error }) })
      .finally(() => { retrying = undefined })
  }
  const timer = clock.setInterval(retry, (config.alertRetrySeconds ?? 60) * 1000)
  ctx.effect(function* () {
    yield () => domain.close()
    yield async () => {
      clock.clearTimeout(timer)
      await service.dispose()
      await retrying
    }
  }, 'watchdog: incident storage')
  retry()
  registerAuditProducers(ctx, { includeEgressAllows: config.auditEgressAllows, stream: () => ctx.get('humanInbox')?.auditStream })
  new WatchdogHostController(ctx, service, isWatchdogPeer)
  ctx.provide('watchdog', service)
}
