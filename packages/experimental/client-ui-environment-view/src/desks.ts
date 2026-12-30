/**
 * Host-side Desktop Strip enumeration (`DK-2`), on-demand `152×95` thumbnail capture (`DK-2`),
 * agent computer lifecycle charter & provisioning (`DK-3`), full-screen trigger (`DK-1`),
 * and browser-tab sign-in handoff bridge (`BT-2`).
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/desks
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import {
  normalizeResidentEnvironmentSection, preferredEnvironmentRecord, waitUnlessAborted, type EnvironmentId,
} from '@moonweaveai/orsus-experimental-environment'
import { sshAliasOfImage } from '@moonweaveai/orsus-experimental-environment-ssh'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { Config } from './config.ts'
import { DESK_SIZE_RESOURCES } from './computer-charter.ts'
import { LINUX_MANAGED_RUNTIME, WINDOWS_MANAGED_RUNTIME, installedRuntimes, startRuntime } from './runtime-start.ts'
import { EnvironmentViewError } from './errors.ts'
import {
  probeHostDesktopAvailability,
  resolveHostScreenService,
  type HostDesktopAvailability,
} from './host-desktop.ts'
import type {
  AgentWithoutComputer,
  ContainerRuntimeInstallOption,
  ComputerNetwork,
  ContainerRuntimeReadiness,
  DeskItem,
  DeskLifecycleRequest,
  DeskListSnapshot,
  DeskSignInState,
  DeskSizePreset,
  DeskThumbnailBatch,
  DeskThumbnailFrame,
  DockBoundsRect,
  FullScreenSpeedSetting,
  OpenFullScreenResult,
  ViewInput,
} from './types.ts'

interface ResidentRecordLike {
  readonly id: string
  readonly name?: string
  readonly state?: string
  readonly charter: {
    readonly name?: string
    readonly role?: string
    readonly environment?: {
      readonly mode?: string
      readonly profile?: string
      readonly persistentVolumes?: boolean
      readonly request?: {
        readonly provider?: string
        readonly resources?: { readonly cpus?: number; readonly memoryMiB?: number }
        readonly image?: string
        readonly idleSuspendMinutes?: number
      }
    }
  }
}

/**
 * A wizard-created own computer without a provider is still awaiting the member’s choice.
 * @param resident - Current resident and charter.
 * @returns Selected provider, including an existing SSH host reference, or undefined while unassigned.
 */
export function assignedComputerProvider(resident: ResidentRecordLike): string | undefined {
  const environment = resident.charter.environment
  if (environment?.mode !== 'own') return undefined
  if (sshAliasOfImage(environment.request?.image ?? '') !== undefined) return 'ssh'
  return environment.request?.provider
}

interface ResidentsServiceLike {
  list(): readonly ResidentRecordLike[]
  get(id: string): ResidentRecordLike | undefined
}

interface DetectedContainerRuntimeLike {
  readonly kind?: string
  readonly displayName?: string
}

interface ContainerRuntimeInstallOptionLike {
  readonly id?: string
  readonly name?: string
  readonly displayName?: string
  readonly label?: string
  readonly command?: string
  readonly installCommands?: readonly string[]
  readonly url?: string
  readonly installUrl?: string
  readonly recommended?: boolean
}

interface RegisteredProviderSummaryLike {
  readonly kind: string
  readonly isHost?: boolean
}

interface ContainerRuntimeServiceLike {
  getStatus(signal?: AbortSignal): Promise<{
    readonly hasExplicitSocketOverride?: boolean
    readonly localContainer: {
      readonly status?: 'available' | 'unavailable'
      readonly available?: boolean
      readonly runtime?: string | DetectedContainerRuntimeLike
      readonly errorCode?: string
      readonly message?: string
      readonly onboarding?: {
        readonly platform?: string
        readonly summary?: string
        readonly options?: readonly ContainerRuntimeInstallOptionLike[]
      }
    }
    readonly canProvisionLocalContainer: boolean
    readonly canBootstrapLocalContainer?: boolean
    readonly hasAlternativeIsolatedProvider: boolean
    readonly otherProviders: readonly (string | RegisteredProviderSummaryLike)[]
    readonly defaultSizePreset?: string
    readonly setup?: NonNullable<ContainerRuntimeReadiness['setup']>
  }>
  reprobe?(signal?: AbortSignal): Promise<unknown>
  useRegistryMirror?(mirror: string): void
}

interface ScreenSessionServiceLike {
  findBySession(sessionId: string): { readonly id: string; readonly state: { readonly kind: string } } | undefined
  list(): readonly { readonly id: string; readonly state: { readonly kind: string } }[]
  resolveWithModelCheck(request: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>
  open(spec: Record<string, unknown>, actor: { readonly kind: 'human'; readonly id: string }): Promise<{ readonly id: string }>
  configure?(choices: { readonly enabled: boolean; readonly speed: FullScreenSpeedSetting }): Promise<void>
}

/** Structural contract for `ctx.agentBrowserTabs`. */
export interface AgentBrowserTabsServiceLike {
  inspect(agent: Agent): AgentBrowserTabHandleLike | undefined
  open(agent: Agent, signal?: AbortSignal): Promise<AgentBrowserTabHandleLike>
  beginSignInHandoff(
    agent: Agent,
    options?: { readonly bounds?: DockBoundsRect; readonly signal?: AbortSignal },
  ): Promise<DeskSignInState>
  completeSignInHandoff(
    agent: Agent,
    options?: { readonly returnReason?: 'human' | 'timeout' | 'released'; readonly signal?: AbortSignal },
  ): Promise<{ readonly state: DeskSignInState }>
  getSitePolicy?(): { readonly mode: 'all' | 'allowlist' | 'denylist'; readonly allow: readonly string[]; readonly deny: readonly string[] }
  updateSitePolicy?(policy: { readonly mode?: 'all' | 'allowlist' | 'denylist'; readonly allow?: string[]; readonly deny?: string[] }): unknown
  clearPartition?(partitionKey: string): Promise<void>
}

/** Structural contract for one open handle returned by `ctx.agentBrowserTabs`. */
export interface AgentBrowserTabHandleLike {
  readonly tabId: string
  readonly partitionKey: string
  readonly targetId: string
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly url: string
  readonly title: string
  readonly inputLocked: boolean
  readonly signInState: DeskSignInState
  updateDockBounds?(bounds: DockBoundsRect, signal?: AbortSignal): Promise<void>
  setVisibility(visible: boolean, bounds?: DockBoundsRect): Promise<void>
  subscribePage?(listener: () => void): () => void
  subscribePageEvents?(listener: (method: string, params: Readonly<Record<string, unknown>>) => void): () => void
  onClosed?(listener: () => void): () => void
  sendDockInput(
    input: Exclude<ViewInput, { type: 'vnc' | 'viewport' }> & { windowsVirtualKeyCode?: number },
    signal: AbortSignal,
  ): Promise<void>
  subscribeScreencast(listener: (frame: { readonly data: string; readonly width: number; readonly height: number }) => void): () => void
}

interface ComputerThumbnailsServiceLike {
  capture(
    environmentId: EnvironmentId,
    workspace: string,
    signal: AbortSignal,
    request?: { readonly width?: number; readonly height?: number; readonly format?: 'jpeg' | 'png'; readonly quality?: number },
  ): Promise<{
    readonly mimeType: string
    readonly data: string
    readonly width: number
    readonly height: number
    readonly capturedAt: number
  }>
}

function hostPlatform(): 'macos' | 'windows' | 'linux' {
  if (process.platform === 'darwin') return 'macos'
  if (process.platform === 'win32') return 'windows'
  return 'linux'
}

function defaultInstallOptions(platform: 'macos' | 'windows' | 'linux'): readonly ContainerRuntimeInstallOption[] {
  switch (platform) {
    case 'macos':
      return [
        { id: 'orbstack', label: 'OrbStack', command: 'brew install --cask orbstack', url: 'https://orbstack.dev', recommended: true },
        { id: 'docker-desktop', label: 'Docker Desktop', command: 'brew install --cask docker', url: 'https://www.docker.com/products/docker-desktop/' },
        { id: 'colima', label: 'Colima', command: 'brew install colima docker && colima start', url: 'https://github.com/abiosoft/colima' },
      ]
    case 'windows':
      return [
        { id: 'docker-desktop', label: 'Docker Desktop (WSL2)', command: 'winget install Docker.DockerDesktop', url: 'https://www.docker.com/products/docker-desktop/', recommended: true },
        { id: 'podman', label: 'Podman Desktop', command: 'winget install RedHat.Podman-Desktop', url: 'https://podman-desktop.io/' },
      ]
    case 'linux':
      return [
        { id: 'docker-engine', label: 'Docker Engine', command: 'sudo apt-get install -y docker.io && sudo systemctl enable --now docker', url: 'https://docs.docker.com/engine/install/', recommended: true },
        { id: 'podman', label: 'Podman', command: 'sudo apt-get install -y podman', url: 'https://podman.io/docs/installation' },
      ]
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default:
      return assertNever(platform, 'hostPlatform')
  }
}

/**
 * Look up the optional `ctx.residents` service structurally.
 * @param ctx - Host Cordis context.
 * @returns Resident service, or `undefined`.
 */
export function resolveResidentsService(ctx: Context): ResidentsServiceLike | undefined {
  const raw: unknown = ctx.get('residents' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.list !== 'function' || typeof rec.get !== 'function') return undefined
  return raw as ResidentsServiceLike
}

/**
 * Look up the optional `ctx.agentBrowserTabs` service structurally.
 * @param ctx - Host Cordis context.
 * @returns Agent browser tabs service, or `undefined`.
 */
export function resolveAgentBrowserTabs(ctx: Context): AgentBrowserTabsServiceLike | undefined {
  const raw: unknown = ctx.get('agentBrowserTabs' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.inspect !== 'function' || typeof rec.open !== 'function') return undefined
  return raw as AgentBrowserTabsServiceLike
}

/**
 * Look up the optional `ctx.screenSession` service structurally.
 * @param ctx - Host Cordis context.
 * @returns Screen session service, or `undefined`.
 */
export function resolveScreenSessionService(ctx: Context): ScreenSessionServiceLike | undefined {
  const raw: unknown = ctx.get('screenSession' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.resolveWithModelCheck !== 'function' || typeof rec.open !== 'function') return undefined
  return raw as ScreenSessionServiceLike
}

/**
 * Resolve the optional `ctx.containerRuntime` service.
 * @param ctx - Host Cordis context.
 * @returns the service when mounted.
 */
export function resolveContainerRuntimeService(ctx: Context): ContainerRuntimeServiceLike | undefined {
  const raw: unknown = ctx.get('containerRuntime' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.getStatus !== 'function') return undefined
  return raw as ContainerRuntimeServiceLike
}

function resolveThumbnailsService(ctx: Context): ComputerThumbnailsServiceLike | undefined {
  const raw: unknown = ctx.get('computerEnvironmentThumbnails' as string)
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.capture !== 'function') return undefined
  return raw as ComputerThumbnailsServiceLike
}

function normalizePreset(raw: string | undefined): DeskSizePreset {
  if (raw === 'small' || raw === 'large') return raw
  return 'medium'
}

function inferPresetFromResources(resources?: { readonly cpus?: number; readonly memoryMiB?: number }): DeskSizePreset {
  if (resources?.cpus !== undefined) {
    if (resources.cpus <= 2) return 'small'
    if (resources.cpus >= 8) return 'large'
  }
  return 'medium'
}

/**
 * Build container-runtime readiness from registered `ctx.environments` providers without blocking on a socket probe.
 * Provider registration alone does not confirm a local runtime daemon is reachable, so local provisioning stays
 * unavailable until `ctx.containerRuntime` reports readiness.
 * @param ctx - Host Cordis context.
 * @param timedOut - Whether a live runtime probe exceeded its timeout before confirming readiness.
 * @returns Structured readiness and per-OS installation guidance.
 */
export function fallbackContainerRuntimeReadiness(ctx: Context, timedOut = false): ContainerRuntimeReadiness {
  const platform = hostPlatform()
  const envService = ctx.get('environments')
  const providers = typeof envService?.listProviders === 'function' ? envService.listProviders() : []
  const hasLocalProvider = providers.includes('docker') || providers.includes('apple-container')
  const otherProviders = providers.filter(kind => kind !== 'host' && kind !== 'docker' && kind !== 'apple-container')
  const message = timedOut
    ? 'Local container runtime status could not be confirmed before the probe timed out. Refresh to retry detection.'
    : hasLocalProvider
      ? 'Local container runtime readiness has not been confirmed yet. Start or verify your container runtime, then refresh.'
      : 'Install Docker Desktop, OrbStack, Colima, or Podman to give agents their own local virtual computer.'
  return {
    available: false,
    errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    platform,
    message,
    installOptions: defaultInstallOptions(platform),
    canProvisionLocalContainer: false,
    hasAlternativeIsolatedProvider: otherProviders.length > 0,
    otherProviders,
    defaultSizePreset: 'medium',
  }
}

/** The part of `ctx.egress` the view reads; the service is optional. */
interface EgressNetwork {
  networkStatus(): Promise<ComputerNetwork>
  setVpnConsent(allowed: boolean): Promise<void>
}

function resolveEgressNetwork(ctx: Context): EgressNetwork | undefined {
  return ctx.get('egress' as string) as EgressNetwork | undefined
}

/**
 * Probe local container runtime readiness from `DK-4` `ctx.containerRuntime` (or fallback provider list)
 * without waiting on an egress proxy socket check when `networkOverride` is supplied.
 */
async function readContainerRuntimeStatusOnly(
  ctx: Context,
  signal: AbortSignal,
  forceReprobe: boolean,
  network: ComputerNetwork | undefined,
): Promise<ContainerRuntimeReadiness> {
  const platform = hostPlatform()
  const runtimeService = resolveContainerRuntimeService(ctx)
  if (runtimeService !== undefined) {
    if (forceReprobe && typeof runtimeService.reprobe === 'function') {
      await runtimeService.reprobe(signal)
    }
    const status = await runtimeService.getStatus(signal)
    const local = status.localContainer
    const available = local.status === 'available'
      ? true
      : local.status === 'unavailable'
        ? false
        : Boolean(local.available)
    const runtimeName = typeof local.runtime === 'string' ? local.runtime : local.runtime?.displayName
    const options: ContainerRuntimeInstallOption[] = (local.onboarding?.options ?? []).map((opt, idx) => {
      const command = opt.command ?? opt.installCommands?.[0]
      const url = opt.url ?? opt.installUrl
      return {
        id: opt.id ?? `runtime-${idx}`,
        label: opt.label ?? opt.displayName ?? opt.name ?? 'Container Runtime',
        ...(command === undefined ? {} : { command }),
        ...(url === undefined ? {} : { url }),
        ...(opt.recommended === undefined ? {} : { recommended: opt.recommended }),
      }
    })
    if (!available && status.hasExplicitSocketOverride === false) {
      for (const { id, label } of installedRuntimes(ctx)) {
        // Orsus's own engine is the one thing this PC needs next.
        if (id === WINDOWS_MANAGED_RUNTIME || id === LINUX_MANAGED_RUNTIME) options.length = 0
        const index = options.findIndex(option => option.id === id)
        if (index !== -1) options.splice(index, 1)
        options.unshift({ id, label, canStart: true })
      }
    }
    const otherProviders = status.otherProviders
      .filter((entry): boolean => (typeof entry === 'string' ? entry !== 'host' : entry.isHost !== true && entry.kind !== 'host'))
      .map(entry => (typeof entry === 'string' ? entry : entry.kind))
    const message = typeof local.message === 'string' && local.message.trim() !== ''
      ? local.message
      : typeof local.onboarding?.summary === 'string' && local.onboarding.summary.trim() !== ''
        ? local.onboarding.summary
        : available
          ? `${runtimeName ?? 'Local container runtime'} is ready.`
          : 'No local container runtime was detected.'
    return {
      available,
      ...(runtimeName === undefined ? {} : { runtime: runtimeName }),
      ...(!available ? { errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE' as const } : {}),
      platform,
      message,
      installOptions: options.length > 0 ? options : defaultInstallOptions(platform),
      canProvisionLocalContainer: status.canProvisionLocalContainer,
      ...(status.canBootstrapLocalContainer === true ? { canBootstrapLocalContainer: true } : {}),
      ...(network === undefined ? {} : { network }),
      ...(status.setup === undefined ? {} : { setup: status.setup }),
      hasAlternativeIsolatedProvider: status.hasAlternativeIsolatedProvider,
      otherProviders,
      defaultSizePreset: normalizePreset(status.defaultSizePreset),
    }
  }

  const fallback = fallbackContainerRuntimeReadiness(ctx)
  return network === undefined ? fallback : { ...fallback, network }
}

/**
 * Probe local container runtime readiness from `DK-4` `ctx.containerRuntime` (or fallback provider list).
 * @param ctx - Host Cordis context.
 * @param signal - Cancels the probe.
 * @param forceReprobe - When `true`, forces a live re-probe before reading status.
 * @returns Structured readiness and per-OS installation guidance.
 */
export async function readContainerRuntimeReadiness(
  ctx: Context,
  signal: AbortSignal,
  forceReprobe = false,
): Promise<ContainerRuntimeReadiness> {
  const network = await resolveEgressNetwork(ctx)?.networkStatus()
  return await readContainerRuntimeStatusOnly(ctx, signal, forceReprobe, network)
}

/**
 * Build the result for a full-screen session that failed to open.
 * @param error - value thrown while opening; a string `code` on it is reported as the error code.
 * @returns the unopened result.
 */
function fullScreenOpenFailure(error: unknown): OpenFullScreenResult {
  const code = (error as { readonly code?: unknown } | null)?.code
  return {
    opened: false,
    errorCode: typeof code === 'string' ? code : 'SCREEN_SESSION_OPEN_FAILED',
    message: error instanceof Error ? error.message : 'Unable to open full-screen mode.',
  }
}

/**
 * Stateful host coordinator for Desktop Strip enumeration, cached thumbnails, and DK-3 agent computer lifecycle.
 */
export class DeskCoordinator {
  private readonly thumbnailCache = new Map<EnvironmentId, DeskThumbnailFrame>()
  private readonly latestHostFrames = new Map<string, DeskThumbnailFrame>()
  private readonly lifetime = new AbortController()
  private starting = false
  private readonly creating = new Map<string, Promise<void>>()
  private cachedRuntime: ContainerRuntimeReadiness | undefined
  private runtimeFetchedAt = 0
  private runtimeInFlight: Promise<void> | undefined
  private cachedNetwork: ComputerNetwork | undefined
  private networkFetchedAt = 0
  private networkInFlight: Promise<void> | undefined
  private cachedHostAvailability: HostDesktopAvailability | undefined
  private hostAvailabilityFetchedAt = 0
  private hostAvailabilityInFlight: Promise<void> | undefined
  private readonly agentDisposer: () => void
  private readonly bindingDisposer: () => void
  private readonly hostFrameDisposer: () => void

  /**
   * @param ctx - Host Cordis context.
   * @param config - Validated plugin configuration.
   * @param clock - Clock stamping cached frames.
   * @param onStateChanged - Optional callback notified whenever background probes update cached desk state.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly clock: Clock,
    private readonly onStateChanged?: () => void,
  ) {
    const rootBus = ctx.root as Context & {
      on(name: string, listener: (payload: unknown) => void): () => void
    }
    this.bindingDisposer = ctx.on('environment/changed', (sessionId) => { this.latestHostFrames.delete(sessionId) })
    this.agentDisposer = ctx.on('agent/disposed', ({ agent }) => { this.latestHostFrames.delete(agent.id) })
    this.hostFrameDisposer = rootBus.on('cua/preview-frame', (raw) => {
      if (typeof raw !== 'object' || raw === null) return
      const payload = raw as {
        readonly sessionId?: string
        readonly data?: string
        readonly mimeType?: string
        readonly width?: number
        readonly height?: number
      }
      if (typeof payload.data !== 'string' || payload.data.length === 0) return
      if (!this.config.allowHostDesktop || !payload.sessionId) return
      const key = payload.sessionId
      const frame: DeskThumbnailFrame = {
        deskId: 'mine',
        mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'image/jpeg',
        data: payload.data,
        width: typeof payload.width === 'number' && payload.width > 0 ? payload.width : this.config.deskThumbnailWidth,
        height: typeof payload.height === 'number' && payload.height > 0 ? payload.height : this.config.deskThumbnailHeight,
        capturedAt: this.clock.now().getTime(),
      }
      this.latestHostFrames.set(key, frame)
    })
    this.refreshNetworkInBackground()
    this.refreshRuntimeInBackground(false)
  }

  /**
   * Update cached runtime readiness directly after an explicit reprobe and notify followers.
   * @param readiness - Freshly probed container runtime readiness.
   */
  recordRuntimeReadiness(readiness: ContainerRuntimeReadiness): void {
    const previousKey = JSON.stringify(this.cachedRuntime)
    this.cachedRuntime = readiness
    this.runtimeFetchedAt = this.clock.now().getTime()
    if (readiness.network !== undefined) {
      this.cachedNetwork = readiness.network
      this.networkFetchedAt = this.runtimeFetchedAt
    }
    if (JSON.stringify(readiness) !== previousKey) {
      this.onStateChanged?.()
    }
  }

  private refreshNetworkInBackground(force = false): void {
    if (this.lifetime.signal.aborted) return
    if (!force && this.networkInFlight !== undefined) return
    const egress = resolveEgressNetwork(this.ctx)
    if (egress === undefined) return
    const task = egress.networkStatus().then(
      (network) => {
        if (this.lifetime.signal.aborted) return
        const changed = JSON.stringify(network) !== JSON.stringify(this.cachedNetwork)
        this.cachedNetwork = network
        this.networkFetchedAt = this.clock.now().getTime()
        if (this.cachedRuntime !== undefined) {
          this.cachedRuntime = { ...this.cachedRuntime, network }
        }
        if (changed) this.onStateChanged?.()
      },
      () => undefined,
    ).finally(() => {
      if (this.networkInFlight === task) this.networkInFlight = undefined
    })
    this.networkInFlight = task
  }

  private refreshRuntimeInBackground(forceReprobe: boolean): void {
    if (this.lifetime.signal.aborted) return
    if (!forceReprobe && this.runtimeInFlight !== undefined) return
    const task = readContainerRuntimeStatusOnly(
      this.ctx,
      this.lifetime.signal,
      forceReprobe,
      this.cachedNetwork,
    ).then(
      (readiness) => {
        if (this.lifetime.signal.aborted) return
        const merged: ContainerRuntimeReadiness = this.cachedNetwork === undefined
          ? readiness
          : { ...readiness, network: this.cachedNetwork }
        const changed = JSON.stringify(merged) !== JSON.stringify(this.cachedRuntime)
        this.cachedRuntime = merged
        this.runtimeFetchedAt = this.clock.now().getTime()
        if (changed) this.onStateChanged?.()
      },
      () => undefined,
    ).finally(() => {
      if (this.runtimeInFlight === task) this.runtimeInFlight = undefined
    })
    this.runtimeInFlight = task
  }

  private refreshHostAvailabilityInBackground(): void {
    if (this.lifetime.signal.aborted || !this.config.allowHostDesktop || this.hostAvailabilityInFlight !== undefined) return
    if (resolveHostScreenService(this.ctx) === undefined) return
    const task = probeHostDesktopAvailability(
      this.ctx,
      this.config.deskThumbnailQuality,
      this.lifetime.signal,
      false,
    ).then(
      (availability) => {
        if (this.lifetime.signal.aborted) return
        const changed = JSON.stringify(availability) !== JSON.stringify(this.cachedHostAvailability)
        this.cachedHostAvailability = availability
        this.hostAvailabilityFetchedAt = this.clock.now().getTime()
        if (changed) this.onStateChanged?.()
      },
      () => undefined,
    ).finally(() => {
      if (this.hostAvailabilityInFlight === task) this.hostAvailabilityInFlight = undefined
    })
    this.hostAvailabilityInFlight = task
  }

  /** Dispose passive event listeners. */
  dispose(): void {
    this.lifetime.abort()
    this.agentDisposer()
    this.bindingDisposer()
    this.hostFrameDisposer()
    this.thumbnailCache.clear()
    this.latestHostFrames.clear()
  }

  private hostDesktopVisible(agent: Agent): boolean {
    return this.config.allowHostDesktop && this.ctx.environmentBindings.current(agent)?.data.isolation === 'same-world'
  }

  /**
   * Build the ordered Desktop Strip snapshot (`This computer`, active agent browser tab, and agent computers).
   * Answers immediately from the last known runtime, network, and host-screen state and refreshes stale probes
   * in the background, notifying followers when state changes.
   * @param agent - Active Session owner.
   * @param signal - Cancels reading.
   * @returns Unified Desktop Strip snapshot including `DK-4` runtime readiness.
   */
  async listDesks(agent: Agent, signal: AbortSignal): Promise<DeskListSnapshot> {
    signal.throwIfAborted()
    const now = this.clock.now().getTime()
    const probeTtlMs = this.config.hostDesktopCuaGraceMs
    if (this.cachedNetwork === undefined || now - this.networkFetchedAt >= probeTtlMs) {
      this.refreshNetworkInBackground()
    }
    if (this.cachedRuntime === undefined || now - this.runtimeFetchedAt >= probeTtlMs) {
      this.refreshRuntimeInBackground(false)
    }
    const checkHostDesktop = this.hostDesktopVisible(agent)
    if (checkHostDesktop && (this.cachedHostAvailability === undefined || now - this.hostAvailabilityFetchedAt >= probeTtlMs)) {
      this.refreshHostAvailabilityInBackground()
    }
    // Let already-settled in-memory probes land without awaiting slow or hanging network/socket probes.
    await Promise.resolve()
    await Promise.resolve()
    signal.throwIfAborted()

    const baseRuntime = this.cachedRuntime ?? fallbackContainerRuntimeReadiness(this.ctx)
    const refreshing = this.runtimeInFlight !== undefined || this.networkInFlight !== undefined
    const containerRuntime: ContainerRuntimeReadiness = {
      ...baseRuntime,
      ...(this.cachedNetwork === undefined ? {} : { network: this.cachedNetwork }),
      ...(refreshing ? { refreshing: true } : {}),
    }
    const hostAvailability = checkHostDesktop ? this.cachedHostAvailability : undefined
    const choices = this.config.computerUse.get()
    return {
      ...this.describeDesks(agent, hostAvailability),
      containerRuntime,
      newComputer: { sizePreset: choices.defaultSizePreset, source: choices.defaultSource, registryMirror: choices.registryMirror },
      thumbnailIntervalMs: this.config.deskThumbnailIntervalMs,
      thumbnailWidth: this.config.deskThumbnailWidth,
      thumbnailHeight: this.config.deskThumbnailHeight,
    }
  }

  private describeDesks(
    agent: Agent,
    hostAvailability: HostDesktopAvailability = { code: 'HOST_SCREEN_UNAVAILABLE', message: 'Host preview is unavailable.' },
  ): Pick<DeskListSnapshot, 'desks' | 'activeDeskId' | 'agentsWithoutComputer'> {
    const desks: DeskItem[] = []
    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    const binding = this.ctx.environmentBindings.current(agent)
    const browserEnabled = this.config.allowHostBrowser
      && this.ctx.get('browserEnvironment')?.hostBrowserMode?.() !== 'external-browser'
    const openTab = browserEnabled ? browserTabs?.inspect(agent) : undefined
    if (openTab !== undefined) {
      const signIn = openTab.signInState
      const title = openTab.inputLocked ? '' : openTab.title
      desks.push({
        id: 'tab',
        place: 'tab',
        label: title,
        provider: 'electron-tab',
        status: 'running',
        runState: signIn.active ? 'signin' : 'idle',
        url: openTab.inputLocked ? signIn.siteOrigin ?? '' : openTab.url,
        title,
        signIn,
      })
    } else if (browserEnabled && browserTabs !== undefined) {
      desks.push({
        id: 'tab',
        place: 'tab',
        label: '',
        provider: 'electron-tab',
        status: 'running',
        runState: 'idle',
        url: '',
        title: '',
        signIn: { active: false, reparentedToDock: false },
      })
    }

    const screenService = resolveScreenSessionService(this.ctx)
    const activeScreen = screenService?.findBySession(agent.id)
    const hostRunState = activeScreen === undefined
      ? (hostAvailability.code === 'HOST_SCREEN_UNAVAILABLE' ? 'unavailable' : 'idle')
      : activeScreen.state.kind === 'working'
        ? 'working'
        : activeScreen.state.kind === 'review'
          ? 'asking'
          : activeScreen.state.kind === 'paused'
            ? 'paused'
            : 'idle'

    const cachedHostThumb = this.hostDesktopVisible(agent) ? this.latestHostFrames.get(agent.id) : undefined
    desks.push({
      id: 'mine',
      place: 'mine',
      label: 'This computer',
      provider: 'host',
      status: hostAvailability.code === 'HOST_SCREEN_UNAVAILABLE' ? 'unavailable' : 'running',
      runState: hostRunState,
      statusLine: hostAvailability.message,
      ...(cachedHostThumb === undefined ? {} : { thumbnail: cachedHostThumb }),
    })

    const records = typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
    const residentsService = resolveResidentsService(this.ctx)
    const residents = residentsService?.list() ?? []
    const seenEnvIds = new Set<string>()
    const agentsWithoutComputer: AgentWithoutComputer[] = []

    for (const resident of residents) {
      if (resident.state === 'archived') continue
      const name = resident.name?.trim() || resident.charter.name?.trim() || resident.id
      const charterEnv = resident.charter.environment
      const assigned = assignedComputerProvider(resident)
      const candidates = records.filter(rec => rec.owner.kind === 'resident' && rec.owner.id === resident.id
        && rec.state !== 'destroyed' && (assigned === undefined || rec.provider === assigned)
        && (charterEnv?.request?.image === undefined || rec.image === charterEnv.request.image))
      const matchedRecord = preferredEnvironmentRecord(candidates, binding?.data.environmentId)
      const provider = matchedRecord?.provider ?? assigned
      if (provider !== undefined) {
        for (const candidate of candidates) seenEnvIds.add(candidate.id)
        const preset = inferPresetFromResources(charterEnv?.request?.resources)
        const envStatus = matchedRecord === undefined
          ? 'suspended'
          : matchedRecord.state === 'running'
            ? 'running'
            : matchedRecord.state === 'provisioning'
              ? 'provisioning'
              : matchedRecord.state === 'failed' || matchedRecord.state === 'destroyed'
                ? 'unavailable'
                : 'suspended'
        const deskId = `vm:${resident.id}`
        const cachedThumb = matchedRecord === undefined ? undefined : this.thumbnailCache.get(matchedRecord.id)
        // The Session log records the bound computer's owner, which outlives the registry record.
        const bound = binding !== undefined && binding.data.isolation !== 'same-world'
          && (binding.data.environmentId === matchedRecord?.id
            || (binding.data.owner.kind === 'resident' && binding.data.owner.id === resident.id
              && !records.some(row => row.id === binding.data.environmentId)))
        desks.push({
          id: deskId,
          place: 'own',
          label: `${name}'s computer`,
          agentName: name,
          residentId: resident.id,
          ...(matchedRecord === undefined ? {} : { environmentId: matchedRecord.id }),
          ...(bound ? { activeSessionId: agent.id } : {}),
          provider,
          sizePreset: preset,
          specSummary: DESK_SIZE_RESOURCES[preset].summary,
          status: envStatus,
          runState: envStatus === 'running' ? 'idle' : envStatus === 'unavailable' ? 'unavailable' : 'asleep',
          ...(cachedThumb === undefined ? {} : { thumbnail: envStatus === 'running' ? cachedThumb : { ...cachedThumb, stale: true } }),
        })
      } else {
        agentsWithoutComputer.push({
          residentId: resident.id,
          name,
          ...(resident.charter.role === undefined ? {} : { role: resident.charter.role }),
        })
      }
    }

    // Also include isolated container/remote environments not bound to a resident record.
    let unnamed = 0
    const seenSshAliases = new Set<string>()
    for (const rec of records) {
      if (seenEnvIds.has(rec.id) || rec.provider === 'host' || rec.isolation === 'same-world' || rec.state === 'destroyed') continue
      const alias = sshAliasOfImage(rec.image)
      if (alias !== undefined) {
        const canonicalAlias = alias.trim().toLowerCase()
        if (seenSshAliases.has(canonicalAlias) && binding?.data.environmentId !== rec.id) continue
        seenSshAliases.add(canonicalAlias)
      }
      seenEnvIds.add(rec.id)
      const deskId = `vm:${rec.id}`
      const envStatus = rec.state === 'running'
        ? 'running'
        : rec.state === 'provisioning'
          ? 'provisioning'
          : rec.state === 'failed'
            ? 'unavailable'
            : 'suspended'
      const recResources = (rec as { readonly resources?: { readonly cpus?: number; readonly memoryMiB?: number } }).resources
      const recPreset = recResources?.cpus !== undefined ? inferPresetFromResources(recResources) : undefined
      const cachedThumb = this.thumbnailCache.get(rec.id)
      // An archived member's computer keeps the member's name.
      const owner = rec.owner.kind === 'resident' ? residentsService?.get(rec.owner.id) : undefined
      const ownerName = owner?.name?.trim() || owner?.charter.name?.trim()
      const sshProfiles = this.ctx.get('sshProfiles')
      if (alias !== undefined && binding?.data.environmentId !== rec.id
        && typeof sshProfiles?.isRemovedHost === 'function' && sshProfiles.isRemovedHost(alias)) continue
      desks.push({
        id: deskId,
        place: 'own',
        label: alias ?? '',
        ...(ownerName ? { agentName: ownerName } : alias === undefined ? { ordinal: ++unnamed } : {}),
        environmentId: rec.id,
        ...(binding?.data.environmentId === rec.id ? { activeSessionId: agent.id } : {}),
        provider: rec.provider,
        ...(recPreset === undefined ? {} : { sizePreset: recPreset, specSummary: DESK_SIZE_RESOURCES[recPreset].summary }),
        status: envStatus,
        runState: envStatus === 'running' ? 'idle' : envStatus === 'unavailable' ? 'unavailable' : 'asleep',
        ...(cachedThumb === undefined ? {} : { thumbnail: envStatus === 'running' ? cachedThumb : { ...cachedThumb, stale: true } }),
      })
    }

    const activeDeskId = openTab?.signInState.active === true
      ? 'tab'
      : binding !== undefined && binding.data.isolation !== 'same-world'
        ? (desks.find(item => item.environmentId === binding.data.environmentId)?.id ?? 'mine')
        : openTab !== undefined
          ? 'tab'
          : 'mine'

    return { desks, activeDeskId, agentsWithoutComputer }
  }

  /**
   * Capture `152×95` thumbnails strictly on demand for the requested desk ids.
   * Never wakes sleeping/suspended agent computers; returns their cached last thumbnail marked `stale: true`.
   * @param agent - Active Session owner.
   * @param deskIds - Visible desk identifiers to sample.
   * @param signal - Cancels sampling.
   * @returns Encoded thumbnail map keyed by desk id.
   */
  async captureDeskThumbnails(
    agent: Agent,
    deskIds: readonly string[],
    signal: AbortSignal,
  ): Promise<DeskThumbnailBatch> {
    signal.throwIfAborted()
    const frames: Record<string, DeskThumbnailFrame> = {}
    const records = typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
    const thumbnailsService = resolveThumbnailsService(this.ctx)
    const snapshot = this.describeDesks(agent)
    const byId = new Map(snapshot.desks.map(desk => [desk.id, desk]))

    for (const deskId of new Set(deskIds)) {
      signal.throwIfAborted()
      const desk = byId.get(deskId)
      if (desk === undefined) continue
      if (desk.place === 'mine') {
        if (!this.hostDesktopVisible(agent)) continue
        const latestCua = this.latestHostFrames.get(agent.id)
        if (latestCua !== undefined && this.clock.now().getTime() - latestCua.capturedAt < this.config.hostDesktopCuaGraceMs) {
          frames[deskId] = latestCua
          continue
        }
        const availability = await probeHostDesktopAvailability(this.ctx, this.config.deskThumbnailQuality, signal)
        signal.throwIfAborted()
        if (!this.hostDesktopVisible(agent)) continue
        if (availability.frame !== undefined) {
          const thumb: DeskThumbnailFrame = {
            deskId,
            mimeType: availability.frame.mimeType,
            data: availability.frame.data,
            width: availability.frame.width,
            height: availability.frame.height,
            capturedAt: this.clock.now().getTime(),
          }
          this.latestHostFrames.set(agent.id, thumb)
          frames[deskId] = thumb
        } else if (availability.code !== 'HOST_SCREEN_READY') {
          this.latestHostFrames.delete(agent.id)
        }
        continue
      }
      if (desk.place === 'tab' || desk.environmentId === undefined) continue
      const envId = brandString<EnvironmentId>(desk.environmentId)
      // Never wake a sleeping VM for a thumbnail.
      if (desk.status !== 'running') {
        const cached = this.thumbnailCache.get(envId)
        if (cached !== undefined) frames[deskId] = { ...cached, stale: true }
        continue
      }
      const record = records.find(rec => rec.id === envId)
      const guiRunning = typeof this.ctx.environments.guiStatus === 'function'
        && this.ctx.environments.guiStatus(envId).running
      const binding = this.ctx.environmentBindings.current(agent)
      const workspacePath = binding?.data.environmentId === envId ? binding.data.workspacePath : '/workspace'
      if (record !== undefined && guiRunning && thumbnailsService !== undefined) {
        try {
          const captured = await thumbnailsService.capture(envId, workspacePath, signal, {
            width: this.config.deskThumbnailWidth,
            height: this.config.deskThumbnailHeight,
            format: 'jpeg',
            quality: this.config.deskThumbnailQuality,
          })
          const thumb: DeskThumbnailFrame = { deskId, ...captured }
          this.thumbnailCache.set(envId, thumb)
          frames[deskId] = thumb
          continue
        } catch (_captureErr) {
          // Return cached thumbnail if capture fails transiently while the VM is busy.
        }
      }
      const cached = this.thumbnailCache.get(envId)
      if (cached !== undefined) frames[deskId] = cached
    }

    return { frames }
  }

  /**
   * Execute one DK-3 agent computer lifecycle command (`give`, `wake`, `sleep`, `restart`, `reset`, `remove`).
   * Never silently falls back to the Host when `local-docker` is requested and unavailable.
   * @param agent - Active Session owner.
   * @param request - Validated lifecycle operation.
   * @param signal - Cancels the operation.
   * @returns Refreshed Desktop Strip snapshot.
   */
  async executeLifecycle(
    agent: Agent,
    request: DeskLifecycleRequest,
    signal: AbortSignal,
  ): Promise<DeskListSnapshot> {
    signal.throwIfAborted()
    const envService = this.ctx.environments
    const actor = { kind: 'human' as const, id: agent.id }

    switch (request.action) {
      case 'vpn-access': {
        const egress = resolveEgressNetwork(this.ctx)
        if (egress === undefined) throw new EnvironmentViewError('This app has no network service for agent computers.', 'VIEW_UNSUPPORTED')
        await egress.setVpnConsent(request.allowed)
        this.cachedNetwork = undefined
        this.networkFetchedAt = 0
        this.refreshNetworkInBackground(true)
        return await this.listDesks(agent, signal)
      }
      case 'start-runtime': {
        if (this.starting) throw new EnvironmentViewError('Runtime startup is in progress.', 'VIEW_UNSUPPORTED')
        this.starting = true
        try {
          await startRuntime(this.ctx, request.runtimeId, this.config,
            async (live) => {
              const readiness = await readContainerRuntimeReadiness(this.ctx, live, true)
              this.recordRuntimeReadiness(readiness)
              return readiness
            }, AbortSignal.any([signal, this.lifetime.signal]))
          return await this.listDesks(agent, signal)
        } finally {
          this.starting = false
        }
      }
      case 'give': {
        const readiness = request.source === 'local-docker' ? await readContainerRuntimeReadiness(this.ctx, signal, true) : undefined
        if (readiness !== undefined) this.recordRuntimeReadiness(readiness)
        if (readiness !== undefined && !readiness.canProvisionLocalContainer && !readiness.canBootstrapLocalContainer) {
          throw new EnvironmentViewError(
            readiness.message || 'No local container runtime is available. Install Docker, OrbStack, Colima, or Podman, or select Remote SSH / Cloud.',
            'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          )
        }
        // The member's own workspace action wrote the charter; this provisions what it says and amends nothing.
        const charter = resolveResidentsService(this.ctx)?.get(request.residentId)?.charter.environment
        const provider = charter?.request?.provider
        if (charter?.mode !== 'own' || provider === undefined) {
          throw new EnvironmentViewError(
            'The agent\'s charter does not give it its own computer. A member with editor rights changes that first.',
            'ENVIRONMENT_NOT_IN_CHARTER',
          )
        }
        if (request.source === 'local-docker' ? provider !== 'docker' && provider !== 'apple-container'
          : request.source === 'remote-ssh' ? provider !== 'ssh' : !provider.includes('cloud')) {
          throw new EnvironmentViewError('The computer source has changed. Refresh and choose the device again.', 'VIEW_INVALID_INPUT')
        }
        if (provider === 'ssh' && (sshAliasOfImage(charter.request?.image ?? '') === undefined
          || (request.sshProfileId !== undefined && sshAliasOfImage(charter.request?.image ?? '') !== request.sshProfileId))) {
          throw new EnvironmentViewError('Select a saved SSH host before connecting.', 'VIEW_INVALID_INPUT')
        }
        const create = async (live: AbortSignal): Promise<void> => {
          const owner = { kind: 'resident' as const, id: request.residentId }
          const desktop = { ...charter.request, provider, desktopProfile: 'gui' as const }
          const normalized = provider === 'docker'
            ? normalizeResidentEnvironmentSection({ mode: 'own', persistentVolumes: charter.persistentVolumes, request: desktop })
            : undefined
          const spec = await envService.resolve(normalized?.request ?? desktop, live)
          const existing = provider === 'docker' ? preferredEnvironmentRecord(envService.list({ owner }).filter(row =>
            row.owner.kind === owner.kind && row.owner.id === owner.id && row.provider === provider
            && (row.state === 'provisioning' || row.state === 'stopped' || row.state === 'running' || row.state === 'suspended')
            && (charter.request?.image === undefined || row.image === spec.image))) : undefined
          const provisioned = existing ?? await envService.provision(spec, owner, actor, live)
          if (provider === 'docker') {
            await envService.ensureGui(provisioned.id, live)
            await resolveContainerRuntimeService(this.ctx)?.reprobe?.(live)
          } else {
            await envService.ensureGui(provisioned.id, live).catch(() => undefined)
          }
        }
        if (provider === 'docker') {
          const key = JSON.stringify([request.residentId, charter.request])
          let task = this.creating.get(key)
          if (task === undefined) {
            task = create(this.lifetime.signal).finally(() => { this.creating.delete(key) })
            this.creating.set(key, task)
          }
          await waitUnlessAborted(task, signal)
        } else await create(signal)
        return await this.listDesks(agent, signal)
      }
      case 'wake': {
        const envId = brandString<EnvironmentId>(request.environmentId)
        const lease = await envService.lease(envId, {
          id: `desk-wake:${agent.id}`,
          kind: 'human',
          priority: 'work',
          ttlMs: 30_000,
        }, signal)
        try {
          if (envService.get(envId)?.provider === 'docker') await envService.ensureGui(envId, signal)
          else await envService.ensureGui(envId, signal).catch(() => undefined)
        } finally {
          await lease.release().catch(() => undefined)
        }
        return await this.listDesks(agent, signal)
      }
      case 'sleep': {
        const envId = brandString<EnvironmentId>(request.environmentId)
        // Refused before the screen stops, so that the conversation keeps a working computer.
        if (envService.listLeases(envId).some(lease => lease.state === 'active'
          && (lease.holder.kind === 'session' || lease.holder.kind === 'resident'))) {
          throw new EnvironmentViewError(
            'A conversation is using this computer. Switch it to another computer, then put this one to sleep.',
            'ENVIRONMENT_IN_USE',
          )
        }
        await envService.stopGui(envId).catch(() => undefined)
        await envService.suspend(envId, { signal })
        return await this.listDesks(agent, signal)
      }
      case 'restart': {
        const envId = brandString<EnvironmentId>(request.environmentId)
        // Restarting the computer itself ends a screen process left over from before and clears its locks in /tmp.
        await envService.restart(envId, { signal })
        await envService.ensureGui(envId, signal)
        return await this.listDesks(agent, signal)
      }
      case 'reset': {
        const envId = brandString<EnvironmentId>(request.environmentId)
        const existing = envService.get(envId)
        // Resolved before the old computer is destroyed, so a refused request leaves it in place.
        const spec = existing === undefined ? undefined : await envService.resolve({
          provider: existing.provider,
          desktopProfile: 'gui',
          resources: existing.resources,
          // An SSH reference names the host; other providers start from the current desktop image.
          ...(sshAliasOfImage(existing.image) === undefined ? {} : { image: existing.image }),
        }, signal)
        await envService.destroy(envId, actor, { keepVolumes: false }, signal)
        this.thumbnailCache.delete(envId)
        if (existing !== undefined && spec !== undefined) {
          const owner = existing.owner
          const recreated = await envService.provision(spec, owner, actor, signal)
          await envService.ensureGui(recreated.id, signal).catch(() => undefined)
        }
        return await this.listDesks(agent, signal)
      }
      case 'remove': {
        const envId = brandString<EnvironmentId>(request.environmentId)
        const resident = request.residentId === undefined ? undefined : resolveResidentsService(this.ctx)?.get(request.residentId)
        if (resident?.charter.environment?.mode === 'own') {
          throw new EnvironmentViewError(
            'The agent\'s charter still gives it its own computer. A member with editor rights changes that first.',
            'ENVIRONMENT_STILL_IN_CHARTER',
          )
        }
        this.thumbnailCache.delete(envId)
        await envService.destroy(envId, actor, { keepVolumes: request.keepVolumes ?? false }, signal)
        return await this.listDesks(agent, signal)
      }
      /* v8 ignore next 2 -- closed union exhaustiveness guard */
      default:
        return assertNever(request, 'DeskLifecycleRequest')
    }
  }

  /**
   * Open or reveal full-screen mode on `This computer` (`DK-1` `"Expand"` action).
   * @param agent - Active Session owner.
   * @param signal - Cancels opening.
   * @returns Result reporting opened screen session id or structured unavailability.
   */
  async openFullScreen(agent: Agent, signal: AbortSignal): Promise<OpenFullScreenResult> {
    signal.throwIfAborted()
    const screenSession = resolveScreenSessionService(this.ctx)
    if (screenSession === undefined) {
      return {
        opened: false,
        errorCode: 'SCREEN_SESSION_UNAVAILABLE',
        message: 'Full-screen computer use service is not mounted on this runtime.',
      }
    }
    const existing = screenSession.findBySession(agent.id)
    if (existing !== undefined) {
      if (existing.state.kind === 'finished') {
        try {
          const spec = await screenSession.resolveWithModelCheck({ session: agent.id }, signal)
          signal.throwIfAborted()
          const reopened = await screenSession.open(spec, { kind: 'human', id: agent.id })
          ;(screenSession as { reveal?: (id: string) => void }).reveal?.(reopened.id)
          return { opened: true, screenSessionId: reopened.id, state: 'ready' }
        } catch (error) {
          return fullScreenOpenFailure(error)
        }
      }
      ;(screenSession as { reveal?: (id: string) => void }).reveal?.(existing.id)
      return { opened: true, screenSessionId: existing.id, state: existing.state.kind }
    }
    try {
      const spec = await screenSession.resolveWithModelCheck({ session: agent.id }, signal)
      signal.throwIfAborted()
      const handle = await screenSession.open(spec, { kind: 'human', id: agent.id })
      return { opened: true, screenSessionId: handle.id, state: 'ready' }
    } catch (error) {
      return fullScreenOpenFailure(error)
    }
  }

  /**
   * Coordinate BT-2 browser-tab sign-in handoff (`begin`, `bounds`, or `handback`) from the Computer Dock.
   * @param agent - Active Session owner.
   * @param action - `'begin'`, `'bounds'`, or `'handback'`.
   * @param bounds - Dock viewport rect in logical DIPs, when reparenting or resizing.
   * @param signal - Cancels the IPC/takeover transition.
   * @returns Current sign-in handoff state.
   */
  async browserTabSignIn(
    agent: Agent,
    action: 'begin' | 'bounds' | 'handback',
    bounds: DockBoundsRect | null,
    signal: AbortSignal,
  ): Promise<DeskSignInState> {
    signal.throwIfAborted()
    const browserTabs = resolveAgentBrowserTabs(this.ctx)
    if (browserTabs === undefined) {
      throw new EnvironmentViewError('Agent browser tab service is unavailable.', 'AGENT_TAB_UNAVAILABLE')
    }
    switch (action) {
      case 'begin':
        return await browserTabs.beginSignInHandoff(agent, {
          ...(bounds === null ? {} : { bounds }),
          signal,
        })
      case 'bounds': {
        const openTab = browserTabs.inspect(agent)
        if (openTab === undefined) {
          return { active: false, reparentedToDock: false }
        }
        if (bounds !== null && typeof openTab.updateDockBounds === 'function') {
          await openTab.updateDockBounds(bounds, signal)
        }
        return openTab.signInState
      }
      case 'handback': {
        const result = await browserTabs.completeSignInHandoff(agent, { returnReason: 'human', signal })
        return result.state
      }
      /* v8 ignore next 2 -- closed union exhaustiveness guard */
      default:
        return assertNever(action, 'browserTabSignIn action')
    }
  }
}
