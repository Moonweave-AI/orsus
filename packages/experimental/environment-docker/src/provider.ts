/**
 * `docker` environment provider: runs each environment as a rootless, non-privileged container on
 * an internal network, controlled over a Docker-compatible Engine API socket, and connects to the
 * in-image helper with the `exec-stdio` transport.
 * @module @moonweaveai/cantilune-experimental-environment-docker/provider
 */

import {
  abortErrorOf,
  EnvironmentError,
  EnvironmentId,
  gateHelperConnection,
  openSingleFlight,
  waitUnlessAborted,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '@moonweaveai/cantilune-experimental-environment'
import {
  ExecStdioTransport,
  RemoteHelperClient,
  resolveExecStdioTransportConfig,
  type HelperTransport,
  type RemoteHelperConnection as HelperConnection,
  type RemoteHelperConnectionConfig,
} from '@moonweaveai/cantilune-remote-helper'
import { withEngineStreams } from './admin-only.ts'
import { bridgeReapCommandOf } from './bridge-script.ts'
import { MIN_API_MINOR } from './config.ts'
import { containerBody, effectiveVolumes, ENVIRONMENT_LABEL, environmentIdOf, labelsOf, namesOf, tunnelRelayCommand, volumeLabelsOf, volumeNameOf } from './containers.ts'
import { EngineClient } from './engine.ts'
import { EngineError, TunnelError } from './errors.ts'
import { describeEngine, engineLabel } from './runtime.ts'
import { prepareSocketDirectory, removeSocketDirectory, socketDirectoryOf } from './socket-directory.ts'
import { EgressTunnelLease } from './tunnel.ts'
import type { DockerSpec, EgressAttachment, EgressRelay, EgressRequest, EgressSeam, EgressSource, EngineDescription, OwnedObjects } from './types.ts'

const MIB = 1024 * 1024
/** Environment of every helper process the provider starts in a container. */
const HELPER_ENV: readonly string[] = ['NODE_OPTIONS=--disable-sigusr1']

const HELPER_HASH = /^[0-9a-f]{64}$/
/** Engine wording of a failed GPU device request (`nvidia` driver, CDI, or `nvml`). */
const GPU_REFUSAL = /gpu|device driver|cdi|nvidia|nvml/iu

/**
 * Builds the helper client of one exec session; the provider disposes every client it builds.
 * @param transport - exec-stdio transport bound to the environment's container.
 * @param config - helper launch, digest, framing, and lease settings.
 * @returns a client that verifies the helper before `ready` resolves.
 */
export type HelperClientFactory = (transport: HelperTransport, config: RemoteHelperConnectionConfig) => HelperConnection

/**
 * Default factory: a real {@link RemoteHelperClient}.
 * @param transport - exec-stdio transport bound to the environment's container.
 * @param config - helper launch, digest, framing, and lease settings.
 * @returns the connected client.
 */
export const remoteHelperClients: HelperClientFactory = (transport, config) => new RemoteHelperClient(transport, config)

interface DockerInstance {
  readonly id: EnvironmentId
  readonly name: string
  spec: EnvironmentSpec
  /** `true` between `start()` and `stop()`, and after hydrating a record persisted as running. */
  running: boolean
  /** `true` while `remove()` is running or after the instance has been removed. */
  removed: boolean
  egress: EgressAttachment | undefined
  /**
   * Egress re-attachment started by {@link DockerEnvironmentProvider.hydrate} or
   * {@link DockerEnvironmentProvider.reattachPendingEgress}; never rejects.
   */
  reattach: Promise<void> | undefined
  /** Cancels `reattach` when the instance is stopped, reconfigured, removed, or disposed. */
  reattachAbort: AbortController | undefined
  /** Why the last re-attachment failed and stopped the container; cleared by the next successful attachment. */
  egressFailure: unknown
  /** Egress relay exec of an `admin-only` environment, from the first start or connect until the container stops. */
  tunnel: EgressTunnelLease | undefined
  /** Tunnel start in flight; shared by every caller and owned by the instance. */
  tunnelOpening: Promise<void> | undefined
  /** Cancels `tunnelOpening` and the tunnel's restarts when the instance is released. */
  tunnelAbort: AbortController | undefined
  helper: HelperConnection | undefined
  /** Handshake in flight; shared by every caller and owned by the instance, never by one caller's signal. */
  opening: Promise<HelperConnection> | undefined
  /** Cancels `opening` when the instance is released. */
  openAbort: AbortController | undefined
  readonly connections: Set<() => void>
}

/** Options for constructing a {@link DockerEnvironmentProvider}. */
export interface DockerEnvironmentProviderOptions {
  /** Validated settings. */
  readonly spec: DockerSpec
  /** Engine client; defaults to one over `spec.socketPath`. */
  readonly engine?: EngineClient | undefined
  /** Helper client factory; defaults to {@link remoteHelperClients}. */
  readonly helpers?: HelperClientFactory | undefined
  /** Egress gateway, or a function returning the current one; required to create an environment whose network posture is not `disabled`. */
  readonly egress?: EgressSource | undefined
  /** Clock in epoch milliseconds used for GPU-time accounting; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
}

/**
 * Environment provider whose instances are containers of a Docker-compatible Engine. Each
 * environment owns one internal network (no default route), its named volumes, one helper socket
 * directory, and one container; all are named from the environment id and labeled with the name prefix,
 * so removal needs no stored state.
 */
export class DockerEnvironmentProvider implements EnvironmentProvider {
  /** Provider kind identifier. */
  readonly kind = 'docker' as const
  /** Isolation level: a container, or a gVisor or Kata sandbox when `runtimeClass` names one. */
  readonly isolation = 'container' as const

  private readonly instances = new Map<string, DockerInstance>()
  private readonly docker: DockerSpec
  private readonly engine: EngineClient
  private readonly helpers: HelperClientFactory
  private readonly egress: EgressSource | undefined
  private readonly now: () => number
  private disposed = false

  /**
   * @param options - settings, Engine client, helper factory and egress seam.
   */
  constructor(options: DockerEnvironmentProviderOptions) {
    this.docker = options.spec
    this.engine = options.engine ?? new EngineClient(options.spec)
    this.helpers = options.helpers ?? remoteHelperClients
    this.egress = options.egress
    this.now = options.now ?? Date.now
  }

  /**
   * Ask the Engine for its version and information and check the configured requirements.
   * @param signal - cancels the probe.
   * @returns `available` with the engine flavor, version, and rootless status; otherwise the reason
   *   (unreachable socket, Engine API older than configured, Docker Engine `20.10.24` or older,
   *   rootful daemon under `rootlessDaemon: require`, missing `runtimeClass`, or
   *   `dataStreams: sockets` on an Engine that cannot deliver Unix sockets to the Host).
   */
  async probe(signal?: AbortSignal): Promise<ProbeResult> {
    if (signal?.aborted) throw abortErrorOf(signal)
    let described: EngineDescription
    try {
      described = describeEngine(...(await Promise.all([this.engine.version(signal), this.engine.info(signal)])))
    } catch (error: unknown) {
      if (error instanceof EngineError) return unavailable(error.message)
      throw error
    }
    const minor = (api: string): number => Number(api.split('.')[1])
    const required = this.docker.apiVersion === '' ? `1.${MIN_API_MINOR}` : this.docker.apiVersion
    if (minor(described.apiVersion) < minor(required)) {
      return unavailable(`the Engine API ${described.apiVersion} is older than the ${this.docker.apiVersion === '' ? 'required' : 'configured'} ${required}`)
    }
    const unsupportedEngine = dockerEngineVersionProblem(described)
    if (unsupportedEngine !== undefined) return unavailable(unsupportedEngine)
    if (this.docker.rootlessDaemon === 'require' && !described.rootless) {
      return unavailable('the Engine daemon runs as root and `rootlessDaemon` is `require`')
    }
    if (this.docker.runtimeClass !== '' && !described.runtimes.includes(this.docker.runtimeClass)) {
      return unavailable(`the Engine has no OCI runtime named '${this.docker.runtimeClass}'`)
    }
    if (this.docker.dataStreams === 'sockets') {
      const unreachable = socketsProblem(described)
      if (unreachable !== undefined) return unavailable(unreachable)
    }
    return { available: true, isolation: 'container', runtime: engineLabel(described) }
  }

  /**
   * Create the environment's network, volumes, socket directory, and stopped container. Objects created
   * before a failure are removed again; a cleanup failure is reported with the creation failure.
   * @param spec - resolved specification.
   * @param id - durable environment id.
   * @param signal - cancels creation.
   * @returns the container name as instance id and the configured workspace path.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the image is absent and `pull` is `never`;
   *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the Engine or the socket root refuses, when the network
   *   posture is not `disabled` and no egress gateway is available.
   */
  async create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    const egress = this.egressFor(spec, id)
    const names = namesOf(this.docker.namePrefix, id)
    const instance = newInstance(id, names.container, spec, false)
    const undo: (() => Promise<void>)[] = []
    try {
      await this.guard(id, 'be created', async () => {
        await this.ensureImage(spec.image, signal)
        if (this.docker.dataStreams === 'sockets') {
          await prepareSocketDirectory(this.docker.socketRoot, id)
          undo.push(() => removeSocketDirectory(this.docker.socketRoot, id))
        }
        await this.engine.createInternalNetwork(names.network, labelsOf(this.docker.namePrefix, id), signal)
        undo.push(() => this.engine.removeNetwork(names.network))
        for (const volume of effectiveVolumes(this.docker, spec)) {
          const name = volumeNameOf(this.docker.namePrefix, id, volume)
          await this.engine.createVolume(name, volumeLabelsOf(this.docker.namePrefix, id, volume), signal)
          // An owner volume may already hold another environment's data, so a failed creation never removes it.
          if (volume.scope !== 'owner') undo.push(() => this.engine.removeVolume(name))
        }
        await this.buildContainer(instance, spec, egress, signal)
      })
    } catch (error: unknown) {
      throw await this.afterFailedCreate(error, undo, id)
    }
    this.instances.set(names.container, instance)
    return { instanceId: names.container, workspacePath: this.docker.workspacePath }
  }

  /**
   * Start the container if it is not running; idempotent while running.
   * @param id - provider instance identifier.
   * @param signal - cancels startup.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the container no longer exists or the Engine refuses.
   */
  async start(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    await this.guard(instance.id, 'start', () => this.ensureContainerRunning(instance, signal))
    instance.running = true
  }

  /**
   * Release the helper session, then stop the container; its volumes and network stay.
   * @param id - provider instance identifier.
   * @param signal - cancels stop before any release begins.
   * @returns resolution once the container is stopped.
   */
  async stop(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    await this.guard(instance.id, 'stop', () => this.halt(instance))
  }

  /**
   * Remove the container, then the network, unretained volumes, and socket directory. A failed container
   * removal stops the rest, so a later call retries from the container; other cleanup failures are all
   * attempted and reported together.
   * @param id - provider instance identifier.
   * @param keepVolumes - whether to retain the environment's named volumes.
   * @param signal - cancels removal between steps.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the Engine refuses a step.
   */
  async remove(id: string, keepVolumes: boolean, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    const rawId = instance?.id ?? environmentIdOf(this.docker.namePrefix, id)
    if (rawId === undefined) return
    const envId = EnvironmentId(rawId)
    const names = namesOf(this.docker.namePrefix, envId)
    const failures: unknown[] = []
    await this.guard(envId, 'be removed', async () => {
      if (instance !== undefined) {
        instance.removed = true
        await attempt(failures, () => this.halt(instance))
      }
      try {
        await this.engine.removeContainer(names.container, signal)
      } catch (error: unknown) {
        if (instance !== undefined) instance.removed = false
        throw error
      }
      await attempt(failures, async () => {
        if (instance === undefined) return
        await this.cancelReattach(instance)
        const egress = instance.egress
        instance.egress = undefined
        await egress?.release()
      })
      await attempt(failures, () => this.engine.removeNetwork(names.network, signal))
      if (!keepVolumes) {
        await attempt(failures, async () => {
          for (const volume of await this.engine.listVolumesByLabel(`${ENVIRONMENT_LABEL}=${envId}`, signal)) {
            await this.engine.removeVolume(volume, signal)
          }
        })
      }
      if (this.docker.dataStreams === 'sockets') await attempt(failures, () => removeSocketDirectory(this.docker.socketRoot, envId))
    })
    this.instances.delete(id)
    if (failures.length > 0) {
      throw new EnvironmentError(
        `Docker environment '${envId}' was removed only in part; destroy it again to retry the remaining cleanup.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: envId, provider: this.kind, cause: new AggregateError(failures) },
      )
    }
  }

  /**
   * Open a `remote-helper` connection with transport `'exec-stdio'`. All handles of one instance share
   * one helper session: an exec of the in-image helper whose stdout and stdin carry framed RPC while
   * data streams use the bind-mounted socket directory. The helper digest read from the image is verified
   * before the connection is ready. A session lost to a helper crash fails requests until the
   * environment is suspended and leased again.
   * @param id - provider instance identifier.
   * @param signal - cancels connection establishment.
   * @returns a connection whose helper connection forwards to the instance's shared session until closed.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the instance is not running;
   *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the container, helper, or its integrity file fails.
   */
  async connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) throw instance.egressFailure === undefined ? this.notRunning(instance) : this.egressUnavailable(instance)
    const helper = await this.openHelper(instance, signal)
    /* v8 ignore next -- only a stop that lands between the shared open settling and this resumption reaches it. */
    if (instance.helper !== helper) throw this.releasedWhileOpening(instance)
    let closed = false
    const onClose = (): void => {
      closed = true
      instance.connections.delete(onClose)
    }
    instance.connections.add(onClose)
    return {
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: gateHelperConnection(helper, () => {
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
   * Sample the container's working-set memory and cumulative CPU time.
   * @param id - provider instance identifier.
   * @param signal - cancels the sample.
   * @returns zero usage and `running: false` while the container is stopped. An environment with GPUs also reports
   *   `gpuSeconds`: the GPU count times the seconds since the container's latest start, the time the GPUs were reserved.
   */
  async stats(id: string, signal?: AbortSignal): Promise<EnvironmentStats> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    return this.guard(instance.id, 'report usage', async () => {
      const state = await this.engine.inspectContainer(instance.name, signal)
      if (state?.running !== true) return { memoryMiB: 0, cpuSeconds: 0, running: false }
      const usage = await this.engine.containerUsage(instance.name, signal)
      const gpus = instance.spec.resources.gpus
      const gpuSeconds = gpus === 0 || state.startedAt === undefined ? undefined : gpus * Math.max(0, this.now() - state.startedAt) / 1000
      return {
        memoryMiB: Math.round(usage.memoryBytes / MIB),
        cpuSeconds: usage.cpuNanoseconds / 1e9,
        ...(gpuSeconds === undefined ? {} : { gpuSeconds }),
        running: true,
      }
    })
  }

  /**
   * Adopt a replaced image, volume list, or resource allocation by recreating the stopped container
   * on the same network. New volumes are created; volumes dropped from the spec are retained.
   * A failure after the old container is removed leaves no container, and the next `start()` fails
   * until the environment is destroyed.
   * @param id - provider instance identifier.
   * @param spec - complete specification the record holds after the update.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the instance is running;
   *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` under the egress conditions of {@link create}, before the old container is touched.
   */
  async reconfigure(id: string, spec: EnvironmentSpec): Promise<void> {
    const instance = this.require(id)
    if (instance.running) throw this.invalidState(instance, 'running')
    const egress = this.egressFor(spec, instance.id)
    await this.guard(instance.id, 'be reconfigured', async () => {
      await this.ensureImage(spec.image)
      for (const volume of effectiveVolumes(this.docker, spec)) {
        await this.engine.createVolume(
          volumeNameOf(this.docker.namePrefix, instance.id, volume),
          volumeLabelsOf(this.docker.namePrefix, instance.id, volume),
        )
      }
      await this.cancelReattach(instance)
      await this.engine.removeContainer(instance.name)
      await instance.egress?.release()
      instance.egress = undefined
      await this.buildContainer(instance, spec, egress)
      instance.spec = spec
    })
  }

  /**
   * Restore tracking for a persisted record after a process restart. When an egress seam is already mounted and the
   * posture is not `disabled`, re-attachment starts in the background so a running container keeps reaching its
   * mounted socket directory; if egress has not mounted yet (for example while `environment-egress` is still starting
   * asynchronously), running containers are left running and attach when {@link reattachPendingEgress} runs or lazily
   * on the next {@link start} / {@link connect}. When a mounted egress service fails to attach, the container is
   * stopped and {@link connect} fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` until {@link start} retries.
   * @param instanceId - stored provider instance id.
   * @param id - durable environment id.
   * @param spec - reconstructed spec.
   * @param running - whether the stored record is running.
   */
  hydrate(instanceId: string, id: EnvironmentId, spec: EnvironmentSpec, running: boolean): void {
    if (this.instances.has(instanceId)) return
    const instance = newInstance(id, instanceId, spec, running)
    this.instances.set(instanceId, instance)
    if (spec.network.posture !== 'disabled' && this.currentEgress() !== undefined) {
      this.startReattach(instance)
    }
  }

  /**
   * Start background egress re-attachment for hydrated non-disabled instances that still lack an attachment,
   * invoked when `ctx.egress` mounts after this provider registered.
   */
  reattachPendingEgress(): void {
    if (this.disposed || this.currentEgress() === undefined) return
    for (const instance of this.instances.values()) {
      if (
        !instance.removed
        && instance.spec.network.posture !== 'disabled'
        && instance.egress === undefined
        && instance.reattach === undefined
      ) {
        this.startReattach(instance)
      }
    }
  }

  /**
   * Forget every egress attachment after the mounted `egress` service unloaded, so the next mount re-attaches
   * through {@link reattachPendingEgress}. The unloaded service already closed the sockets behind each attachment.
   * @returns resolution once in-flight re-attachments ended and the stale attachments were released.
   */
  async detachMountedEgress(): Promise<void> {
    await Promise.all([...this.instances.values()].map(async (instance) => {
      await this.cancelReattach(instance)
      const egress = instance.egress
      instance.egress = undefined
      await egress?.release()
    }))
  }

  /**
   * List the Engine objects labeled with this provider's name prefix, for leak checks and manual sweeps.
   * @param signal - cancels the requests.
   * @returns container, network, and volume names.
   */
  listOwned(signal?: AbortSignal): Promise<OwnedObjects> {
    return this.guard(undefined, 'list its objects', () => this.engine.listOwned(this.docker.namePrefix, signal))
  }

  /**
   * Cancel handshakes in flight, close every connection handle and helper session, stop every container,
   * and release every egress attachment; records, networks, volumes, and containers stay. Every later
   * operation fails with `ENVIRONMENT_CLOSED`. Instances persisted as running restart on their next
   * `connect()` after hydration by a new provider.
   * @returns resolution once every instance is released; rejects with the first failure after all were attempted.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const outcomes = await Promise.allSettled([...this.instances.values()].map(async (instance) => {
      try {
        await this.halt(instance)
      } finally {
        await this.cancelReattach(instance)
        await instance.egress?.release()
        instance.egress = undefined
      }
    }))
    this.instances.clear()
    const failed = outcomes.find(outcome => outcome.status === 'rejected')
    if (failed !== undefined) throw this.translate(failed.reason, undefined, 'be released')
  }

  private require(id: string): DockerInstance {
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    if (instance === undefined) {
      throw new EnvironmentError(`Docker environment instance '${id}' does not exist.`, 'ENVIRONMENT_NOT_FOUND', { provider: this.kind })
    }
    return instance
  }

  private closed(): EnvironmentError {
    return new EnvironmentError('Docker environment provider is closed.', 'ENVIRONMENT_CLOSED', { provider: this.kind })
  }

  private invalidState(instance: DockerInstance, state: 'running' | 'stopped'): EnvironmentError {
    return new EnvironmentError(
      `Docker environment instance '${instance.name}' is ${state === 'running' ? 'running and cannot be reconfigured' : 'not running and cannot accept connections'}.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state },
    )
  }

  private notRunning(instance: DockerInstance): EnvironmentError {
    return this.invalidState(instance, 'stopped')
  }

  private releasedWhileOpening(instance: DockerInstance): EnvironmentError {
    return new EnvironmentError(
      `Docker environment instance '${instance.name}' was released while its helper session was opening.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state: 'stopped' },
    )
  }

  /** Run `work`, converting an Engine failure to the provider's structured error; other errors pass through. */
  private async guard<T>(id: EnvironmentId | undefined, action: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error: unknown) {
      throw this.translate(error, id, action)
    }
  }

  private translate(error: unknown, id: EnvironmentId | undefined, action: string): unknown {
    if (!(error instanceof EngineError)) return error
    return new EnvironmentError(
      `Docker environment could not ${action}: ${error.message}`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, provider: this.kind, cause: error },
    )
  }

  private async afterFailedCreate(error: unknown, undo: readonly (() => Promise<void>)[], id: EnvironmentId): Promise<unknown> {
    const cleanup: unknown[] = []
    for (const step of [...undo].reverse()) await attempt(cleanup, step)
    if (cleanup.length === 0) return error
    return new EnvironmentError(
      `Docker environment '${id}' failed to be created and ${cleanup.length} created object(s) could not be removed; they carry the name prefix label and are listed by listOwned().`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, provider: this.kind, cause: new AggregateError([error, ...cleanup]) },
    )
  }

  private async ensureImage(ref: string, signal?: AbortSignal): Promise<void> {
    if (await this.engine.hasImage(ref, signal)) return
    if (this.docker.pull === 'never') {
      throw new EnvironmentError(
        `Image '${ref}' is not present on the container engine and \`pull\` is \`never\`; load it first.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: this.kind },
      )
    }
    await this.engine.pullImage(ref, this.docker.platform, this.docker.pullTimeoutMs, signal)
  }

  private currentEgress(): EgressSeam | undefined {
    return typeof this.egress === 'function' ? this.egress() : this.egress
  }

  /**
   * Resolve the egress gateway for `spec`. A posture other than `disabled` without a gateway fails here,
   * before any Engine object changes, instead of running the container with no or open egress.
   */
  private egressFor(spec: EnvironmentSpec, id: EnvironmentId): EgressSeam | undefined {
    const seam = this.currentEgress()
    if (seam === undefined && spec.network.posture !== 'disabled') {
      throw new EnvironmentError(
        `Docker environment '${id}' has network posture '${spec.network.posture}' but no egress service is available; mount @moonweaveai/cantilune-experimental-environment-egress, pass the \`egress\` option, or set the posture to 'disabled'.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: id, provider: this.kind },
      )
    }
    return seam
  }

  /** Attach egress, then create the container with its mounts, environment, and relay command; the attachment is released on failure. */
  private async buildContainer(
    instance: DockerInstance,
    spec: EnvironmentSpec,
    seam: EgressSeam | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const names = namesOf(this.docker.namePrefix, instance.id)
    const egress = await seam?.attach(this.egressRequest(instance.id, spec), signal)
    try {
      const socketDirectory = this.docker.dataStreams === 'sockets' ? socketDirectoryOf(this.docker.socketRoot, instance.id) : undefined
      const body = containerBody({ docker: this.docker, spec, id: instance.id, socketDirectory, egress })
      await this.engine.createContainer(names.container, body, this.docker.platform, signal)
    } catch (error: unknown) {
      await egress?.release()
      throw error
    }
    instance.egress = egress
  }

  private egressRequest(id: EnvironmentId, spec: EnvironmentSpec): EgressRequest {
    return { environmentId: id, networkName: namesOf(this.docker.namePrefix, id).network, policy: spec.network }
  }

  /** Attach egress to an existing container whose attachment was lost with the previous process or provider. */
  private async attachEgress(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    const seam = this.egressFor(instance.spec, instance.id)
    const attachment = await seam?.attach(this.egressRequest(instance.id, instance.spec), signal)
    if (this.disposed || instance.removed || signal?.aborted === true || this.instances.get(instance.name) !== instance) {
      await attachment?.release()
      if (this.disposed) throw this.closed()
      throw abortErrorOf(signal ?? AbortSignal.abort(new Error('Docker environment instance was removed.')))
    }
    instance.egress = attachment
    instance.egressFailure = undefined
  }

  private startReattach(instance: DockerInstance): void {
    const controller = new AbortController()
    instance.reattachAbort = controller
    const pending = this.reattachEgress(instance, controller.signal).finally(() => {
      instance.reattach = undefined
      instance.reattachAbort = undefined
    })
    instance.reattach = pending
  }

  private async cancelReattach(instance: DockerInstance): Promise<void> {
    instance.reattachAbort?.abort(new Error('Docker environment egress re-attachment was cancelled.'))
    const pending = instance.reattach
    if (pending !== undefined) await pending
  }

  /** Re-attach egress after hydration; a failure stops the container instead of leaving it running without egress. */
  private async reattachEgress(instance: DockerInstance, signal: AbortSignal): Promise<void> {
    try {
      await this.attachEgress(instance, signal)
      // A hydrated running container lost its relay exec with the previous process.
      const state = instance.running ? await this.engine.inspectContainer(instance.name, signal) : undefined
      if (state?.running === true) await this.ensureTunnel(instance, signal)
    } catch (error: unknown) {
      if (signal.aborted || this.disposed || instance.removed) return
      instance.egressFailure = error
      instance.running = false
      await this.engine.stopContainer(instance.name, this.docker.stopTimeoutSeconds)
        // A stop that fails leaves the container as the Engine has it; `egressFailure` already reports the cause to `connect()`.
        .catch((stopError: unknown) => { void stopError })
    }
  }

  private egressUnavailable(instance: DockerInstance): EnvironmentError {
    return new EnvironmentError(
      instance.egressFailure instanceof TunnelError
        ? `Docker environment instance '${instance.name}' was stopped because its egress relay ended and could not be restarted; start it again.`
        : `Docker environment instance '${instance.name}' was stopped because its egress could not be re-attached after a restart; start it again once the egress service is available.`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: instance.id, provider: this.kind, cause: instance.egressFailure },
    )
  }

  private async ensureContainerRunning(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    await instance.reattach
    if (instance.egress === undefined && instance.spec.network.posture !== 'disabled') await this.attachEgress(instance, signal)
    const state = await this.engine.inspectContainer(instance.name, signal)
    if (state === undefined) {
      throw new EnvironmentError(
        `Docker environment instance '${instance.name}' no longer exists on the container engine; destroy the environment and provision it again.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    if (!state.running) await this.startWithGpus(instance, signal)
    await this.ensureTunnel(instance, signal)
    instance.running = true
    instance.egressFailure = undefined
  }

  /**
   * Start the egress relay exec of an `admin-only` environment once per container run, and wait until it is ready.
   * A start that fails is reported to every caller waiting on it and leaves no relay behind.
   */
  private async ensureTunnel(instance: DockerInstance, signal: AbortSignal | undefined): Promise<void> {
    const relays = instance.egress?.relays ?? []
    if (this.docker.dataStreams !== 'admin-only' || relays.length === 0 || instance.tunnel !== undefined) return
    instance.tunnelOpening ??= this.openTunnel(instance, relays).finally(() => { instance.tunnelOpening = undefined })
    await waitUnlessAborted(instance.tunnelOpening, signal)
  }

  private async openTunnel(instance: DockerInstance, relays: readonly EgressRelay[]): Promise<void> {
    const abort = new AbortController()
    instance.tunnelAbort = abort
    const command = tunnelRelayCommand(this.docker, relays)
    try {
      instance.tunnel = await EgressTunnelLease.open({
        openExec: signal => this.engine.openExecSession(instance.name, command, { env: HELPER_ENV }, signal),
        routes: relays.map(relay => relay.socket),
        // Read at every connection, so a re-attached egress service takes effect without restarting the relay.
        connect: (socket) => {
          if (instance.egress === undefined) throw new TunnelError('lost')
          return instance.egress.connect(socket)
        },
        maxStreams: this.docker.egressTunnelMaxStreams,
        windowBytes: this.docker.egressTunnelWindowBytes,
        readyTimeoutMs: this.docker.requestTimeoutMs,
        restarts: this.docker.egressTunnelRestarts,
        restartDelayMs: this.docker.egressTunnelRestartDelayMs,
        onFailure: (error) => { this.tunnelLost(instance, error) },
      }, abort.signal)
    } catch (error: unknown) {
      if (abort.signal.aborted) throw this.releasedWhileOpening(instance)
      throw new EnvironmentError(
        `Docker environment instance '${instance.name}' could not start its egress relay: ${String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  /** The relay exec ended and could not be restarted: stop the environment instead of leaving it without egress. */
  private tunnelLost(instance: DockerInstance, error: TunnelError): void {
    instance.egressFailure = error
    // A stop that fails leaves the container as the Engine has it; `egressFailure` already reports the cause to `connect()`.
    void Promise.allSettled([this.halt(instance)])
  }

  /** Start the container; an Engine refusal of a GPU environment becomes an error that says how to fix the GPU setup. */
  private async startWithGpus(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    try {
      await this.engine.startContainer(instance.name, signal)
    } catch (error: unknown) {
      const gpus = instance.spec.resources.gpus
      if (gpus === 0 || !(error instanceof EngineError) || !GPU_REFUSAL.test(error.detail ?? '')) throw error
      throw new EnvironmentError(
        `Docker environment '${instance.id}' could not start: the Engine cannot provide ${gpus} GPU(s) through device driver '${this.docker.gpuDriver}'. Install the NVIDIA Container Toolkit on the Engine host, check that the Engine lists a GPU, set \`gpuDriver\` to a driver the Engine offers, or request 0 GPUs.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  /** Close handles, cancel pending re-attachment and helper session, then stop the container even when release failed. */
  private async halt(instance: DockerInstance): Promise<void> {
    instance.running = false
    // Closing the relay first stops its restarts, so a lost relay cannot report into an instance that is already stopping.
    const tunnel = instance.tunnel
    instance.tunnel = undefined
    const tunnelClosed = Promise.allSettled([tunnel?.close()])
    for (const close of [...instance.connections]) close()
    instance.openAbort?.abort(new Error('Docker environment instance was released.'))
    await this.cancelReattach(instance)
    instance.tunnelAbort?.abort(new Error('Docker environment instance was released.'))
    await instance.tunnelOpening?.then(undefined, () => undefined)
    await tunnelClosed
    // A cancelled or failed open already reported its error to the callers waiting on it.
    if (instance.opening !== undefined) await instance.opening.then(undefined, () => undefined)
    const helper = instance.helper
    instance.helper = undefined
    try {
      await helper?.dispose()
    } finally {
      await this.engine.stopContainer(instance.name, this.docker.stopTimeoutSeconds)
    }
  }

  /**
   * Share one handshake among all callers. A caller's `signal` only stops that caller from waiting;
   * the handshake itself is cancelled by {@link halt}.
   */
  private openHelper(instance: DockerInstance, signal?: AbortSignal): Promise<HelperConnection> {
    if (instance.helper !== undefined) return Promise.resolve(instance.helper)
    return openSingleFlight(instance, openSignal => this.openOnce(instance, openSignal), signal)
  }

  private async openOnce(instance: DockerInstance, signal: AbortSignal): Promise<HelperConnection> {
    let client: HelperConnection | undefined
    try {
      await this.ensureContainerRunning(instance, signal)
      const helperHash = await this.readHelperHash(instance, signal)
      client = this.helpers(this.transportOf(instance), {
        launch: { kind: 'executable' },
        helperHash,
        workspace: this.docker.workspacePath,
        requestTimeoutMs: this.docker.requestTimeoutMs,
        maxFrameBytes: this.docker.maxFrameBytes,
        maxPending: this.docker.maxPending,
        leaseMs: this.docker.leaseMs,
      })
      await waitUnlessAborted(client.ready, signal)
    } catch (error: unknown) {
      await client?.dispose().then(undefined, () => undefined)
      if (signal.aborted) throw this.releasedWhileOpening(instance)
      throw new EnvironmentError(
        `Docker environment instance '${instance.name}' did not verify its helper: ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
    instance.helper = client
    return client
  }

  private transportOf(instance: DockerInstance): HelperTransport {
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      socketDirectory: socketDirectoryOf(this.docker.socketRoot, instance.id),
      requestTimeoutMs: this.docker.requestTimeoutMs,
      openExec: signal => this.engine.openExecSession(
        instance.name,
        [this.docker.helperPath],
        { env: HELPER_ENV },
        signal,
      ),
    }))
    return this.docker.dataStreams === 'sockets'
      ? transport
      : withEngineStreams(transport, {
        openExec: (command, signal) => this.engine.openExecSession(instance.name, command, { env: HELPER_ENV }, signal),
        helperPath: this.docker.helperPath,
        bridgeRuntime: this.docker.bridgeRuntime,
        lingerMs: this.docker.streamLingerMs,
        stop: (session, command) => this.engine.stopExec(
          instance.name,
          session,
          this.docker.bridgeRuntime === '' ? undefined : bridgeReapCommandOf(this.docker.bridgeRuntime, command),
          // The bridge's own linger starts when its stdin ends, so the Host waits for it twice over before ending the process.
          2 * this.docker.streamLingerMs,
        ),
        requestTimeoutMs: this.docker.requestTimeoutMs,
        platform: process.platform,
      })
  }

  /**
   * Read the helper digest recorded in the image. The root filesystem is read-only and the integrity
   * file belongs to root, so a tool running as the container user cannot change it.
   */
  private async readHelperHash(instance: DockerInstance, signal: AbortSignal): Promise<string> {
    const result = await this.engine.exec(instance.name, ['cat', this.docker.helperIntegrityPath], { signal })
    const hash = result.stdout.trim()
    if (result.exitCode !== 0 || !HELPER_HASH.test(hash)) {
      throw new EnvironmentError(
        'The image has no readable helper integrity file holding a lowercase SHA-256.',
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    return hash
  }
}

/** Newest Docker Engine version known to add a default route on `--internal` networks on Linux (`20.10.24`). */
const MAX_UNSUPPORTED_DOCKER_ENGINE: readonly [number, number, number] = [20, 10, 24]

/**
 * Why this Docker Engine version cannot isolate `--internal` networks without a default route,
 * or `undefined` when the version is newer than `20.10.24` or belongs to a non-Docker Engine.
 */
function dockerEngineVersionProblem(engine: EngineDescription): string | undefined {
  if (engine.flavor === 'podman' || engine.flavor === 'unknown') return undefined
  if (!versionAtMost(engine.version, MAX_UNSUPPORTED_DOCKER_ENGINE)) return undefined
  return `Docker Engine ${engine.version} is not supported; Docker Engine newer than 20.10.24 is required because 20.10.24 and earlier add a default route on \`--internal\` networks`
}

function versionAtMost(version: string, max: readonly [number, number, number]): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (match === null) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  const [maxMajor, maxMinor, maxPatch] = max
  if (major !== maxMajor) return major < maxMajor
  if (minor !== maxMinor) return minor < maxMinor
  return patch <= maxPatch
}

/** Why `dataStreams: sockets` cannot work on this Engine, or `undefined` when it can. */
function socketsProblem(engine: EngineDescription): string | undefined {
  if (engine.flavor === 'colima' || engine.flavor === 'docker-desktop' || engine.flavor === 'orbstack') {
    return `\`dataStreams: sockets\` needs an Engine on the Host kernel, but ${engine.flavor} runs containers in a VM that cannot deliver Unix sockets to the Host; set \`dataStreams: admin-only\``
  }
  if (engine.rootless) {
    return '`dataStreams: sockets` needs the container user to write a Host-owned owner-only directory, which a rootless Engine\'s user remapping prevents; set `dataStreams: admin-only`'
  }
  return undefined
}

function unavailable(reason: string): ProbeResult {
  return { available: false, isolation: 'container', reason }
}

function newInstance(id: EnvironmentId, name: string, spec: EnvironmentSpec, running: boolean): DockerInstance {
  return {
    id, name, spec, running, removed: false, egress: undefined, reattach: undefined, reattachAbort: undefined,
    egressFailure: undefined, tunnel: undefined, tunnelOpening: undefined, tunnelAbort: undefined, helper: undefined,
    opening: undefined, openAbort: undefined, connections: new Set(),
  }
}

/** Run one cleanup step and record its failure instead of throwing, so independent steps all run. */
async function attempt(failures: unknown[], work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (error: unknown) {
    failures.push(error)
  }
}
