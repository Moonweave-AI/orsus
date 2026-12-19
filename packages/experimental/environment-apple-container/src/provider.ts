/**
 * `apple-container` environment provider: runs one Linux VM per container on macOS 26+
 * Apple silicon via the `container` CLI and connects over `vsock` (when available) or `exec-stdio`.
 * @module @moonweaveai/orsus-experimental-environment-apple-container/provider
 */

import {
  abortErrorOf,
  cancelOpenFlight,
  EnvironmentError,
  gateHelperConnection,
  isCurrentOpenGeneration,
  isDigestPinnedImageRef,
  openSingleFlight,
  waitUnlessAborted,
  type EnvironmentId,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type OpenSlot,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import {
  EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
  ExecStdioTransport,
  RemoteHelperClient,
  VsockTransport,
  hybridVsockDialer,
  resolveExecStdioTransportConfig,
  resolveVsockTransportConfig,
  type RemoteHelperConnection as HelperConnection,
  type RemoteHelperConnectionConfig,
  type VsockDialer,
} from '@moonweaveai/orsus-remote-helper'
import { join } from 'node:path'
import {
  buildCreateArgs,
  buildHelperExecArgv,
  buildHelperExecEnv,
  parseDarwinMajor,
  parseHelperDigest,
  parseInspectOutput,
  parseStatsOutput,
  parseVersionOutput,
} from './cli.ts'
import {
  containerNameOf,
  prepareInstanceMounts,
  removeOwnedDirectory,
  socketDirKeyOf,
} from './isolation.ts'
import type {
  AppleContainerCliRunner,
  AppleContainerHostInfo,
  AppleContainerInspectInfo,
  AppleContainerProviderOptions,
  AppleContainerSpec,
  AppleContainerTransportKind,
  CliRunResult,
  VsockDialerFactory,
} from './types.ts'

/** Maximum timer delay Node accepts, in milliseconds. */
const MAX_TIMER_MS = 2_147_483_647

interface HelperLink {
  readonly transport: AppleContainerTransportKind
  readonly connection: HelperConnection
  dispose(): Promise<void>
}

interface ContainerInstance {
  readonly id: EnvironmentId
  readonly instanceId: string
  readonly socketDirectory: string
  readonly volumesRoot: string
  spec: EnvironmentSpec
  running: boolean
  link: HelperLink | undefined
  /** Handshake in flight; shared by every caller and owned by the instance, not by one caller's signal. */
  opening: Promise<HelperLink> | undefined
  /** Cancels `opening` when the instance is stopped, removed, or disposed. */
  openAbort: AbortController | undefined
  /** Monotonic fencing token incremented on every open attempt or release cancellation. */
  generation?: OpenSlot<HelperLink>['generation']
  readonly connections: Set<() => void>
}

function summarizeCliFailure(action: string, result: CliRunResult): string {
  if (result.spawnError !== undefined) return `${action} could not launch Apple container CLI: ${result.spawnError}`
  if (result.timedOut) return `${action} timed out waiting for Apple container CLI`
  if (result.aborted) return `${action} was cancelled`
  const detail = (result.stderr.trim() || result.stdout.trim()).slice(0, 400)
  const exit = result.exitCode !== null ? `exit ${result.exitCode}` : `signal ${result.signal ?? 'unknown'}`
  return detail.length > 0 ? `${action} failed (${exit}): ${detail}` : `${action} failed (${exit})`
}

function isNotFoundOutput(result: CliRunResult): boolean {
  const combined = `${result.stderr}\n${result.stdout}`.toLowerCase()
  return combined.includes('not found') || combined.includes('no such container') || combined.includes('does not exist')
}

function isAlreadyStoppedOutput(result: CliRunResult): boolean {
  const combined = `${result.stderr}\n${result.stdout}`.toLowerCase()
  return combined.includes('not running') || combined.includes('already stopped') || isNotFoundOutput(result)
}

/**
 * Environment provider backed by Apple's `container` runtime (`isolation: 'vm'`).
 * Each container runs in its own Linux microVM with explicit volume mounts and no Host home
 * directory mount. Connections prefer `vsock` when available and fall back to `exec-stdio`.
 */
export class AppleContainerEnvironmentProvider implements EnvironmentProvider {
  /** Provider kind identifier registered with `ctx.environments`. */
  readonly kind = 'apple-container' as const
  /** Isolation level: one Linux microVM per container. */
  readonly isolation = 'vm' as const
  /** Egress postures this provider enforces: offline only, so `resolve()` passes over it for `balanced` and `strict`. */
  readonly supportedEgressPostures = ['disabled'] as const

  private readonly instances = new Map<string, ContainerInstance>()
  private readonly spec: AppleContainerSpec
  private readonly cli: AppleContainerCliRunner
  private readonly host: AppleContainerHostInfo
  private readonly vsockDialerFactory: VsockDialerFactory | undefined
  private disposed = false

  /**
   * @param options - validated spec, CLI runner, Host OS facts, and optional vsock dialer factory.
   */
  constructor(options: AppleContainerProviderOptions) {
    this.spec = options.spec
    this.cli = options.cli
    this.host = options.host
    this.vsockDialerFactory = options.vsockDialerFactory
  }

  /**
   * Probe whether Apple `container` is usable on this Host: requires macOS 26+ (`darwin`,
   * `arm64`, Darwin major >= `minDarwinMajor`), a working `container` binary, and a running
   * `container system` service.
   * @param signal - cancels the probe.
   * @returns availability, `'vm'` isolation level, runtime banner, or actionable unavailability reason.
   */
  async probe(signal?: AbortSignal): Promise<ProbeResult> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()

    if (this.host.platform !== 'darwin') {
      return {
        available: false,
        isolation: 'vm',
        reason: `Apple container requires macOS 26 or later on Apple silicon (found platform '${this.host.platform}')`,
      }
    }
    if (this.host.arch !== 'arm64') {
      return {
        available: false,
        isolation: 'vm',
        reason: `Apple container requires Apple silicon (arm64), found '${this.host.arch}'`,
      }
    }
    const darwinMajor = parseDarwinMajor(this.host.release)
    if (darwinMajor === undefined || darwinMajor < this.spec.minDarwinMajor) {
      return {
        available: false,
        isolation: 'vm',
        reason: `Apple container requires macOS 26 or later (Darwin major >= ${this.spec.minDarwinMajor}, found '${this.host.release}')`,
      }
    }

    const versionResult = await this.cli.run(['--version'], { timeoutMs: this.spec.commandTimeoutMs, signal })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (versionResult.spawnError !== undefined || versionResult.timedOut || versionResult.exitCode !== 0) {
      return {
        available: false,
        isolation: 'vm',
        reason: summarizeCliFailure('`container --version`', versionResult),
      }
    }

    const statusResult = await this.cli.run(['system', 'status'], { timeoutMs: this.spec.commandTimeoutMs, signal })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (statusResult.spawnError !== undefined || statusResult.timedOut || statusResult.exitCode !== 0) {
      return {
        available: false,
        isolation: 'vm',
        reason: `Apple container system service is not running; start it with \`${this.spec.binaryPath} system start\` (${summarizeCliFailure('`container system status`', statusResult)})`,
      }
    }

    const runtime = parseVersionOutput(versionResult.stdout) ?? 'apple-container'
    return { available: true, isolation: 'vm', runtime }
  }

  /**
   * Allocate one VM-isolated container instance with private per-instance socket and volume
   * directories. Rolls back newly created host directories if `container create` fails.
   * @param spec - fully specified environment specification.
   * @param id - durable environment identifier assigned by `ctx.environments`.
   * @param signal - cancels container creation.
   * @returns container instance name and configured workspace path.
   * @throws EnvironmentError `ENVIRONMENT_UNSUPPORTED_OPERATION` when GPUs are requested or `spec.network.posture` is not `disabled`.
   * @throws EnvironmentError `IMAGE_NOT_PINNED` when `spec.image` lacks a cryptographic digest.
   * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when `container create` fails.
   */
  async create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    this.assertSupportedResources(spec, id)
    this.assertOfflinePosture(spec, id)
    if (!isDigestPinnedImageRef(spec.image)) {
      throw new EnvironmentError(
        `Image reference ${JSON.stringify(spec.image)} is not pinned by cryptographic digest.`,
        'IMAGE_NOT_PINNED',
        { environmentId: id, provider: this.kind },
      )
    }

    const instanceId = containerNameOf(id)
    const mounts = await prepareInstanceMounts(
      instanceId,
      spec.volumes,
      this.spec.volumesDirectory,
      this.spec.socketDirectory,
      this.host.homeDir,
    )

    const args = buildCreateArgs(instanceId, id, spec, mounts, this.spec)
    const result = await this.cli.run(args, { timeoutMs: this.spec.commandTimeoutMs, signal })
    if (signal?.aborted) {
      await this.rollbackCreate(instanceId, mounts.socketDirectory, mounts.volumesRoot)
      throw abortErrorOf(signal)
    }
    if (result.spawnError !== undefined || result.timedOut || result.exitCode !== 0) {
      await this.rollbackCreate(instanceId, mounts.socketDirectory, mounts.volumesRoot)
      throw new EnvironmentError(
        summarizeCliFailure(`creating container '${instanceId}'`, result),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: id, provider: this.kind },
      )
    }

    this.instances.set(instanceId, newInstance(id, instanceId, mounts.socketDirectory, mounts.volumesRoot, spec, false))
    return { instanceId, workspacePath: this.spec.workspace }
  }

  /**
   * Start a stopped Apple container VM; idempotent if the runtime reports it running.
   * @param id - container instance name.
   * @param signal - cancels startup.
   * @returns resolution once `container start` succeeds.
   */
  async start(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    const result = await this.cli.run(['start', instance.instanceId], { timeoutMs: this.spec.commandTimeoutMs, signal })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (result.spawnError !== undefined || result.timedOut || result.exitCode !== 0) {
      throw new EnvironmentError(
        summarizeCliFailure(`starting container '${instance.instanceId}'`, result),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    instance.running = true
  }

  /**
   * Close active connection handles, release the shared helper link, and stop the container VM.
   * @param id - container instance name.
   * @param signal - cancels stopping the VM.
   * @returns resolution once the link is released and the VM is stopped.
   */
  async stop(id: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    await this.releaseLink(instance)
    const stopBudgetMs = Math.min(
      MAX_TIMER_MS,
      Math.max(this.spec.commandTimeoutMs, (this.spec.stopTimeoutSeconds + 5) * 1_000),
    )
    const result = await this.cli.run(
      ['stop', '--time', String(this.spec.stopTimeoutSeconds), instance.instanceId],
      { timeoutMs: stopBudgetMs, signal },
    )
    if (signal?.aborted) throw abortErrorOf(signal)
    if (result.spawnError !== undefined || result.timedOut || (result.exitCode !== 0 && !isAlreadyStoppedOutput(result))) {
      throw new EnvironmentError(
        summarizeCliFailure(`stopping container '${instance.instanceId}'`, result),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    instance.running = false
  }

  /**
   * Delete a container VM, remove its per-instance socket directory, and remove its persistent
   * volume directory when `keepVolumes` is `false`. Idempotent when already removed.
   * @param id - container instance name.
   * @param keepVolumes - when `true`, preserve the instance's persistent volumes on the Host.
   * @param signal - cancels deletion.
   * @returns resolution once container removal and directory cleanup complete.
   */
  async remove(id: string, keepVolumes: boolean, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortErrorOf(signal)
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    if (instance === undefined) return

    await this.releaseLink(instance)
    const result = await this.cli.run(['delete', '--force', instance.instanceId], {
      timeoutMs: this.spec.commandTimeoutMs,
      signal,
    })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (result.spawnError !== undefined || result.timedOut || (result.exitCode !== 0 && !isNotFoundOutput(result))) {
      throw new EnvironmentError(
        summarizeCliFailure(`removing container '${instance.instanceId}'`, result),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }

    await removeOwnedDirectory(instance.socketDirectory)
    if (!keepVolumes) {
      await removeOwnedDirectory(instance.volumesRoot)
    }
    this.instances.delete(id)
  }

  /**
   * Recreate a non-running container with an updated image, volume list, or resource allocation
   * while preserving existing host volume data.
   * @param id - container instance name.
   * @param spec - complete specification the record holds after the update.
   * @returns resolution once the recreated container is ready for the next `start()`.
   */
  async reconfigure(id: string, spec: EnvironmentSpec): Promise<void> {
    const instance = this.require(id)
    if (instance.running) {
      throw new EnvironmentError(
        `Apple container instance '${id}' is running; stop it before reconfiguring.`,
        'ENVIRONMENT_INVALID_STATE',
        { environmentId: instance.id, provider: this.kind, state: 'running' },
      )
    }
    this.assertSupportedResources(spec, instance.id)
    this.assertOfflinePosture(spec, instance.id)
    if (!isDigestPinnedImageRef(spec.image)) {
      throw new EnvironmentError(
        `Image reference ${JSON.stringify(spec.image)} is not pinned by cryptographic digest.`,
        'IMAGE_NOT_PINNED',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    const mounts = await prepareInstanceMounts(
      instance.instanceId,
      spec.volumes,
      this.spec.volumesDirectory,
      this.spec.socketDirectory,
      this.host.homeDir,
    )

    const deleted = await this.cli.run(['delete', '--force', instance.instanceId], {
      timeoutMs: this.spec.commandTimeoutMs,
    })
    if (deleted.spawnError !== undefined || deleted.timedOut || (deleted.exitCode !== 0 && !isNotFoundOutput(deleted))) {
      throw new EnvironmentError(
        summarizeCliFailure(`deleting container '${instance.instanceId}' for reconfigure`, deleted),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }

    const args = buildCreateArgs(instance.instanceId, instance.id, spec, mounts, this.spec)
    const created = await this.cli.run(args, { timeoutMs: this.spec.commandTimeoutMs })
    if (created.spawnError !== undefined || created.timedOut || created.exitCode !== 0) {
      throw new EnvironmentError(
        summarizeCliFailure(`recreating container '${instance.instanceId}'`, created),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    instance.spec = spec
  }

  /**
   * Open a `remote-helper` connection to a running Apple container VM, selecting `vsock` when
   * available and falling back to `exec-stdio` under `transport: 'auto'`. All concurrent handles
   * of one container share its verified helper link.
   * @param id - container instance name.
   * @param signal - cancels waiting for connection establishment.
   * @returns a gated `remote-helper` connection carrying transport `'vsock'` or `'exec-stdio'`.
   */
  async connect(id: string, signal?: AbortSignal): Promise<RemoteHelperConnection> {
    const instance = this.requireRunning(id, signal)
    const link = await this.openLink(instance, signal)
    if (instance.link !== link) throw this.releasedWhileOpening(instance)
    return this.bindConnectionHandle(instance, link)
  }

  private requireRunning(id: string, signal?: AbortSignal): ContainerInstance {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) throw this.notRunning(instance)
    return instance
  }

  private bindConnectionHandle(instance: ContainerInstance, link: HelperLink): RemoteHelperConnection {
    let active = true
    const detach = (): void => {
      active = false
      instance.connections.delete(detach)
    }
    const close = (): Promise<void> => {
      detach()
      return Promise.resolve()
    }
    instance.connections.add(detach)
    const assertActive = (): void => {
      if (!active) throw this.notRunning(instance)
    }
    return {
      kind: 'remote-helper',
      transport: link.transport,
      connection: gateHelperConnection(link.connection, assertActive, close),
      close,
    }
  }

  /**
   * Collect point-in-time resource statistics for an Apple container VM from `container stats`,
   * falling back to `container inspect` when the runtime does not emit JSON stats.
   * @param id - container instance name.
   * @param signal - cancels stats collection.
   * @returns measured or reported memory, CPU seconds, optional disk usage, and running state.
   */
  async stats(id: string, signal?: AbortSignal): Promise<EnvironmentStats> {
    if (signal?.aborted) throw abortErrorOf(signal)
    const instance = this.require(id)
    if (!instance.running) {
      return { memoryMiB: 0, cpuSeconds: 0, running: false }
    }

    const result = await this.cli.run(['stats', '--no-stream', '--format', 'json', instance.instanceId], {
      timeoutMs: this.spec.commandTimeoutMs,
      signal,
    })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (result.spawnError === undefined && !result.timedOut && result.exitCode === 0) {
      try {
        return parseStatsOutput(result.stdout)
      } catch (_parseError: unknown) {
        // Malformed or legacy stats output falls through to inspect below.
      }
    }

    const inspected = await this.inspectContainer(instance.instanceId, signal)
    if (signal?.aborted) throw abortErrorOf(signal)
    if (inspected === undefined) {
      throw new EnvironmentError(
        `Apple container '${instance.instanceId}' did not answer stats or inspect.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    return {
      memoryMiB: inspected.running ? instance.spec.resources.memoryMiB : 0,
      cpuSeconds: 0,
      running: inspected.running,
    }
  }

  /**
   * Restore in-process instance tracking for a persisted environment record after a process restart.
   * @param instanceId - stored container instance name.
   * @param id - durable environment id.
   * @param spec - reconstructed specification.
   * @param running - whether the persisted record was running before restart.
   */
  hydrate(instanceId: string, id: EnvironmentId, spec: EnvironmentSpec, running: boolean): void {
    if (this.instances.has(instanceId)) return
    const socketDirectory = join(this.spec.socketDirectory, socketDirKeyOf(instanceId))
    const volumesRoot = join(this.spec.volumesDirectory, instanceId)
    this.instances.set(instanceId, newInstance(id, instanceId, socketDirectory, volumesRoot, spec, running))
  }

  /**
   * Cancel in-flight handshakes, close every helper link and handle, and terminate every owned CLI
   * child process to quiescence. Persisted records and stopped containers remain on disk.
   * @returns resolution once every link and child process has settled; rejects with the first error.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const linkOutcomes = await Promise.allSettled([...this.instances.values()].map(instance => this.releaseLink(instance)))
    this.instances.clear()
    const cliOutcome = await Promise.allSettled([this.cli.dispose()])
    const failed = [...linkOutcomes, ...cliOutcome].find(outcome => outcome.status === 'rejected')
    if (failed !== undefined) throw failed.reason
  }

  private assertSupportedResources(spec: EnvironmentSpec, id: EnvironmentId): void {
    if (spec.resources.gpus > 0) {
      throw new EnvironmentError(
        `Apple container VMs do not support GPU passthrough (requested ${spec.resources.gpus} GPU(s)).`,
        'ENVIRONMENT_UNSUPPORTED_OPERATION',
        { environmentId: id, provider: this.kind },
      )
    }
  }

  /** Apple `container` has no egress seam, so only the offline posture is truthful. */
  private assertOfflinePosture(spec: EnvironmentSpec, id: EnvironmentId): void {
    if (spec.network.posture !== 'disabled') {
      throw new EnvironmentError(
        `Apple container environments are offline-only: network egress posture '${spec.network.posture}' is not supported. Request posture 'disabled' or choose the docker provider.`,
        'ENVIRONMENT_UNSUPPORTED_OPERATION',
        { environmentId: id, provider: this.kind },
      )
    }
  }

  private require(id: string): ContainerInstance {
    if (this.disposed) throw this.closed()
    const instance = this.instances.get(id)
    if (instance === undefined) {
      throw new EnvironmentError(`Apple container instance '${id}' does not exist.`, 'ENVIRONMENT_NOT_FOUND', {
        provider: this.kind,
      })
    }
    return instance
  }

  private closed(): EnvironmentError {
    return new EnvironmentError('Apple container environment provider is closed.', 'ENVIRONMENT_CLOSED', {
      provider: this.kind,
    })
  }

  private notRunning(instance: ContainerInstance): EnvironmentError {
    return new EnvironmentError(
      `Apple container instance '${instance.instanceId}' is not running and cannot accept connections.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state: 'stopped' },
    )
  }

  private releasedWhileOpening(instance: ContainerInstance): EnvironmentError {
    return new EnvironmentError(
      `Apple container instance '${instance.instanceId}' was released while its helper connection was opening.`,
      'ENVIRONMENT_INVALID_STATE',
      { environmentId: instance.id, provider: this.kind, state: 'stopped' },
    )
  }

  private async rollbackCreate(instanceId: string, socketDirectory: string, volumesRoot: string): Promise<void> {
    await this.cli.run(['delete', '--force', instanceId], { timeoutMs: this.spec.commandTimeoutMs }).catch(() => undefined)
    await removeOwnedDirectory(socketDirectory).catch(() => undefined)
    await removeOwnedDirectory(volumesRoot).catch(() => undefined)
  }

  private async inspectContainer(
    instanceId: string,
    signal?: AbortSignal,
  ): Promise<AppleContainerInspectInfo | undefined> {
    const result = await this.cli.run(['inspect', instanceId], { timeoutMs: this.spec.commandTimeoutMs, signal })
    if (signal?.aborted) throw abortErrorOf(signal)
    if (result.spawnError !== undefined || result.timedOut || result.exitCode !== 0) return undefined
    try {
      return parseInspectOutput(result.stdout, instanceId)
    } catch (_parseError: unknown) {
      return undefined
    }
  }

  private async openLink(instance: ContainerInstance, signal?: AbortSignal): Promise<HelperLink> {
    if (instance.link !== undefined) return instance.link
    return openSingleFlight(instance, (openSignal, generation) => this.openOnce(instance, openSignal, generation), signal)
  }

  private async openOnce(
    instance: ContainerInstance,
    signal: AbortSignal,
    generation: NonNullable<OpenSlot<HelperLink>['generation']>,
  ): Promise<HelperLink> {
    const helperHash = await this.resolveHelperHash(instance, signal)
    const helperConfig: RemoteHelperConnectionConfig = {
      launch: this.spec.helperLaunch,
      helperHash,
      workspace: this.spec.workspace,
      requestTimeoutMs: this.spec.requestTimeoutMs,
      maxFrameBytes: this.spec.maxFrameBytes,
      maxPending: this.spec.maxPending,
      leaseMs: this.spec.leaseMs,
    }

    if (this.spec.transport !== 'exec-stdio') {
      const vsockLink = await this.tryOpenVsock(instance, helperConfig, signal)
      if (vsockLink !== undefined) {
        if (signal.aborted || !isCurrentOpenGeneration(instance, generation)) {
          await vsockLink.dispose().catch(() => undefined)
          throw this.releasedWhileOpening(instance)
        }
        instance.link = vsockLink
        return vsockLink
      }
    }

    if (signal.aborted || !isCurrentOpenGeneration(instance, generation)) {
      throw this.releasedWhileOpening(instance)
    }
    const execLink = await this.openExecStdio(instance, helperConfig, signal)
    if (!isCurrentOpenGeneration(instance, generation)) {
      await execLink.dispose().catch(() => undefined)
      throw this.releasedWhileOpening(instance)
    }
    instance.link = execLink
    return execLink
  }

  private async resolveHelperHash(instance: ContainerInstance, signal: AbortSignal): Promise<string> {
    if (this.spec.helperHash !== undefined) return this.spec.helperHash
    const result = await this.cli.run(['exec', instance.instanceId, 'cat', this.spec.helperIntegrityPath], {
      timeoutMs: this.spec.commandTimeoutMs,
      signal,
    })
    if (signal.aborted) throw this.releasedWhileOpening(instance)
    if (result.spawnError !== undefined || result.timedOut || result.exitCode !== 0) {
      throw new EnvironmentError(
        `Could not read helper integrity file '${this.spec.helperIntegrityPath}' in '${instance.instanceId}': ${summarizeCliFailure('`container exec cat`', result)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    try {
      return parseHelperDigest(result.stdout)
    } catch (error: unknown) {
      throw new EnvironmentError(
        `Invalid helper integrity file '${this.spec.helperIntegrityPath}' in '${instance.instanceId}': ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  private assertOpenSignal(instance: ContainerInstance, signal: AbortSignal): void {
    if (signal.aborted) throw this.releasedWhileOpening(instance)
  }

  private async resolveVsockDialer(instance: ContainerInstance, signal: AbortSignal): Promise<VsockDialer | undefined> {
    const inspected = await this.inspectContainer(instance.instanceId, signal)
    this.assertOpenSignal(instance, signal)
    if (this.vsockDialerFactory !== undefined) {
      const custom = await this.vsockDialerFactory.createDialer(instance.instanceId, inspected, signal)
      this.assertOpenSignal(instance, signal)
      if (custom !== undefined) return custom
    }
    if (inspected?.vsockSocketPath !== undefined) {
      return hybridVsockDialer(inspected.vsockSocketPath, this.spec.vsockHandshakeTimeoutMs)
    }
    return undefined
  }

  private async tryOpenVsock(
    instance: ContainerInstance,
    helperConfig: RemoteHelperConnectionConfig,
    signal: AbortSignal,
  ): Promise<HelperLink | undefined> {
    const dialer = await this.resolveVsockDialer(instance, signal)
    if (dialer === undefined) {
      if (this.spec.transport === 'vsock') {
        throw new EnvironmentError(
          `Apple container '${instance.instanceId}' does not expose a vsock endpoint and transport is pinned to 'vsock'.`,
          'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          { environmentId: instance.id, provider: this.kind },
        )
      }
      return undefined
    }

    const transport = new VsockTransport(resolveVsockTransportConfig({
      dialer,
      adminPort: this.spec.vsockAdminPort,
      requestTimeoutMs: this.spec.requestTimeoutMs,
    }))
    try {
      return await this.awaitVerifiedClient(instance, 'vsock', new RemoteHelperClient(transport, helperConfig), signal)
    } catch (error: unknown) {
      if (signal.aborted) throw error
      if (this.spec.transport === 'vsock') {
        throw new EnvironmentError(
          `Apple container '${instance.instanceId}' failed vsock helper verification: ${error instanceof Error ? error.message : String(error)}`,
          'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          { environmentId: instance.id, provider: this.kind, cause: error },
        )
      }
      return undefined
    }
  }

  private async openExecStdio(
    instance: ContainerInstance,
    helperConfig: RemoteHelperConnectionConfig,
    signal: AbortSignal,
  ): Promise<HelperLink> {
    const argv = buildHelperExecArgv(this.spec)
    const env = buildHelperExecEnv(this.spec)
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      socketDirectory: instance.socketDirectory,
      guestSocketDirectory: EXEC_STDIO_GUEST_SOCKET_DIRECTORY,
      requestTimeoutMs: this.spec.requestTimeoutMs,
      openExec: execSignal => this.cli.openExec(instance.instanceId, argv, env, execSignal),
    }))
    try {
      return await this.awaitVerifiedClient(instance, 'exec-stdio', new RemoteHelperClient(transport, helperConfig), signal)
    } catch (error: unknown) {
      if (signal.aborted) throw error
      throw new EnvironmentError(
        `Apple container '${instance.instanceId}' failed exec-stdio helper verification: ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  private async awaitVerifiedClient(
    instance: ContainerInstance,
    transport: AppleContainerTransportKind,
    client: RemoteHelperClient,
    signal: AbortSignal,
  ): Promise<HelperLink> {
    try {
      await waitUnlessAborted(client.ready, signal)
      return {
        transport,
        connection: client,
        dispose: () => client.dispose(),
      }
    } catch (error: unknown) {
      await client.dispose().catch(() => undefined)
      if (signal.aborted) throw this.releasedWhileOpening(instance)
      throw error
    }
  }

  private async releaseLink(instance: ContainerInstance): Promise<void> {
    const closers = [...instance.connections]
    instance.connections.clear()
    for (const close of closers) close()
    const pending = instance.opening
    const releaseGen = cancelOpenFlight(instance, new Error('Apple container instance was released.'))
    if (pending !== undefined) {
      try {
        await pending
      } catch (_openError: unknown) {
        // Teardown discards in-flight handshake errors already surfaced to connect() callers.
      }
    }
    if (!isCurrentOpenGeneration(instance, releaseGen)) return
    const activeLink = instance.link
    instance.link = undefined
    if (activeLink !== undefined) await activeLink.dispose()
  }
}

function newInstance(
  id: EnvironmentId,
  instanceId: string,
  socketDirectory: string,
  volumesRoot: string,
  spec: EnvironmentSpec,
  running: boolean,
): ContainerInstance {
  return {
    id,
    instanceId,
    socketDirectory,
    volumesRoot,
    spec,
    running,
    link: undefined,
    opening: undefined,
    openAbort: undefined,
    generation: undefined,
    connections: new Set(),
  }
}
