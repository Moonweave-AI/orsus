/**
 * Persistent, isolated agent environments (`ctx.environments`), built-in `host`
 * provider, reference-counted leases, and host-wide capacity limits.
 * @module @moonweaveai/orsus-experimental-environment
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-budget'
import type {} from '@moonweaveai/orsus-fs'
import type {} from '@moonweaveai/orsus-sandbox'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-subprocess'
import { MAX_CLOCK_DELAY_MS, systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'
import { HostEnvironmentProvider, hydrateProviderRecords } from './host-provider.ts'
import { DEFAULT_INPUT_DRAIN_TIMEOUT_MS } from './input-lease.ts'
import { EnvironmentLocationResolver } from './location-resolver.ts'
import { remoteHelperLauncherResolver } from './remote-helper-launcher.ts'
import type { HostRuntimeProbeDeps } from './runtime-probe.ts'
import { openEnvironmentDomain } from './schema.ts'
import { EnvironmentServiceImpl, parseImageRef } from './service.ts'
import type { EnvironmentService } from './host-types.ts'
import { SNAPSHOT_ACTION_CLASSES, type ImageRef, type SnapshotActionClass } from './ids.ts'
import type { EgressPosture } from './types.ts'

export * from './ids.ts'
export * from './binding-types.ts'
export * from './binding.ts'
export { normalizeResidentEnvironmentSection } from './resident-binding.ts'
export * from './projection.ts'
export * from './ephemeral.ts'
export type * from './types.ts'
export type * from './host-types.ts'
export * from './connection-gate.ts'
export * from './errors.ts'
export * from './locales.ts'
export * from './lifecycle-gate.ts'
export * from './single-flight-open.ts'
export * from './schema.ts'
export * from './capacity.ts'
export * from './host-provider.ts'
export * from './service.ts'
export * from './gui.ts'
export * from './browser-server-names.ts'
export * from './input-lease.ts'
export * from './supervised-browser.ts'
export * from './remote-helper-launcher.ts'
export * from './runtime-probe.ts'
export * from './sandbox-adapters.ts'
export * from './metering.ts'
export * from './destroy-sweeper.ts'
export * from './location-resolver.ts'
export * from './workspace-changes.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Environment lifecycle, provider selection, leases, and host capacity limits. */
    environments: EnvironmentService
  }
}

/** Cordis plugin name. */
export const name = 'environment'

/** Services required before `ctx.environments` starts. */
export const inject = ['storageDomain']

/** Largest `idleSuspendMinutes` whose millisecond delay stays within {@link MAX_CLOCK_DELAY_MS}. */
export const MAX_IDLE_SUSPEND_MINUTES = Math.floor(MAX_CLOCK_DELAY_MS / 60_000)

/** Largest `leaseWaitSeconds` whose millisecond delay stays within {@link MAX_CLOCK_DELAY_MS}. */
export const MAX_LEASE_WAIT_SECONDS = Math.floor(MAX_CLOCK_DELAY_MS / 1_000)

/** Deployment configuration of `@moonweaveai/orsus-experimental-environment`. */
export interface Config {
  /** Preference-ordered provider kinds probed for isolated requests (residents); never falls back to `'host'`. */
  providers: string[]
  /** Preference-ordered provider kinds probed for work Session requests (`profile: 'session'`). */
  sessionProviders: string[]
  /** Minutes an unleased running environment waits before automatic idle suspend. */
  idleSuspendMinutes: number
  /** Days a suspended environment is kept before it is destroyed (volumes retained). */
  destroyAfterDays: number
  /** Host-wide maximum count of concurrently running environments; the default admits 4 `env-gui` plus 6 `env-core`. */
  maxRunningEnvironments: number
  /** Host-wide maximum aggregate memory in MiB across running environments. */
  maxTotalMemoryMiB: number
  /** Maximum seconds a queued lease waits for host capacity before failing with `ENVIRONMENT_CAPACITY`. */
  leaseWaitSeconds: number
  /** Minutes a lazy GUI display stack stays idle before stopping. */
  guiIdleStopMinutes: number
  /** Milliseconds the helper waits between the terminate signal and the forced kill of an on-demand GUI service. */
  guiProcessGraceMs: number
  /** Times an on-demand service is started before its early exit fails the start; a later one may need an earlier one. */
  guiStartAttempts: number
  /** Default milliseconds exclusive human input waits for already-admitted agent operations to drain. */
  inputDrainTimeoutMs: number
  /** Optional default digest-pinned image reference used by `resolve()` for non-host providers. */
  defaultImage?: string | undefined
  /** Default virtual CPU count filled by `resolve()` when omitted from a request. */
  defaultCpus: number
  /** Default memory allocation (MiB) filled by `resolve()` when omitted from a request. */
  defaultMemoryMiB: number
  /** Default GPU count filled by `resolve()` when omitted from a request. */
  defaultGpus: number
  /** Default egress network posture filled by `resolve()` for isolated providers. */
  defaultEgressPosture: EgressPosture
  /** Action classes that `snapshotBeforeAction()` snapshots before; empty by default. */
  snapshotBeforeActions: SnapshotActionClass[]
  /** Minutes a failed destroy of an expired environment waits before the next attempt. */
  destroyRetryMinutes: number
  /** Resource metering into `ctx.budget`. */
  metering: {
    /** When `true`, CPU seconds, GPU seconds, and disk go to `ctx.budget`; load fails when `ctx.budget` is absent. */
    enabled: boolean
    /** Seconds between samples of a running environment. */
    intervalSeconds: number
  }
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  providers: z.array(z.string().min(1)).default(['apple-container', 'docker']),
  sessionProviders: z.array(z.string().min(1)).default(['host']),
  idleSuspendMinutes: z.number().step(1).min(1).max(MAX_IDLE_SUSPEND_MINUTES).default(30),
  destroyAfterDays: z.number().step(1).min(1).default(30),
  maxRunningEnvironments: z.number().step(1).min(1).default(10),
  maxTotalMemoryMiB: z.number().step(1).min(1).default(12288),
  leaseWaitSeconds: z.number().step(1).min(1).max(MAX_LEASE_WAIT_SECONDS).default(120),
  guiIdleStopMinutes: z.number().step(1).min(1).max(MAX_IDLE_SUSPEND_MINUTES).default(10),
  guiProcessGraceMs: z.number().step(1).min(1).max(MAX_CLOCK_DELAY_MS).default(5_000),
  guiStartAttempts: z.number().step(1).min(1).default(4),
  inputDrainTimeoutMs: z.number().step(1).min(1).max(MAX_CLOCK_DELAY_MS).default(DEFAULT_INPUT_DRAIN_TIMEOUT_MS),
  defaultImage: z.union([z.string().min(1), z.const(undefined)]),
  defaultCpus: z.number().min(0.1).default(2),
  defaultMemoryMiB: z.number().step(1).min(1).default(1024),
  defaultGpus: z.number().step(1).min(0).default(0),
  defaultEgressPosture: z.union([z.const('balanced'), z.const('strict'), z.const('disabled')]).default('balanced'),
  snapshotBeforeActions: z.array(z.union(SNAPSHOT_ACTION_CLASSES.map(actionClass => z.const(actionClass)))).default([]),
  destroyRetryMinutes: z.number().step(1).min(1).max(MAX_IDLE_SUSPEND_MINUTES).default(60),
  metering: z.object({
    enabled: z.boolean().default(false),
    intervalSeconds: z.number().step(1).min(1).max(MAX_LEASE_WAIT_SECONDS).default(300),
  }).default({ enabled: false, intervalSeconds: 300 }),
})

/** Same-process dependencies accepted by {@link createEnvironmentPlugin}. */
export interface EnvironmentPluginOptions {
  /** Clock owning idle suspend, lease TTL, and capacity wait timers. */
  readonly clock: Clock
  /** Optional workspace path resolver for the built-in `host` provider. */
  readonly hostWorkspacePath?: (() => string) | undefined
  /** Optional host inspection hooks for dynamic runtime probing. */
  readonly runtimeProbeDeps?: HostRuntimeProbeDeps | undefined
}

/** Cordis plugin object providing `ctx.environments`. */
export interface EnvironmentPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Start the environment service and register the built-in `host` provider.
   * @param ctx - Host Cordis context with `storageDomain`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.environments` is mounted.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

const KNOWN_CONFIG_KEYS: readonly string[] = [
  'providers',
  'sessionProviders',
  'idleSuspendMinutes',
  'destroyAfterDays',
  'maxRunningEnvironments',
  'maxTotalMemoryMiB',
  'leaseWaitSeconds',
  'guiIdleStopMinutes',
  'guiProcessGraceMs',
  'guiStartAttempts',
  'inputDrainTimeoutMs',
  'defaultImage',
  'defaultCpus',
  'defaultMemoryMiB',
  'defaultGpus',
  'defaultEgressPosture',
  'snapshotBeforeActions',
  'destroyRetryMinutes',
  'metering',
]

function validateConfigAtLoad(config: Config): ImageRef | undefined {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) {
    throw new Error(`environment: unknown config key "${unknownKey}"`)
  }
  validateProviderList(config.providers, 'providers')
  validateProviderList(config.sessionProviders, 'sessionProviders')
  const unknownMetering = Object.keys(config.metering).find(key => key !== 'enabled' && key !== 'intervalSeconds')
  if (unknownMetering !== undefined) throw new Error(`environment: unknown config key "metering.${unknownMetering}"`)
  const repeated = config.snapshotBeforeActions.find((value, index) => config.snapshotBeforeActions.indexOf(value) !== index)
  if (repeated !== undefined) throw new Error(`environment: "snapshotBeforeActions" contains duplicate class "${repeated}"`)
  const rawDefaultImage: unknown = config.defaultImage
  if (rawDefaultImage === null) {
    throw new Error('environment: `defaultImage` cannot be null; supply a digest-pinned image or omit the key.')
  }
  if (config.defaultImage === undefined) return undefined
  return parseImageRef(config.defaultImage)
}

function validateProviderList(list: readonly string[], field: string): void {
  const seen = new Set<string>()
  for (const kind of list) {
    if (kind.trim().length === 0) {
      throw new Error(`environment: "${field}" must not contain blank provider names`)
    }
    if (seen.has(kind)) {
      throw new Error(`environment: "${field}" contains duplicate provider "${kind}"`)
    }
    seen.add(kind)
  }
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the environment plugin over an explicit clock; the module itself is the
 * plugin over `systemClock`.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object.
 */
export function createEnvironmentPlugin(options: EnvironmentPluginOptions): EnvironmentPlugin {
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
 * Open the `environment` storage domain, register the `host` provider, and mount `ctx.environments`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.environments` is provided.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

async function start(ctx: Context, config: Config, options: EnvironmentPluginOptions): Promise<void> {
  const defaultImage = validateConfigAtLoad(config)
  const budget = ctx.get('budget')
  if (config.metering.enabled && budget === undefined) {
    throw new Error('environment: `metering.enabled` needs `ctx.budget`; mount the budget plugin before environment or disable metering.')
  }
  const domain = await openEnvironmentDomain(ctx.storageDomain)
  const service = new EnvironmentServiceImpl(ctx, domain, {
    providers: config.providers,
    sessionProviders: config.sessionProviders,
    idleSuspendMinutes: config.idleSuspendMinutes,
    destroyAfterDays: config.destroyAfterDays,
    maxRunningEnvironments: config.maxRunningEnvironments,
    maxTotalMemoryMiB: config.maxTotalMemoryMiB,
    leaseWaitSeconds: config.leaseWaitSeconds,
    guiIdleStopMinutes: config.guiIdleStopMinutes,
    guiStartAttempts: config.guiStartAttempts,
    ...(defaultImage === undefined ? {} : { defaultImage }),
    defaultCpus: config.defaultCpus,
    defaultMemoryMiB: config.defaultMemoryMiB,
    defaultGpus: config.defaultGpus,
    defaultEgressPosture: config.defaultEgressPosture,
    snapshotBeforeActions: config.snapshotBeforeActions,
    destroyRetryMinutes: config.destroyRetryMinutes,
    meteringIntervalSeconds: config.metering.intervalSeconds,
    inputDrainTimeoutMs: config.inputDrainTimeoutMs,
  }, options.clock, {
    ...(config.metering.enabled ? { usageSink: budget } : {}),
    ...(options.runtimeProbeDeps === undefined ? {} : { runtimeProbeDeps: options.runtimeProbeDeps }),
  })

  // Everything between opening the domain and registering teardown can fail or find the fiber
  // already disposed; the service timers and the domain reservation must not outlive that.
  try {
    await service.initialize()
    const hostProvider = new HostEnvironmentProvider({
      readProviders: () => ({
        fs: ctx.get('fs'),
        subprocess: ctx.get('subprocess'),
        sandbox: ctx.get('sandbox'),
      }),
      ...(options.hostWorkspacePath === undefined ? {} : { workspacePath: options.hostWorkspacePath }),
    })
    hydrateProviderRecords(service.list({ provider: 'host' }), hostProvider)

    // Cordis runs the yielded disposers in reverse: the service is withdrawn from dependents first,
    // then the host provider unregisters, and only then do the service and domain close.
    const locationResolver = new EnvironmentLocationResolver(ctx, service)
    ctx.effect(function* () {
      yield async () => {
        await service.dispose()
        await domain.close()
      }
      yield service.registerProvider(hostProvider)
      yield service.registerProcessLauncher(remoteHelperLauncherResolver(config.guiProcessGraceMs))
      yield ctx.provide('workspaceLocationResolver', locationResolver)
      yield ctx.provide('environments', service)
    }, 'environment.service')
  } catch (error: unknown) {
    await service.dispose()
    await domain.close()
    throw error
  }
}
