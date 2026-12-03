/**
 * Apple container environment provider: runs one Linux VM per container on macOS 26+
 * Apple silicon (`isolation: 'vm'`) and connects over `vsock` or `exec-stdio`.
 * @module @moonweaveai/dsh-experimental-environment-apple-container
 */

import type { Context } from '@moonweaveai/cordis'
import { hydrateProviderRecords } from '@moonweaveai/dsh-experimental-environment'
import type { HelperLaunch } from '@moonweaveai/dsh-remote-helper'
import z from '@moonweaveai/schemastery'
import { NodeAppleContainerCliRunner } from './cli.ts'
import { MAX_TIMER_MS, MAX_VSOCK_PORT, readHostInfo, resolveAppleContainerConfig } from './config.ts'
import { AppleContainerEnvironmentProvider } from './provider.ts'
import type {
  AppleContainerTransportPreference,
  EnvironmentAppleContainerPluginOptions,
} from './types.ts'

export type * from './types.ts'
export * from './config.ts'
export * from './cli.ts'
export * from './isolation.ts'
export * from './provider.ts'

/** Cordis plugin name. */
export const name = 'environment-apple-container'

/** Services required before the provider registers. */
export const inject = ['environments']

/** Deployment configuration of `@moonweaveai/dsh-experimental-environment-apple-container`. */
export interface Config {
  /** Path or command name of the Apple `container` CLI executable. */
  binaryPath: string
  /** Minimum Darwin kernel major version accepted by `probe()` (`25` corresponds to macOS 26). */
  minDarwinMajor: number
  /** Transport selection: `'auto'` uses `vsock` when available and falls back to `exec-stdio`. */
  transport: AppleContainerTransportPreference
  /** Guest vsock port where the helper accepts its administrative RPC channel. */
  vsockAdminPort: number
  /** Deadline in milliseconds for the hybrid-vsock host socket handshake. */
  vsockHandshakeTimeoutMs: number
  /** Absolute POSIX path of the remote helper entry inside container images. */
  helperPath: string
  /** Absolute POSIX path inside container images holding the helper's lowercase SHA-256 hex digest. */
  helperIntegrityPath: string
  /** Optional host-pinned lowercase SHA-256 of the helper entry; overrides reading `helperIntegrityPath`. */
  helperHash?: string | undefined
  /** Helper launch mode inside the container (`executable` or `node-script`). */
  helperLaunch: HelperLaunch
  /** Absolute POSIX default workspace directory inside the container. */
  workspace: string
  /** Mount container root filesystems read-only with a writable `/tmp` tmpfs. */
  readOnlyRootfs: boolean
  /** Optional container network name used for non-disabled egress postures. */
  networkName?: string | undefined
  /** Host directory storing per-environment persistent volume subdirectories; omit to resolve under the user home. */
  volumesDirectory?: string | undefined
  /** Short host directory storing per-environment `/run/cantilune-helper` Unix socket mounts; omit for a per-user `/tmp` path. */
  socketDirectory?: string | undefined
  /** Default virtual CPU count applied when creating containers. */
  defaultCpus: number
  /** Default memory allocation in MiB applied when creating containers. */
  defaultMemoryMiB: number
  /** Deadline in milliseconds for control CLI commands (`--version`, `system status`, `create`, `start`, `delete`, `inspect`, `stats`). */
  commandTimeoutMs: number
  /** Graceful stop timeout in seconds passed to `container stop --time`. */
  stopTimeoutSeconds: number
  /** Grace period in milliseconds between `SIGTERM` and `SIGKILL` when terminating owned CLI child processes. */
  killGraceMs: number
  /** Maximum bytes captured from stdout or stderr of one control CLI invocation. */
  maxOutputBytes: number
  /** Administrative RPC request and teardown deadline in milliseconds passed to `@moonweaveai/dsh-remote-helper`. */
  requestTimeoutMs: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes: number
  /** Maximum concurrent ordinary helper RPC requests. */
  maxPending: number
  /** Remote helper heartbeat lease window in milliseconds. */
  leaseMs: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const helperLaunchSchema: z<HelperLaunch> = z.union([
  z.object({ kind: z.const('executable').required() }),
  z.object({
    kind: z.const('node-script').required(),
    node: z.string().required(),
    bootstrapPath: z.string(),
    bootstrapHash: z.string(),
  }),
])

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  binaryPath: z.string().default('container'),
  minDarwinMajor: z.number().step(1).min(1).max(999).default(25),
  transport: z.union([z.const('auto'), z.const('vsock'), z.const('exec-stdio')]).default('auto'),
  vsockAdminPort: z.number().step(1).min(1).max(MAX_VSOCK_PORT).default(5252),
  vsockHandshakeTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(5_000),
  helperPath: z.string().default('/opt/cantilune/helper'),
  helperIntegrityPath: z.string().default('/opt/cantilune/helper.sha256'),
  helperHash: z.string(),
  helperLaunch: helperLaunchSchema.default({ kind: 'executable' }),
  workspace: z.string().default('/workspace'),
  readOnlyRootfs: z.boolean().default(true),
  networkName: z.string(),
  volumesDirectory: z.string(),
  socketDirectory: z.string(),
  defaultCpus: z.number().min(0.1).default(2),
  defaultMemoryMiB: z.number().step(1).min(64).default(1024),
  commandTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  stopTimeoutSeconds: z.number().step(1).min(1).max(3_600).default(10),
  killGraceMs: z.number().step(1).min(1).max(60_000).default(3_000),
  maxOutputBytes: z.number().step(1).min(1024).max(64 * 1024 * 1024).default(1024 * 1024),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxFrameBytes: z.number().step(1).min(1024).max(64 * 1024 * 1024).default(64 * 1024 * 1024),
  maxPending: z.number().step(1).min(1).max(128).default(128),
  leaseMs: z.number().step(1).min(3_000).max(600_000).default(30_000),
})

/** Cordis plugin object registering the `apple-container` environment provider. */
export interface EnvironmentAppleContainerPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Validate configuration, register the `apple-container` provider, and hydrate persisted records.
   * @param ctx - Host Cordis context with `environments`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over injected CLI runner, host info, or vsock dialer dependencies; the module
 * itself is the plugin over {@link NodeAppleContainerCliRunner} and live Host OS facts.
 * @param options - same-process dependencies.
 * @returns Cordis plugin object registering the `apple-container` provider.
 */
export function createEnvironmentAppleContainerPlugin(
  options: EnvironmentAppleContainerPluginOptions = {},
): EnvironmentAppleContainerPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => {
      start(ctx, config, options)
    },
  }
}

/**
 * Validate configuration, register the `apple-container` provider with `ctx.environments`,
 * and hydrate persisted records.
 * @param ctx - Host Cordis context with `environments`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: EnvironmentAppleContainerPluginOptions): void {
  const host = options.host ?? readHostInfo()
  const spec = resolveAppleContainerConfig(config, host)
  const cli = options.createCliRunner !== undefined
    ? options.createCliRunner(spec)
    : new NodeAppleContainerCliRunner({
      binaryPath: spec.binaryPath,
      killGraceMs: spec.killGraceMs,
      maxOutputBytes: spec.maxOutputBytes,
    })

  const provider = new AppleContainerEnvironmentProvider({
    spec,
    cli,
    host,
    ...(options.vsockDialerFactory === undefined ? {} : { vsockDialerFactory: options.vsockDialerFactory }),
  })

  hydrateProviderRecords(ctx.environments.list({ provider: provider.kind }), provider)

  // Cordis runs yielded disposers in reverse: unregister before disposing helper links and CLI children.
  ctx.effect(function* () {
    yield () => provider.dispose()
    yield ctx.environments.registerProvider(provider)
  }, 'environment-apple-container.provider')
}
