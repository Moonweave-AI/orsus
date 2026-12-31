/**
 * Host side of the environment view: the Remote service that streams a Session environment's browser or desktop to
 * the right-sidebar Environment tab and carries the human's input, and the takeover state that pauses the Agent while
 * a human is in control.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view
 */

import { homedir } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { EnvironmentBinding, EnvironmentError, EnvironmentSnapshotId } from '@moonweaveai/orsus-experimental-environment'
import { sshAliasOfImage } from '@moonweaveai/orsus-experimental-environment-ssh'
import { Remote, RemoteError, remoteErrorOf, TypertRemoteService, type PeerId, type RemoteStream } from '@moonweaveai/orsus-typert-protocol'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { CdpScreencast, normalizeNavigationUrl, virtualKeyCode } from './cdp.ts'
import { assertMayChangeAllowedApps, ComputerUseSettingsCoordinator } from './computer-use-settings.ts'
import { registerSiteGate } from './site-gate.ts'
import { Config } from './config.ts'
import { DeskCoordinator, readContainerRuntimeReadiness, resolveAgentBrowserTabs, type AgentBrowserTabHandleLike } from './desks.ts'
import {
  computerEndingProjection, computerSignInProjection, computerStepsProjection, computerUseProjection, lostSignInReturn,
  targetKindOf, workDeviceProjection,
} from './computer-use-projection.ts'
import { EnvironmentViewError } from './errors.ts'
import { connectHostDesktop } from './host-desktop.ts'
import { isAcceptableInput } from './input.ts'
import { FrameMailbox } from './mailbox.ts'
import { PageInput } from './page-input.ts'
import { RfbInput } from './rfb-input.ts'
import { EnvironmentTakeover, takeoverView, type TakeoverRecord } from './takeover.ts'
import type {
  CompileRoutineResult, ComputerUseCheckStep, ComputerUseSettingsPatch, ComputerUseSettingsSnapshot, ContainerActionKind,
  ContainerRuntimeReadiness, ContainerSnapshotSummary, CuaTelemetrySummary, DeskLifecycleRequest, DeskListSnapshot,
  DeskSignInState, DeskThumbnailBatch, DockBoundsRect, EnvironmentControlPlane, EnvironmentStateChangeFrame,
  EnvironmentStateChangeScope, EnvironmentViewStatus,
  ExecutionTargetSummary, OpenFullScreenResult, TakeoverId, TakeoverView, ViewFrame, ViewId,
  ViewInput, ViewSurface, VirtualCursorActionStatus, VirtualCursorBounds, VirtualCursorState,
} from './types.ts'
import { VIEW_SURFACES } from './types.ts'
import { answeringVncOpener, portVncOpener, relayVncOpener, type VncOpener } from './vnc.ts'
import { leasedDesktopWorld } from './world.ts'
import type {} from '@moonweaveai/orsus-experimental-environment'

export { Config } from './config.ts'
export type { ConfigInput } from './config.ts'
export { EnvironmentViewError } from './errors.ts'
export type { EnvironmentViewErrorCode } from './errors.ts'
export { EnvironmentTakeover, takeoverView } from './takeover.ts'
export type { StartTakeoverOptions, TakeoverRecord, TakeoverSummarizer } from './takeover.ts'
export { computerEndingProjection, computerSignInProjection, computerStepsProjection, computerUseProjection, workDeviceProjection } from './computer-use-projection.ts'
export type { ComputerUseState } from './computer-use-projection.ts'
export { renderTakeoverSummary, takeoverSummaryProjection } from './summary-context.ts'
export type { PendingTakeoverSummary, TakeoverSummaryState } from './summary-context.ts'
export type {
  ComputerTakeoverData,
  ComputerTakeoverReason,
  ComputerTakeoverReturnedData,
  ComputerTakeoverReturnReason,
  ComputerTakeoverStartedData,
  ComputerTakeoverTarget,
  EnvironmentTakeoverData,
  EnvironmentTakeoverReturnedData,
  EnvironmentTakeoverReturnReason,
  EnvironmentTakeoverStartedData,
} from './session-events.ts'
export type * from './types.ts'
export type { VncChannel, VncOpener } from './vnc.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote service that streams the Session environment's browser or desktop and applies human input. */
    environmentView: EnvironmentViewController
  }
}

/** Same-process collaborators of {@link EnvironmentViewController}. */
export interface EnvironmentViewOptions {
  /** Clock owning takeover, summary, and connection timers; defaults to the system clock. */
  readonly clock?: Clock | undefined
  /** Opens environment execution worlds for the desktop relay; defaults to leasing the environment over its helper connection. */
  readonly worlds?: WorldOpener | undefined
  /** Opens the byte channel to the environment's VNC server; defaults to a relay process through `worlds`. */
  readonly vnc?: VncOpener | undefined
}

/** Frames queued for a slow consumer before the desktop byte stream pauses. */
const HIGH_WATER_FRAMES = 256
const DEFAULT_HOST_SEARXNG_URL = 'http://127.0.0.1:8080'

/** What a connected surface offers the input pump. */
interface Surface {
  readonly tab?: AgentBrowserTabHandleLike | undefined
  /**
   * Apply one input item.
   * @param input - an accepted item.
   * @returns whether the item was accepted.
   */
  apply(input: ViewInput): Promise<boolean>
}

interface BrowsingEgress {
  getPolicy(id: string): { readonly posture: string } | undefined
  openWebBrowsing(id: string, holder: string, grant: { approvedBy: { kind: 'human'; id: string }; reason: string }): void
  closeWebBrowsing(id: string, holder: string, reason: string): void
}

interface AttachedView {
  readonly tab?: AgentBrowserTabHandleLike | undefined
  readonly agent: Agent
  readonly peer: PeerId
  readonly surface: ViewSurface
  readonly environmentId: EnvironmentBinding['data']['environmentId']
  readonly signal: AbortSignal
}

interface HumanInput {
  current(): TakeoverId | undefined
  apply(operation: (takeover: TakeoverRecord) => Promise<void>): Promise<boolean>
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function canonicalSshEndpoint(profile: Record<string, unknown> | undefined): string | undefined {
  if (profile === undefined) return undefined
  const host = typeof profile.host === 'string' ? profile.host.trim().toLowerCase().replace(/\.+$/u, '') : ''
  if (host === '') return undefined
  const username = typeof profile.username === 'string' ? profile.username.trim().toLowerCase() : ''
  const port = typeof profile.port === 'number' && Number.isFinite(profile.port) ? profile.port : 22
  return `${username}@${host}:${port}`
}

function detectSshOverlayProvider(
  alias: string,
  profile: Record<string, unknown> | undefined,
): 'tailscale' | 'netbird' | undefined {
  const overlay = profile?.overlay
  if (typeof overlay === 'object' && overlay !== null && 'provider' in overlay) {
    const provider = (overlay as { readonly provider?: unknown }).provider
    if (provider === 'tailscale' || provider === 'netbird') return provider
  }
  const direct = profile?.overlayProvider
  if (direct === 'tailscale' || direct === 'netbird') return direct
  const host = typeof profile?.host === 'string' ? profile.host.trim().toLowerCase() : alias.trim().toLowerCase()
  if (host.endsWith('.ts.net') || host.endsWith('.ts.net.') || host.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
  if (host.includes('.netbird.')) return 'netbird'
  return undefined
}

interface RawCuaActivity {
  /** Keep the activity for views that attach later, as for the target of a call awaiting approval. */
  readonly retain?: boolean
  readonly sessionId?: string
  readonly agentName?: string
  readonly method?: string
  readonly x?: number
  readonly y?: number
  readonly viewportWidth?: number
  readonly viewportHeight?: number
  readonly targetBounds?: VirtualCursorBounds
  readonly targetLabel?: string
  readonly targetRole?: string
  readonly stepInReason?: string
  readonly tier?: 'L0' | 'L1' | 'L2'
  readonly at?: number
}

interface RawCuaStepIn {
  readonly sessionId?: string
  readonly active?: boolean
  readonly reason?: string
}

interface CuaSkillStoreLike {
  compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<Omit<CompileRoutineResult, 'telemetry'>>
}

type TargetWorkspaceLocation =
  | { readonly kind: 'host' }
  | { readonly kind: 'ssh'; readonly profileId: string; readonly hostLabel?: string | undefined }
  | { readonly kind: 'environment'; readonly environmentId: string; readonly label?: string | undefined }

interface WorkingDirectoryServiceLike {
  readonly defaultDirectory?: string | undefined
  get?(session: Agent['session']): string
  location?(session: Agent['session']): TargetWorkspaceLocation | undefined
  relocate?(
    agent: Agent,
    target: { readonly location: TargetWorkspaceLocation; readonly path: string },
    signal?: AbortSignal,
  ): unknown
}

function isWorkingDirectoryServiceLike(value: unknown): value is WorkingDirectoryServiceLike {
  return typeof value === 'object' && value !== null
}

interface WorkspaceRegistryEntryLike {
  readonly id: string
  readonly path: string
  readonly location: TargetWorkspaceLocation
  readonly updatedAt?: string | undefined
  readonly sessionIds?: readonly string[] | undefined
}

interface WorkspaceRegistryLike {
  list(): readonly WorkspaceRegistryEntryLike[]
}

interface RuntimeProbeSummary {
  readonly isolatedAvailable: boolean
  readonly providers: readonly { readonly kind: string; readonly available: boolean }[]
}

function cursorStatusOf(method: string | undefined): VirtualCursorActionStatus {
  switch (method) {
    case 'click': return 'clicking'
    case 'typeText':
    case 'setValue':
    case 'paste':
    case 'pressKey': return 'typing'
    case 'scroll': return 'scrolling'
    case 'drag': return 'dragging'
    case 'hover': return 'hovering'
    case 'getState':
    case 'screenshot':
    case 'listWindows':
    case 'listApps':
    case 'getApp': return 'thinking'
    default: return 'idle'
  }
}

function readCuaTelemetry(ctx: Context): CuaTelemetrySummary | undefined {
  const raw: unknown = ctx.get('cuaRouter' as string)
  if (typeof raw !== 'object' || raw === null || !('telemetry' in raw) || typeof raw.telemetry !== 'function') {
    return undefined
  }
  const value: unknown = (raw.telemetry as () => unknown)()
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.l0Hits !== 'number' || typeof record.l1Hits !== 'number' || typeof record.l2Fallbacks !== 'number') {
    return undefined
  }
  return {
    l0Hits: record.l0Hits,
    l1Hits: record.l1Hits,
    l2Fallbacks: record.l2Fallbacks,
    avgLatencyMs: typeof record.avgLatencyMs === 'number' ? record.avgLatencyMs : 0,
    zeroTokenRatio: typeof record.zeroTokenRatio === 'number' ? record.zeroTokenRatio : 0,
    compiledSkillsCount: typeof record.compiledSkillsCount === 'number' ? record.compiledSkillsCount : 0,
  }
}

/** Recognizes an {@link EnvironmentError} by its name, because the environment package is a peer this module may only import as a type. */
function isEnvironmentError(error: unknown): error is EnvironmentError {
  return error instanceof Error && error.name === 'EnvironmentError'
}

/** Maps an {@link EnvironmentViewError} or {@link EnvironmentError} to the Remote error the Client reads; any other failure propagates. */
function remoteOf(error: unknown): unknown {
  if (isEnvironmentError(error)) {
    const details = { reasonCode: error.code, reason: error.message }
    switch (error.code) {
      case 'ENVIRONMENT_PROVIDER_UNAVAILABLE':
        return new RemoteError('environmentView/provider-unavailable', error.message, details)
      case 'ENVIRONMENT_INVALID_STATE':
        return new RemoteError('environmentView/invalid-input', error.message, details)
      case 'IMAGE_NOT_PINNED':
      case 'ENVIRONMENT_CAPACITY':
      default:
        return new RemoteError('environmentView/unavailable', error.message, details)
    }
  }
  if (typeof error === 'object' && error !== null && 'code' in error && (error as { readonly code?: unknown }).code === 'ENVIRONMENT_EXEC_FAILED') {
    const message = error instanceof Error ? error.message : 'Environment command failed.'
    return new RemoteError('environmentView/unavailable', message, { reasonCode: 'ENVIRONMENT_EXEC_FAILED', reason: message })
  }
  if (!(error instanceof EnvironmentViewError)) return error
  switch (error.code) {
    case 'VIEW_NOT_BOUND': return new RemoteError('environmentView/not-bound', error.message, {})
    case 'VIEW_UNSUPPORTED': return new RemoteError('environmentView/unsupported', error.message, {})
    case 'ENVIRONMENT_IN_USE': return new RemoteError('environmentView/in-use', error.message, {})
    case 'VIEW_TAKEOVER_ACTIVE': return new RemoteError('environmentView/takeover-active', error.message, {})
    case 'ENVIRONMENT_NOT_IN_CHARTER':
    case 'ENVIRONMENT_STILL_IN_CHARTER':
    case 'VIEW_INVALID_INPUT': return new RemoteError('environmentView/invalid-input', error.message, {})
    case 'VIEW_LOG_FAILED': return new RemoteError('environmentView/log-failed', error.message, {})
    case 'VIEW_INPUT_RELEASE_FAILED': return new RemoteError('environmentView/input-release-failed', error.message, {})
    case 'VIEW_NO_TAKEOVER': return new RemoteError('environmentView/no-takeover', error.message, {})
    case 'ENVIRONMENT_PROVIDER_UNAVAILABLE': return new RemoteError('environmentView/provider-unavailable', error.message, {})
    case 'HOST_SCREEN_UNAVAILABLE':
    case 'HOST_SCREEN_PERMISSION_REQUIRED':
    case 'AGENT_TAB_UNAVAILABLE':
    case 'VIEW_SURFACE_UNAVAILABLE':
    case 'VIEW_CONNECT':
    case 'VIEW_SCREEN_SILENT':
    case 'VIEW_CLOSED': return new RemoteError('environmentView/unavailable', error.message, {})
  }
}

/** Typed Remote control of the environment view; it also owns the {@link EnvironmentTakeover} service. */
export default class EnvironmentViewController extends TypertRemoteService {
  static inject = ['typert', 'environments', 'environmentBindings', 'systemPrompt', 'sessionProjections']
  static Config = Config

  /** Takeover state of every Session served by this Host. */
  readonly takeover: EnvironmentTakeover
  private readonly clock: Clock
  private readonly vnc: VncOpener
  private readonly desks: DeskCoordinator
  private readonly hostBrowserViews = new Set<() => void>()
  /** The browser target each Session's latest pending call marked, replayed to a view that attaches after it. */
  private readonly browserTargets = new Map<string, RawCuaActivity>()
  private readonly tabViewers = new WeakMap<AgentBrowserTabHandleLike, number>()
  private readonly computerUseSettings: ComputerUseSettingsCoordinator
  private readonly attached = new Map<ViewId, AttachedView>()
  private readonly hostBindings = new WeakMap<Agent, Promise<void>>()
  private readonly browsing = new Map<TakeoverId, () => void>()
  private readonly pointerReleases = new WeakMap<TakeoverRecord, () => Promise<void>>()
  private readonly lifetime = new AbortController()
  private readonly stateChangeListeners = new Set<(scopes: readonly EnvironmentStateChangeScope[]) => void>()
  private lastRuntimeReport: RuntimeProbeSummary | undefined
  private lastRuntimeFailed = false
  private runtimeFetchedAt = 0
  private runtimeRefreshInFlight: Promise<void> | undefined
  private viewers = 0

  /**
   * @param ctx - Host context carrying typed Remote, environments, and environment bindings.
   * @param config - validated view and takeover settings.
   * @param options - same-process collaborators; tests pass fakes.
   */
  constructor(ctx: Context, private readonly config: Config, options: EnvironmentViewOptions = {}) {
    super(ctx, 'environmentView', { namespace: 'environmentView' })
    this.clock = options.clock ?? systemClock
    this.takeover = new EnvironmentTakeover(ctx, config, this.clock, async (takeover) => {
      await this.pointerReleases.get(takeover)?.()
    }, takeover => this.browsing.get(takeover.id)?.())
    this.desks = new DeskCoordinator(ctx, config, this.clock, () => {
      this.notifyStateChanged(['desks'])
    })
    ctx.effect(() => ctx.sessionProjections.register(computerUseProjection), 'environmentView.computer-use.projection')
    ctx.effect(() => ctx.sessionProjections.register(workDeviceProjection), 'environmentView.work-device.projection')
    ctx.effect(() => ctx.sessionProjections.register(computerSignInProjection), 'environmentView.computer-sign-in.projection')
    ctx.effect(() => ctx.sessionProjections.register(computerEndingProjection), 'environmentView.computer-ending.projection')
    ctx.effect(() => ctx.sessionProjections.register(computerStepsProjection), 'environmentView.computer-steps.projection')
    // A new Agent holds no browser tab, so a handoff its log left open ended with the process that ran it.
    ctx.on('agent/created', ({ agent }) => {
      const lost = lostSignInReturn(
        ctx.sessionProjections.stateOf(agent.session, 'computerSignIn') ?? null, this.clock.now().getTime())
      if (lost !== undefined) agent.session.append('computer/takeover', lost)
    })
    const activityBus = ctx.root as Context & {
      on(name: string, listener: (payload: RawCuaActivity) => void): () => void
    }
    ctx.effect(() => activityBus.on('cua/activity', (activity) => {
      if (activity.sessionId === undefined) return
      if (activity.retain === true) this.browserTargets.set(activity.sessionId, activity)
      else this.browserTargets.delete(activity.sessionId)
    }), 'environmentView.browser-targets')
    ctx.on('session/event', (session, event) => {
      if (event.type === 'tool/call' && event.data.name === 'browser_navigate') this.browserTargets.delete(session.id)
    })
    this.computerUseSettings = new ComputerUseSettingsCoordinator(ctx, config, () => {
      for (const reconnect of this.hostBrowserViews) reconnect()
    })
    registerSiteGate(ctx, () => this.computerUseSettings.sitePolicy())
    const rootBus = ctx.root as Context & {
      on(name: string, listener: (payload: unknown) => void): () => void
    }
    const offLifecycle = ctx.on('environment/lifecycle', () => {
      this.notifyStateChanged(['controlPlane', 'desks'])
    })
    const offEnvBound = ctx.on('environment/bound', () => {
      this.notifyStateChanged(['controlPlane', 'desks'])
    })
    const offEnvChanged = ctx.on('environment/changed', () => {
      this.notifyStateChanged(['controlPlane', 'desks'])
    })
    const offSshProfiles = rootBus.on('ssh-profiles/changed', () => {
      this.notifyStateChanged(['controlPlane', 'desks'])
    })
    ctx.effect(() => () => {
      this.lifetime.abort()
      offLifecycle()
      offEnvBound()
      offEnvChanged()
      offSshProfiles()
      this.stateChangeListeners.clear()
      this.desks.dispose()
    }, 'environmentView.desks')
    this.refreshRuntimeAvailabilityInBackground()
    this.vnc = options.vnc ?? answeringVncOpener([
      portVncOpener(async (environmentId, port, signal) => ctx.environments.openPort(environmentId, port, signal), config.vncPort),
      relayVncOpener(options.worlds ?? leasedDesktopWorld(ctx), {
        relayCommand: config.relayCommand, port: config.vncPort, graceMs: config.stopGraceMs,
      }),
    ], {
      clock: this.clock, fallbackMs: config.vncFallbackMs, retryMs: config.vncRetryMs, answerTimeoutMs: config.vncAnswerTimeoutMs,
    })
  }

  /**
   * Read what the Environment tab shows: the bound environment and any takeover.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the read.
   * @returns the environment facts and the takeover in progress; `environment` is `null` in the Host world.
   */
  @Remote
  status(agent: Agent, signal: AbortSignal): EnvironmentViewStatus {
    signal.throwIfAborted()
    const binding = this.ctx.environmentBindings.current(agent)
    const takeover = this.takeover.view(agent.id)
    if (binding === undefined) {
      const surfaces = this.hostSurfaces()
      return {
        environment: surfaces.length === 0 ? null : {
          provider: 'host',
          os: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
          surfaces,
        },
        takeover,
      }
    }
    if (binding.data.isolation === 'same-world') {
      const surfaces = this.hostSurfaces()
      if (surfaces.length > 0) {
        return {
          environment: { provider: binding.data.provider, os: binding.data.os, surfaces },
          takeover,
        }
      }
      return { environment: null, takeover }
    }
    const { provider, os, display } = binding.data
    const support = this.browsingEgress(binding, true) === undefined ? {} : { supportsTakeoverBrowsing: true as const }
    return { environment: { provider, os, ...support, surfaces: display === 'available' ? [...VIEW_SURFACES] : [] }, takeover }
  }

  private browsingEgress(binding: EnvironmentBinding, beforeAttachment = false): BrowsingEgress | undefined {
    const { environmentId, provider, isolation, display } = binding.data
    if (provider !== 'docker' || isolation !== 'container' || display !== 'available') return undefined
    const service = this.ctx.get('egress' as string) as BrowsingEgress | undefined
    if (!service || typeof service.getPolicy !== 'function' || typeof service.openWebBrowsing !== 'function'
      || typeof service.closeWebBrowsing !== 'function') return undefined
    const posture = service.getPolicy(environmentId)?.posture ?? (beforeAttachment ? binding.data.egress.posture : undefined)
    return posture === 'balanced' || posture === 'strict' ? service : undefined
  }

  /**
   * Start or claim a takeover from an attached view. The Agent's later tool calls wait until control returns.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface the human takes over.
   * @param viewId - id sent in the attached view's ready frame.
   * @param signal - cancels the call before it changes anything.
   * @returns the started or claimed takeover.
   */
  @Remote
  startTakeover(agent: Agent, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): TakeoverView {
    signal.throwIfAborted()
    try {
      const binding = this.bindingForSurface(agent, surface)
      this.requireSurface(binding, surface)
      const view = this.attached.get(viewId)
      if (view === undefined || view.signal.aborted || view.agent !== agent || view.surface !== surface
        || view.peer !== this.ctx.invocation?.peer.id || view.environmentId !== binding.data.environmentId) {
        throw new EnvironmentViewError('Connect the environment view before taking control.', 'VIEW_CLOSED')
      }
      if (view.tab !== undefined) {
        if (view.tab.inputLocked || this.activeAgentTabs()?.inspect(agent) !== view.tab) {
          throw new EnvironmentViewError('Reconnect the Agent tab after sign-in.', 'VIEW_CLOSED')
        }
        return takeoverView(this.takeover.start(agent, surface, viewId, { target: 'tab', tabId: view.tab.tabId }))
      }
      return takeoverView(this.takeover.start(agent, surface, viewId))
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Change only the requesting desktop stream's grant, independently of any Agent approvals.
   * @param agent - Session owner supplied by the Gateway.
   * @param viewId - attached desktop stream.
   * @param takeoverId - takeover for which the user confirmed the change.
   * @param enabled - true only after explicit confirmation.
   * @param signal - cancels a pending request.
   * @returns whether this takeover holds a browsing grant.
   */
  @Remote
  setTakeoverBrowsing(agent: Agent, viewId: ViewId, takeoverId: TakeoverId, enabled: boolean, signal: AbortSignal): boolean {
    signal.throwIfAborted()
    const view = this.attached.get(viewId)
    const binding = this.ctx.environmentBindings.current(agent)
    const current = this.takeover.current(agent.id)
    if (view === undefined || view.agent !== agent || view.signal.aborted || view.peer !== this.ctx.invocation?.peer.id
      || view.surface !== 'desktop' || view.tab !== undefined || binding === undefined || binding.data.environmentId !== view.environmentId
      || current === undefined || current.id !== takeoverId || current.environmentId !== view.environmentId
      || current.target !== 'environment' || current.surface !== 'desktop' || current.reason === 'signin'
      || this.takeover.inputAuthority(agent.id, viewId) !== takeoverId) {
      throw new RemoteError('environmentView/no-takeover', 'Take control of this desktop before changing browsing access.', {})
    }
    // The Remote wire may only grant access for the literal boolean true.
    if (!Object.is(enabled, true)) {
      this.browsing.get(takeoverId)?.()
      return false
    }
    const egress = this.browsingEgress(binding)
    if (!egress) throw new RemoteError('environmentView/unavailable', 'Browsing is unavailable for this desktop.', {})
    if (this.browsing.has(takeoverId)) return true
    const holder = 'takeover:' + takeoverId
    const close = (): void => {
      if (!this.browsing.delete(takeoverId)) return
      view.signal.removeEventListener('abort', close)
      try {
        egress.closeWebBrowsing(view.environmentId, holder, 'Desktop takeover browsing permission ended.')
      } catch (error) {
        this.ctx.logger.warn('Could not close desktop takeover browsing.', { error })
      }
    }
    this.browsing.set(takeoverId, close)
    view.signal.addEventListener('abort', close, { once: true })
    try {
      egress.openWebBrowsing(view.environmentId, holder, {
        approvedBy: { kind: 'human', id: view.peer },
        reason: 'The desktop controller approved public web access during takeover ' + takeoverId + '.',
      })
    } catch (error) {
      close()
      this.ctx.logger.warn('Could not open desktop takeover browsing.', { error })
      throw new RemoteError('environmentView/unavailable', 'Could not enable browsing for this desktop.', {})
    }
    return this.browsing.has(takeoverId)
  }

  /**
   * Hand control back to the Agent.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels this caller's wait; the return itself still completes.
   * @returns resolution once the return is logged and the Agent's paused tool calls are released.
   * @remarks A desktop button release failure rejects with `environmentView/input-release-failed` and keeps tools paused.
   */
  @Remote
  async returnTakeover(agent: Agent, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    try {
      const current = this.takeover.current(agent.id)
      if (current?.reason === 'signin' && current.target === 'tab') {
        throw new EnvironmentViewError('Use the sign-in handback to return control.', 'VIEW_TAKEOVER_ACTIVE')
      }
      await this.takeover.returnControl(agent.id, 'human')
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Toggle standalone Agent pause/resume independently of interactive surface takeover.
   * @param agent - Session owner supplied by the Gateway.
   * @param paused - `true` to pause tool execution, `false` to resume.
   * @param signal - cancels the call before it changes state.
   * @returns resulting pause state.
   */
  @Remote
  setPaused(agent: Agent, paused: boolean, signal: AbortSignal): boolean {
    signal.throwIfAborted()
    return this.takeover.setPaused(agent.id, paused)
  }

  /**
   * List desks for the Computer Dock Desktop Strip (`This computer`, active browser tab, and agent computers).
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the read.
   * @returns Ordered desk list, agents without computers, and `DK-4` container runtime readiness.
   */
  @Remote
  async listDesks(agent: Agent, signal: AbortSignal): Promise<DeskListSnapshot> {
    try {
      return await this.desks.listDesks(agent, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Capture `152×95` thumbnails strictly on demand for currently visible Desktop Strip items.
   * @param agent - Session owner supplied by the Gateway.
   * @param deskIds - Visible desk ids to sample.
   * @param signal - cancels capture.
   * @returns Encoded thumbnails keyed by desk id.
   */
  @Remote
  async captureDeskThumbnails(agent: Agent, deskIds: readonly string[], signal: AbortSignal): Promise<DeskThumbnailBatch> {
    try {
      return await this.desks.captureDeskThumbnails(agent, deskIds, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Execute one DK-3 agent computer lifecycle action (`start-runtime`, `give`, `wake`, `sleep`, `restart`, `reset`, `remove`).
   * @param agent - Session owner supplied by the Gateway.
   * @param request - Lifecycle command.
   * @param signal - cancels execution.
   * @returns Refreshed Desktop Strip snapshot.
   */
  @Remote
  async deskLifecycle(agent: Agent, request: DeskLifecycleRequest, signal: AbortSignal): Promise<DeskListSnapshot> {
    try {
      if (request.action === 'give' && request.registryMirror !== undefined) {
        await this.computerUseSettings.save({ registryMirror: request.registryMirror.trim() })
      }
      return await this.desks.executeLifecycle(agent, request, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Open or reveal full-screen mode when clicking `"Expand"` on `This computer` (`DK-1`).
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the request.
   * @returns Opened screen session outcome or structured unavailability.
   */
  @Remote
  async openFullScreen(agent: Agent, signal: AbortSignal): Promise<OpenFullScreenResult> {
    try {
      return await this.desks.openFullScreen(agent, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Coordinate BT-2 browser-tab sign-in handoff (`begin`, `bounds`, or `handback`) from the Computer Dock.
   * @param agent - Session owner supplied by the Gateway.
   * @param action - `'begin'`, `'bounds'`, or `'handback'`.
   * @param bounds - Dock viewport rect in logical DIPs, or `null`.
   * @param signal - cancels the transition.
   * @returns Current sign-in handoff state.
   */
  @Remote
  async browserTabSignIn(
    agent: Agent,
    action: 'begin' | 'bounds' | 'handback',
    bounds: DockBoundsRect | null,
    signal: AbortSignal,
  ): Promise<DeskSignInState> {
    try {
      signal.throwIfAborted()
      if (action === 'begin') {
        const tab = this.activeAgentTabs()?.inspect(agent)
        const binding = this.ctx.environmentBindings.current(agent)
        if (tab === undefined || binding?.data.isolation !== 'same-world') {
          throw new EnvironmentViewError('Open the built-in Agent tab before signing in.', 'AGENT_TAB_UNAVAILABLE')
        }
        const owner = this.takeover.current(agent.id)
        if (owner !== undefined && owner.reason !== 'signin') {
          const authorized = [...this.attached].some(([id, view]) => view.agent === agent && view.tab === tab
            && !view.signal.aborted && view.peer === this.ctx.invocation?.peer.id
            && this.takeover.inputAuthority(agent.id, id) === owner.id)
          if (!authorized) throw new EnvironmentViewError('Another view controls this tab.', 'VIEW_TAKEOVER_ACTIVE')
          return await this.takeover.handoffToSignIn(agent.id, () => this.desks.browserTabSignIn(agent, action, bounds, signal))
        }
      }
      return await this.desks.browserTabSignIn(agent, action, bounds, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Read the unified Settings › Computer use snapshot (`Browser`, `Full screen`, `Agents' computers`).
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels live probes.
   * @returns Complete settings snapshot.
   */
  @Remote
  async getComputerUseSettings(agent: Agent, signal: AbortSignal): Promise<ComputerUseSettingsSnapshot> {
    try {
      return await this.computerUseSettings.snapshot(agent, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Apply partial updates to Settings › Computer use (`BT-3`, `CU-11`, `DK-7`).
   * @param agent - Session owner supplied by the Gateway.
   * @param patch - Nested settings changes.
   * @param signal - cancels persistence or probes.
   * @returns Refreshed settings snapshot.
   */
  @Remote
  async updateComputerUseSettings(
    agent: Agent,
    patch: ComputerUseSettingsPatch,
    signal: AbortSignal,
  ): Promise<ComputerUseSettingsSnapshot> {
    try {
      assertMayChangeAllowedApps(patch, this.ctx.invocation)
      const mode = this.computerUseSettings.browserMode
      if (patch.browser?.mode !== undefined && patch.browser.mode !== mode
        && this.takeover.list().some(item => item.surface === 'browser' && item.target !== 'environment')) {
        throw new EnvironmentViewError('Hand back browser control before changing modes.', 'VIEW_TAKEOVER_ACTIVE')
      }
      return await this.computerUseSettings.update(agent, patch, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Force a live re-probe of the local container runtime (`DK-4` / `DK-7`).
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels probing.
   * @returns Updated local container runtime readiness and onboarding options.
   */
  @Remote
  async reprobeContainerRuntime(agent: Agent, signal: AbortSignal): Promise<ContainerRuntimeReadiness> {
    void agent
    try {
      const readiness = await readContainerRuntimeReadiness(this.ctx, signal, true)
      this.desks.recordRuntimeReadiness(readiness)
      const service = this.ctx.environments
      // The device strip and control plane keep separate snapshots during automatic engine startup.
      const cached = service.peekRuntimeAvailability?.()
      if (cached?.isolatedAvailable !== readiness.available && typeof service.probeRuntimeAvailability === 'function') {
        const report = await service.probeRuntimeAvailability(signal)
        this.lastRuntimeReport = report
        this.lastRuntimeFailed = false
        this.runtimeFetchedAt = this.clock.now().getTime()
        this.notifyStateChanged(['controlPlane'])
      }
      return readiness
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Clear persistent cookies and storage for one agent's isolated browser partition (`BT-3`).
   * @param agent - Session owner supplied by the Gateway.
   * @param partitionKey - Agent or resident partition identifier.
   * @param signal - cancels cleanup.
   */
  @Remote
  async clearAgentBrowserPartition(agent: Agent, partitionKey: string, signal: AbortSignal): Promise<void> {
    void agent
    try {
      await this.computerUseSettings.clearBrowserPartition(partitionKey, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Save `"How you like things done"` natural-language full-screen preferences (`CU-11`).
   * @param agent - Session owner supplied by the Gateway.
   * @param preferencesText - Preference text edited by the user.
   * @param signal - cancels persistence.
   * @returns Stored preference text.
   */
  @Remote
  async saveScreenPreferences(agent: Agent, preferencesText: string, signal: AbortSignal): Promise<string> {
    void agent
    try {
      return await this.computerUseSettings.savePreferences(preferencesText, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Try screen control on this computer: load, displays, one picture kept in memory, pointer, input path.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the check.
   * @returns every step with its result.
   */
  @Remote
  async checkComputerUse(agent: Agent, signal: AbortSignal): Promise<readonly ComputerUseCheckStep[]> {
    void agent
    try {
      return await this.computerUseSettings.check(signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Reset the full-screen first-use introduction sheet flag so `"Show again"` displays it (`CU-11`).
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the request.
   */
  @Remote
  resetFirstUseSheet(agent: Agent, signal: AbortSignal): void {
    void agent
    signal.throwIfAborted()
    try {
      this.computerUseSettings.resetFirstUseSheet()
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Subscribe to Host-side changes behind {@link controlPlane} and {@link listDesks}.
   * @param listener - callback receiving the invalidated state scopes.
   * @returns disposer removing `listener`.
   */
  onStateChanged(listener: (scopes: readonly EnvironmentStateChangeScope[]) => void): () => void {
    this.stateChangeListeners.add(listener)
    return () => { this.stateChangeListeners.delete(listener) }
  }

  private notifyStateChanged(scopes: readonly EnvironmentStateChangeScope[]): void {
    if (this.lifetime.signal.aborted) return
    for (const listener of [...this.stateChangeListeners]) {
      try {
        listener(scopes)
      } catch (error: unknown) {
        this.ctx.logger.warn('environment-view: state-change listener failed', error)
      }
    }
  }

  /**
   * Stream invalidations whenever background runtime/overlay/desk probes, SSH profile changes,
   * or environment lifecycle transitions update {@link controlPlane} or {@link listDesks}.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the stream.
   * @returns `ready` once subscribed, followed by `changed` frames naming the updated scopes.
   */
  @Remote({ mode: 'stream' })
  async *followState(agent: Agent, signal: AbortSignal): AsyncIterable<EnvironmentStateChangeFrame> {
    void agent
    signal.throwIfAborted()
    const pendingScopes = new Set<EnvironmentStateChangeScope>()
    let wake: (() => void) | undefined
    const unsubscribe = this.onStateChanged((scopes) => {
      for (const scope of scopes) pendingScopes.add(scope)
      wake?.()
    })
    const onAbort = (): void => {
      wake?.()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      yield { kind: 'ready' }
      while (!signal.aborted) {
        if (pendingScopes.size > 0) {
          const scopes = [...pendingScopes]
          pendingScopes.clear()
          yield { kind: 'changed', scopes }
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
    }
  }

  private isDockerRunningInReport(report: RuntimeProbeSummary): boolean {
    return report.isolatedAvailable || report.providers.some(candidate =>
      candidate.available && (candidate.kind === 'docker' || candidate.kind === 'apple-container'))
  }

  private refreshRuntimeAvailabilityInBackground(): void {
    if (this.lifetime.signal.aborted || this.runtimeRefreshInFlight !== undefined) return
    const envService = this.ctx.get('environments')
    if (envService === undefined) return
    if (typeof envService.peekRuntimeAvailability === 'function') {
      const peeked = envService.peekRuntimeAvailability()
      if (peeked !== undefined) {
        this.lastRuntimeReport = peeked
        this.lastRuntimeFailed = false
        this.runtimeFetchedAt = this.clock.now().getTime()
        return
      }
    }
    const cachedProbe = typeof envService.cachedRuntimeAvailability === 'function'
      ? envService.cachedRuntimeAvailability.bind(envService)
      : undefined
    const liveProbe = typeof envService.probeRuntimeAvailability === 'function'
      ? envService.probeRuntimeAvailability.bind(envService)
      : undefined
    const probeAvailability = cachedProbe ?? liveProbe
    if (probeAvailability === undefined) return
    const task = probeAvailability(this.lifetime.signal).then(
      (report) => {
        if (this.lifetime.signal.aborted) return
        const prevAvailable = this.lastRuntimeReport === undefined ? undefined : this.isDockerRunningInReport(this.lastRuntimeReport)
        const nextAvailable = this.isDockerRunningInReport(report)
        this.lastRuntimeReport = report
        this.lastRuntimeFailed = false
        this.runtimeFetchedAt = this.clock.now().getTime()
        if (prevAvailable !== nextAvailable) {
          this.notifyStateChanged(['controlPlane'])
        }
      },
      () => {
        if (this.lifetime.signal.aborted) return
        const wasFailed = this.lastRuntimeFailed
        this.lastRuntimeReport = undefined
        this.lastRuntimeFailed = true
        this.runtimeFetchedAt = this.clock.now().getTime()
        if (!wasFailed) {
          this.notifyStateChanged(['controlPlane'])
        }
      },
    ).finally(() => {
      if (this.runtimeRefreshInFlight === task) {
        this.runtimeRefreshInFlight = undefined
      }
    })
    this.runtimeRefreshInFlight = task
  }

  private async readSshProfiles(signal: AbortSignal): Promise<readonly Record<string, unknown>[]> {
    const rawSshProfiles: unknown = this.ctx.get('sshProfiles' as string)
    if (typeof rawSshProfiles !== 'object' || rawSshProfiles === null
      || !('listProfiles' in rawSshProfiles) || typeof rawSshProfiles.listProfiles !== 'function') {
      return []
    }
    try {
      return await (rawSshProfiles.listProfiles as (sig?: AbortSignal) => Promise<readonly Record<string, unknown>[]>)(signal)
    } catch (error: unknown) {
      this.ctx.logger.warn('environment-view: the saved SSH profiles could not be listed', error)
      return []
    }
  }

  /**
   * Read the unified Environment Control Plane: selectable Host/Container/SSH targets, lifecycle health,
   * snapshots, Docker reachability, pause state, and CUA L0/L1/L2 telemetry.
   * Answers immediately from last known runtime and SSH profile state, refreshing stale probes behind the call.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the read.
   * @returns registered target states and cached telemetry; does not probe or sample container resource usage inline.
   */
  @Remote
  async controlPlane(agent: Agent, signal: AbortSignal): Promise<EnvironmentControlPlane> {
    signal.throwIfAborted()
    const envService = this.ctx.environments
    const now = this.clock.now().getTime()
    if (this.runtimeFetchedAt === 0 || now - this.runtimeFetchedAt >= this.config.hostDesktopCuaGraceMs) {
      this.refreshRuntimeAvailabilityInBackground()
    }
    const [listedProfiles, configHosts] = await Promise.all([
      this.readSshProfiles(signal),
      this.sshConfigHosts(signal),
    ])
    signal.throwIfAborted()

    const binding = this.ctx.environmentBindings.current(agent)
    const activeEnvId = binding?.data.environmentId
    const records = typeof envService.list === 'function' ? envService.list() : []
    const providers = typeof envService.listProviders === 'function' ? envService.listProviders() : []
    const degradedNoDocker = binding?.data.degradedReason === 'container-runtime-unavailable'
    const hasContainerProvider = providers.some(kind => kind === 'docker' || kind === 'apple-container')
    const hasContainerRecord = records.some(rec => rec.provider === 'docker' || rec.provider === 'apple-container')
    const hasRunningContainerRecord = records.some(rec =>
      rec.state === 'running' && (rec.provider === 'docker' || rec.provider === 'apple-container'))
    const peekedReport = typeof envService.peekRuntimeAvailability === 'function'
      ? envService.peekRuntimeAvailability()
      : undefined
    const effectiveReport = peekedReport ?? this.lastRuntimeReport
    let dockerRunning: boolean
    if (effectiveReport !== undefined) {
      // A reachable engine may lack the default image while a resident's own image is running.
      dockerRunning = this.isDockerRunningInReport(effectiveReport)
    } else if (this.lastRuntimeFailed) {
      dockerRunning = false
    } else if (this.runtimeRefreshInFlight !== undefined) {
      dockerRunning = !degradedNoDocker && (hasRunningContainerRecord || binding?.data.isolation === 'container')
    } else {
      dockerRunning = !degradedNoDocker && (hasContainerProvider || hasContainerRecord || binding?.data.isolation === 'container')
    }

    const targets: ExecutionTargetSummary[] = []
    const seenTargetIds = new Set<string>()
    let hasHostEntry = false
    // One entry per SSH host, whatever records its connections left behind: choosing it connects by name.
    const sshRecords = new Map<string, (typeof records)[number][]>()
    for (const record of records) {
      if (record.state === 'destroyed') continue
      const kind = targetKindOf(record.provider, record.isolation)
      if (kind === 'host') hasHostEntry = true
      const alias = sshAliasOfImage(record.image)
      if (alias !== undefined) {
        sshRecords.set(alias, [...sshRecords.get(alias) ?? [], record])
        continue
      }
      if (seenTargetIds.has(record.id)) continue
      const active = activeEnvId === record.id
      // A connection record without a host name cannot be opened again, so it is listed only while in use.
      if (record.provider === 'ssh' && !active) continue
      seenTargetIds.add(record.id)
      const health = record.state === 'running'
        ? (kind === 'container' && !dockerRunning ? 'offline' : 'healthy')
        : record.state === 'failed' ? 'offline' : 'degraded'
      targets.push({
        id: record.id,
        kind,
        label: kind === 'host' ? 'Host' : kind === 'ssh' ? record.provider === 'ssh' ? record.image : record.provider : '',
        provider: record.provider,
        active,
        state: record.state,
        health,
        ...(active && binding !== undefined ? { os: binding.data.os } : {}),
      })
    }

    if (!hasHostEntry) {
      targets.unshift({
        id: 'host',
        kind: 'host',
        label: 'Host',
        provider: 'host',
        active: binding === undefined || binding.data.isolation === 'same-world',
        state: 'running',
        health: 'healthy',
        os: process.platform,
      })
    }

    // Saved profiles, then hosts of the OpenSSH config file, then hosts only a live environment record names.
    const profilesByAlias = new Map<string, Record<string, unknown>>()
    for (const profile of listedProfiles) {
      if (typeof profile.alias === 'string') profilesByAlias.set(profile.alias, profile)
    }
    const aliases = new Set([...profilesByAlias.keys(), ...configHosts])
    for (const [alias, hostRecords] of sshRecords) {
      const profiles = this.ctx.get('sshProfiles')
      // A record left running by a removed host does not bring the host back.
      const removed = typeof profiles?.isRemovedHost === 'function' && profiles.isRemovedHost(alias)
      const inUse = hostRecords.some(record => record.id === activeEnvId || (record.state === 'running' && !removed))
      if (inUse || typeof profiles?.isStaticHost !== 'function' || profiles.isStaticHost(alias)) aliases.add(alias)
    }
    const seenSshAliases = new Set<string>()
    const seenSshEndpoints = new Map<string, number>()
    for (const alias of aliases) {
      const canonicalAlias = alias.trim().toLowerCase()
      if (canonicalAlias === '' || seenSshAliases.has(canonicalAlias)) continue
      const profile = profilesByAlias.get(alias)
      const hostRecords = sshRecords.get(alias) ?? []
      const active = hostRecords.some(record => record.id === activeEnvId)
      if (profile?.hidden === true && !active) continue
      // An entry saved earlier for a code hosting service is not a device; the management dialog still removes it.
      const service = this.ctx.get('sshProfiles')
      if (!active && typeof service?.isShelllessHost === 'function' && service.isShelllessHost(alias)) continue
      const endpointKey = canonicalSshEndpoint(profile)
      if (endpointKey !== undefined) {
        const existingIndex = seenSshEndpoints.get(endpointKey)
        if (existingIndex !== undefined) {
          if (!active || targets[existingIndex]?.active === true) continue
          targets.splice(existingIndex, 1)
          for (const [key, idx] of seenSshEndpoints) {
            if (idx > existingIndex) seenSshEndpoints.set(key, idx - 1)
          }
        }
      }
      seenSshAliases.add(canonicalAlias)
      const lastHealth = typeof profile?.lastHealth === 'object' && profile.lastHealth !== null
        ? profile.lastHealth as Record<string, unknown>
        : undefined
      const connState = typeof profile?.connectionState === 'string' ? profile.connectionState : undefined
      const setup = profile?.setup as ExecutionTargetSummary['setup']
      const limit = profile?.limit as ExecutionTargetSummary['limit']
      const overlayProvider = detectSshOverlayProvider(alias, profile)
      const running = connState === 'connected'
        || (connState === undefined && hostRecords.some(record => record.state === 'running'))
      const lost = !running && (active || hostRecords.some(record => record.state === 'failed'))
      if (endpointKey !== undefined) seenSshEndpoints.set(endpointKey, targets.length)
      targets.push({
        id: `ssh:${alias}`,
        kind: 'ssh',
        label: typeof profile?.label === 'string' && profile.label !== '' ? profile.label : alias,
        provider: 'ssh',
        active,
        ...(setup === undefined ? {} : { setup }),
        ...(limit === undefined ? {} : { limit }),
        ...(overlayProvider === undefined ? {} : { overlayProvider }),
        state: running ? 'running' : 'suspended',
        health: running ? 'healthy' : lost || lastHealth?.ok === false ? 'offline' : lastHealth?.ok === true ? 'healthy' : 'degraded',
        ...(lastHealth?.ok === true && typeof lastHealth.latencyMs === 'number' ? { latencyMs: Math.round(lastHealth.latencyMs) } : {}),
        ...(active && binding !== undefined
          ? { os: binding.data.os }
          : typeof lastHealth?.remoteOs === 'string' ? { os: lastHealth.remoteOs } : {}),
      })
    }

    const snapshots: ContainerSnapshotSummary[] = activeEnvId !== undefined && typeof envService.listSnapshots === 'function'
      ? envService.listSnapshots(activeEnvId).map(snap => ({
        id: snap.id,
        label: snap.label,
        createdAt: snap.createdAt,
      }))
      : []

    const cuaTelemetry = readCuaTelemetry(this.ctx)
    return {
      targets,
      snapshots,
      paused: this.takeover.isPaused(agent.id),
      dockerRunning,
      ...(activeEnvId === undefined ? { activeTargetId: 'host' } : { activeTargetId: activeEnvId }),
      ...(cuaTelemetry === undefined ? {} : { cuaTelemetry }),
    }
  }

  /** Hosts of the OpenSSH config file `ctx.sshProfiles` reads; an unreadable file offers none. */
  private async sshConfigHosts(signal: AbortSignal | undefined): Promise<readonly string[]> {
    const profiles = this.ctx.get('sshProfiles')
    if (profiles === undefined || typeof profiles.listConfigHosts !== 'function') return []
    try {
      return await profiles.listConfigHosts(signal)
    } catch (error) {
      this.ctx.logger.warn('environment-view: the SSH config file could not be read', error)
      return []
    }
  }

  /** Bind the Session to an SSH host by name at `workspacePath`, opening a connection in one step when none is live. */
  private async connectSsh(
    agent: Agent,
    alias: string,
    workspacePath: string | undefined,
    options: { readonly source: 'command'; readonly residentId: EnvironmentBinding['residentId'] | undefined },
    signal: AbortSignal,
  ): Promise<void> {
    const bindings = this.ctx.environmentBindings
    const bindOptions = workspacePath === undefined || workspacePath === ''
      ? options
      : { ...options, workspacePath }
    const profiles = this.ctx.get('sshProfiles')
    if (profiles === undefined) {
      await bindings.bindSsh(agent, alias, bindOptions)
      return
    }
    const bindViaProfiles = async (): Promise<void> => {
      const withPath = profiles as typeof profiles & {
        bindSessionToSshAtPath?(
          targetAgent: Agent,
          idOrAlias: string,
          path: string | undefined,
          sig?: AbortSignal,
        ): Promise<unknown>
      }
      if (typeof withPath.bindSessionToSshAtPath === 'function') {
        await withPath.bindSessionToSshAtPath(agent, alias, workspacePath, signal)
        return
      }
      await profiles.bindSessionToSsh(agent, alias, signal)
    }
    try {
      await bindViaProfiles()
    } catch (error) {
      if (remoteErrorOf(error)?.code !== 'ssh-profiles/not-found') throw error
      if ((await this.sshConfigHosts(signal)).includes(alias)) {
        await profiles.importSshConfig({ alias }, signal)
        await bindViaProfiles()
      } else {
        // A host of the deployment configuration has no saved profile.
        await bindings.bindSsh(agent, alias, bindOptions)
      }
    }
  }

  private workingDirectoryService(): WorkingDirectoryServiceLike | undefined {
    const raw: unknown = this.ctx.get('workingDirectory')
    return isWorkingDirectoryServiceLike(raw) ? raw : undefined
  }

  private workspaceRegistryService(): WorkspaceRegistryLike | undefined {
    const raw: unknown = this.ctx.get('workspaceRegistry')
    if (typeof raw !== 'object' || raw === null) return undefined
    const rec = raw as Record<string, unknown>
    return typeof rec.list === 'function' ? raw as WorkspaceRegistryLike : undefined
  }

  private isSessionStarted(agent: Agent): boolean {
    if (agent.status === 'running') return true
    const projections = this.ctx.sessionProjections as {
      stateOf(session: Agent['session'], name: string): unknown
    }
    const listMeta = projections.stateOf(agent.session, 'sessionListMetadata')
    if (typeof listMeta === 'object' && listMeta !== null && 'blank' in listMeta && listMeta.blank === false) {
      return true
    }
    const session = agent.session as {
      snapshotEvents?(): readonly { readonly event?: { readonly type?: string } }[]
    }
    if (typeof session.snapshotEvents === 'function') {
      return session.snapshotEvents().some((entry) => {
        const type = entry.event?.type
        return type === 'turn/start' || type === 'agent/inbox/spliced' || type === 'user/message'
      })
    }
    return false
  }

  private mruWorkspacePath(predicate: (entry: WorkspaceRegistryEntryLike) => boolean): string | undefined {
    const registry = this.workspaceRegistryService()
    if (registry === undefined) return undefined
    const matching = registry.list().filter(entry => entry.path.trim() !== '' && predicate(entry))
    if (matching.length === 0) return undefined
    const sorted = [...matching].sort((left, right) =>
      (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''))
    return sorted[0]?.path
  }

  private defaultHostDirectory(agent: Agent): string {
    const mru = this.mruWorkspacePath(entry => entry.location.kind === 'host')
    if (mru !== undefined) return mru
    const workingDir = this.workingDirectoryService()
    if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory !== '') {
      return workingDir.defaultDirectory
    }
    const currentLocation = workingDir?.location?.(agent.session)
    if (currentLocation === undefined || currentLocation.kind === 'host') {
      const headerCwd = (agent.session as { readonly header?: { readonly cwd?: string } } | undefined)?.header?.cwd
      if (typeof headerCwd === 'string' && headerCwd !== '') return headerCwd
    }
    return homedir()
  }

  private async relocateSession(
    agent: Agent,
    location: TargetWorkspaceLocation,
    path: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const workingDir = this.workingDirectoryService()
    if (typeof workingDir?.relocate === 'function') {
      await Promise.resolve(workingDir.relocate(agent, { location, path }, signal))
      return
    }
    const session = agent.session as { append?(type: string, data: unknown): unknown } | undefined
    if (typeof session?.append === 'function') {
      session.append('working-directory/change', { cwd: path, location })
    }
  }

  private runBackgroundBind(operation: () => Promise<unknown>): void {
    void operation()
      .then(() => {
        this.notifyStateChanged(['controlPlane', 'desks'])
      })
      .catch((error: unknown) => {
        if (!this.lifetime.signal.aborted) {
          this.ctx.logger.warn('environment-view: background target bind failed', error)
          this.notifyStateChanged(['controlPlane', 'desks'])
        }
      })
  }

  private async applyTargetSelection(
    agent: Agent,
    targetId: string,
    explicitPath: string | undefined,
    signal: AbortSignal,
  ): Promise<EnvironmentControlPlane> {
    signal.throwIfAborted()
    if (this.isSessionStarted(agent)) {
      throw new RemoteError(
        'environmentView/in-use',
        'A started conversation keeps its device. Start a new conversation on the selected device.',
        {},
      )
    }
    const bindings = this.ctx.environmentBindings
    const current = bindings.current(agent)
    const options = { source: 'command' as const, residentId: current?.residentId }
    const trimmedExplicit = explicitPath?.trim()
    const givenPath = trimmedExplicit !== undefined && trimmedExplicit !== '' ? trimmedExplicit : undefined

    const selectHost = async (): Promise<EnvironmentControlPlane> => {
      const path = givenPath ?? this.defaultHostDirectory(agent)
      const location: TargetWorkspaceLocation = { kind: 'host' }
      await this.relocateSession(agent, location, path, signal)
      if (typeof bindings.rebind === 'function') {
        this.runBackgroundBind(() =>
          bindings.rebind(agent, { mode: 'host' }, { ...options, workspacePath: path }, 'command'))
      }
      return await this.controlPlane(agent, signal)
    }

    const selectSsh = async (alias: string): Promise<EnvironmentControlPlane> => {
      const profiles = this.ctx.get('sshProfiles') as {
        getProfile?(idOrAlias: string): {
          readonly id: string
          readonly alias: string
          readonly label?: string | undefined
          readonly remoteWorkdir?: string | undefined
        } | undefined
        listProfiles?(sig?: AbortSignal): Promise<readonly Record<string, unknown>[]>
      } | undefined
      let profile = typeof profiles?.getProfile === 'function' ? profiles.getProfile(alias) : undefined
      if (profile === undefined && typeof profiles?.listProfiles === 'function') {
        const listed = await profiles.listProfiles(signal).catch(() => [])
        const matched = listed.find(item => item.alias === alias || item.id === alias)
        if (matched !== undefined && typeof matched.id === 'string' && typeof matched.alias === 'string') {
          profile = {
            id: matched.id,
            alias: matched.alias,
            ...(typeof matched.label === 'string' ? { label: matched.label } : {}),
            ...(typeof matched.remoteWorkdir === 'string' ? { remoteWorkdir: matched.remoteWorkdir } : {}),
          }
        }
      }
      const profileId = profile?.id ?? alias
      const hostLabel = profile?.label ?? alias
      const location: TargetWorkspaceLocation & { readonly kind: 'ssh' } = {
        kind: 'ssh',
        profileId,
        hostLabel,
      }
      const mruPath = this.mruWorkspacePath(entry =>
        entry.location.kind === 'ssh'
        && (entry.location.profileId === profileId || entry.location.profileId === alias))
      const recordPath = typeof this.ctx.environments.list === 'function'
        ? this.ctx.environments.list().find(record =>
          record.state !== 'destroyed'
          && sshAliasOfImage(record.image) === alias
          && typeof record.workspacePath === 'string'
          && record.workspacePath.trim() !== '')?.workspacePath
        : undefined
      const path = givenPath
        ?? mruPath
        ?? (profile?.remoteWorkdir !== undefined && profile.remoteWorkdir !== '' ? profile.remoteWorkdir : undefined)
        ?? recordPath
      if (path === undefined) {
        const plane = await this.controlPlane(agent, signal)
        return {
          ...plane,
          chooseFolder: true,
          chooseFolderLocation: location,
        }
      }
      await this.relocateSession(agent, location, path, signal)
      this.runBackgroundBind(() => this.connectSsh(agent, alias, path, options, this.lifetime.signal))
      return await this.controlPlane(agent, signal)
    }

    if (targetId === 'host') {
      return await selectHost()
    }
    if (targetId.startsWith('ssh:')) {
      return await selectSsh(targetId.slice(4))
    }
    if (targetId === 'container:auto' || targetId === 'container:own' || targetId === 'container:new') {
      const path = givenPath ?? this.mruWorkspacePath(entry => entry.location.kind === 'environment') ?? '/workspace'
      const records = typeof this.ctx.environments.list === 'function' ? this.ctx.environments.list() : []
      const existingContainer = records.find(rec =>
        rec.state !== 'destroyed'
        && (rec.provider === 'docker' || rec.provider === 'apple-container')
        && (current?.residentId === undefined || (rec.owner.kind === 'resident' && rec.owner.id === current.residentId)))
      if (existingContainer !== undefined) {
        await this.relocateSession(agent, { kind: 'environment', environmentId: existingContainer.id }, path, signal)
      }
      if (typeof bindings.rebind === 'function') {
        const section = targetId === 'container:auto'
          ? {
            mode: current?.residentId !== undefined ? ('own' as const) : ('project' as const),
            request: { provider: 'docker', profile: 'session' as const, desktopProfile: 'gui' as const },
          }
          : {
            mode: 'own' as const,
            request: { provider: 'docker', profile: 'isolated' as const, desktopProfile: 'gui' as const },
          }
        this.runBackgroundBind(async () => {
          await bindings.rebind(agent, section, { ...options, workspacePath: path }, 'command')
          // The binding may have created or picked another computer than the one shown at once.
          const after = bindings.current(agent)
          if (after !== undefined && after.data.isolation !== 'same-world' && after.data.environmentId !== existingContainer?.id) {
            await this.relocateSession(agent, { kind: 'environment', environmentId: after.data.environmentId }, path)
          }
        })
      }
      return await this.controlPlane(agent, signal)
    }

    const existing = typeof this.ctx.environments.list === 'function'
      ? this.ctx.environments.list().find(record => record.id === targetId)
      : undefined
    const alias = existing === undefined ? undefined : sshAliasOfImage(existing.image)
    if (alias !== undefined) {
      return await selectSsh(alias)
    }
    if (existing === undefined || existing.state === 'destroyed') {
      throw new RemoteError(
        'environmentView/invalid-input',
        'The selected environment is no longer available. Refresh the device list and select another target.',
        {},
      )
    }
    if (existing.provider === 'host') {
      return await selectHost()
    }
    const location: TargetWorkspaceLocation = { kind: 'environment', environmentId: existing.id }
    const path = givenPath
      ?? this.mruWorkspacePath(entry => entry.location.kind === 'environment' && entry.location.environmentId === existing.id)
      ?? (existing.workspacePath || '/workspace')
    await this.relocateSession(agent, location, path, signal)
    if (typeof bindings.rebind === 'function') {
      this.runBackgroundBind(() =>
        bindings.rebind(
          agent,
          { mode: 'own', request: { provider: existing.provider, image: existing.image } },
          { ...options, workspacePath: path, owner: existing.owner, environmentId: existing.id },
          'command',
        ))
    }
    return await this.controlPlane(agent, signal)
  }

  /**
   * Switch the Session's active execution target, relocating device and folder together at once
   * and completing the environment connection in the background.
   * @param agent - Session owner supplied by the Gateway.
   * @param targetId - target identifier from {@link controlPlane}.
   * @param signal - cancels the switch.
   * @returns refreshed control-plane snapshot (with `chooseFolder: true` when an SSH host has no known folder yet).
   */
  @Remote
  async switchTarget(agent: Agent, targetId: string, signal: AbortSignal): Promise<EnvironmentControlPlane> {
    try {
      return await this.applyTargetSelection(agent, targetId, undefined, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Bind the Session to an execution target at a specific workspace directory inside that target,
   * relocating device and folder together at once and connecting in the background.
   * @param agent - Session owner supplied by the Gateway.
   * @param targetId - target identifier from {@link controlPlane} (`'host'`, `'ssh:<alias>'`, `'container:*'`, or environment id).
   * @param workspacePath - absolute workspace directory path inside the target environment.
   * @param signal - cancels the binding switch.
   * @returns refreshed control-plane snapshot.
   */
  @Remote
  async selectTargetDirectory(
    agent: Agent,
    targetId: string,
    workspacePath: string,
    signal: AbortSignal,
  ): Promise<EnvironmentControlPlane> {
    try {
      return await this.applyTargetSelection(agent, targetId, workspacePath, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Run a container lifecycle control (`start`, `stop`, `snapshot`, `restore`, or `reset`) on the bound environment.
   * @param agent - Session owner supplied by the Gateway.
   * @param action - lifecycle operation to execute.
   * @param snapshotId - snapshot id required when `action === 'restore'`.
   * @param label - optional snapshot label when `action === 'snapshot'`.
   * @param signal - cancels the operation.
   * @returns refreshed control-plane snapshot.
   */
  @Remote
  async containerAction(
    agent: Agent,
    action: ContainerActionKind,
    snapshotId: string | null,
    label: string | null,
    signal: AbortSignal,
  ): Promise<EnvironmentControlPlane> {
    signal.throwIfAborted()
    const bindings = this.ctx.environmentBindings
    const binding = bindings.current(agent)
    if (binding === undefined || binding.data.isolation === 'same-world') {
      throw new RemoteError('environmentView/unsupported', 'Container actions require a bound container environment.', {})
    }
    const envId = binding.data.environmentId
    const actor = { kind: 'human' as const, id: 'environment-view' }
    const envService = this.ctx.environments
    const rebindAgentLease = async (): Promise<EnvironmentBinding['data']['environmentId']> => {
      if (typeof bindings.rebind !== 'function') return envId
      const record = typeof envService.get === 'function' ? envService.get(envId) : undefined
      const needsFreshProvision = record === undefined || record.state === 'destroyed' || record.state === 'failed'
      const section = needsFreshProvision
        ? { mode: 'own' as const, request: { profile: 'isolated' as const, desktopProfile: 'gui' as const } }
        : binding.section
      await bindings.rebind(
        agent,
        section,
        {
          source: binding.data.source,
          residentId: binding.residentId,
          owner: binding.data.owner,
        },
        'command',
      )
      return bindings.current(agent)?.data.environmentId ?? envId
    }
    try {
      switch (action) {
        case 'start': {
          const activeEnvId = await rebindAgentLease()
          await envService.ensureGui(activeEnvId, signal)
          break
        }
        case 'stop':
          if (typeof envService.suspend === 'function') await envService.suspend(envId, { force: true, signal })
          break
        case 'snapshot': {
          const snapLabel = (label ?? '').trim() || `snapshot-${this.clock.now().getTime()}`
          if (typeof envService.snapshot === 'function') await envService.snapshot(envId, snapLabel, actor, signal)
          break
        }
        case 'restore': {
          if (snapshotId === null || snapshotId.trim() === '') {
            throw new RemoteError('environmentView/invalid-input', 'Select a snapshot before restoring.', {})
          }
          if (typeof envService.restore === 'function') {
            await envService.restore(envId, brandString<EnvironmentSnapshotId>(snapshotId), actor, signal)
          }
          const activeEnvId = await rebindAgentLease()
          await envService.ensureGui(activeEnvId, signal)
          break
        }
        case 'reset': {
          if (typeof envService.suspend === 'function') await envService.suspend(envId, { force: true, signal })
          const activeEnvId = await rebindAgentLease()
          await envService.ensureGui(activeEnvId, signal)
          break
        }
      }
      return await this.controlPlane(agent, signal)
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Solidify the active Session's recorded CUA trajectory into a deterministic zero-token routine skill.
   * Gracefully returns `{ skillName, stepCount: 0, telemetry }` when no CUA steps have been recorded yet.
   * @param agent - Session owner supplied by the Gateway.
   * @param name - optional human-chosen skill name override.
   * @param signal - cancels the compilation.
   * @returns compiled skill name, step count, and refreshed CUA telemetry when mounted.
   */
  @Remote
  async compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<CompileRoutineResult> {
    signal.throwIfAborted()
    const store: unknown = this.ctx.get('cuaSkillStore' as string)
    if (typeof store !== 'object' || store === null || !('compileRoutine' in store) || typeof store.compileRoutine !== 'function') {
      throw remoteOf(new EnvironmentViewError('Enable CUA to record and save a routine.', 'VIEW_UNSUPPORTED'))
    }
    const result = await (store as CuaSkillStoreLike).compileRoutine(agent, name?.trim() || null, signal)
    const telemetry = readCuaTelemetry(this.ctx)
    return { ...result, ...(telemetry === undefined ? {} : { telemetry }) }
  }

  /**
   * Attach one surface of the Session's environment to a stream: screen frames and takeover changes flow down, and the
   * human's input flows up. Only the stream that started or claimed a takeover can send human input.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface to show.
   * @param signal - physical Remote stream cancellation; the environment keeps running.
   * @returns the ready frame, then screen and takeover frames until the stream ends.
   */
  @Remote({ mode: 'stream' })
  attach(agent: Agent, surface: ViewSurface, signal: AbortSignal): RemoteStream<ViewFrame, ViewInput> {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw new Error('The environment view requires a Remote invocation')
    return this.view(agent, surface, invocation.peer.id, invocation.uplink<ViewInput>(), signal)
  }

  private activeAgentTabs() {
    return this.config.allowHostBrowser && this.computerUseSettings.browserMode === 'builtin-tab'
      ? resolveAgentBrowserTabs(this.ctx)
      : undefined
  }

  private hostSurfaces(): ViewSurface[] {
    const surfaces: ViewSurface[] = []
    if (this.config.allowHostBrowser && (this.ctx.get('browserEnvironment') !== undefined || this.activeAgentTabs() !== undefined)) surfaces.push('browser')
    if (this.config.allowHostDesktop && this.hasHostComputerUseProvider()) surfaces.push('desktop')
    return surfaces
  }

  private async prepareHostBinding(agent: Agent, surface: ViewSurface): Promise<void> {
    if (this.ctx.environmentBindings.current(agent) !== undefined || !this.hostSurfaces().includes(surface)) return
    let pending = this.hostBindings.get(agent)
    if (pending === undefined) {
      pending = this.ctx.environmentBindings.bind(agent, { mode: 'host' }, { source: 'default' }).then(() => {})
      this.hostBindings.set(agent, pending)
    }
    try {
      await pending
    } finally {
      if (this.hostBindings.get(agent) === pending) this.hostBindings.delete(agent)
    }
  }

  private hostBrowserAllowed(binding: EnvironmentBinding, surface: ViewSurface): boolean {
    return binding.data.isolation === 'same-world'
      && surface === 'browser'
      && this.config.allowHostBrowser
      && (this.ctx.get('browserEnvironment') !== undefined || this.activeAgentTabs() !== undefined)
  }

  private hasHostComputerUseProvider(): boolean {
    const registry: unknown = this.ctx.get('computerUse' as string)
    if (typeof registry !== 'object' || registry === null) return false
    if ('hasHostProvider' in registry && typeof registry.hasHostProvider === 'function') {
      return Boolean((registry.hasHostProvider as () => unknown)())
    }
    return false
  }

  private hostDesktopAllowed(binding: EnvironmentBinding, surface: ViewSurface): boolean {
    return binding.data.isolation === 'same-world'
      && surface === 'desktop'
      && this.config.allowHostDesktop
      && this.hasHostComputerUseProvider()
  }

  private bindingForSurface(agent: Agent, surface: ViewSurface): EnvironmentBinding {
    const binding = this.ctx.environmentBindings.current(agent)
    if (binding === undefined) throw new EnvironmentViewError('The Session is not bound to an environment.', 'VIEW_NOT_BOUND')
    if (binding.data.isolation === 'same-world'
      && !this.hostBrowserAllowed(binding, surface)
      && !this.hostDesktopAllowed(binding, surface)) {
      throw new EnvironmentViewError('The Session runs in the Host world; only an isolated environment has a view.', 'VIEW_UNSUPPORTED')
    }
    return binding
  }

  private requireSurface(binding: EnvironmentBinding, surface: ViewSurface): void {
    if (this.hostBrowserAllowed(binding, surface) || this.hostDesktopAllowed(binding, surface)) return
    if (binding.data.display !== 'available') {
      throw new EnvironmentViewError(`The ${surface} is not available: the environment image has no virtual display.`, 'VIEW_SURFACE_UNAVAILABLE')
    }
  }

  private async *view(
    agent: Agent, surface: ViewSurface, peer: PeerId, uplink: AsyncIterable<ViewInput>, signal: AbortSignal,
  ): AsyncGenerator<ViewFrame> {
    let binding: EnvironmentBinding
    try {
      signal.throwIfAborted()
      await this.prepareHostBinding(agent, surface)
      signal.throwIfAborted()
      binding = this.bindingForSurface(agent, surface)
      this.requireSurface(binding, surface)
      if (this.viewers >= this.config.maxViewers) {
        throw new RemoteError('environmentView/limit', `The Host serves at most ${this.config.maxViewers} view streams.`, { limit: this.config.maxViewers })
      }
    } catch (error) {
      throw remoteOf(error)
    }
    this.viewers += 1
    const cleanups: Array<() => void | Promise<void>> = []
    let resume = (): void => {}
    const mailbox = new FrameMailbox(HIGH_WATER_FRAMES, () => { resume() })
    const input = uplink[Symbol.asyncIterator]()
    const viewId = brandString<ViewId>(randomUUID())
    const invalidated = new AbortController()
    const connectionSignal = AbortSignal.any([signal, invalidated.signal])
    const currentBinding = (): boolean => this.ctx.environmentBindings.current(agent)?.data.environmentId === binding.data.environmentId
    const authority: HumanInput = {
      current: () => connectionSignal.aborted || !currentBinding() ? undefined : this.takeover.inputAuthority(agent.id, viewId),
      apply: (operation) => {
        const takeover = this.takeover.current(agent.id)
        if (connectionSignal.aborted || !currentBinding() || takeover === undefined) return Promise.resolve(false)
        return this.takeover.applyInput(agent.id, viewId, () => operation(takeover))
      },
    }
    const takeState = (): { takeover: TakeoverView | null; controlling: boolean } => {
      return { takeover: this.takeover.view(agent.id), controlling: authority.current() !== undefined }
    }
    let opening: Promise<Surface | undefined> | undefined
    let closing: Promise<void> | undefined
    const closeResources = (): Promise<void> => closing ??= (async () => {
      // An opener can acquire a resource just before observing cancellation.
      await opening?.catch(() => undefined)
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch {
          // Helper diagnostics can contain private transport paths.
          this.ctx.logger.warn('An environment view resource did not close cleanly.', { surface })
        }
      }
    })()
    const invalidate = (reason: 'unbound' | 'browser-mode' = 'unbound'): void => {
      this.attached.delete(viewId)
      mailbox.endWith({ type: 'closed', reason })
      invalidated.abort()
      void closeResources()
    }
    if (surface === 'browser' && binding.data.isolation === 'same-world') {
      const reconnect = (): void => { invalidate('browser-mode') }
      this.hostBrowserViews.add(reconnect)
      cleanups.push(() => { this.hostBrowserViews.delete(reconnect) })
    }
    const offBinding = this.ctx.on('environment/changed', (sessionId) => {
      if (sessionId === agent.id) invalidate()
    })
    const offAgent = this.ctx.on('agent/disposed', ({ agent: disposed }) => {
      if (disposed === agent) invalidate()
    })
    const emitTakeover = (sessionId: Agent['id']): void => {
      if (sessionId === agent.id) mailbox.push({ type: 'takeover', ...takeState() })
    }
    const emitPause = (sessionId: Agent['id'], paused: boolean): void => {
      if (sessionId === agent.id) mailbox.push({ type: 'pause', paused })
    }
    let clickSeq = 0
    let lastCursorX: number | undefined
    let lastCursorY: number | undefined
    let prevCursorX: number | undefined
    let prevCursorY: number | undefined
    const rootBus = this.ctx.root as Context & {
      on(name: string, listener: (payload: unknown) => void): () => void
    }
    const emitCursor = (raw: unknown): void => {
      if (connectionSignal.aborted || typeof raw !== 'object' || raw === null) return
      const payload = raw as RawCuaActivity
      if (payload.sessionId !== undefined && payload.sessionId !== agent.id) return
      const status = cursorStatusOf(payload.method)
      const hasX = typeof payload.x === 'number' && Number.isFinite(payload.x)
      const hasY = typeof payload.y === 'number' && Number.isFinite(payload.y)
      if (lastCursorX !== undefined && lastCursorY !== undefined && (hasX || hasY)) {
        prevCursorX = lastCursorX
        prevCursorY = lastCursorY
      }
      if (hasX) lastCursorX = payload.x
      if (hasY) lastCursorY = payload.y
      if (status === 'clicking') clickSeq += 1
      if (lastCursorX === undefined || lastCursorY === undefined) return
      const targetLabel = typeof payload.targetLabel === 'string' && payload.targetLabel.trim() !== '' ? payload.targetLabel : undefined
      const targetRole = typeof payload.targetRole === 'string' && payload.targetRole.trim() !== '' ? payload.targetRole : undefined
      const stepInReason = typeof payload.stepInReason === 'string' && payload.stepInReason.trim() !== '' ? payload.stepInReason : undefined
      const cursor: VirtualCursorState = {
        agentName: typeof payload.agentName === 'string' && payload.agentName.trim() !== '' ? payload.agentName : 'Orsus',
        status,
        x: lastCursorX,
        y: lastCursorY,
        ...(prevCursorX !== undefined && prevCursorY !== undefined ? { prevX: prevCursorX, prevY: prevCursorY } : {}),
        ...(typeof payload.viewportWidth === 'number' && payload.viewportWidth > 0 ? { viewportWidth: payload.viewportWidth } : {}),
        ...(typeof payload.viewportHeight === 'number' && payload.viewportHeight > 0 ? { viewportHeight: payload.viewportHeight } : {}),
        ...(payload.targetBounds === undefined ? {} : { targetBounds: payload.targetBounds }),
        ...(targetLabel === undefined ? {} : { targetLabel }),
        ...(targetRole === undefined ? {} : { targetRole }),
        ...(stepInReason === undefined ? {} : { stepInReason }),
        clickSeq,
        ...(payload.tier === undefined ? {} : { tier: payload.tier }),
        updatedAt: typeof payload.at === 'number' ? payload.at : this.clock.now().getTime(),
      }
      mailbox.push({ type: 'cursor', cursor })
    }
    const emitStepIn = (raw: unknown): void => {
      if (connectionSignal.aborted || typeof raw !== 'object' || raw === null) return
      const payload = raw as RawCuaStepIn
      if (payload.sessionId !== undefined && payload.sessionId !== agent.id) return
      const active = payload.active !== false
      const reason = typeof payload.reason === 'string' && payload.reason.trim() !== '' ? payload.reason : undefined
      mailbox.push({ type: 'step-in', active, ...(reason === undefined ? {} : { reason }) })
    }

    let pump: Promise<void> | undefined
    // Opening an isolated computer can take a while; each step it runs reaches the person before `ready`.
    const progress = new FrameMailbox(HIGH_WATER_FRAMES, () => {})
    try {
      opening = this.connect(agent, binding, surface, authority, mailbox, connectionSignal, cleanups, (next) => { resume = next },
        (step) => { progress.push({ type: 'progress', step }) })
      void opening.then(() => { progress.end() }, () => { progress.end() })
      yield* progress.drain(connectionSignal)
      const connected = await opening
      if (!currentBinding() && !invalidated.signal.aborted) invalidate()
      if (!connectionSignal.aborted) {
        const readyId = connected === undefined ? null : viewId
        if (readyId !== null) {
          this.attached.set(viewId, {
            agent, surface, peer, tab: connected?.tab, environmentId: binding.data.environmentId, signal: connectionSignal,
          })
          const offTakeover = this.ctx.on('computer/takeover', emitTakeover)
          const offInput = this.ctx.on('environment/takeover-input-revoked', emitTakeover)
          const offReady = this.ctx.on('environment/takeover-input-ready', emitTakeover)
          const offPause = this.ctx.on('environment/pause', emitPause)
          const offActivity = rootBus.on('cua/activity', emitCursor)
          const offStepIn = rootBus.on('cua/step-in', emitStepIn)
          cleanups.push(() => { offTakeover(); offInput(); offReady(); offPause(); offActivity(); offStepIn() })
        }
        yield { type: 'ready', surface, viewId: readyId, ...takeState() }
        if (surface === 'browser') emitCursor(this.browserTargets.get(agent.id))
        if (connected !== undefined) pump = this.pump(input, connected, mailbox, connectionSignal)
      }
      yield* mailbox.drain(signal)
    } catch (error) {
      if (!invalidated.signal.aborted) throw error
      yield* mailbox.drain(signal)
    } finally {
      this.attached.delete(viewId)
      invalidated.abort()
      this.takeover.releaseView(agent.id, viewId)
      offBinding()
      offAgent()
      this.viewers -= 1
      mailbox.end()
      await closeResources()
      // The Gateway's uplink return wakes a pending read before the pump is joined.
      await input.return?.()
      await pump
    }
  }

  /** Connect the surface; a surface that cannot be served ends the stream with a `closed` frame instead of an error. */
  private async connect(
    agent: Agent, binding: EnvironmentBinding, surface: ViewSurface, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>, onResume: (resume: () => void) => void,
    report: (step: 'computer' | 'screen') => void,
  ): Promise<Surface | undefined> {
    const close = (reason: 'unavailable' | 'ended' | 'failed'): void => {
      mailbox.push({ type: 'closed', reason })
      mailbox.end()
    }
    try {
      if (surface === 'browser') return await this.connectBrowser(agent, binding, authority, mailbox, signal, cleanups, close)
      if (this.hostDesktopAllowed(binding, surface)) {
        return await connectHostDesktop(this.ctx, agent, mailbox, signal, cleanups, {
          captureIntervalMs: this.config.hostDesktopCaptureIntervalMs,
          cuaGraceMs: this.config.hostDesktopCuaGraceMs,
          quality: this.config.screencastQuality,
          clock: this.clock,
        })
      }
      return await this.connectDesktop(binding, authority, mailbox, signal, cleanups, close, onResume, report)
    } catch (error) {
      if (signal.aborted) throw error
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      const failure = code === 'ENVIRONMENT_PROVIDER_UNAVAILABLE' ? 'runtime'
        : code === 'ENVIRONMENT_GUI_FAILED' || code === 'ENVIRONMENT_GUI_UNAVAILABLE' ? 'display'
          : code === 'VIEW_SCREEN_SILENT' ? 'screen' : undefined
      // Messages can carry private transport paths, so only the failure's stable code is logged.
      this.ctx.logger.warn('The environment view could not connect its surface.', { surface, failure, code: typeof code === 'string' ? code : asError(error).name })
      mailbox.endWith({ type: 'closed', reason: 'failed', ...(failure === undefined ? {} : { failure }) })
      return undefined
    }
  }

  private async connectBrowser(
    agent: Agent, binding: EnvironmentBinding, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void,
  ): Promise<Surface | undefined> {
    const isHostWorld = binding.data.isolation === 'same-world'
    const tabs = isHostWorld ? this.activeAgentTabs() : undefined
    if (tabs !== undefined) {
      const tab = await tabs.open(agent, signal)
      signal.throwIfAborted()
      let previous: Extract<ViewFrame, { type: 'browser-meta' }> | undefined
      const publishMeta = (): void => {
        const { targetId, canGoBack, canGoForward, signInState } = tab
        const url = tab.inputLocked ? signInState.siteOrigin ?? '' : tab.url
        const title = tab.inputLocked ? '' : tab.title
        if (previous?.url === url && previous.title === title && previous.canGoBack === canGoBack
          && previous.canGoForward === canGoForward && previous.agentTab?.active === signInState.active
          && previous.agentTab.reparentedToDock === signInState.reparentedToDock) return
        previous = {
          type: 'browser-meta', url, title, canGoBack, canGoForward, agentTab: signInState,
          tabs: [{ url, title, targetId, active: true }],
        }
        mailbox.push(previous)
      }
      const rootBus = this.ctx.root as Context & {
        on(name: string, listener: (payload: unknown) => void): () => void
      }
      const offSignIn = rootBus.on('agent-tab/signin-state', (event) => {
        if (typeof event === 'object' && event !== null && 'sessionId' in event && event.sessionId === agent.id
          && 'tabId' in event && event.tabId === tab.tabId && !signal.aborted) publishMeta()
      })
      cleanups.push(offSignIn)
      if (tab.subscribePage !== undefined) cleanups.push(tab.subscribePage(publishMeta))
      if (tab.onClosed !== undefined) cleanups.push(tab.onClosed(() => { close('ended') }))
      const unsubscribe = tab.subscribeScreencast(({ data, width, height }) => {
        if (signal.aborted || tab.inputLocked) return
        publishMeta()
        mailbox.push({ type: 'frame', data, width, height })
      })
      this.tabViewers.set(tab, (this.tabViewers.get(tab) ?? 0) + 1)
      cleanups.push(async () => {
        unsubscribe()
        const remaining = (this.tabViewers.get(tab) ?? 1) - 1
        if (remaining > 0) { this.tabViewers.set(tab, remaining); return }
        this.tabViewers.delete(tab)
        if (tabs.inspect(agent) === tab) await tab.setVisibility(false)
      })
      publishMeta()
      await tab.setVisibility(true)
      const page = this.pageInput(authority, async (input) => {
        if (input.type === 'vnc' || tab.inputLocked || this.activeAgentTabs()?.inspect(agent) !== tab) return false
        if (input.type === 'viewport') {
          // Simultaneous viewers must not resize the page back and forth.
          if (this.tabViewers.get(tab) === 1) {
            await tab.setVisibility(true, { x: 0, y: 0, width: input.width, height: input.height })
          }
          return true
        }
        if (input.type === 'browser-nav' && input.action === 'new-tab') return false
        if (input.type === 'select-tab' && input.targetId !== tab.targetId) return false
        const keyCode = input.type === 'key' ? virtualKeyCode(input.code) : undefined
        const normalized = input.type === 'navigate'
          ? { ...input, url: normalizeNavigationUrl(input.url, process.env['ORSUS_SEARXNG_URL']?.trim() || DEFAULT_HOST_SEARXNG_URL) }
          : keyCode === undefined ? input : { ...input, windowsVirtualKeyCode: keyCode }
        try {
          return await authority.apply(async () => {
            await tab.sendDockInput(normalized, signal)
            publishMeta()
          })
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error
            && (error.code === 'AGENT_TAB_TAKEOVER_ACTIVE' || error.code === 'AGENT_TAB_NAVIGATION_BLOCKED'
              || error.code === 'AGENT_TAB_CDP_REFUSED')) return false
          throw error
        }
      })
      const offPageEvents = tab.subscribePageEvents?.((method, params) => { page.observe(method, params) })
      if (offPageEvents !== undefined) cleanups.push(offPageEvents)
      return { tab, apply: input => page.apply(input) }
    }
    const browserEnvironment = this.ctx.get('browserEnvironment')
    if (browserEnvironment === undefined) { close('unavailable'); return undefined }
    if (!isHostWorld) {
      cleanups.push(this.ctx.environments.holdGui(binding.data.environmentId))
      await this.ctx.environments.ensureGui(binding.data.environmentId, signal)
      signal.throwIfAborted()
    }
    const { endpoint, bearerSecret } = await browserEnvironment.open(agent, signal)
    const searchEngineOrigin = isHostWorld
      ? process.env['ORSUS_SEARXNG_URL']?.trim() || DEFAULT_HOST_SEARXNG_URL
      : this.config.isolatedSearchOrigin
    const page = this.pageInput(authority, input => input.type === 'vnc'
      ? Promise.resolve(true)
      : authority.apply(async () => { await cdp.input(input) }))
    const cdp = await CdpScreencast.open({
      endpoint, bearerSecret, quality: this.config.screencastQuality,
      maxWidth: this.config.screencastMaxWidth, maxHeight: this.config.screencastMaxHeight,
      requestTimeoutMs: this.config.cdpTimeoutMs, maxMessageBytes: this.config.cdpMaxMessageBytes,
      graceMs: this.config.stopGraceMs, clock: this.clock, ensureStandbyPage: true,
      searchEngineOrigin,
      sink: {
        frame: (data, width, height) => { mailbox.push({ type: 'frame', data, width, height }) },
        browserMeta: (meta) => { mailbox.push({ type: 'browser-meta', ...meta }) },
        waiting: () => { mailbox.push({ type: 'waiting' }) },
        pageEvent: (method, params) => { page.observe(method, params) },
        pageLeft: () => { page.leave() },
        closed: (error) => { close(error === undefined ? 'ended' : 'failed') },
      },
    }, signal)
    cleanups.push(() => cdp.close())
    return { apply: input => page.apply(input) }
  }

  private pageInput(authority: HumanInput, send: (input: ViewInput) => Promise<boolean>): PageInput {
    return new PageInput({
      send,
      holder: () => authority.current(),
      now: () => this.clock.now().getTime(),
      limitMs: this.config.cdpTimeoutMs,
      warn: (error) => { this.ctx.logger.warn('A reload that waited for a page could not be sent.', { reason: asError(error).name }) },
    })
  }

  private async connectDesktop(
    binding: EnvironmentBinding, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void, onResume: (resume: () => void) => void,
    report: (step: 'computer' | 'screen') => void,
  ): Promise<Surface | undefined> {
    const { environmentId, workspacePath } = binding.data
    report('computer')
    cleanups.push(this.ctx.environments.holdGui(environmentId))
    await this.ctx.environments.ensureGui(environmentId, signal)
    signal.throwIfAborted()
    report('screen')
    // The computer-use provider can serve the configured port on an image with only a display service.
    const channel = await this.vnc(environmentId, workspacePath, signal)
    cleanups.push(() => channel.close())
    const { socket } = channel
    onResume(() => { socket.resume() })
    const rfb = new RfbInput(this.config.maxVncChunkBytes)
    const deliver = (chunk: Buffer): void => {
      rfb.observe(chunk)
      if (mailbox.push({ type: 'vnc', data: chunk.toString('base64') })) socket.pause()
    }
    if (channel.greeting !== undefined) deliver(channel.greeting)
    socket.on('data', deliver)
    socket.resume()
    socket.once('error', () => { close('failed') })
    socket.once('close', () => { close('ended') })
    const writeRaw = (bytes: Buffer): Promise<void> => new Promise((resolve, reject) => {
      if (!socket.writable) {
        reject(new Error('The desktop VNC socket is closed.'))
        return
      }
      socket.write(bytes, (error) => { if (error == null) resolve(); else reject(error) })
    })
    const write = async (bytes: Buffer): Promise<void> => {
      signal.throwIfAborted()
      await writeRaw(bytes)
    }
    let held: { readonly takeover: TakeoverRecord; release: Buffer; flushing: Promise<void> | undefined } | undefined
    const flushHeld = async (): Promise<void> => {
      const active = held
      if (active === undefined) return
      active.flushing ??= writeRaw(active.release)
      try {
        await active.flushing
        held = undefined
        this.pointerReleases.delete(active.takeover)
      } catch (error) {
        active.flushing = undefined
        throw error
      }
    }
    cleanups.push(async () => {
      try {
        await flushHeld()
      } catch (_releaseFailed) {
        // Keep the pending release so Return control reports VIEW_INPUT_RELEASE_FAILED.
      }
    })
    return {
      apply: async (input) => {
        if (input.type !== 'vnc') return true
        const refused = await rfb.accept(Buffer.from(input.data, 'base64'), () => authority.current(), async (bytes, kind) => {
          if (kind === 'protocol' || kind === 'framebuffer') {
            await write(bytes)
            return true
          }
          return authority.apply(async (takeover) => {
            // A failed write can leave a press applied. Keep its release until a zero-mask write succeeds.
            if (kind === 'pointer' && bytes[1] !== 0) {
              const release = Buffer.from(bytes)
              release[1] = 0
              held = { takeover, release, flushing: undefined }
              this.pointerReleases.set(takeover, flushHeld)
            }
            await write(bytes)
            if (kind === 'pointer' && bytes[1] === 0) {
              held = undefined
              this.pointerReleases.delete(takeover)
            }
          })
        })
        return !refused
      },
    }
  }

  /** Apply the uplink until it ends; a failure ends the stream. */
  private async pump(
    input: AsyncIterator<ViewInput>, connected: Surface, mailbox: FrameMailbox, signal: AbortSignal,
  ): Promise<void> {
    const limits = { maxTextChars: this.config.maxInputTextChars, maxVncChunkBytes: this.config.maxVncChunkBytes }
    const fail = (error: unknown): void => { mailbox.end(asError(remoteOf(error))) }
    try {
      for (let next = await input.next(); next.done !== true && !signal.aborted; next = await input.next()) {
        const item = next.value
        if (!isAcceptableInput(item, limits)) {
          throw new RemoteError('environmentView/invalid-input', 'The input is outside the accepted ranges.', {})
        }
        if (item.type === 'viewport' && (connected.tab === undefined || connected.tab.inputLocked)) continue
        const applied = connected.apply(item).then((accepted) => { if (!accepted) mailbox.push({ type: 'refused' }) })
        // Moves and scrolls are read ahead, so that the ones still waiting for a busy page become one.
        if (item.type === 'wheel' || (item.type === 'pointer' && item.action === 'move')) applied.catch(fail)
        else await applied
      }
    } catch (error) {
      fail(error)
    }
  }
}
