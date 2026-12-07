/**
 * Built-in `host` environment provider: represents the local Host execution world
 * (`isolation: 'same-world'`) wrapping the mounted local `ctx.fs`, `ctx.subprocess`,
 * and `ctx.sandbox` providers.
 * @module @moonweaveai/cantilune-experimental-environment/host-provider
 */

import { abortErrorOf } from './capacity.ts'
import { EnvironmentError } from './errors.ts'
import type { HostEnvironmentProviders, EnvironmentProvider, RemoteHelperConnection } from './host-types.ts'
import type { EnvironmentId } from './ids.ts'
import { specOfRecord } from './service.ts'
import type {
  EnvironmentRecord,
  EnvironmentSpec,
  EnvironmentStats,
  ProbeResult,
  ProviderCreateResult,
} from './types.ts'

interface HostInstance {
  readonly id: EnvironmentId
  readonly instanceId: string
  spec: EnvironmentSpec
  running: boolean
  readonly connections: Set<() => void>
}

/** Options for constructing a {@link HostEnvironmentProvider}. */
export interface HostEnvironmentProviderOptions {
  /** Reads the live local `fs`, `subprocess`, and `sandbox` services from the Host context. */
  readonly readProviders: () => HostEnvironmentProviders
  /** Working directory reported as the host workspace path; defaults to `process.cwd()`. */
  readonly workspacePath?: (() => string) | undefined
}

/**
 * Environment provider representing the local Host machine itself (`isolation: 'same-world'`).
 * Connections returned by {@link connect} expose the Host context's `fs`, `subprocess`, and
 * `sandbox` providers directly without containerization or a remote helper.
 */
export class HostEnvironmentProvider implements EnvironmentProvider {
  /** Provider kind identifier. */
  readonly kind = 'host' as const
  /** Isolation level: same kernel, filesystem, and process namespace as the Host. */
  readonly isolation = 'same-world' as const

  private readonly instances = new Map<string, HostInstance>()
  private readonly readProviders: () => HostEnvironmentProviders
  private readonly workspacePath: () => string

  /**
   * @param options - Host provider accessors bound to one Cordis context.
   */
  constructor(options: HostEnvironmentProviderOptions) {
    this.readProviders = options.readProviders
    this.workspacePath = options.workspacePath ?? (() => process.cwd())
  }

  /**
   * Probe local Host availability. Always reports available unless `signal` is aborted.
   * @param signal - cancels the probe.
   * @returns probe result with `isolation: 'same-world'`.
   */
  probe(signal?: AbortSignal): Promise<ProbeResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    return Promise.resolve({
      available: true,
      isolation: 'same-world',
      runtime: `host (${process.platform}/${process.arch})`,
    })
  }

  /**
   * Register one logical Host environment instance.
   * @param spec - resolved specification.
   * @param id - durable environment identifier.
   * @param signal - cancels creation.
   * @returns provider instance id and host workspace path.
   */
  create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    const instanceId = `host:${id}`
    this.instances.set(instanceId, {
      id,
      instanceId,
      spec,
      running: false,
      connections: new Set(),
    })
    return Promise.resolve({
      instanceId,
      workspacePath: this.workspacePath(),
    })
  }

  /**
   * Mark a logical Host environment instance running.
   * @param id - provider instance identifier.
   * @param signal - cancels startup.
   * @returns resolution once marked running.
   */
  start(id: string, signal?: AbortSignal): Promise<void> {
    return this.withInstance(id, signal, (instance) => {
      instance.running = true
      return Promise.resolve()
    })
  }

  /**
   * Stop a logical Host environment instance and close its active connection handles.
   * @param id - provider instance identifier.
   * @param signal - cancels stop.
   * @returns resolution once stopped.
   */
  stop(id: string, signal?: AbortSignal): Promise<void> {
    return this.withInstance(id, signal, (instance) => {
      instance.running = false
      this.closeInstanceConnections(instance)
      return Promise.resolve()
    })
  }

  /**
   * Suspend a logical Host environment instance by marking it inactive and closing active connection handles.
   * @param id - provider instance identifier.
   * @param signal - cancels pause.
   * @returns resolution once paused.
   */
  pause(id: string, signal?: AbortSignal): Promise<void> {
    return this.stop(id, signal)
  }

  /**
   * Remove a logical Host environment instance without modifying Host files.
   * @param id - provider instance identifier.
   * @param _keepVolumes - ignored because the Host provider manages no isolated volumes.
   * @param signal - cancels removal.
   * @returns resolution once removed.
   */
  remove(id: string, _keepVolumes: boolean, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    const instance = this.instances.get(id)
    if (instance !== undefined) {
      instance.running = false
      this.closeInstanceConnections(instance)
      this.instances.delete(id)
    }
    return Promise.resolve()
  }

  /**
   * Adopt the replaced resources of a non-running instance so `stats()` reports them.
   * @param id - provider instance identifier.
   * @param spec - complete specification the record holds after the update.
   * @returns resolution once the instance holds `spec`.
   */
  reconfigure(id: string, spec: EnvironmentSpec): Promise<void> {
    return this.withInstance(id, undefined, (instance) => {
      instance.spec = spec
      return Promise.resolve()
    })
  }

  /**
   * Open a same-world connection wrapping the Host context's `fs`, `subprocess`, and `sandbox` services.
   * @param id - provider instance identifier.
   * @param signal - cancels connection establishment.
   * @returns a `'host'` {@link RemoteHelperConnection}.
   */
  connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection> {
    return this.withInstance(id, signal, (instance) => {
      if (!instance.running) {
        return Promise.reject(new EnvironmentError(
          `Host environment instance '${id}' is not running and cannot accept connections.`,
          'ENVIRONMENT_INVALID_STATE',
          { environmentId: instance.id, provider: this.kind, state: 'stopped' },
        ))
      }

      let closed = false
      const onClose = (): void => {
        closed = true
        instance.connections.delete(onClose)
      }
      instance.connections.add(onClose)

      const connection: RemoteHelperConnection = {
        kind: 'host',
        isolation: 'same-world',
        providers: this.readProviders(),
        close: () => {
          if (!closed) onClose()
          return Promise.resolve()
        },
      }
      return Promise.resolve(connection)
    })
  }

  /**
   * Report resource allocation statistics for a Host environment instance.
   * @param id - provider instance identifier.
   * @param signal - cancels stats collection.
   * @returns point-in-time statistics.
   */
  stats(id: string, signal?: AbortSignal): Promise<EnvironmentStats> {
    return this.withInstance(id, signal, instance => Promise.resolve({
      memoryMiB: instance.running ? instance.spec.resources.memoryMiB : 0,
      cpuSeconds: 0,
      running: instance.running,
    }))
  }

  /**
   * Restore tracking for a previously persisted Host environment record (used across process restarts).
   * @param instanceId - stored provider instance id.
   * @param id - durable environment id.
   * @param spec - reconstructed spec.
   * @param running - whether the stored record is running.
   */
  hydrate(instanceId: string, id: EnvironmentId, spec: EnvironmentSpec, running: boolean): void {
    if (this.instances.has(instanceId)) return
    this.instances.set(instanceId, {
      id,
      instanceId,
      spec,
      running,
      connections: new Set(),
    })
  }

  private withInstance<T>(id: string, signal: AbortSignal | undefined, use: (instance: HostInstance) => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    const instance = this.instances.get(id)
    if (instance === undefined) {
      return Promise.reject(new EnvironmentError(`Host environment instance '${id}' does not exist.`, 'ENVIRONMENT_NOT_FOUND', {
        provider: this.kind,
      }))
    }
    return use(instance)
  }

  private closeInstanceConnections(instance: HostInstance): void {
    for (const close of [...instance.connections]) close()
  }
}

/**
 * Restore a provider's instance tracking from persisted environment records.
 * Destroyed records and records without a provider instance id are skipped.
 * @param records - persisted records already filtered to the provider's kind.
 * @param provider - provider whose `hydrate` receives each live record.
 */
export function hydrateProviderRecords(
  records: readonly EnvironmentRecord[],
  provider: { hydrate(instanceId: string, id: EnvironmentId, spec: EnvironmentSpec, running: boolean): void },
): void {
  for (const record of records) {
    if (record.providerInstanceId !== undefined && record.state !== 'destroyed') {
      provider.hydrate(record.providerInstanceId, record.id, specOfRecord(record), record.state === 'running')
    }
  }
}
