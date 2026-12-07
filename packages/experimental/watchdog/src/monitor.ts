/**
 * Watchdog monitor plugin: the independent process that watches the Host through its SDK
 * unary endpoints. It needs no Host services and reads no Session, credential, or storage data.
 * @module @moonweaveai/cantilune-experimental-watchdog/monitor
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { readWatchdogToken, WatchdogTokenEnv } from './credential.ts'
import { createWatchdogHostClient } from './host-client.ts'
import { WatchdogConfigError } from './errors.ts'
import { WatchdogRunner, type WatchdogEnvironmentOptions } from './runner.ts'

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
  /** Whether the monitor watches environments for runaway CPU or disk, crash loops, and egress floods. */
  environmentChecks: boolean
  /** Whether a tripped environment rule suspends the environment; when false it only raises an alert. */
  suspendEnvironments: boolean
  /** Minutes over which environment restarts and egress requests are counted. */
  environmentWindowMinutes: number
  /** Average CPU cores an environment may use before the rate counts as runaway. */
  environmentCpuCores: number
  /** Seconds the CPU rate must stay above the limit before the rule trips. */
  environmentCpuSustainedSeconds: number
  /** Disk in MiB above which an environment counts as runaway. */
  environmentDiskLimitMiB: number
  /** Unexpected instance exits that samples saw inside the window, at which an environment counts as crash looping. */
  environmentCrashLoopRestarts: number
  /** Egress requests inside the window at which an environment counts as flooding. */
  environmentEgressRequestLimit: number
  /** Denied egress requests inside the window at which an environment counts as flooding; at most the request limit. */
  environmentEgressDeniedLimit: number
  /** Minutes after a suspension request during which the same environment is left alone. */
  environmentSuspendCooldownMinutes: number
  /** Base URL of the Host Gateway. */
  hostUrl: string
  /** Seconds before a Host request times out. */
  requestTimeoutSeconds: number
  /** Uppercase DSH_WATCHDOG_ variable holding the dedicated bearer token. */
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
  environmentChecks: z.boolean().default(true),
  suspendEnvironments: z.boolean().default(true),
  environmentWindowMinutes: z.number().step(1).min(1).max(1440).default(10),
  environmentCpuCores: z.number().min(0.01).default(2),
  environmentCpuSustainedSeconds: z.number().step(1).min(1).default(120),
  environmentDiskLimitMiB: z.number().step(1).min(1).default(20_480),
  environmentCrashLoopRestarts: z.number().step(1).min(2).default(5),
  environmentEgressRequestLimit: z.number().step(1).min(1).default(1000),
  environmentEgressDeniedLimit: z.number().step(1).min(1).default(100),
  environmentSuspendCooldownMinutes: z.number().step(1).min(1).max(1440).default(15),
  hostUrl: z.string().default('http://127.0.0.1:3080'),
  requestTimeoutSeconds: z.number().step(1).min(1).default(10),
  tokenEnv: WatchdogTokenEnv,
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
 * @throws when the credential variable name or value is invalid.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}

/**
 * Environment checks of a validated monitor config.
 * @param config - validated plugin config.
 * @returns the checks, or undefined when they are off.
 * @throws WatchdogConfigError when the denied-request limit exceeds the request limit, which could never trip.
 */
function environmentOptionsOf(config: Config): WatchdogEnvironmentOptions | undefined {
  if (!config.environmentChecks) return undefined
  if (config.environmentEgressDeniedLimit > config.environmentEgressRequestLimit) {
    throw new WatchdogConfigError('environmentEgressDeniedLimit cannot exceed environmentEgressRequestLimit: denied requests are counted among all requests')
  }
  return {
    suspend: config.suspendEnvironments,
    cooldownSeconds: config.environmentSuspendCooldownMinutes * 60,
    thresholds: {
      cpuCores: config.environmentCpuCores,
      cpuSustainedSeconds: config.environmentCpuSustainedSeconds,
      diskMiB: config.environmentDiskLimitMiB,
      crashLoopRestarts: config.environmentCrashLoopRestarts,
      egressRequests: config.environmentEgressRequestLimit,
      egressDenied: config.environmentEgressDeniedLimit,
      windowMinutes: config.environmentWindowMinutes,
    },
  }
}

function start(ctx: Context, config: Config, options: WatchdogMonitorOptions): void {
  const environments = environmentOptionsOf(config)
  const clock = options.clock ?? systemClock
  const token = readWatchdogToken(options.env ?? process.env, config.tokenEnv)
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
      environments,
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
