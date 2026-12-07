/**
 * `ssh` environment provider: binds configured SSH aliases as persistent
 * `isolation: 'remote'` environments over `@moonweaveai/cantilune-ssh` helper links.
 * @module @moonweaveai/cantilune-experimental-environment-ssh/provider
 */

import {
  abortErrorOf,
  EnvironmentError,
  gateHelperConnection,
  openSingleFlight,
  type EnvironmentId,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '@moonweaveai/cantilune-experimental-environment'
import { aliasConnectionOf, sshAliasOfImage, type SshAliasConfig } from './alias.ts'
import type { SshHelperLink, SshHelperLinkFactory } from './link.ts'

interface SshInstance {
  readonly id: EnvironmentId
  readonly instanceId: string
  readonly alias: string
  spec: EnvironmentSpec
  /** `true` between `start()` and `stop()`, and after hydrating a record persisted as running. */
  running: boolean
  link: SshHelperLink | undefined
  /** Epoch milliseconds of the latest start, or of hydration for a record persisted as running; `undefined` while stopped. */
  startedAt: number | undefined
  /** Handshake in flight; shared by every caller and owned by the instance, never by one caller's signal. */
  opening: Promise<SshHelperLink> | undefined
  /** Cancels `opening` when the instance is released. */
  openAbort: AbortController | undefined
  readonly connections: Set<() => void>
}

/** Options for constructing an {@link SshEnvironmentProvider}. */
export interface SshEnvironmentProviderOptions {
  /** Bound aliases and their helper coordinates; at least one entry. */
  readonly aliases: ReadonlyMap<string, SshAliasConfig>
  /** Opens helper links; the provider disposes every link it opens. */
  readonly links: SshHelperLinkFactory
  /** Client platform reported by the probe; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Clock in epoch milliseconds used for GPU-time accounting; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
}

/**
 * Environment provider whose instances are SSH aliases. The remote host is never
 * created, started, or removed by this provider: `start()` opens a verified helper link,
 * and `stop()`, `pause()`, and `remove()` release it, which makes the helper clean up the
 * remote ranges it manages. Files and processes outside those ranges stay untouched.
 */
export class SshEnvironmentProvider implements EnvironmentProvider {
  /** Provider kind identifier. */
  readonly kind = 'ssh' as const
  /** Isolation level: another machine reached over SSH. */
  readonly isolation = 'remote' as const

  private readonly instances = new Map<string, SshInstance>()
  private readonly aliases: ReadonlyMap<string, SshAliasConfig>
  private readonly links: SshHelperLinkFactory
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private disposed = false

  /**
   * @param options - bound aliases, link factory, and client platform.
   */
  constructor(options: SshEnvironmentProviderOptions) {
    this.aliases = options.aliases
    this.links = options.links
    this.platform = options.platform ?? process.platform
    this.now = options.now ?? Date.now
  }

  /**
   * Report whether the SSH helper client can run here. No remote host is contacted;
   * reachability is verified by {@link start}.
   * @param signal - cancels the probe.
   * @returns `available` on Linux and macOS clients, with the bound alias count.
   */
  probe(signal?: AbortSignal): Promise<ProbeResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    if (this.platform !== 'linux' && this.platform !== 'darwin') {
      return Promise.resolve({
        available: false,
        isolation: 'remote',
        reason: `the SSH helper client requires a POSIX Host, found ${this.platform}`,
      })
    }
    return Promise.resolve({
      available: true,
      isolation: 'remote',
      runtime: `ssh (${this.aliases.size} bound alias${this.aliases.size === 1 ? '' : 'es'})`,
    })
  }

  /**
   * Register one environment instance for the alias named by `spec.image`; no remote effect.
   * @param spec - resolved specification whose image is an SSH alias reference.
   * @param id - durable environment identifier.
   * @param signal - cancels creation.
   * @returns the provider instance id and the alias's configured remote workspace.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the image names no configured alias or the
   *   specification asks for more GPUs than the alias offers.
   */
  create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    if (this.disposed) return Promise.reject(this.closed())
    const alias = sshAliasOfImage(spec.image)
    const config = alias === undefined ? undefined : this.aliases.get(alias)
    if (alias === undefined || config === undefined) {
      return Promise.reject(new EnvironmentError(
        `Image '${spec.image}' does not name a configured SSH alias; build it with sshImageRef(alias) for one of: ${[...this.aliases.keys()].join(', ')}.`,
        'ENVIRONMENT_INPUT_INVALID',
        { environmentId: id, provider: this.kind },
      ))
    }
    const excess = this.gpuExcess(alias, config, spec, id)
    if (excess !== undefined) return Promise.reject(excess)
    const instanceId = `ssh:${alias}:${id}`
    this.instances.set(instanceId, newInstance(id, instanceId, alias, spec, false, undefined))
    return Promise.resolve({ instanceId, workspacePath: config.workspace })
  }

  /**
   * Open and verify the helper link of the instance's alias; idempotent while running.
   * @param id - provider instance identifier.
   * @param signal - cancels the connection attempt.
   * @returns resolution once the link is verified.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the host or helper does not verify.
   */
  async start(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    instance.running = true
    try {
      const link = await this.openLink(instance, signal)
      if (instance.link !== link) throw this.releasedWhileOpening(instance)
      instance.startedAt ??= this.now()
    } catch (error: unknown) {
      instance.running = false
      throw error
    }
  }

  /**
   * Close active connection handles and release the helper link, which runs remote helper cleanup.
   * @param id - provider instance identifier.
   * @param signal - cancels stop before any release begins.
   * @returns resolution once the link is released.
   */
  async stop(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    await this.release(this.require(id))
  }

  /**
   * Suspend the instance; identical to {@link stop} because the remote host keeps running.
   * @param id - provider instance identifier.
   * @param signal - cancels pause before any release begins.
   * @returns resolution once the link is released.
   */
  pause(id: string, signal?: AbortSignal): Promise<void> {
    return this.stop(id, signal)
  }

  /**
   * Forget the instance after releasing its link; the remote host and its files stay as they are.
   * @param id - provider instance identifier.
   * @param _keepVolumes - ignored because the provider manages no volumes.
   * @param signal - cancels removal before any release begins.
   * @returns resolution once the instance is forgotten.
   */
  async remove(id: string, _keepVolumes: boolean, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    if (instance === undefined) return
    try {
      await this.release(instance)
    } finally {
      this.instances.delete(id)
    }
  }

  /**
   * Open a `remote-helper` connection with transport `'ssh'`. All handles of one instance
   * share its helper link; a link lost to a dropped SSH session fails requests until the
   * environment is suspended and leased again.
   * @param id - provider instance identifier.
   * @param signal - cancels connection establishment.
   * @returns a connection whose helper connection forwards to the instance's shared helper link until closed.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the instance is not running.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` when the provider has been disposed.
   */
  async connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) throw this.notRunning(instance)
    const link = await this.openLink(instance, signal)
    if (instance.link !== link) throw this.releasedWhileOpening(instance)
    let closed = false
    const onClose = (): void => {
      closed = true
      instance.connections.delete(onClose)
    }
    instance.connections.add(onClose)
    return {
      kind: 'remote-helper',
      transport: 'ssh',
      connection: gateHelperConnection(link.connection, () => {
        if (closed) throw this.notRunning(instance)
      }, () => {
        onClose()
        return Promise.resolve()
      }),
      close: () => {
        onClose()
        return Promise.resolve()
      },
    }
  }

  /**
   * Report allocation statistics; the remote host's real usage is not sampled.
   * @param id - provider instance identifier.
   * @param signal - cancels stats collection.
   * @returns the spec's memory while running and zero CPU seconds. An environment with GPUs also reports
   *   `gpuSeconds`: the requested GPU count times the seconds since it started, the time the GPUs were reserved.
   */
  stats(id: string, signal?: AbortSignal): Promise<EnvironmentStats> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    if (this.disposed) return Promise.reject(this.closed())
    const instance = this.instances.get(id)
    if (instance === undefined) return Promise.reject(notFound(id))
    const gpus = instance.spec.resources.gpus
    const gpuSeconds = instance.running && gpus > 0 && instance.startedAt !== undefined
      ? gpus * Math.max(0, this.now() - instance.startedAt) / 1000
      : undefined
    return Promise.resolve({
      memoryMiB: instance.running ? instance.spec.resources.memoryMiB : 0,
      cpuSeconds: 0,
      ...(gpuSeconds === undefined ? {} : { gpuSeconds }),
      running: instance.running,
    })
  }

  /**
   * Adopt the replaced resources of a non-running instance so `stats()` reports them.
   * @param id - provider instance identifier.
   * @param spec - complete specification the record holds after the update.
   * @returns resolution once the instance holds `spec`.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when `spec` asks for more GPUs than the alias offers.
   */
  reconfigure(id: string, spec: EnvironmentSpec): Promise<void> {
    return Promise.resolve().then(() => {
      const instance = this.require(id)
      const excess = this.gpuExcess(instance.alias, this.aliases.get(instance.alias), spec, instance.id)
      if (excess !== undefined) throw excess
      instance.spec = spec
    })
  }

  /**
   * Restore tracking for a persisted record after a process restart. A record persisted as
   * running reconnects on the next {@link connect}; no link survives a restart.
   * @param instanceId - stored provider instance id.
   * @param id - durable environment id.
   * @param spec - reconstructed spec.
   * @param running - whether the stored record is running.
   */
  hydrate(instanceId: string, id: EnvironmentId, spec: EnvironmentSpec, running: boolean): void {
    const alias = sshAliasOfImage(spec.image)
    if (this.instances.has(instanceId) || alias === undefined) return
    this.instances.set(instanceId, newInstance(id, instanceId, alias, spec, running, running ? this.now() : undefined))
  }

  /**
   * Cancel handshakes in flight, release every helper link, and close every connection handle; records stay
   * persisted. Every later operation fails with `ENVIRONMENT_CLOSED`. Instances persisted as running reconnect
   * on their next lease after hydration by a new provider.
   * @returns resolution once every link is released; rejects with the first release failure.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const outcomes = await Promise.allSettled([...this.instances.values()].map(instance => this.release(instance)))
    this.instances.clear()
    const failed = outcomes.find(outcome => outcome.status === 'rejected')
    if (failed !== undefined) throw failed.reason
  }

  private require(id: string): SshInstance {
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    if (instance === undefined) throw notFound(id)
    return instance
  }

  /** The refusal for a specification that asks for more GPUs than `config` offers, or `undefined` when it fits. */
  private gpuExcess(
    alias: string,
    config: SshAliasConfig | undefined,
    spec: EnvironmentSpec,
    id: EnvironmentId,
  ): EnvironmentError | undefined {
    const offered = config?.gpus ?? 0
    if (spec.resources.gpus <= offered) return undefined
    return new EnvironmentError(
      `SSH alias '${alias}' offers ${offered} GPU(s) to environments but the environment asks for ${spec.resources.gpus}; set \`aliases.${alias}.gpus\` to the count the host can serve, or request fewer.`,
      'ENVIRONMENT_INPUT_INVALID',
      { environmentId: id, provider: this.kind },
    )
  }

  private closed(): EnvironmentError {
    return new EnvironmentError('SSH environment provider is closed.', 'ENVIRONMENT_CLOSED', { provider: this.kind })
  }

  private notRunning(instance: SshInstance): EnvironmentError {
    return new EnvironmentError(
      `SSH environment instance '${instance.instanceId}' is not running and cannot accept connections.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state: 'stopped' },
    )
  }

  private releasedWhileOpening(instance: SshInstance): EnvironmentError {
    return new EnvironmentError(
      `SSH environment instance '${instance.instanceId}' was released while its helper link was opening.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state: 'stopped' },
    )
  }

  /**
   * Share one handshake among all callers. A caller's `signal` only stops that caller from waiting;
   * the handshake itself is cancelled by {@link release}.
   */
  private async openLink(instance: SshInstance, signal?: AbortSignal): Promise<SshHelperLink> {
    if (instance.link !== undefined) return instance.link
    const config = this.aliases.get(instance.alias)
    if (config === undefined) {
      throw new EnvironmentError(
        `SSH alias '${instance.alias}' is no longer configured; restore it in the environment-ssh configuration.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    return openSingleFlight(instance, openSignal => this.openOnce(instance, config, openSignal), signal)
  }

  private async openOnce(instance: SshInstance, config: SshAliasConfig, signal: AbortSignal): Promise<SshHelperLink> {
    try {
      const link = await this.links.open(instance.alias, aliasConnectionOf(config), signal)
      if (signal.aborted) {
        await link.dispose()
        throw this.releasedWhileOpening(instance)
      }
      instance.link = link
      return link
    } catch (error: unknown) {
      if (signal.aborted) throw this.releasedWhileOpening(instance)
      throw new EnvironmentError(
        `SSH alias '${instance.alias}' did not verify its helper: ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  private async release(instance: SshInstance): Promise<void> {
    instance.running = false
    for (const close of [...instance.connections]) close()
    instance.openAbort?.abort(new Error('SSH environment instance was released.'))
    const pending = instance.opening
    // A cancelled or failed open already reported its error to the callers waiting on it.
    if (pending !== undefined) await pending.catch(() => undefined)
    const link = instance.link
    instance.link = undefined
    instance.startedAt = undefined
    await link?.dispose()
  }
}

function newInstance(
  id: EnvironmentId,
  instanceId: string,
  alias: string,
  spec: EnvironmentSpec,
  running: boolean,
  startedAt: number | undefined,
): SshInstance {
  return {
    id,
    instanceId,
    alias,
    spec,
    running,
    startedAt,
    link: undefined,
    opening: undefined,
    openAbort: undefined,
    connections: new Set(),
  }
}

function notFound(id: string): EnvironmentError {
  return new EnvironmentError(`SSH environment instance '${id}' does not exist.`, 'ENVIRONMENT_NOT_FOUND', {
    provider: 'ssh',
  })
}
