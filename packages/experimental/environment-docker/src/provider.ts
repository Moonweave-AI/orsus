/**
 * `docker` environment provider: runs each environment as a rootless, non-privileged container on
 * an internal network, controlled over a Docker-compatible Engine API socket, and connects to the
 * in-image helper with the `exec-stdio` transport.
 * @module @moonweaveai/orsus-experimental-environment-docker/provider
 */

import { Duplex } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import {
  abortErrorOf,
  cancelOpenFlight,
  EnvironmentError,
  EnvironmentId,
  gateHelperConnection,
  isCurrentOpenGeneration,
  openSingleFlight,
  reopeningHelperConnection,
  waitUnlessAborted,
  type EnvironmentExecOptions,
  type EnvironmentExecResult,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type OpenSlot,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import {
  ExecStdioTransport,
  RemoteHelperClient,
  resolveExecStdioTransportConfig,
  type ExecSession,
  type HelperTransport,
  type RemoteHelperConnection as HelperConnection,
  type RemoteHelperConnectionConfig,
} from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'
import { withEngineStreams } from './admin-only.ts'
import { bridgeReapCommandOf, portRelayCommandOf } from './bridge-script.ts'
import {
  containerBody,
  effectiveVolumes,
  ENVIRONMENT_LABEL,
  environmentIdOf,
  labelsOf,
  namesOf,
  PREFIX_LABEL,
  snapshotArchiveVolumeName,
  snapshotImageRepoTag,
  snapshotLabelsOf,
  snapshotTransferContainerBody,
  tunnelRelayCommand,
  volumeLabelsOf,
  volumeNameOf,
} from './containers.ts'
import { EngineClient } from './engine.ts'
import { volumeOwnershipContainerBody } from './volume-ownership.ts'
import { EngineError, TunnelError } from './errors.ts'
import { createSubnettedNetwork, type Ipv4Block } from './network-subnets.ts'
import { SharedExec } from './shared-streams.ts'
import { COMPUTER_IMAGE_REPOSITORY, type ComputerImages } from './computer-image.ts'
import { engineLabel, normalizeContainerArch } from './runtime.ts'
import { probeContainerRuntimeDetailed, socketsProblem, type DetailedContainerRuntimeProbe } from './runtime-detection.ts'
import { prepareSocketDirectory, removeSocketDirectory, socketDirectoryOf } from './socket-directory.ts'
import { EgressTunnelLease } from './tunnel.ts'
import type {
  ContainerState,
  DockerPlatform,
  ContainerRuntimeDetectionResult,
  DockerSnapshotMetadata,
  DockerSpec,
  EgressAttachment,
  EgressRelay,
  EgressRequest,
  EgressSeam,
  EgressSource,
  HostFacts,
  OwnedObjects,
  RuntimeSocketCandidate,
} from './types.ts'

const MIB = 1024 * 1024
const LOCAL_COMPUTER_IMAGE_FALLBACKS = [`${COMPUTER_IMAGE_REPOSITORY}:release`, `${COMPUTER_IMAGE_REPOSITORY}:latest`] as const
/** Environment of every helper process the provider starts in a container. */
const HELPER_ENV: readonly string[] = ['NODE_OPTIONS=--disable-sigusr1']

const HELPER_HASH = /^[0-9a-f]{64}$/
/** Engine wording of a failed GPU device request (`nvidia` driver, CDI, or `nvml`). */
const GPU_REFUSAL = /gpu|device driver|cdi|nvidia|nvml/iu

/** What the Engine's own words mean for the person; the words themselves may name Host paths. */
const ENGINE_REASONS: readonly (readonly [RegExp, string])[] = [
  [/no space left on device|disk quota exceeded/iu, 'The disk of the container engine is full; free some space and try again.'],
  [/cannot allocate memory|out of memory|not enough memory/iu, 'The container engine has too little free memory; close other programs or computers and try again.'],
  [/toomanyrequests|too many requests/iu, 'The registry limits downloads at the moment; try again later or set a registry mirror.'],
  [/no such host|i\/o timeout|connection refused|TLS handshake timeout|network is unreachable/iu, 'The container engine could not reach the network; check the connection and the proxy.'],
]

/** Mount paths are positional arguments; only root-owned unwritable directory roots may be repaired. */
const VOLUME_WRITE_PROBE = `set -eu
index=0
reported=0
for target do
  if [ ! -w "$target" ]; then
    [ -d "$target" ] && [ ! -L "$target" ] && [ "$(stat -c %u -- "$target")" = 0 ] || exit 73
    if [ "$reported" = 0 ]; then printf '%s:%s\\n' "$(id -u)" "$(id -g)"; reported=1; fi
    printf '%s\\n' "$index"
  fi
  index=$((index + 1))
done`

const snapshotVolumeSchema = z.object({
  name: z.string().min(1),
  engineVolume: z.string().min(1),
  mountPath: z.string().min(1),
  archiveFile: z.string().min(1),
})

const snapshotMetadataSchema = z.object({
  version: z.literal(1),
  snapId: z.string().min(1),
  environmentId: z.string().min(1),
  label: z.string(),
  imageRef: z.string().min(1),
  imageId: z.string().min(1),
  archiveVolume: z.string().min(1),
  volumes: z.array(snapshotVolumeSchema),
  createdAt: z.number(),
})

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
  /** `true` when the container was created on `fallbackBridgeNetwork` instead of an internal egress network. */
  usingFallbackNetwork: boolean
  /** Most recently restored committed snapshot image ref, or `undefined` when running `spec.image`. */
  committedImage: string | undefined
  egress: EgressAttachment | undefined
  /**
   * Egress re-attachment started by {@link DockerEnvironmentProvider.hydrate} or
   * {@link DockerEnvironmentProvider.reattachPendingEgress}; never rejects.
   */
  reattach: Promise<void> | undefined
  /** Cancels `reattach` when the instance is stopped, reconfigured, removed, or disposed. */
  reattachAbort: AbortController | undefined
  /**
   * Why the container has no egress: a re-attachment failed and stopped it, or its relay ended for good. The next use
   * attaches again, and success clears it.
   */
  egressFailure: unknown
  /** Egress relay exec of an `admin-only` environment, from the first start or connect until the container stops. */
  tunnel: EgressTunnelLease | undefined
  /** Tunnel start in flight; shared by every caller and owned by the instance. */
  tunnelOpening: Promise<void> | undefined
  /** Cancels `tunnelOpening` and the tunnel's restarts when the instance is released. */
  tunnelAbort: AbortController | undefined
  helper: HelperConnection | undefined
  /** Digest of the image's helper, read once per container; nothing in the container can change it. */
  helperHash: string | undefined
  /** One start of the container and its relay after either was lost; halt cancels it. */
  readonly revival: OpenSlot<void>
  /** Settles when the last requested start of the container is over; starts run one after another. */
  starting: Promise<void> | undefined
  /** Handshake in flight; shared by every caller and owned by the instance, never by one caller's signal. */
  opening: Promise<HelperConnection> | undefined
  /** Cancels `opening` when the instance is released. */
  openAbort: AbortController | undefined
  /** Monotonic fencing token incremented on every open attempt or release cancellation. */
  generation?: OpenSlot<HelperConnection>['generation']
  readonly connections: Set<() => void>
  /** One readiness check per container creation or Host adoption; halt owns cancellation and cleanup. */
  readonly volumeReadiness: {
    ready: boolean
    opening: Promise<void> | undefined
    openAbort: AbortController | undefined
    generation?: OpenSlot<void>['generation']
  }
}

/** Options for constructing a {@link DockerEnvironmentProvider}. */
export interface DockerEnvironmentProviderOptions {
  /** The engine Orsus starts itself. Passive status checks never launch it. */
  readonly managed?: {
    readonly preferPresent?: boolean
    ready?(): boolean
    ensure(signal?: AbortSignal): Promise<string>
    stop(): Promise<void>
  }
  /** The release's computer image. */
  readonly images?: Pick<ComputerImages, 'serves' | 'ids' | 'entry' | 'install'> | undefined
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
  /** Host facts used during dynamic socket discovery when `spec.socketPath` is empty. */
  readonly host?: HostFacts | undefined
  /** Optional custom list of typed candidate Docker sockets consulted during auto-discovery (`spec.socketPath === ''`). */
  readonly runtimeCandidates?: (() => readonly RuntimeSocketCandidate[]) | undefined
  /** Optional custom list of candidate Docker sockets consulted during auto-discovery (`spec.socketPath === ''`). */
  readonly socketCandidates?: (() => readonly string[]) | undefined
  /** Optional file-existence predicate for Unix socket candidates during detection. */
  readonly pathExists?: ((socketPath: string) => boolean) | undefined
  /** Optional Engine client factory used exclusively when probing candidate sockets. */
  readonly probeEngineFactory?: ((socketPath: string) => EngineClient) | undefined
  /** Optional warning sink for degraded fallbacks such as `fallbackBridgeNetwork`. */
  readonly warn?: ((message: string) => void) | undefined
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
  private readonly reservedSubnets = new Set<Ipv4Block>()
  private docker: DockerSpec
  private readonly configured: DockerSpec
  private readonly engine: EngineClient
  private readonly managed: DockerEnvironmentProviderOptions['managed']
  private readonly images: DockerEnvironmentProviderOptions['images']
  private engineArch: string | undefined
  private readonly lifetime = new AbortController()
  private readonly imports = new Map<string, Promise<string>>()
  /** Digests of helpers that cannot share one exec among their streams. */
  private readonly helpersWithoutSharing = new Set<string>()
  private preparing: Promise<ProbeResult> | undefined
  private managedSocket: string | undefined
  private onRuntimeReady: (() => void) | undefined
  private runtimeReadyNotified = false
  private readonly injectedEngine: EngineClient | undefined
  private discovery: Promise<ContainerRuntimeDetectionResult> | undefined
  private readonly helpers: HelperClientFactory
  private readonly egress: EgressSource | undefined
  private readonly now: () => number
  private readonly host: HostFacts | undefined
  private readonly runtimeCandidates: (() => readonly RuntimeSocketCandidate[]) | undefined
  private readonly socketCandidates: (() => readonly string[]) | undefined
  private readonly pathExists: ((socketPath: string) => boolean) | undefined
  private readonly probeEngineFactory: ((socketPath: string) => EngineClient) | undefined
  private readonly warn: (message: string) => void
  private storageQuotaSupported = false
  private disposed = false

  private registryMirror = ''

  /**
   * @param options - settings, Engine client, helper factory and egress seam.
   */
  constructor(options: DockerEnvironmentProviderOptions) {
    this.docker = options.spec
    this.configured = options.spec
    this.managed = options.spec.socketPath === '' ? options.managed : undefined
    this.images = options.images
    this.injectedEngine = options.engine
    this.engine = options.engine ?? new EngineClient(options.spec)
    this.helpers = options.helpers ?? remoteHelperClients
    this.egress = options.egress
    this.now = options.now ?? Date.now
    this.host = options.host
    this.runtimeCandidates = options.runtimeCandidates
    this.socketCandidates = options.socketCandidates
    this.pathExists = options.pathExists
    this.probeEngineFactory = options.probeEngineFactory
    this.warn = options.warn ?? (() => undefined)
  }

  /**
   * Pull missing images through a registry mirror.
   * @param mirror - registry address with or without `https://`; blank removes the mirror.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the value is not a registry address.
   */
  useRegistryMirror(mirror: string): void {
    const address = mirror.trim().replace(/^https?:\/\//iu, '').replace(/\/+$/u, '')
    if (address !== '' && !/^[a-z0-9.-]+(?::\d{1,5})?(?:\/[a-z0-9._-]+)*$/iu.test(address)) {
      throw new EnvironmentError(`'${mirror}' is not a container registry address.`, 'ENVIRONMENT_INPUT_INVALID', { provider: this.kind })
    }
    this.registryMirror = address
  }

  /**
   * Probe configured Docker-compatible Engine API sockets in order and return structured runtime metadata
   * or per-OS onboarding guidance. Never falls back to the Host.
   * @param signal - cancels the probe.
   * @returns structured {@link ContainerRuntimeDetectionResult}.
   */
  async detectRuntime(signal?: AbortSignal): Promise<ContainerRuntimeDetectionResult> {
    return (await this.probeDetailed(signal)).detection
  }

  /**
   * Ask the Engine for its version and information and check the configured requirements.
   * When configured in auto-discovery mode (`socketPath === ''`), dynamically re-probes Engine API
   * sockets in `spec.probeOrder` (defaulting to rootless Podman, Podman machine, Docker Engine, Colima,
   * OrbStack, Docker Desktop, and Docker Desktop WSL2, with `DOCKER_HOST` checked first when set) on every
   * call so starting a container runtime after boot immediately unlocks provisioning.
   * @param signal - cancels the probe.
   * @returns `available` with the engine flavor, version, and rootless status; otherwise the reason
   *   (unreachable socket, Engine API older than configured, Docker Engine `20.10.24` or older,
   *   rootful daemon under `rootlessDaemon: require`, missing `runtimeClass`, or
   *   `dataStreams: sockets` on an Engine that cannot deliver Unix sockets to the Host).
   */
  async probe(signal?: AbortSignal): Promise<ProbeResult> {
    const detailed = await this.probeDetailed(signal)
    if (detailed.detection.status === 'available' && detailed.description !== undefined) {
      return { available: true, isolation: 'container', runtime: engineLabel(detailed.description) }
    }
    return unavailable(
      detailed.failureReason ?? 'no running Docker-compatible container runtime answered',
    )
  }

  /**
   * Register a listener invoked when the managed container runtime socket becomes reachable.
   * @param listener - callback invoked on managed runtime readiness, or `undefined` to clear.
   */
  setRuntimeReadyListener(listener: (() => void) | undefined): void {
    this.onRuntimeReady = listener
  }

  /**
   * Inspect a hydrated container on the Engine and mark its in-memory tracking running when the
   * container is already running (`State.Running === true`).
   * @param instanceId - provider instance identifier.
   * @param signal - cancels the inspection.
   * @returns `true` when the container exists on the Engine and is currently running.
   */
  async isInstanceRunning(instanceId: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) return false
    const instance = this.instances.get(instanceId)
    if (instance === undefined || instance.removed) return false
    if (this.engine.socketPath === '') return false
    try {
      const state = await this.engine.inspectContainer(instance.name, signal)
      if (state?.running === true) {
        instance.running = true
        instance.egressFailure = undefined
        return true
      }
      return false
    } catch (_error: unknown) {
      if (signal?.aborted) throw abortErrorOf(signal)
      return false
    }
  }

  /** Start the packaged runtime on demand and check it with the same policy as an external engine. */
  async prepareRuntime(signal?: AbortSignal): Promise<ProbeResult> {
    if (this.disposed) throw this.closed()
    if (signal?.aborted) throw abortErrorOf(signal)
    const managed = this.managed
    if (managed === undefined) return this.probe(signal)
    this.preparing ??= (async () => {
      if (managed.preferPresent === true && this.managedSocket === undefined) {
        const present = await this.probe(this.lifetime.signal)
        if (present.available) {
          await this.reconcileHydratedInstances(this.lifetime.signal)
          return present
        }
      }
      this.managedSocket = await managed.ensure(this.lifetime.signal)
      if (this.disposed) throw this.closed()
      const probed = await this.probe(this.lifetime.signal)
      if (probed.available) await this.reconcileHydratedInstances(this.lifetime.signal)
      return probed
    })().finally(() => { this.preparing = undefined })
    return waitUnlessAborted(this.preparing, signal)
  }

  private async reconcileHydratedInstances(signal?: AbortSignal): Promise<void> {
    for (const instance of this.instances.values()) {
      if (instance.running || instance.removed) continue
      await this.isInstanceRunning(instance.name, signal).catch((_inspectError: unknown) => undefined)
    }
  }

  private async probeDetailed(signal?: AbortSignal): Promise<DetailedContainerRuntimeProbe> {
    const host: HostFacts = this.host ?? {
      dockerHost: process.env.DOCKER_HOST,
      homeDir: homedir(),
      platform: process.platform,
      xdgRuntimeDir: process.env.XDG_RUNTIME_DIR,
      uid: process.getuid?.(),
      arch: process.arch,
    }
    const injected = this.injectedEngine
    const engineFactory = this.probeEngineFactory ?? (
      injected === undefined
        ? undefined
        : (socketPath: string): EngineClient => (
          socketPath === injected.socketPath || this.docker.socketPath !== ''
            ? injected
            : new EngineClient({
              socketPath,
              apiVersion: this.docker.apiVersion,
              requestTimeoutMs: this.docker.probeTimeoutMs,
            })
        )
    )
    const socket = this.managedSocket
    let detailed = await probeContainerRuntimeDetailed({
      spec: socket === undefined ? this.configured : { ...this.configured, socketPath: socket },
      host,
      runtimeCandidates: this.runtimeCandidates,
      socketCandidates: this.socketCandidates,
      pathExists: this.pathExists,
      engineFactory,
      now: this.now,
    }, signal)
    if (socket !== this.managedSocket) return this.probeDetailed(signal)
    if (
      detailed.detection.status === 'unavailable'
      && socket === undefined
      && this.managed !== undefined
      && this.managedSocket === undefined
      && this.managed.ready?.() === true
    ) {
      try {
        const ensured = await this.managed.ensure(signal)
        if (this.disposed) throw this.closed()
        this.managedSocket = ensured
        const managedDetailed = await probeContainerRuntimeDetailed({
          spec: { ...this.configured, socketPath: ensured },
          host,
          pathExists: this.pathExists,
          engineFactory,
          now: this.now,
        }, signal)
        if (managedDetailed.detection.status === 'available') {
          detailed = managedDetailed
        } else {
          this.managedSocket = undefined
        }
      } catch (error: unknown) {
        if (signal?.aborted) throw abortErrorOf(signal)
        this.warn(`Managed container runtime attach failed during probe: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (detailed.detection.status === 'available') {
      this.storageQuotaSupported = detailed.storageQuotaSupported
      this.engine.setSocketPath(detailed.detection.runtime.socketPath)
      const description = detailed.description
      this.engineArch = description?.arch
      if (this.configured.dataStreamsAuto) {
        const admin = description !== undefined && socketsProblem(description) !== undefined
        this.docker = admin ? { ...this.configured, dataStreams: 'admin-only' } : this.configured
      }
      if (this.managedSocket !== undefined && !this.runtimeReadyNotified) {
        this.runtimeReadyNotified = true
        this.onRuntimeReady?.()
      }
    } else {
      this.runtimeReadyNotified = false
      this.storageQuotaSupported = false
      // An open session shows that the Engine is there; one probe it answered too late must not cut it off.
      if (this.docker.socketPath === '' && ![...this.instances.values()].some(instance => instance.helper !== undefined)) {
        this.engine.setSocketPath('')
      }
    }
    return detailed
  }

  /**
   * Inspect the pinned image without importing or pulling it.
   * @param imageRef - digest-pinned OCI image reference.
   * @param signal - cancels the inspection.
   * @returns `true` when either the exact digest ref or the matching image ID exists on the Engine.
   */
  async hasImage(imageRef: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.docker.socketPath === '' && this.engine.socketPath === '') {
      const probed = await this.probe(signal)
      if (!probed.available) return false
    }
    try {
      if (await this.engine.hasImage(imageRef, signal)) return true
      const digest = imageDigest(imageRef)
      if (digest !== undefined && await this.engine.hasImage(digest, signal)) return true
      // The release's computer image is imported under its own ids, not under the requested reference.
      if (this.images?.serves(imageRef) === true) {
        const pinnedIds = await this.images.ids(this.computerPlatform())
        for (const id of pinnedIds) {
          if (await this.engine.hasImage(id, signal)) return true
        }
        if (pinnedIds.length === 0 && (await this.findPreloadedComputerImage(signal)) !== undefined) return true
      }
      return false
    } catch (_error: unknown) {
      if (signal?.aborted) throw abortErrorOf(signal)
      return false
    }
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
    if (this.engine.socketPath === '') await this.requireRuntime(id, signal)
    const { seam: egress, fallbackNetwork } = this.egressFor(spec, id)
    const names = namesOf(this.docker.namePrefix, id)
    const instance = newInstance(id, names.container, spec, false)
    const undo: (() => Promise<void>)[] = []
    try {
      await this.guard(id, 'be created', async () => {
        const resolvedImage = await this.ensureImage(spec.image, signal)
        if (this.docker.dataStreams === 'sockets') {
          await prepareSocketDirectory(this.docker.socketRoot, id)
          undo.push(() => removeSocketDirectory(this.docker.socketRoot, id))
        }
        if (fallbackNetwork === undefined) {
          const remove = (): Promise<void> => this.engine.removeNetwork(names.network)
          await this.createNetwork(id, () => undo.push(remove), signal)
          undo.push(remove)
        }
        for (const volume of effectiveVolumes(this.docker, spec)) {
          const name = volumeNameOf(this.docker.namePrefix, id, volume)
          await this.engine.createVolume(name, volumeLabelsOf(this.docker.namePrefix, id, volume), signal)
          // An owner volume may already hold another environment's data, so a failed creation never removes it.
          if (volume.scope !== 'owner') undo.push(() => this.engine.removeVolume(name))
        }
        await this.buildContainer(instance, spec, egress, signal, {
          networkModeOverride: fallbackNetwork,
          ...(resolvedImage === spec.image ? {} : { imageOverride: resolvedImage }),
        })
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
    if (this.engine.socketPath === '') await this.requireRuntime(instance.id, signal)
    await this.guard(instance.id, 'start', () => this.ensureContainerRunning(instance, signal), signal)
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
    await this.guard(instance.id, 'stop', () => this.halt(instance), signal)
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
    }, signal)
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
   * data streams use the bind-mounted socket directory, or the same exec where the Engine cannot deliver sockets.
   * The helper digest read from the image is verified before the connection is ready. After a lost session the next
   * operation opens a new one and first starts whatever stopped: the Engine, the container, or its relay.
   * @param id - provider instance identifier.
   * @param signal - cancels connection establishment.
   * @returns a connection whose helper connection forwards to the instance's shared session until closed.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the instance is not running;
   *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the container, helper, or its integrity file fails.
   */
  async connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) {
      if (instance.egressFailure === undefined) throw this.notRunning(instance)
      try {
        await this.revive(instance, signal)
      } catch (error: unknown) {
        if (signal?.aborted) throw abortErrorOf(signal)
        instance.egressFailure = error
        throw this.egressUnavailable(instance)
      }
    }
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
      connection: gateHelperConnection(reopeningHelperConnection(helper, {
        current: () => instance.helper,
        prepare: async (openSignal) => {
          if (closed) throw this.notRunning(instance)
          if (instance.egressFailure !== undefined) await this.revive(instance, openSignal)
        },
        open: openSignal => this.openHelper(instance, openSignal),
      }), () => {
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
   * Sample the container's working-set memory, cumulative CPU time, instantaneous CPU percentage,
   * memory limit, process count, and writable-layer disk usage from `GET /containers/<id>/stats?stream=false`.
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
        ...(usage.cpuPercent === undefined ? {} : { cpuPercent: usage.cpuPercent }),
        ...(usage.memoryLimitBytes === undefined ? {} : { memoryLimitMiB: Math.round(usage.memoryLimitBytes / MIB) }),
        ...(usage.pids === undefined ? {} : { pids: usage.pids }),
        ...(usage.diskBytes === undefined ? {} : { diskMiB: Math.round(usage.diskBytes / MIB) }),
        ...(gpuSeconds === undefined ? {} : { gpuSeconds }),
        running: true,
      }
    }, signal)
  }

  /**
   * Commit the container root/overlay filesystem (`POST /commit`) and archive all writable persistent volumes
   * (including `/workspace` and `/workspace/.chromium-profile`) into `<prefix>-snap-<envId>-<snapId>`.
   * @param id - provider instance identifier.
   * @param label - human-readable snapshot label.
   * @param signal - cancels snapshot creation.
   * @returns serialized {@link DockerSnapshotMetadata} stored in `environment_snapshots.providerSnapshotRef`.
   */
  async snapshot(id: string, label: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    return this.guard(instance.id, 'create a snapshot', async () => {
      const state = await this.engine.inspectContainer(instance.name, signal)
      if (state === undefined) {
        throw new EnvironmentError(
          `Docker environment instance '${instance.name}' no longer exists on the container engine.`,
          'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          { environmentId: instance.id, provider: this.kind },
        )
      }
      const snapId = randomUUID().replace(/-/gu, '').slice(0, 12)
      const { repo, tag, ref } = snapshotImageRepoTag(this.docker.namePrefix, instance.id, snapId)
      const imageId = await this.engine.commitContainer(instance.name, repo, tag, label, signal)
      const persistentVolumes = effectiveVolumes(this.docker, instance.spec)
        .filter(volume => !volume.readOnly && volume.scope !== 'owner')
        .map((volume, index) => ({
          name: volume.name,
          engineVolume: volumeNameOf(this.docker.namePrefix, instance.id, volume),
          mountPath: volume.mountPath,
          archiveFile: `vol-${index}-${sanitizeArchiveSegment(volume.name)}.tar`,
        }))
      const archiveVolume = snapshotArchiveVolumeName(this.docker.namePrefix, instance.id, snapId)
      await this.engine.createVolume(archiveVolume, snapshotLabelsOf(this.docker.namePrefix, instance.id, snapId), signal)
      if (persistentVolumes.length > 0) {
        const helperName = `${this.docker.namePrefix}-snap-arc-${instance.id}-${snapId}`
        const helperBody = snapshotTransferContainerBody({
          mode: 'archive',
          image: ref,
          docker: this.docker,
          id: instance.id,
          snapId,
          archiveVolume,
          volumes: persistentVolumes,
        })
        try {
          await this.runSnapshotTransfer(helperName, helperBody, instance.id, 'archive', signal)
        } catch (error: unknown) {
          // Roll back the archive volume when volume archiving fails so partial archives are not leaked.
          await this.engine.removeVolume(archiveVolume).catch((cleanupError: unknown) => { void cleanupError })
          throw error
        }
      }
      const metadata: DockerSnapshotMetadata = {
        version: 1,
        snapId,
        environmentId: instance.id,
        label,
        imageRef: ref,
        imageId,
        archiveVolume,
        volumes: persistentVolumes,
        createdAt: this.now(),
      }
      return JSON.stringify(metadata)
    }, signal)
  }

  /**
   * Restore an environment from a previously created Docker snapshot: stop the container, restore archived
   * persistent volume contents (`/workspace` and `/workspace/.chromium-profile`), recreate the container
   * from the committed snapshot image preserving volumes, network/egress, and resource quotas, and restart
   * the container if it was running prior to restoration.
   * @param id - provider instance identifier.
   * @param snapshotRef - serialized {@link DockerSnapshotMetadata} returned by {@link snapshot}.
   * @param signal - cancels restore.
   */
  async restore(id: string, snapshotRef: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    const metadata = parseSnapshotMetadata(snapshotRef, instance.id, this.kind)
    const { seam: egress, fallbackNetwork } = this.egressFor(instance.spec, instance.id)
    await this.guard(instance.id, 'restore a snapshot', async () => {
      if (!(await this.engine.hasImage(metadata.imageRef, signal))) {
        throw new EnvironmentError(
          `Snapshot image '${metadata.imageRef}' is missing from the container engine.`,
          'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          { environmentId: instance.id, provider: this.kind },
        )
      }
      const priorState = await this.engine.inspectContainer(instance.name, signal)
      const wasRunning = instance.running || priorState?.running === true
      await this.halt(instance)
      for (const volume of effectiveVolumes(this.docker, instance.spec)) {
        await this.engine.createVolume(
          volumeNameOf(this.docker.namePrefix, instance.id, volume),
          volumeLabelsOf(this.docker.namePrefix, instance.id, volume),
          signal,
        )
      }
      if (metadata.volumes.length > 0) {
        const helperName = `${this.docker.namePrefix}-snap-rst-${instance.id}-${metadata.snapId}`
        const helperBody = snapshotTransferContainerBody({
          mode: 'restore',
          image: metadata.imageRef,
          docker: this.docker,
          id: instance.id,
          snapId: metadata.snapId,
          archiveVolume: metadata.archiveVolume,
          volumes: metadata.volumes,
        })
        await this.runSnapshotTransfer(helperName, helperBody, instance.id, 'restore', signal)
      }
      await this.cancelReattach(instance)
      await this.engine.removeContainer(instance.name, signal)
      const previousEgress = instance.egress
      instance.egress = undefined
      await previousEgress?.release()
      await this.buildContainer(instance, instance.spec, egress, signal, {
        imageOverride: metadata.imageRef,
        networkModeOverride: fallbackNetwork,
      })
      instance.committedImage = metadata.imageRef
      if (wasRunning) {
        await this.ensureContainerRunning(instance, signal)
      }
    }, signal)
  }

  /**
   * Run a command directly inside a running container over the Docker Engine exec API. An Engine or a container that
   * stopped in the meantime is started first.
   * @param id - provider instance identifier.
   * @param command - executable and arguments run without a shell.
   * @param options - optional working directory, environment overrides, and cancellation signal.
   * @returns exit status and captured stdout/stderr.
   */
  async exec(
    id: string,
    command: readonly string[],
    options: EnvironmentExecOptions = {},
  ): Promise<EnvironmentExecResult> {
    if (options.signal?.aborted) throw abortErrorOf(options.signal)
    const instance = this.require(id)
    if (!instance.running) throw this.notRunning(instance)
    return this.guard(instance.id, 'execute a command', async () => {
      const envEntries = options.env === undefined
        ? undefined
        : Object.entries(options.env).map(([key, value]) => `${key}=${value}`)
      return this.reviving(instance, () => this.engine.exec(instance.name, command, {
        workingDir: options.cwd,
        env: envEntries,
        signal: options.signal,
      }), options.signal)
    }, options.signal)
  }

  /**
   * Run `work`, whose first request creates an exec. When that request finds no Engine or no running container, nothing
   * has run yet: both are started and the work runs once more.
   */
  private async reviving<T>(instance: DockerInstance, work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (instance.egressFailure !== undefined) await this.revive(instance, signal)
    try {
      return await work()
    } catch (error: unknown) {
      const nothingRan = error instanceof EngineError && error.operation === 'create exec'
        && (error.kind === 'unreachable' || error.status === 404 || error.status === 409)
      if (!nothingRan || signal?.aborted === true || !instance.running) throw error
      await this.revive(instance, signal)
      return await work()
    }
  }

  /** Bring a container that should run, and its relay, back; concurrent callers share one attempt. */
  private revive(instance: DockerInstance, signal: AbortSignal | undefined): Promise<void> {
    return openSingleFlight(instance.revival, openSignal => this.guard(
      instance.id, 'start again', () => this.ensureContainerRunning(instance, openSignal), openSignal,
    ), signal)
  }

  /**
   * Adopt a replaced image, volume list, or resource allocation by creating a staged replacement
   * container on the same network before swapping it into place by rename. New volumes are created;
   * volumes dropped from the spec are retained. Any failure before the swap commits rolls back the
   * staged container and newly created network so the original container and egress attachment stay intact.
   * @param id - provider instance identifier.
   * @param spec - complete specification the record holds after the update.
   * @throws EnvironmentError `ENVIRONMENT_INVALID_STATE` when the instance is running;
   *   `ENVIRONMENT_PROVIDER_UNAVAILABLE` when egress is missing or staged container creation/swap fails.
   */
  async reconfigure(id: string, spec: EnvironmentSpec): Promise<void> {
    const instance = this.require(id)
    if (instance.running) throw this.invalidState(instance, 'running')
    const { seam: egress, fallbackNetwork } = this.egressFor(spec, instance.id)
    await this.guard(instance.id, 'be reconfigured', async () => {
      const imageOverride = await this.ensureImage(spec.image)
      const networkName = namesOf(this.docker.namePrefix, instance.id).network
      let createdNetwork = false
      try {
        if (fallbackNetwork === undefined && instance.usingFallbackNetwork) {
          await this.createNetwork(instance.id, () => { createdNetwork = true })
          createdNetwork = true
        }
        for (const volume of effectiveVolumes(this.docker, spec)) {
          await this.engine.createVolume(
            volumeNameOf(this.docker.namePrefix, instance.id, volume),
            volumeLabelsOf(this.docker.namePrefix, instance.id, volume),
          )
        }
        await this.cancelReattach(instance)
        const swapToken = randomUUID().replace(/-/gu, '').slice(0, 8)
        const stagedName = `${instance.name}-r-${swapToken}`
        const backupName = `${instance.name}-b-${swapToken}`
        const existing = await this.engine.inspectContainer(instance.name)
        const staged = await this.attachAndCreateContainer(stagedName, instance.id, spec, egress, undefined, {
          imageOverride,
          networkModeOverride: fallbackNetwork,
        })
        let movedOriginal = false
        try {
          if (existing !== undefined) {
            await this.engine.renameContainer(instance.name, backupName)
            movedOriginal = true
          }
          await this.engine.renameContainer(stagedName, instance.name)
        } catch (swapError: unknown) {
          if (movedOriginal) {
            await this.engine.renameContainer(backupName, instance.name).catch((restoreError: unknown) => { void restoreError })
          }
          await this.engine.removeContainer(stagedName).catch((cleanupError: unknown) => { void cleanupError })
          await staged.egress?.release()
          throw swapError
        }
        const previousEgress = instance.egress
        instance.volumeReadiness.ready = false
        instance.egress = staged.egress
        instance.usingFallbackNetwork = staged.usingFallbackNetwork
        instance.spec = spec
        instance.helperHash = undefined
        instance.committedImage = undefined
        if (movedOriginal) {
          // Best-effort cleanup of the replaced backup container after the new container is committed.
          await this.engine.removeContainer(backupName).catch((cleanupError: unknown) => { void cleanupError })
        }
        await previousEgress?.release()
      } catch (error: unknown) {
        if (createdNetwork) {
          await this.engine.removeNetwork(networkName).catch((cleanupError: unknown) => { void cleanupError })
        }
        throw error
      }
    })
  }

  /**
   * Restore tracking for a persisted record after a process restart. When an egress seam is already mounted and the
   * posture is not `disabled`, re-attachment starts in the background so a running container keeps reaching its
   * mounted socket directory; if egress has not mounted yet (for example while `environment-egress` is still starting
   * asynchronously), running containers are left running and attach when {@link reattachPendingEgress} runs or lazily
   * on the next {@link start} / {@link connect}. When a mounted egress service fails to attach, the container is
   * stopped, and the next {@link start} or {@link connect} tries again.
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
        && !instance.usingFallbackNetwork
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
    return this.guard(undefined, 'list its objects', () => this.engine.listOwned(this.docker.namePrefix, signal), signal)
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
    this.lifetime.abort(this.closed())
    await Promise.allSettled([this.preparing, ...this.imports.values()])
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
    await this.managed?.stop()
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

  /** Restored records can reach the Engine before any create or runtime probe. */
  private async requireRuntime(id: EnvironmentId | undefined, signal?: AbortSignal, allowStart = true): Promise<void> {
    this.discovery ??= this.detectRuntime().finally(() => { this.discovery = undefined })
    const result = await waitUnlessAborted(this.discovery, signal)
    if (this.disposed) throw this.closed()
    if (result.status === 'unavailable') {
      if (allowStart && this.managed !== undefined && (await this.prepareRuntime(signal)).available) return
      throw new EnvironmentError(
        `No local Docker-compatible runtime answered (${String(result.checked.length)} candidates), refusing to fall back to the Host. Start the container runtime and retry.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: id, provider: this.kind },
      )
    }
  }

  /** Run `work`, converting an Engine failure to the provider's structured error; other errors pass through. */
  private async guard<T>(id: EnvironmentId | undefined, action: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    try {
      if (this.engine.socketPath === '') await this.requireRuntime(id, signal, true)
      return await work()
    } catch (error: unknown) {
      throw this.translate(error, id, action)
    }
  }

  private translate(error: unknown, id: EnvironmentId | undefined, action: string): unknown {
    if (!(error instanceof EngineError)) return error
    const reason = ENGINE_REASONS.find(([words]) => words.test(error.detail ?? ''))?.[1]
    return new EnvironmentError(
      `Docker environment could not ${action}: ${error.message}${reason === undefined ? '' : ` ${reason}`}`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, provider: this.kind, cause: error },
    )
  }

  /** Create the environment's internal network on a free subnet; `mayExist` reports a request left unanswered. */
  private createNetwork(id: EnvironmentId, mayExist: () => void, signal?: AbortSignal): Promise<void> {
    return createSubnettedNetwork(this.engine, {
      docker: this.docker,
      id,
      name: namesOf(this.docker.namePrefix, id).network,
      labels: labelsOf(this.docker.namePrefix, id),
      reserved: this.reservedSubnets,
      mayExist,
      signal,
    })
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

  private async ensureImage(ref: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const key = JSON.stringify([this.engine.socketPath, this.registryMirror, ref])
    const active = this.imports.get(key)
    if (active !== undefined) return waitUnlessAborted(active, signal)
    const task = this.prepareImage(ref, this.lifetime.signal).finally(() => { this.imports.delete(key) })
    this.imports.set(key, task)
    return waitUnlessAborted(task, signal)
  }

  private async prepareImage(ref: string, signal: AbortSignal): Promise<string> {
    if (await this.engine.hasImage(ref, signal)) return ref
    const digest = imageDigest(ref)
    if (digest !== undefined) {
      if (await this.engine.hasImage(digest, signal)) return digest
    }
    if (this.images?.serves(ref) === true) return this.computerImage(this.images, signal)
    const source = this.registryMirror === '' ? ref : mirroredImageRef(ref, this.registryMirror)
    if (source !== ref && await this.engine.hasImage(source, signal)) return source
    if (this.docker.pull === 'never') {
      throw new EnvironmentError(
        `Image '${ref}' is not present on the container engine and \`pull\` is \`never\`; load it first.`,
        'ENVIRONMENT_INPUT_INVALID',
        { provider: this.kind },
      )
    }
    await this.engine.pullImage(source, this.docker.platform, this.docker.pullTimeoutMs, signal)
    return source
  }

  /**
   * Bring the release's computer image onto the engine, so the first computer does not wait for it.
   * @param signal - cancels download and import.
   */
  async prepareComputerImage(signal?: AbortSignal): Promise<void> {
    const images = this.images
    if (images === undefined) return
    await waitUnlessAborted(this.computerImage(images, this.lifetime.signal), signal)
  }

  /** The engine's CPU decides the image; before the first probe, the Host's. */
  private computerPlatform(): DockerPlatform {
    const arch = this.engineArch ?? normalizeContainerArch(this.host?.arch ?? process.arch)
    return arch === 'arm64' ? 'linux/arm64' : 'linux/amd64'
  }

  private async findPreloadedComputerImage(signal?: AbortSignal): Promise<string | undefined> {
    for (const tag of LOCAL_COMPUTER_IMAGE_FALLBACKS) {
      if (await this.engine.hasImage(tag, signal)) return tag
    }
    return undefined
  }

  private async computerImage(images: NonNullable<DockerEnvironmentProviderOptions['images']>, signal: AbortSignal): Promise<string> {
    const platform = this.computerPlatform()
    const pinnedIds = await images.ids(platform)
    for (const id of pinnedIds) {
      if (await this.engine.hasImage(id, signal)) return id
    }
    if (pinnedIds.length === 0) {
      const preloaded = await this.findPreloadedComputerImage(signal)
      if (preloaded !== undefined) return preloaded
    }
    const entry = await images.entry(platform)
    const present = async (): Promise<string | undefined> => {
      for (const id of entry.ids) if (await this.engine.hasImage(id, signal)) return id
      return undefined
    }
    const found = await present()
    if (found !== undefined) return found
    await images.install(platform, async (archive) => {
      await this.engine.loadImage(archive, this.docker.pullTimeoutMs, signal)
    }, signal)
    const loaded = await present()
    if (loaded === undefined) {
      throw new EnvironmentError('The imported computer image does not match this version. Choose the button again.',
        'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: this.kind })
    }
    return loaded
  }

  private currentEgress(): EgressSeam | undefined {
    return typeof this.egress === 'function' ? this.egress() : this.egress
  }

  /**
   * Resolve the egress gateway for `spec`. Always prefers mounted `ctx.egress` when available.
   * When absent, allows explicit `fallbackBridgeNetwork` only for `'balanced'` posture with a warning;
   * otherwise fails loudly before any Engine object changes.
   */
  private egressFor(
    spec: EnvironmentSpec,
    id: EnvironmentId,
  ): { readonly seam: EgressSeam | undefined; readonly fallbackNetwork: string | undefined } {
    const seam = this.currentEgress()
    if (seam !== undefined || spec.network.posture === 'disabled') {
      return { seam, fallbackNetwork: undefined }
    }
    if (spec.network.posture === 'balanced' && this.docker.fallbackBridgeNetwork !== '') {
      this.warn(
        `Docker environment '${id}' has network posture 'balanced' without mounted egress; falling back to configured bridge network '${this.docker.fallbackBridgeNetwork}'. Mount @moonweaveai/orsus-experimental-environment-egress for full egress filtering.`,
      )
      return { seam: undefined, fallbackNetwork: this.docker.fallbackBridgeNetwork }
    }
    throw new EnvironmentError(
      `Docker environment '${id}' has network posture '${spec.network.posture}' but no egress service is available; mount @moonweaveai/orsus-experimental-environment-egress, pass the \`egress\` option, configure \`fallbackBridgeNetwork\` for 'balanced' posture, or set the posture to 'disabled'.`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, provider: this.kind },
    )
  }

  /** Attach egress, then create the container with its mounts, environment, and relay command; the attachment is released on failure. */
  private async attachAndCreateContainer(
    containerName: string,
    id: EnvironmentId,
    spec: EnvironmentSpec,
    seam: EgressSeam | undefined,
    signal?: AbortSignal,
    overrides?: { readonly imageOverride?: string | undefined; readonly networkModeOverride?: string | undefined },
  ): Promise<{ readonly egress: EgressAttachment | undefined; readonly usingFallbackNetwork: boolean }> {
    const egress = await seam?.attach(this.egressRequest(id, spec), signal)
    try {
      const socketDirectory = this.docker.dataStreams === 'sockets' ? socketDirectoryOf(this.docker.socketRoot, id) : undefined
      const body = containerBody({
        docker: this.docker,
        spec,
        id,
        socketDirectory,
        egress,
        imageOverride: overrides?.imageOverride,
        networkModeOverride: overrides?.networkModeOverride,
        storageQuotaSupported: this.storageQuotaSupported,
      })
      await this.engine.createContainer(containerName, body, this.docker.platform, signal)
    } catch (error: unknown) {
      await egress?.release()
      throw error
    }
    return { egress, usingFallbackNetwork: overrides?.networkModeOverride !== undefined }
  }

  /** Attach egress, create the container under `instance.name`, and commit the attachment onto `instance`. */
  private async buildContainer(
    instance: DockerInstance,
    spec: EnvironmentSpec,
    seam: EgressSeam | undefined,
    signal?: AbortSignal,
    overrides?: { readonly imageOverride?: string | undefined; readonly networkModeOverride?: string | undefined },
  ): Promise<void> {
    const names = namesOf(this.docker.namePrefix, instance.id)
    const created = await this.attachAndCreateContainer(names.container, instance.id, spec, seam, signal, overrides)
    instance.volumeReadiness.ready = false
    instance.helperHash = undefined
    instance.egress = created.egress
    instance.usingFallbackNetwork = created.usingFallbackNetwork
  }

  private async runSnapshotTransfer(
    helperName: string,
    body: Record<string, unknown>,
    envId: EnvironmentId,
    mode: 'archive' | 'restore',
    signal?: AbortSignal,
  ): Promise<void> {
    await this.engine.createContainer(helperName, body, this.docker.platform, signal)
    try {
      await this.engine.startContainer(helperName, signal)
      const exitCode = await this.engine.waitContainer(helperName, signal)
      if (exitCode !== 0) {
        throw new EnvironmentError(
          `Docker snapshot volume ${mode} helper container '${helperName}' exited with code ${exitCode}.`,
          'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          { environmentId: envId, provider: this.kind },
        )
      }
    } finally {
      // Best-effort removal of transient snapshot helper container; primary result or failure is preserved.
      await this.engine.removeContainer(helperName).catch((cleanupError: unknown) => { void cleanupError })
    }
  }

  private egressRequest(id: EnvironmentId, spec: EnvironmentSpec): EgressRequest {
    return { environmentId: id, networkName: namesOf(this.docker.namePrefix, id).network, policy: spec.network }
  }

  /** Attach egress to an existing container whose attachment was lost with the previous process or provider. */
  private async attachEgress(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    const { seam, fallbackNetwork } = this.egressFor(instance.spec, instance.id)
    if (fallbackNetwork !== undefined) {
      instance.usingFallbackNetwork = true
      instance.egressFailure = undefined
      return
    }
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
    if (instance.running && this.engine.socketPath === '') {
      try {
        await this.requireRuntime(instance.id, signal, false)
      } catch (_error: unknown) {
        // Discovery did not reach the engine. Leave the stored state intact for the next explicit lease.
        if (!signal.aborted && !this.disposed) this.warn('Container runtime unavailable during egress restoration. The next connection will retry discovery.')
        return
      }
    }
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
        ? `Docker environment instance '${instance.name}' has no egress because its relay ended and could not be restarted; start it again.`
        : `Docker environment instance '${instance.name}' was stopped because its egress could not be re-attached after a restart; start it again once the egress service is available.`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: instance.id, provider: this.kind, cause: instance.egressFailure },
    )
  }

  /**
   * Start or build again whatever the running container lacks. A start, a new helper session, and a command can ask at
   * the same time; each waits for the one before it, so that a removed container is built once.
   */
  private async ensureContainerRunning(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    const previous = instance.starting
    const own = (async () => {
      if (previous !== undefined) await waitUnlessAborted(previous, signal)
      await this.startContainer(instance, signal)
    })()
    // A caller that stops waiting leaves its place to the start before it, which the next caller still waits for.
    const over: Promise<void> = Promise.allSettled([previous, own]).then(() => {
      if (instance.starting === over) instance.starting = undefined
    })
    instance.starting = over
    await own
  }

  private async startContainer(instance: DockerInstance, signal: AbortSignal | undefined): Promise<void> {
    await instance.reattach
    if (this.engine.socketPath === '') await this.requireRuntime(instance.id, signal)
    if (instance.egress === undefined && !instance.usingFallbackNetwork && instance.spec.network.posture !== 'disabled') {
      await this.attachEgress(instance, signal)
    }
    const state = await this.inspectReachable(instance, signal)
    if (state === undefined) await this.rebuildContainer(instance, signal)
    if (state?.running !== true) {
      // A relay of the stopped run cannot serve the next one.
      await this.dropTunnel(instance)
      await this.startWithGpus(instance, signal)
    }
    await this.ensureVolumeReadiness(instance, signal)
    await this.ensureTunnel(instance, signal)
    if (signal?.aborted) throw abortErrorOf(signal)
    instance.running = true
    instance.egressFailure = undefined
  }

  /** The container's state; an Engine that stopped, or that another program replaced, is looked for or started once. */
  private async inspectReachable(instance: DockerInstance, signal: AbortSignal | undefined): Promise<ContainerState | undefined> {
    try {
      return await this.engine.inspectContainer(instance.name, signal)
    } catch (error: unknown) {
      if (!(error instanceof EngineError) || error.kind !== 'unreachable') throw error
      await this.requireRuntime(instance.id, signal)
      return await this.engine.inspectContainer(instance.name, signal)
    }
  }

  /**
   * Build a container that someone removed from the Engine again, for example by a clean-up of stopped containers. Its
   * files are in the named volumes, which such a clean-up keeps.
   */
  private async rebuildContainer(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    this.warn(`Container '${instance.name}' was removed from the engine; it is built again with its volumes.`)
    const { seam, fallbackNetwork } = this.egressFor(instance.spec, instance.id)
    const imageOverride = instance.committedImage ?? await this.ensureImage(instance.spec.image, signal)
    const previous = instance.egress
    instance.egress = undefined
    await previous?.release()
    if (this.docker.dataStreams === 'sockets') await prepareSocketDirectory(this.docker.socketRoot, instance.id)
    if (fallbackNetwork === undefined) {
      await this.engine.removeNetwork(namesOf(this.docker.namePrefix, instance.id).network, signal)
      await this.createNetwork(instance.id, () => undefined, signal)
    }
    for (const volume of effectiveVolumes(this.docker, instance.spec)) {
      await this.engine.createVolume(
        volumeNameOf(this.docker.namePrefix, instance.id, volume),
        volumeLabelsOf(this.docker.namePrefix, instance.id, volume),
        signal,
      )
    }
    await this.buildContainer(instance, instance.spec, seam, signal, { imageOverride, networkModeOverride: fallbackNetwork })
  }

  private async ensureVolumeReadiness(instance: DockerInstance, signal?: AbortSignal): Promise<void> {
    if (instance.volumeReadiness.ready) return
    await openSingleFlight(instance.volumeReadiness, async (operationSignal, generation) => {
      await this.prepareWritableVolumes(instance, operationSignal)
      if (isCurrentOpenGeneration(instance.volumeReadiness, generation)) {
        instance.volumeReadiness.ready = true
      }
    }, signal)
  }

  private async prepareWritableVolumes(instance: DockerInstance, signal: AbortSignal): Promise<void> {
    const volumes = effectiveVolumes(this.docker, instance.spec).filter(volume => !volume.readOnly)
    if (volumes.length === 0) return
    const command = ['sh', '-c', VOLUME_WRITE_PROBE, '--', ...volumes.map(volume => volume.mountPath)]
    const probe = await this.engine.exec(instance.name, command, { signal })
    const unavailable = (detail: string): EnvironmentError => new EnvironmentError(
      `Docker environment '${instance.id}' cannot prepare its writable volumes: ${detail}.`,
      'ENVIRONMENT_PROVIDER_UNAVAILABLE', { environmentId: instance.id, provider: this.kind },
    )
    if (probe.exitCode !== 0) throw unavailable('a volume root is inaccessible or belongs to another non-root user')
    if (probe.stdout === '') return
    const [user, ...rawIndices] = probe.stdout.trim().split('\n')
    if (user === undefined || !/^[1-9]\d*:\d+$/u.test(user)
      || rawIndices.length === 0 || rawIndices.some(index => !/^\d+$/u.test(index))) {
      throw unavailable('the ownership probe returned invalid results')
    }
    const managed = new Set(await this.engine.listVolumesByLabel(`${PREFIX_LABEL}=${this.docker.namePrefix}`, signal))
    const names = rawIndices.map((rawIndex) => {
      const volume = volumes[Number(rawIndex)]
      if (volume === undefined) throw unavailable('the ownership probe returned an unknown volume')
      const name = volumeNameOf(this.docker.namePrefix, instance.id, volume)
      if (!managed.has(name)) throw unavailable('the Engine volume is not labelled for this provider')
      return name
    })
    const helperName = `${instance.name}-volume-owner-${randomUUID().slice(0, 8)}`
    const image = await this.ensureImage(instance.committedImage ?? instance.spec.image, signal)
    const body = volumeOwnershipContainerBody({
      image, docker: this.docker, id: instance.id, resources: instance.spec.resources, user, volumes: names,
    })
    const failures: unknown[] = []
    try {
      await this.engine.createContainer(helperName, body, this.docker.platform, signal)
      await this.engine.startContainer(helperName, signal)
      const exitCode = await this.engine.waitContainer(helperName, signal)
      if (exitCode !== 0) throw unavailable(`the volume ownership helper exited with code ${exitCode}`)
    } catch (error: unknown) {
      failures.push(error)
    } finally {
      await attempt(failures, () => this.engine.removeContainer(helperName))
    }
    if (failures.length > 0) {
      throw new EnvironmentError(
        `Docker environment '${instance.id}' could not initialize writable volume permissions; check the Engine's volume access and retry startup.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: new AggregateError(failures) },
      )
    }
    const verified = await this.engine.exec(instance.name, command, { signal })
    if (verified.exitCode !== 0 || verified.stdout !== '') throw unavailable('a volume remains unwritable after ownership initialization')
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

  /**
   * The relay exec ended and quick restarts failed, usually because the container or the Engine stopped. The next use
   * starts what is missing; until then the container's internal network reaches nothing.
   */
  private tunnelLost(instance: DockerInstance, error: TunnelError): void {
    instance.egressFailure = error
    this.warn(`The egress relay of '${instance.name}' was lost; the next use starts it again.`)
    void Promise.allSettled([this.dropTunnel(instance)])
  }

  private async dropTunnel(instance: DockerInstance): Promise<void> {
    const tunnel = instance.tunnel
    instance.tunnel = undefined
    await tunnel?.close()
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
    const pendingHelper = instance.opening
    const pendingReadiness = instance.volumeReadiness.opening
    const pendingRevival = instance.revival.opening
    const releaseGen = cancelOpenFlight(instance, new Error('Docker environment instance was released.'))
    cancelOpenFlight(instance.volumeReadiness, new Error('Docker environment instance was released.'))
    cancelOpenFlight(instance.revival, new Error('Docker environment instance was released.'))
    await pendingRevival?.then(undefined, () => undefined)
    await pendingReadiness?.then(undefined, () => undefined)
    await this.cancelReattach(instance)
    instance.tunnelAbort?.abort(new Error('Docker environment instance was released.'))
    await instance.tunnelOpening?.then(undefined, () => undefined)
    await tunnelClosed
    // A cancelled or failed open already reported its error to the callers waiting on it.
    if (pendingHelper !== undefined) await pendingHelper.then(undefined, () => undefined)
    const helper = isCurrentOpenGeneration(instance, releaseGen) ? instance.helper : undefined
    if (isCurrentOpenGeneration(instance, releaseGen)) instance.helper = undefined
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
    return openSingleFlight(instance, (openSignal, generation) => this.openOnce(instance, openSignal, generation), signal)
  }

  private async openOnce(
    instance: DockerInstance,
    signal: AbortSignal,
    generation: NonNullable<OpenSlot<HelperConnection>['generation']>,
  ): Promise<HelperConnection> {
    let client: HelperConnection | undefined
    try {
      await this.ensureContainerRunning(instance, signal)
      const helperHash = instance.helperHash ??= await this.readHelperHash(instance, signal)
      const connectOver = (transport: HelperTransport): HelperConnection => this.helpers(transport, {
        launch: { kind: 'executable' },
        helperHash,
        workspace: this.docker.workspacePath,
        requestTimeoutMs: this.docker.requestTimeoutMs,
        maxFrameBytes: this.docker.maxFrameBytes,
        maxPending: this.docker.maxPending,
        leaseMs: this.docker.leaseMs,
      })
      const shared = this.docker.dataStreams === 'sockets' || this.helpersWithoutSharing.has(helperHash)
        ? undefined
        : this.sharedExec(instance)
      client = connectOver(shared === undefined ? this.transportOf(instance) : shared.carry(this.execTransport(instance, shared.open)))
      try {
        await waitUnlessAborted(client.ready, signal)
      } catch (error: unknown) {
        if (shared?.unsupported() !== true || signal.aborted) throw error
        this.helpersWithoutSharing.add(helperHash)
        await client.dispose().then(undefined, () => undefined)
        client = connectOver(this.transportOf(instance))
        await waitUnlessAborted(client.ready, signal)
      }
      if (!isCurrentOpenGeneration(instance, generation)) throw this.releasedWhileOpening(instance)
      this.forgetWhenLost(instance, client)
    } catch (error: unknown) {
      await client?.dispose().then(undefined, () => undefined)
      if (signal.aborted || !isCurrentOpenGeneration(instance, generation)) throw this.releasedWhileOpening(instance)
      throw new EnvironmentError(
        `Docker environment instance '${instance.name}' did not verify its helper: ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
    instance.helper = client
    return client
  }

  /**
   * A helper session ends when the PC sleeps, the Engine restarts, or its exec pipe breaks. The client never reconnects,
   * so the cached one is dropped and the next connection opens a new session.
   */
  private forgetWhenLost(instance: DockerInstance, client: HelperConnection): void {
    if (!('onClose' in client) || typeof client.onClose !== 'function') return
    const observe = client.onClose.bind(client) as (listener: (error: Error) => void) => void
    observe(() => {
      if (instance.helper !== client) return
      instance.helper = undefined
      this.warn(`The helper session of '${instance.name}' was lost; the next connection opens a new one.`)
      // A failed client has released its channel; disposal only settles its bookkeeping.
      void client.dispose().catch((error: unknown) => { void error })
    })
  }

  /**
   * Open a byte stream to a TCP port on the container's loopback through one Engine exec: no published port, no helper,
   * and no Host listener, so no VPN, TUN, or proxy setting can affect it.
   * @param id - provider instance identifier.
   * @param port - TCP port inside the container.
   * @param signal - cancels opening; the returned stream does not observe it afterwards.
   * @returns the stream; it fails with the relay's reason when nothing listens. Destroying it ends the exec.
   * @throws EnvironmentError when the container does not run or the Engine cannot start the exec.
   */
  async openPort(id: string, port: number, signal?: AbortSignal): Promise<Duplex> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) throw this.notRunning(instance)
    const runtime = this.docker.bridgeRuntime === '' ? 'node' : this.docker.bridgeRuntime
    const command = portRelayCommandOf(runtime, port)
    const session = await this.guard(instance.id, 'open a port', () => this.reviving(instance, () => this.engine.openExecSession(
      instance.name, command, { env: HELPER_ENV }, signal ?? new AbortController().signal,
    ), signal), signal)
    const stream = new Duplex({
      read: () => { session.input.resume() },
      write: (chunk: Buffer, _encoding, callback) => { session.output.write(chunk, callback) },
      final: (callback) => { session.output.end(() => { callback() }) },
      destroy: (error, callback) => {
        session.input.destroy()
        void (async () => {
          await session.terminate()
          await this.engine.stopExec(instance.name, session, bridgeReapCommandOf(runtime, command), this.docker.streamLingerMs)
        })().catch((stopError: unknown) => {
          // A stopped container has no process left to end.
          if (instance.running) this.warn(`A port relay of '${instance.name}' could not be ended: ${String(stopError)}`)
        })
        callback(error)
      },
    })
    let answered = false
    session.input.on('data', (chunk: Buffer) => {
      answered = true
      if (!stream.push(chunk)) session.input.pause()
    })
    session.input.once('end', () => {
      if (stream.destroyed) return
      if (answered) stream.push(null)
      else stream.destroy(new Error(`Nothing answered on port ${port}: ${session.diagnostic?.().trim() ?? ''}`))
    })
    return stream
  }

  private execTransport(instance: DockerInstance, openExec: (signal: AbortSignal) => Promise<ExecSession>): ExecStdioTransport {
    return new ExecStdioTransport(resolveExecStdioTransportConfig({
      socketDirectory: socketDirectoryOf(this.docker.socketRoot, instance.id),
      requestTimeoutMs: this.docker.requestTimeoutMs,
      openExec,
    }))
  }

  private sharedExec(instance: DockerInstance): SharedExec {
    return new SharedExec(
      (command, signal) => this.engine.openExecSession(instance.name, command, { env: HELPER_ENV }, signal),
      this.docker.helperPath,
      process.platform,
    )
  }

  /** Data streams over the bind-mounted sockets, or over one Engine exec each for a helper that cannot share. */
  private transportOf(instance: DockerInstance): HelperTransport {
    const transport = this.execTransport(instance, signal => this.engine.openExecSession(
      instance.name,
      [this.docker.helperPath],
      { env: HELPER_ENV },
      signal,
    ))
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

function unavailable(reason: string): ProbeResult {
  return { available: false, isolation: 'container', reason }
}

/** A Docker save archive may have no repository tag. Look up its immutable content id. */
function imageDigest(ref: string): string | undefined {
  return /@(sha256:[0-9a-f]{64})$/u.exec(ref)?.[1]
}

/** The same image below a mirror's address: the registry host is replaced, and Docker Hub's short names gain their namespace. */
function mirroredImageRef(ref: string, mirror: string): string {
  const [first = '', ...rest] = ref.split('/')
  if (rest.length === 0) return `${mirror}/library/${ref}`
  return first === 'localhost' || /[.:]/u.test(first) ? `${mirror}/${rest.join('/')}` : `${mirror}/${ref}`
}

function sanitizeArchiveSegment(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  return safe === '' ? 'volume' : safe
}

function parseSnapshotMetadata(raw: string, expectedEnvId: EnvironmentId, provider: 'docker'): DockerSnapshotMetadata {
  let decoded: unknown
  try {
    decoded = JSON.parse(raw)
  } catch (syntaxError: unknown) {
    throw new EnvironmentError(
      'Docker snapshot metadata is not valid JSON.',
      'ENVIRONMENT_INPUT_INVALID',
      { environmentId: expectedEnvId, provider, cause: syntaxError },
    )
  }
  const parsed = snapshotMetadataSchema.safeParse(decoded)
  if (!parsed.success) {
    throw new EnvironmentError(
      'Docker snapshot metadata does not match the v1 snapshot schema.',
      'ENVIRONMENT_INPUT_INVALID',
      { environmentId: expectedEnvId, provider, cause: parsed.error },
    )
  }
  if (parsed.data.environmentId !== expectedEnvId) {
    throw new EnvironmentError(
      `Docker snapshot belongs to environment '${parsed.data.environmentId}', not '${expectedEnvId}'.`,
      'ENVIRONMENT_INPUT_INVALID',
      { environmentId: expectedEnvId, provider },
    )
  }
  return { ...parsed.data, environmentId: EnvironmentId(parsed.data.environmentId) }
}

function newInstance(id: EnvironmentId, name: string, spec: EnvironmentSpec, running: boolean): DockerInstance {
  return {
    id, name, spec, running, removed: false, usingFallbackNetwork: false, committedImage: undefined, egress: undefined,
    reattach: undefined, reattachAbort: undefined, egressFailure: undefined, tunnel: undefined, tunnelOpening: undefined,
    tunnelAbort: undefined, helper: undefined, helperHash: undefined,
    revival: { opening: undefined, openAbort: undefined },
    starting: undefined,
    opening: undefined, openAbort: undefined, generation: undefined, connections: new Set(),
    volumeReadiness: { ready: false, opening: undefined, openAbort: undefined, generation: undefined },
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
