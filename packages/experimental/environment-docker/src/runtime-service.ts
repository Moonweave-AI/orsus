/**
 * Host Cordis service (`ctx.containerRuntime`) and narrow read-only remote facade exposing
 * live Docker-compatible container runtime detection, per-OS onboarding guidance, resource size
 * presets, and multi-source provider separation for Settings › Agents' computers and the dock.
 * @module @moonweaveai/orsus-experimental-environment-docker/runtime-service
 */

import {
  abortErrorOf,
  EnvironmentError,
  waitUnlessAborted,
  type EnvironmentProviderKind,
} from '@moonweaveai/orsus-experimental-environment'
import { buildContainerRuntimeOnboarding, buildSizePresetsMetadata } from './onboarding.ts'
import type {
  AlternativeProviderCategory,
  ContainerRuntimeDetectionResult,
  ContainerRuntimeOnboarding,
  ContainerRuntimeRemote,
  ContainerRuntimeService,
  ContainerRuntimeStatusSnapshot,
  ContainerSizePresetMetadata,
  DockerSpec,
  HostFacts,
  RegisteredProviderSummary,
  ContainerRuntimeSetup,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Live container runtime detection, per-OS onboarding guidance, and size presets for local agent computers. */
    containerRuntime: ContainerRuntimeService
  }
}

/** Dependencies of {@link ContainerRuntimeServiceImpl}. */
export interface ContainerRuntimeServiceOptions {
  /** Whether the engine Orsus runs itself can start without asking the person first. */
  readonly canBootstrapLocalContainer?: boolean | (() => boolean)
  /** Validated Docker provider settings (`probeOrder`, `probeTimeoutMs`, `sizePresets`, `defaultSizePreset`, `socketPath`). */
  readonly spec: DockerSpec
  /** Host platform facts read once at load. */
  readonly host: HostFacts
  /** Performs a live ordered container runtime probe. */
  readonly detect: (signal?: AbortSignal) => Promise<ContainerRuntimeDetectionResult>
  /** Lists provider kinds currently registered on `ctx.environments`. */
  readonly listProviders: () => readonly EnvironmentProviderKind[]
  /** Directs image pulls of the provider at a registry mirror. */
  readonly useRegistryMirror: (mirror: string) => void
  /** Sets up and starts the managed engine at the person's request. */
  readonly bootstrap?: ((signal: AbortSignal) => Promise<void>) | undefined
  /** Reads the managed engine's setup step. */
  readonly setup?: (() => ContainerRuntimeSetup | undefined) | undefined
}

/**
 * Categorize a non-Docker provider registered on `ctx.environments` so Settings and dock UI
 * clearly distinguish remote SSH, local VM, and cloud providers from same-world Host execution.
 * @param kind - registered environment provider kind.
 * @returns categorized {@link RegisteredProviderSummary}.
 */
export function categorizeRegisteredProvider(kind: EnvironmentProviderKind): RegisteredProviderSummary {
  let category: AlternativeProviderCategory
  if (kind === 'host') {
    category = 'host'
  } else if (kind === 'ssh') {
    category = 'remote-ssh'
  } else if (kind === 'apple-container') {
    category = 'local-vm'
  } else if (kind === 'cloud' || kind.startsWith('cloud-')) {
    category = 'cloud'
  } else {
    category = 'other'
  }
  return Object.freeze({
    kind,
    category,
    isHost: kind === 'host',
  })
}

/**
 * Concrete owner of `ctx.containerRuntime`. Holds the cached latest detection result and active
 * probe promises on the service instance (no module-level singleton state) and awaits probe
 * quiescence on {@link dispose}.
 */
export class ContainerRuntimeServiceImpl implements ContainerRuntimeService {
  private readonly canBootstrap: () => boolean
  private readonly spec: DockerSpec
  private readonly host: HostFacts
  private readonly detectImpl: (signal?: AbortSignal) => Promise<ContainerRuntimeDetectionResult>
  private readonly listProviders: () => readonly EnvironmentProviderKind[]
  private readonly mirrorImages: (mirror: string) => void
  private readonly setup: ContainerRuntimeServiceOptions['setup']
  private readonly disposeController = new AbortController()
  private readonly activeProbes = new Set<Promise<undefined>>()
  private lastDetection: ContainerRuntimeDetectionResult | undefined
  private coldProbe: Promise<ContainerRuntimeDetectionResult> | undefined
  private disposed = false

  /**
   * @param options - validated spec, Host facts, live probe hook, and provider listing hook.
   */
  constructor(options: ContainerRuntimeServiceOptions) {
    if (options.bootstrap !== undefined) this.bootstrap = options.bootstrap
    this.setup = options.setup
    const canBootstrap = options.canBootstrapLocalContainer
    this.canBootstrap = typeof canBootstrap === 'function' ? canBootstrap : () => canBootstrap === true
    this.spec = options.spec
    this.host = options.host
    this.detectImpl = options.detect
    this.listProviders = options.listProviders
    this.mirrorImages = options.useRegistryMirror
  }

  useRegistryMirror(mirror: string): void { this.mirrorImages(mirror) }

  readonly bootstrap?: (signal: AbortSignal) => Promise<void>

  /**
   * Perform a live ordered container runtime probe and cache the result on this service instance.
   * @param signal - cancels the live probe.
   * @returns structured {@link ContainerRuntimeDetectionResult}.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` once the service has been disposed.
   */
  async detect(signal?: AbortSignal): Promise<ContainerRuntimeDetectionResult> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    const combined = signal === undefined
      ? this.disposeController.signal
      : AbortSignal.any([signal, this.disposeController.signal])
    const run = this.runTracked(combined)
    return run
  }

  /**
   * Return the latest status snapshot. When no probe has completed yet, concurrent callers share
   * one single-flight initial probe so cancelling one caller does not cancel the others.
   * @param signal - cancels waiting for an initial cold probe.
   * @returns structured {@link ContainerRuntimeStatusSnapshot}.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` once the service has been disposed.
   */
  async getStatus(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    let detection = this.lastDetection
    if (detection === undefined) {
      let pending = this.coldProbe
      if (pending === undefined) {
        pending = this.runTracked(this.disposeController.signal)
        this.coldProbe = pending
        const current = pending
        void current.then(
          () => { if (this.coldProbe === current) this.coldProbe = undefined },
          () => { if (this.coldProbe === current) this.coldProbe = undefined },
        )
      }
      detection = await waitUnlessAborted(pending, signal)
      if (this.disposeController.signal.aborted) throw this.closed()
    }
    return this.snapshotOf(detection)
  }

  /**
   * Force a fresh live re-probe across all configured candidate sockets and return the updated snapshot.
   * @param signal - cancels the re-probe.
   * @returns freshly probed {@link ContainerRuntimeStatusSnapshot}.
   * @throws EnvironmentError `ENVIRONMENT_CLOSED` once the service has been disposed.
   */
  async reprobe(signal?: AbortSignal): Promise<ContainerRuntimeStatusSnapshot> {
    const detection = await this.detect(signal)
    return this.snapshotOf(detection)
  }

  /**
   * Synchronously read the last cached detection result without socket I/O.
   * @returns cached {@link ContainerRuntimeDetectionResult}, or `undefined` before the first probe finishes.
   */
  peekLastDetection(): ContainerRuntimeDetectionResult | undefined {
    return this.lastDetection
  }

  /**
   * Return structured per-OS onboarding guidance and size presets without socket I/O.
   * @param platform - optional target platform override; defaults to the Host platform.
   * @returns structured {@link ContainerRuntimeOnboarding}.
   */
  getOnboarding(platform?: NodeJS.Platform): ContainerRuntimeOnboarding {
    const checked = this.lastDetection?.status === 'unavailable' ? this.lastDetection.checked : undefined
    return buildContainerRuntimeOnboarding(platform ?? this.host.platform, this.spec, checked)
  }

  /**
   * Return configured agent computer size presets with capacity fit against the last detected runtime.
   * @returns ordered {@link ContainerSizePresetMetadata} list.
   */
  getSizePresets(): readonly ContainerSizePresetMetadata[] {
    const runtime = this.lastDetection?.status === 'available' ? this.lastDetection.runtime : undefined
    return buildSizePresetsMetadata(this.spec, runtime)
  }

  /**
   * Abort any in-flight probes, wait until all active probes settle, and reject subsequent probe calls
   * with `ENVIRONMENT_CLOSED`.
   * @returns resolution once every in-flight probe has settled.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.disposeController.abort(this.closed())
    await Promise.allSettled([...this.activeProbes])
    this.coldProbe = undefined
  }

  private runTracked(signal: AbortSignal): Promise<ContainerRuntimeDetectionResult> {
    const task = this.detectImpl(signal).then((result) => {
      if (!this.disposed) this.lastDetection = result
      return result
    })
    const settled = task.then(
      () => undefined,
      () => undefined,
    )
    this.activeProbes.add(settled)
    void settled.then(() => {
      this.activeProbes.delete(settled)
    })
    return task
  }

  private snapshotOf(detection: ContainerRuntimeDetectionResult): ContainerRuntimeStatusSnapshot {
    const otherProviders = Object.freeze(
      this.listProviders()
        .filter(kind => kind !== 'docker')
        .map(categorizeRegisteredProvider),
    )
    const sizePresets = detection.status === 'available'
      ? detection.sizePresets
      : detection.onboarding.sizePresets
    const setup = this.setup?.()
    return Object.freeze({
      localContainer: detection,
      canProvisionLocalContainer: detection.status === 'available',
      ...(this.canBootstrap() ? { canBootstrapLocalContainer: true } : {}),
      ...(setup === undefined ? {} : { setup }),
      otherProviders,
      hasAlternativeIsolatedProvider: otherProviders.some(provider => !provider.isHost),
      sizePresets,
      defaultSizePreset: this.spec.defaultSizePreset,
      probeOrder: this.spec.probeOrder,
      probeTimeoutMs: this.spec.probeTimeoutMs,
      hasExplicitSocketOverride: this.spec.socketPath !== '',
    })
  }

  private closed(): EnvironmentError {
    return new EnvironmentError('Container runtime service is closed.', 'ENVIRONMENT_CLOSED', { provider: 'docker' })
  }
}

/**
 * Create a narrow, read-only, JSON-serializable remote facade over a {@link ContainerRuntimeService}
 * so Settings › Agents' computers and dock controllers can query runtime status and trigger re-probes
 * without exposing container lifecycle mutations or touching sockets from renderers.
 * @param service - Host {@link ContainerRuntimeService} instance.
 * @returns frozen read-only {@link ContainerRuntimeRemote}.
 */
export function createContainerRuntimeRemote(service: ContainerRuntimeService): ContainerRuntimeRemote {
  return Object.freeze({
    status: (signal?: AbortSignal) => service.getStatus(signal),
    reprobe: (signal?: AbortSignal) => service.reprobe(signal),
    onboarding: (platform?: NodeJS.Platform) => service.getOnboarding(platform),
  })
}
