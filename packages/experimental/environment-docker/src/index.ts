/**
 * Docker-compatible environment provider: runs agent environments as rootless, non-privileged
 * containers on a per-environment internal network, controlled over an Engine API Unix socket
 * (Docker Engine, rootless Podman, OrbStack, Colima, Docker Desktop), and registers them as the
 * `docker` provider of `ctx.environments`.
 * @module @moonweaveai/orsus-experimental-environment-docker
 */

import { homedir } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import { hydrateProviderRecords } from '@moonweaveai/orsus-experimental-environment'
import { Config, resolveDockerSpec } from './config.ts'
import { DockerEnvironmentProvider, type HelperClientFactory } from './provider.ts'
import { isEgressSeam } from './egress.ts'
import { ContainerRuntimeServiceImpl } from './runtime-service.ts'
import { assertSocketRootUsable, createDefaultSocketRoot } from './socket-directory.ts'
import type { EgressSeam, HostFacts, RuntimeSocketCandidate } from './types.ts'

export * from './admin-only.ts'
export * from './config.ts'
export * from './containers.ts'
export * from './egress.ts'
export * from './engine.ts'
export * from './errors.ts'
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
  const provider = new DockerEnvironmentProvider({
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
    spec,
    host,
    detect: signal => provider.detectRuntime(signal),
    listProviders: () => ctx.environments.listProviders(),
    useRegistryMirror: (mirror) => { provider.useRegistryMirror(mirror) },
  })

  hydrateProviderRecords(ctx.environments.list({ provider: provider.kind }), provider)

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

/** Read the `egress` service at each attachment; it is optional, so it is not a declared injection. */
function mountedEgress(ctx: Context): EgressSeam | undefined {
  const service: unknown = ctx.get('egress' as string)
  return isEgressSeam(service) ? service : undefined
}
