/**
 * `ssh` environment provider: binds static SSH aliases and dynamic SSH profiles as
 * persistent `isolation: 'remote'` environments over `@moonweaveai/orsus-ssh` helper links.
 * @module @moonweaveai/orsus-experimental-environment-ssh/provider
 */

import {
  abortErrorOf,
  cancelOpenFlight,
  EnvironmentError,
  gateHelperConnection,
  isCurrentOpenGeneration,
  openSingleFlight,
  type EnvironmentId,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import type { FencingToken } from '@moonweaveai/orsus-storage-domain'
import type { SshConnectionStateChange, SshRuntimeLimit, SshSecretResolver, SshSetupProgress } from '@moonweaveai/orsus-ssh'
import { aliasConnectionOf, sshAliasOfImage, type SshAliasConfig } from './alias.ts'
import type { SshHelperLink, SshHelperLinkFactory, SshProfileLinkFactory } from './link.ts'
import type { SshProfile, SshProfileConnectionState } from './types.ts'

interface DynamicProfileEntry {
  readonly profile: SshProfile
  readonly resolveSecret: SshSecretResolver | undefined
}

interface SshInstance {
  readonly id: EnvironmentId
  readonly instanceId: string
  readonly alias: string
  spec: EnvironmentSpec
  /** `true` between `start()` and `stop()`, and after hydrating a record persisted as running. */
  running: boolean
  latestStart?: symbol | undefined
  link: SshHelperLink | undefined
  /** Detaches state-change subscription from the active link. */
  detachLinkState: (() => void) | undefined
  /** Epoch milliseconds of the latest start, or of hydration for a record persisted as running; `undefined` while stopped. */
  startedAt: number | undefined
  /** Handshake in flight; shared by every caller and owned by the instance, never by one caller's signal. */
  opening: Promise<SshHelperLink> | undefined
  /** Cancels `opening` when the instance is released. */
  openAbort: AbortController | undefined
  /** Monotonic fencing generation rejecting late settlements or errors from canceled opens. */
  generation?: FencingToken | undefined
  readonly connections: Set<() => void>
}

/** Options for constructing an {@link SshEnvironmentProvider}. */
export interface SshEnvironmentProviderOptions {
  /** Bound static aliases and their helper coordinates; may be empty when dynamic profiles are used. */
  readonly aliases: ReadonlyMap<string, SshAliasConfig>
  /** Opens helper links for static aliases; the provider disposes every link it opens. */
  readonly links: SshHelperLinkFactory
  /** Optional factory opening auto-bootstrapping links for dynamic {@link SshProfile} records. */
  readonly profileLinks?: SshProfileLinkFactory | undefined
  /** Wait for durable profiles before rejecting a restored alias. */
  readonly loadProfiles?: () => Promise<void>
  /** Client platform reported by the probe; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform | undefined
  /** Clock in epoch milliseconds used for GPU-time accounting; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
  /** Optional callback invoked when an SSH alias's link state changes. */
  readonly onConnectionStateChange?: ((alias: string, change: SshConnectionStateChange) => void) | undefined
}

/**
 * Environment provider whose instances are SSH aliases or dynamic SSH profiles.
 * The remote host is never created, started, or removed by this provider: `start()` opens a
 * verified helper link (bootstrapping a lightweight Node helper or POSIX fallback on fresh servers),
 * and `stop()`, `pause()`, and `remove()` release it so managed remote ranges clean up cleanly.
 */
export class SshEnvironmentProvider implements EnvironmentProvider {
  /** Provider kind identifier. */
  readonly kind = 'ssh' as const
  /** Isolation level: another machine reached over SSH. */
  readonly isolation = 'remote' as const

  private readonly instances = new Map<string, SshInstance>()
  private readonly aliases: ReadonlyMap<string, SshAliasConfig>
  private readonly dynamicProfiles = new Map<string, DynamicProfileEntry>()
  private readonly connectionStates = new Map<string, SshProfileConnectionState>()
  private readonly setupSteps = new Map<string, SshSetupProgress>()
  private readonly limits = new Map<string, SshRuntimeLimit>()
  private readonly links: SshHelperLinkFactory
  private readonly profileLinks: SshProfileLinkFactory | undefined
  private readonly loadProfiles: (() => Promise<void>) | undefined
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  private readonly onConnectionStateChange: ((alias: string, change: SshConnectionStateChange) => void) | undefined
  private disposed = false

  /**
   * @param options - bound static aliases, link factories, and client platform.
   */
  constructor(options: SshEnvironmentProviderOptions) {
    this.aliases = options.aliases
    this.links = options.links
    this.profileLinks = options.profileLinks
    this.loadProfiles = options.loadProfiles
    this.platform = options.platform ?? process.platform
    this.now = options.now ?? Date.now
    this.onConnectionStateChange = options.onConnectionStateChange
  }

  /**
   * Check configured host names before saving a member profile.
   * @param alias - candidate profile alias.
   * @returns whether the deployment reserves the alias for a static helper.
   */
  hasStaticAlias(alias: string): boolean {
    return this.aliases.has(alias)
  }

  /**
   * Register or update a dynamic SSH profile so environments can bind to `sshImageRef(profile.alias)`.
   * @param profile - durable SSH profile record.
   * @param resolveSecret - optional lazy secret resolver backed by `ctx.credentials`.
   */
  setDynamicProfile(profile: SshProfile, resolveSecret?: SshSecretResolver): void {
    this.dynamicProfiles.set(profile.alias, { profile, resolveSecret })
  }

  /**
   * Remove a dynamic SSH profile by alias. Active instances keep running until released.
   * @param alias - profile alias to remove.
   */
  removeDynamicProfile(alias: string): void {
    this.dynamicProfiles.delete(alias)
    this.connectionStates.delete(alias)
  }

  /**
   * Release and dispose active helper links for every instance bound to `alias`.
   * @param alias - SSH alias whose active links should be closed.
   * @returns resolution once matching instances have released their links.
   */
  async releaseAlias(alias: string): Promise<void> {
    const targets = [...this.instances.values()].filter(instance => instance.alias === alias)
    await Promise.allSettled(targets.map(instance => this.release(instance)))
  }

  /**
   * Close every connection to a saved host that was changed or removed, including one kept for a next use.
   * @param alias - SSH alias of the profile.
   * @param profileId - profile identifier.
   * @returns resolution once the connections are closed.
   */
  async forgetProfile(alias: string, profileId: string): Promise<void> {
    await this.releaseAlias(alias)
    await this.profileLinks?.forget?.(profileId)
  }

  /**
   * Inspect the current link state of a configured alias or dynamic profile.
   * @param alias - SSH alias name.
   * @returns current lifecycle state (`'disconnected'` when no link is active).
   */
  connectionStateOf(alias: string): SshProfileConnectionState {
    return this.connectionStates.get(alias) ?? 'disconnected'
  }

  /**
   * The step a connection to `alias` is at while it is being opened.
   * @param alias - SSH alias name.
   * @returns the step, or `undefined` while no connection is being opened.
   */
  setupOf(alias: string): SshSetupProgress | undefined {
    return this.setupSteps.get(alias)
  }

  /**
   * Why the open connection to `alias` serves files only.
   * @param alias - SSH alias name.
   * @returns the cause, or `undefined` when commands run there or nothing is connected.
   */
  limitOf(alias: string): SshRuntimeLimit | undefined {
    return this.limits.get(alias)
  }

  /**
   * Cancel the connections to `alias` that are still being opened, including a transfer of Node.js.
   * Open connections stay.
   * @param alias - SSH alias name.
   * @returns resolution once the cancelled attempts have ended.
   */
  async cancelOpening(alias: string): Promise<void> {
    const targets = [...this.instances.values()].filter(instance => instance.alias === alias && instance.opening !== undefined)
    await Promise.allSettled(targets.map(instance => this.release(instance)))
  }

  /**
   * List all currently known SSH alias names across static configuration and dynamic profiles.
   * @returns sorted unique alias names.
   */
  knownAliases(): string[] {
    return [...new Set([...this.aliases.keys(), ...this.dynamicProfiles.keys()])].sort()
  }

  /**
   * Report whether the SSH helper client can run here across macOS, Linux, and Windows.
   * No remote host is contacted; reachability is verified by {@link start}.
   * @param signal - cancels the probe.
   * @returns `available: true` with the current bound alias count.
   */
  probe(signal?: AbortSignal): Promise<ProbeResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    const supported = this.platform === 'linux' || this.platform === 'darwin' || this.platform === 'win32'
    if (!supported) {
      return Promise.resolve({
        available: false,
        isolation: 'remote',
        reason: `the SSH client is not supported on platform ${this.platform}`,
      })
    }
    const count = this.knownAliases().length
    return Promise.resolve({
      available: true,
      isolation: 'remote',
      runtime: `ssh (${count} bound alias${count === 1 ? '' : 'es'})`,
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
  async create(spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal): Promise<ProviderCreateResult> {
    if (signal?.aborted) return Promise.reject(abortErrorOf(signal))
    const alias = sshAliasOfImage(spec.image)
    const staticConfig = alias === undefined ? undefined : this.aliases.get(alias)
    if (alias !== undefined && staticConfig === undefined && this.loadProfiles !== undefined) {
      await this.loadProfiles()
      signal?.throwIfAborted()
    }
    if (this.disposed) throw this.closed()
    const dynamic = alias === undefined ? undefined : this.dynamicProfiles.get(alias)
    if (alias === undefined || (staticConfig === undefined && dynamic === undefined)) {
      return Promise.reject(new EnvironmentError(
        'Select an existing SSH profile or add the host in SSH settings before connecting.',
        'ENVIRONMENT_INPUT_INVALID',
        { environmentId: id, provider: this.kind },
      ))
    }
    if (staticConfig !== undefined) {
      const excess = this.gpuExcess(alias, staticConfig, spec, id)
      if (excess !== undefined) return Promise.reject(excess)
    } else if (spec.resources.gpus > 0) {
      const excess = this.gpuExcess(alias, undefined, spec, id)
      if (excess !== undefined) return Promise.reject(excess)
    }
    const instanceId = `ssh:${alias}:${id}`
    this.instances.set(instanceId, newInstance(id, instanceId, alias, spec, false, undefined))
    const workspacePath = staticConfig?.workspace ?? dynamic?.profile.remoteWorkdir ?? '/tmp'
    return Promise.resolve({ instanceId, workspacePath })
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
    const attempt = Symbol()
    instance.latestStart = attempt
    try {
      const link = await this.openLink(instance, signal)
      if (instance.link !== link) throw this.releasedWhileOpening(instance)
      instance.startedAt ??= this.now()
    } catch (error: unknown) {
      if (instance.latestStart === attempt && instance.link === undefined) instance.running = false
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
   * share its helper link.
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
   * @returns the spec's memory while running and zero CPU seconds, plus `gpuSeconds` when GPUs are reserved.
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
   * persisted. Every later operation fails with `ENVIRONMENT_CLOSED`.
   * @returns resolution once every link is released; rejects with the first release failure.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    const outcomes = await Promise.allSettled([...this.instances.values()].map(instance => this.release(instance)))
    this.instances.clear()
    await this.profileLinks?.close?.()
    this.connectionStates.clear()
    this.setupSteps.clear()
    this.limits.clear()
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

  private setState(alias: string, change: SshConnectionStateChange): void {
    this.connectionStates.set(alias, change.state)
    this.onConnectionStateChange?.(alias, change)
  }

  /**
   * Share one handshake among all callers. A caller's `signal` only stops that caller from waiting;
   * the handshake itself is cancelled by {@link release}.
   */
  private async openLink(instance: SshInstance, signal?: AbortSignal): Promise<SshHelperLink> {
    const staticConfig = this.aliases.get(instance.alias)
    if (staticConfig === undefined && !this.dynamicProfiles.has(instance.alias) && this.loadProfiles !== undefined) {
      const previous = instance.generation
      await this.loadProfiles()
      if (this.disposed) throw this.closed()
      if (instance.generation !== previous && instance.opening === undefined && instance.link === undefined) {
        throw this.releasedWhileOpening(instance)
      }
      if (!instance.running) throw this.notRunning(instance)
      signal?.throwIfAborted()
    }
    if (instance.link !== undefined) return instance.link
    const dynamic = this.dynamicProfiles.get(instance.alias)
    if (staticConfig === undefined && dynamic === undefined) {
      throw new EnvironmentError(
        `SSH alias '${instance.alias}' is no longer configured; restore it in the environment-ssh configuration.`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind },
      )
    }
    return openSingleFlight(
      instance,
      (openSignal, generation) => this.openOnce(instance, staticConfig, dynamic, openSignal, generation),
      signal,
    )
  }

  private async openOnce(
    instance: SshInstance,
    staticConfig: SshAliasConfig | undefined,
    dynamic: DynamicProfileEntry | undefined,
    signal: AbortSignal,
    generation: FencingToken,
  ): Promise<SshHelperLink> {
    if (isCurrentOpenGeneration(instance, generation)) {
      this.setState(instance.alias, { state: 'connecting' })
    }
    try {
      let link: SshHelperLink
      if (staticConfig !== undefined) {
        link = await this.links.open(instance.alias, aliasConnectionOf(staticConfig), signal)
      } else if (dynamic !== undefined && this.profileLinks !== undefined) {
        link = await this.profileLinks.openProfile(dynamic.profile, dynamic.resolveSecret, signal, (progress) => {
          if (isCurrentOpenGeneration(instance, generation)) this.setupSteps.set(instance.alias, progress)
        })
      } else {
        throw new Error(`No dynamic SSH link factory is configured for profile '${instance.alias}'`)
      }
      if (signal.aborted || !isCurrentOpenGeneration(instance, generation)) {
        await link.dispose()
        throw this.releasedWhileOpening(instance)
      }
      instance.link = link
      this.setupSteps.delete(instance.alias)
      if (link.limit === undefined) this.limits.delete(instance.alias)
      else this.limits.set(instance.alias, link.limit)
      this.setState(instance.alias, { state: 'connected' })
      instance.detachLinkState = link.onStateChange?.((change) => {
        if (instance.link === link && isCurrentOpenGeneration(instance, generation)) {
          if (change.state === 'disconnected') {
            instance.detachLinkState?.()
            instance.detachLinkState = undefined
            instance.link = undefined
            for (const close of [...instance.connections]) close()
            void link.dispose().catch((error: unknown) => {
              if (isCurrentOpenGeneration(instance, generation)) {
                this.setState(instance.alias, { state: 'disconnected', error: error instanceof Error ? error : new Error(String(error)) })
              }
            })
          }
          this.setState(instance.alias, change)
        }
      })
      return link
    } catch (error: unknown) {
      const isCurrent = isCurrentOpenGeneration(instance, generation)
      if (isCurrent) {
        this.setupSteps.delete(instance.alias)
        const err = error instanceof Error ? error : new Error(String(error))
        this.setState(instance.alias, { state: 'disconnected', error: err })
      }
      if (signal.aborted || !isCurrent) throw this.releasedWhileOpening(instance)
      throw new EnvironmentError(
        `SSH alias '${instance.alias}' did not verify its helper: ${error instanceof Error ? error.message : String(error)}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
        { environmentId: instance.id, provider: this.kind, cause: error },
      )
    }
  }

  private async release(instance: SshInstance): Promise<void> {
    instance.running = false
    instance.latestStart = undefined
    for (const close of [...instance.connections]) close()
    const pending = instance.opening
    const releaseGen = cancelOpenFlight(instance, new Error('SSH environment instance was released.'))
    // A cancelled or failed open already reported its error to the callers waiting on it.
    if (pending !== undefined) await pending.catch(() => undefined)
    if (!isCurrentOpenGeneration(instance, releaseGen)) return
    this.setupSteps.delete(instance.alias)
    this.limits.delete(instance.alias)
    instance.detachLinkState?.()
    instance.detachLinkState = undefined
    const link = instance.link
    instance.link = undefined
    instance.startedAt = undefined
    this.setState(instance.alias, { state: 'disconnected' })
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
    detachLinkState: undefined,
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
