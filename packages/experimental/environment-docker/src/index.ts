/**
 * Docker-compatible environment provider: runs agent environments as rootless, non-privileged
 * containers on a per-environment internal network, controlled over an Engine API Unix socket
 * (Docker Engine, rootless Podman, OrbStack, Colima, Docker Desktop), and registers them as the
 * `docker` provider of `ctx.environments`.
 * @module @moonweaveai/orsus-experimental-environment-docker
 */

import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentError, hydrateProviderRecords } from '@moonweaveai/orsus-experimental-environment'
import { createComputerEngine } from './computer-engine.ts'
import { COMPUTER_IMAGE_BUNDLE_DIRECTORY, COMPUTER_IMAGE_PIN_FILE, ComputerImages } from './computer-image.ts'
import { desktopRuntimeRoot } from './managed-engine.ts'
import { Config, resolveDockerSpec } from './config.ts'
import { DockerEnvironmentProvider, type HelperClientFactory } from './provider.ts'
import { isEgressSeam } from './egress.ts'
import { ContainerRuntimeServiceImpl } from './runtime-service.ts'
import { assertSocketRootUsable, createDefaultSocketRoot } from './socket-directory.ts'
import type { EgressSeam, HostFacts, RuntimeSocketCandidate } from './types.ts'

export * from './admin-only.ts'
export * from './computer-engine.ts'
export * from './computer-image.ts'
export * from './config.ts'
export * from './containers.ts'
export * from './egress.ts'
export * from './engine.ts'
export * from './errors.ts'
export * from './linux-engine.ts'
export * from './managed-engine.ts'
export * from './network-subnets.ts'
export * from './onboarding.ts'
export * from './provider.ts'
export * from './runtime-detection.ts'
export * from './runtime-service.ts'
export * from './runtime.ts'
export * from './socket-directory.ts'
export * from './tunnel-frames.ts'
export * from './tunnel.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'environment-docker'

/** Services required before the provider registers. */
export const inject = ['environments']

/** Same-process dependencies accepted by {@link createEnvironmentDockerPlugin}. */
export interface EnvironmentDockerPluginOptions {
  /** Builds helper clients; defaults to a real `RemoteHelperClient`. */
  readonly helpers?: HelperClientFactory | undefined
  /** Egress gateway the internal networks attach to; absent reads the mounted `egress` service. */
  readonly egress?: EgressSeam | undefined
  /** Host facts for resolving omitted paths; defaults to `DOCKER_HOST`, the home directory, and the process platform. */
  readonly host?: HostFacts | undefined
  /** Optional custom list of typed candidate Docker sockets consulted during auto-discovery (`socketPath === ''`). */
  readonly runtimeCandidates?: (() => readonly RuntimeSocketCandidate[]) | undefined
  /** Optional custom list of candidate Docker sockets consulted during auto-discovery (`socketPath === ''`). */
  readonly socketCandidates?: (() => readonly string[]) | undefined
  /** Optional file-existence predicate for Unix socket candidates during detection. */
  readonly pathExists?: ((socketPath: string) => boolean) | undefined
}

/** Cordis plugin object registering the `docker` environment provider. */
export interface EnvironmentDockerPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Register the `docker` provider and rehydrate its persisted records.
   * @param ctx - Host Cordis context with `environments`.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over explicit same-process dependencies; the module itself is the plugin over the defaults.
 * @param options - helper factory, egress gateway, and Host facts.
 * @returns Cordis plugin object.
 */
export function createEnvironmentDockerPlugin(options: EnvironmentDockerPluginOptions): EnvironmentDockerPlugin {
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
 * Register the `docker` environment provider with `ctx.environments`.
 * @param ctx - Host Cordis context with `environments`.
 * @param config - validated plugin configuration.
 * @throws Error when the configuration is invalid, before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}
/* jscpd:ignore-end */

function start(ctx: Context, config: Config, options: EnvironmentDockerPluginOptions): void {
  const host: HostFacts = options.host ?? {
    dockerHost: process.env.DOCKER_HOST,
    homeDir: homedir(),
    platform: process.platform,
    xdgRuntimeDir: process.env.XDG_RUNTIME_DIR,
    uid: process.getuid?.(),
    arch: process.arch,
  }
  const spec = resolveDockerSpec(config, host)
  if (spec.dataStreams === 'sockets') {
    if (spec.socketRootIsDefault) createDefaultSocketRoot(spec.socketRoot)
    assertSocketRootUsable(spec.socketRoot)
  }
  const automatic = spec.socketPath === '' && !host.dockerHost
    && options.runtimeCandidates === undefined && options.socketCandidates === undefined
  // One interface, three starters; an explicit socket, `DOCKER_HOST` or a supplied candidate list is always used as given.
  const engine = automatic ? createComputerEngine(host, spec, undefined, () => hostProxy(ctx)) : undefined
  const runtimeRoot = desktopRuntimeRoot()
  const pinFile = spec.computer.imagePinFile !== '' ? spec.computer.imagePinFile
    : runtimeRoot === undefined ? undefined : join(runtimeRoot, COMPUTER_IMAGE_PIN_FILE)
  const images = new ComputerImages({
    pinFile,
    bundledDirectory: pinFile === undefined ? undefined : join(dirname(pinFile), COMPUTER_IMAGE_BUNDLE_DIRECTORY),
    cacheDirectory: spec.computer.cacheDirectory,
    attempts: spec.computer.downloadAttempts,
  })
  const provider = new DockerEnvironmentProvider({
    ...(engine === undefined ? {} : { managed: engine }),
    images,
    spec,
    helpers: options.helpers,
    egress: options.egress ?? (() => mountedEgress(ctx)),
    host,
    runtimeCandidates: options.runtimeCandidates,
    socketCandidates: options.socketCandidates,
    pathExists: options.pathExists,
    warn: (message) => { ctx.logger('environment-docker').warn(message) },
  })
  const runtimeService = new ContainerRuntimeServiceImpl({
    canBootstrapLocalContainer: () => engine?.ready() === true,
    setup: () => engine?.status() ?? images.status(),
    ...(engine === undefined ? {} : {
      bootstrap: async (signal: AbortSignal) => {
        await engine.setup(signal)
        const probe = await provider.prepareRuntime(signal)
        if (!probe.available) throw new EnvironmentError(probe.reason ?? 'The container engine did not answer.', 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker' })
        await provider.prepareComputerImage(signal)
      },
    }),
    spec,
    host,
    detect: signal => provider.detectRuntime(signal),
    listProviders: () => ctx.environments.listProviders(),
    useRegistryMirror: (mirror) => { provider.useRegistryMirror(mirror) },
  })
  hydrateProviderRecords(ctx.environments.list({ provider: provider.kind }), provider)

  let reconciling = false
  const notifyRuntimeReady = (): void => {
    void runtimeService.reprobe().catch((error: unknown) => {
      ctx.logger('environment-docker').warn(error instanceof Error ? error.message : String(error))
    })
    void ctx.environments.probeRuntimeAvailability().catch((error: unknown) => {
      ctx.logger('environment-docker').warn(error instanceof Error ? error.message : String(error))
    })
    if (reconciling) return
    reconciling = true
    void (async () => {
      for (const record of ctx.environments.list({ provider: provider.kind, state: 'failed' })) {
        if (record.providerInstanceId === undefined || record.hold !== undefined) continue
        if (await provider.isInstanceRunning(record.providerInstanceId)) {
          await ctx.environments.startEnv(record.id).catch((error: unknown) => {
            ctx.logger('environment-docker').warn(error instanceof Error ? error.message : String(error))
          })
        }
      }
    })().catch((error: unknown) => {
      ctx.logger('environment-docker').warn(error instanceof Error ? error.message : String(error))
    }).finally(() => {
      reconciling = false
    })
  }
  provider.setRuntimeReadyListener(notifyRuntimeReady)

  // A setup that waited for Windows to restart, or a ready managed engine, attaches by itself at startup.
  if (engine?.resumes() === true || engine?.ready() === true) {
    void provider.prepareRuntime().then(async (probe) => {
      if (probe.available) {
        notifyRuntimeReady()
        await provider.prepareComputerImage()
      }
    }).catch((error: unknown) => {
      ctx.logger('environment-docker').warn(error instanceof Error ? error.message : String(error))
    })
  }

  // Cordis runs yielded disposers in reverse: stop reacting to egress mounts, withdraw ctx.containerRuntime,
  // unregister the provider, await in-flight probe quiescence, then release containers.
  ctx.effect(function* () {
    yield () => provider.dispose()
    yield () => runtimeService.dispose()
    yield ctx.environments.registerProvider(provider)
    yield ctx.provide('containerRuntime', runtimeService)
    if (options.egress === undefined) {
      // Attach hydrated non-disabled containers as soon as `ctx.egress` finishes its asynchronous startup (or reloads).
      yield ctx.inject(['egress' as string], (egressCtx) => {
        egressCtx.effect(function* () {
          provider.reattachPendingEgress()
          // The unloaded service closed its sockets; forget the attachments so the next mount re-attaches.
          yield () => provider.detachMountedEgress()
        }, 'environment-docker.egress-attachments')
      }).dispose
    }
  }, 'environment-docker.provider')
}

/** The proxy the Host's egress routing uses for package downloads; absent without that service. */
async function hostProxy(ctx: Context): Promise<string | undefined> {
  const egress = ctx.get('egress' as string) as { hostProxy?(url: URL): Promise<string | undefined> } | undefined
  return await egress?.hostProxy?.(new URL('https://archive.ubuntu.com/'))
}

/** Read the `egress` service at each attachment; it is optional, so it is not a declared injection. */
function mountedEgress(ctx: Context): EgressSeam | undefined {
  const service: unknown = ctx.get('egress' as string)
  return isEgressSeam(service) ? service : undefined
}
