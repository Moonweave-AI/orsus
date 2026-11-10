/**
 * Watchdog monitor plugin: the independent process that watches the Host through its SDK
 * unary endpoints. It needs no Host services and reads no Session, credential, or storage data.
 * @module @moonweaveai/dsh-experimental-watchdog/monitor
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { assertWatchdogToken } from './credential.ts'
import { createWatchdogHostClient } from './host-client.ts'
import { WatchdogRunner } from './runner.ts'

/** Cordis plugin name. */
export const name = 'watchdog-monitor'

/** Cordis injected services; the monitor depends on none. */
export const inject: string[] = []

/** Configuration for the monitor plugin. */
export interface Config {
  /** Seconds without a Host heartbeat before the Host counts as down. */
  hostHeartbeatTimeoutSeconds: number
  /** Idle minutes after which a turn counts as stuck. */
  stuckTurnMinutes: number
  /** Identical tool calls in one turn that trip the loop rule. */
  loopRepeatThreshold: number
  /** Breaker window in minutes for the spending-rate rule. */
  breakerWindowMinutes: number
  /** External sends per minute above which a resident is clamped to level 1. */
  externalSendRateLimit: number
  /** Seconds between monitor passes. */
  checkIntervalSeconds: number
  /** Whether a Host outage makes the monitor process terminate itself for its supervisor to restart. */
  restartOnHeartbeatTimeout: boolean
  /** Base URL of the Host Gateway. */
  hostUrl: string
  /** Seconds before a Host request times out. */
  requestTimeoutSeconds: number
  /** Name of the environment variable holding the dedicated bearer token; the token never appears in configuration. */
  tokenEnv: string
}

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  hostHeartbeatTimeoutSeconds: z.number().step(1).min(1).default(60),
  stuckTurnMinutes: z.number().step(1).min(1).default(30),
  loopRepeatThreshold: z.number().step(1).min(2).default(4),
  breakerWindowMinutes: z.number().step(1).min(1).max(1440).default(15),
  externalSendRateLimit: z.number().step(1).min(1).default(5),
  checkIntervalSeconds: z.number().step(1).min(1).default(5),
  restartOnHeartbeatTimeout: z.boolean().default(false),
  hostUrl: z.string().default('http://127.0.0.1:3080'),
  requestTimeoutSeconds: z.number().step(1).min(1).default(10),
  tokenEnv: z.string().default('DSH_WATCHDOG_TOKEN'),
})

/** Same-process dependencies of the monitor plugin. */
export interface WatchdogMonitorOptions {
  /** Clock source for timers. */
  readonly clock?: Clock | undefined
  /** Environment holding the dedicated watchdog credential. */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Receives one line per tripped rule and per failed request; defaults to standard error, which the supervisor collects. */
  readonly report?: ((line: string) => void) | undefined
  /** Ends the monitor process after a Host outage when `restartOnHeartbeatTimeout` is set. */
  readonly terminate?: (() => void) | undefined
}

/** Cordis plugin object. */
export interface WatchdogMonitorPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): void
}

/**
 * Build the plugin over explicit dependencies; the module itself is the plugin over the system clock.
 * @param options - clock, environment, and terminate hook.
 * @returns Cordis plugin object.
 */
export function createWatchdogMonitorPlugin(options: WatchdogMonitorOptions = {}): WatchdogMonitorPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => { start(ctx, config, options) },
  }
}

/**
 * Start the monitor with the system clock and process environment.
 * @param ctx - owning context.
 * @param config - validated plugin config.
 * @throws WatchdogConfigError when the dedicated credential is missing or malformed.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}

function start(ctx: Context, config: Config, options: WatchdogMonitorOptions): void {
  const clock = options.clock ?? systemClock
  const token = (options.env ?? process.env)[config.tokenEnv]
  assertWatchdogToken(token)
  const terminate = options.terminate ?? (() => { process.kill(process.pid, 'SIGTERM') })
  const report = options.report ?? ((line: string) => { process.stderr.write(`${line}\n`) })
  const runner = new WatchdogRunner(
    createWatchdogHostClient({ url: config.hostUrl, token, timeoutMs: config.requestTimeoutSeconds * 1000 }),
    {
      hostHeartbeatTimeoutSeconds: config.hostHeartbeatTimeoutSeconds,
      stuckTurnMinutes: config.stuckTurnMinutes,
      loopRepeatThreshold: config.loopRepeatThreshold,
      breakerWindowMinutes: config.breakerWindowMinutes,
      externalSendRateLimit: config.externalSendRateLimit,
      restartOnHeartbeatTimeout: config.restartOnHeartbeatTimeout,
      checkIntervalMs: config.checkIntervalSeconds * 1000,
      clock,
      onIncident: (result) => {
        report(`watchdog incident ${JSON.stringify({ rule: result.rule, action: result.action, target: result.target, evidence: result.evidence })}`)
      },
      onError: (error) => { report(`watchdog request failed: ${String(error)}`) },
      onRestartRequested: terminate,
    },
  )
  runner.start()
  ctx.effect(() => () => runner.dispose(), 'watchdog.monitor')
}
