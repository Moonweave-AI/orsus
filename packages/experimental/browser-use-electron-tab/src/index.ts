/**
 * Agent-owned Electron `WebContentsView` browser tabs behind a bearer-authenticated, single-target loopback CDP relay.
 * Registers exclusively in `ctx.browserUse` and exposes `ctx.agentBrowserTabs` for per-agent tab lifecycle,
 * serialized operations, visibility-gated screencast control, and reparenting hooks.
 * @module @moonweaveai/orsus-experimental-browser-use-electron-tab
 */

import { randomBytes, randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { BrowserUseProviderName } from '@moonweaveai/orsus-browser-use/brand'
import { SessionResources } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import {
  HostIpcElectronTabBridge,
  type ElectronTabBounds,
  type ElectronTabBridge,
  type ElectronTabReparentMode,
} from './bridge.ts'
import { Config, resolveConfig, type ConfigInput, type ResolvedConfig, type SitePolicyConfig, type SitePolicyConfigInput } from './config.ts'
import { AgentBrowserTabError } from './errors.ts'
import { AgentTabCdpGateway } from './gateway.ts'
import { toElectronSitePolicy } from './policy.ts'
import { ScreencastController, type ScreencastFrame } from './screencast.ts'
import {
  inspectTabAuthSurface,
  type AgentTabSignInHandoffState,
  type AuthSurfaceDetection,
  type BeginSignInHandoffOptions,
  type CompleteSignInHandoffOptions,
  type CompleteSignInHandoffResult,
} from './signin-handoff.ts'
import type {} from '@moonweaveai/orsus-browser-use'

export { AgentBrowserTabError } from './errors.ts'
export type { AgentBrowserTabErrorCode } from './errors.ts'
export { Config, resolveConfig } from './config.ts'
export type {
  ConfigInput,
  ResolvedConfig,
  ScreencastFormat,
  SitePolicyConfig,
  SitePolicyConfigInput,
  SitePolicyMode,
} from './config.ts'
export {
  AGENT_TAB_PARTITION_PREFIX,
  agentTabPartitionName,
  checkSiteNavigationPolicy,
  isHostLoopbackUrl,
  matchesSitePattern,
  toElectronSitePolicy,
} from './policy.ts'
export type {
  ElectronSitePolicyFields,
  NavigationBlockCode,
  NavigationPolicyDecision,
  SitePolicy,
} from './policy.ts'
export { CdpTabScope, cookieDomainMatchesHost, parseCdpMessage } from './cdp-scope.ts'
export type {
  BridgeCdpEvent,
  BridgeCommandOutcome,
  CdpMessage,
  CdpTabScopeOptions,
  ScopedTabTargetInfo,
  TabClientDecision,
} from './cdp-scope.ts'
export {
  FakeElectronTabBridge,
  HostIpcElectronTabBridge,
  UpstreamCdpElectronTabBridge,
} from './bridge.ts'
export type {
  ElectronTabBounds,
  ElectronTabBridge,
  ElectronTabCdpEvent,
  ElectronTabReparentMode,
  FakeElectronTabBridgeOptions,
  FakeElectronTabState,
  FakeTabCookie,
  HostIpcChannel,
  HostIpcElectronTabBridgeOptions,
  OpenElectronTabRequest,
  OpenedElectronTab,
  RecordedCdpCommand,
  UpstreamCdpElectronTabBridgeOptions,
} from './bridge.ts'
export { AgentTabCdpGateway } from './gateway.ts'
export type { AgentTabGatewayOptions } from './gateway.ts'
export { ScreencastController } from './screencast.ts'
export type {
  ScreencastControllerOptions,
  ScreencastFrame,
  ScreencastSettings,
} from './screencast.ts'
export {
  detectAuthSurfaceFromAxNodes,
  detectAuthSurfaceFromDomMetadata,
  DOM_AUTH_INSPECTION_EXPRESSION,
  inspectTabAuthSurface,
  isTabAuthSensitiveInputCommand,
  isTabTakeoverLockedMethod,
  TAB_TAKEOVER_LOCKED_METHODS,
} from './signin-handoff.ts'
export type {
  AgentTabSignInHandoffState,
  AuthSurfaceDetection,
  AuthSurfaceKind,
  AxNodeLike,
  BeginSignInHandoffOptions,
  CompleteSignInHandoffOptions,
  CompleteSignInHandoffResult,
  DomAuthMetadata,
} from './signin-handoff.ts'

/** Cordis plugin name. */
export const name = 'experimental-browser-use-electron-tab'

/** Services required before the Electron agent browser tab provider mounts. */
export const inject = ['agents', 'browserUse']

/** Exclusive `ctx.browserUse` provider registration name claimed by this plugin. */
export const BROWSER_USE_PROVIDER_NAME = BrowserUseProviderName('browser-use-electron-tab')

/** Placement details resolved for one live Agent's browser tab. */
export interface AgentBrowserTabPlacement {
  /** Stable key hashed into `persist:agent-<24 hex>` (for example resident ID or agent session ID). */
  readonly partitionKey: string
  /** Absolute workspace directory whose `downloads/` subdirectory receives tab downloads. */
  readonly workspaceDir: string
  /** Optional initial URL to load on tab creation. */
  readonly initialUrl?: string
}

/** Live handle representing one Agent's isolated Electron browser tab and its scoped CDP relay. */
export interface AgentBrowserTabHandle {
  /** Unique logical tab identifier managed by Desktop main. */
  readonly tabId: string
  /** Single CDP target identifier exposed by the scoped gateway. */
  readonly targetId: string
  /** Isolated Electron persistent session partition (`persist:agent-<24 hex>`). */
  readonly partition: string
  /** Base HTTP loopback CDP endpoint (use with `Authorization: Bearer <bearerSecret>`). */
  readonly endpoint: string
  /** Path-token-authenticated HTTP loopback CDP endpoint for URL-only clients such as Playwright MCP. */
  readonly tokenizedEndpoint: string
  /** Direct page-level WebSocket debugger URL (use with `Authorization: Bearer <bearerSecret>`). */
  readonly wsEndpoint: string
  /** Path-token-authenticated WebSocket debugger URL. */
  readonly tokenizedWsEndpoint: string
  /** Per-session cryptographic bearer secret when `requireBearerAuth` is `true`. */
  readonly bearerSecret: string | undefined
  /** Latest tracked page URL of this tab. */
  readonly url: string
  /** Latest tracked document title of this tab. */
  readonly title: string
  /** Whether screencast capture is currently active on this tab. */
  readonly screencastRunning: boolean
  /** Whether agent CDP input is locked out for human sign-in handoff. */
  readonly inputLocked: boolean
  /** Latest human sign-in handoff state for this tab. */
  readonly signInState: AgentTabSignInHandoffState
  /**
   * Toggle dock preview visibility (0 fps when `visible: false`, configured `screencastMaxFps` when `visible: true`).
   * @param visible - Whether the preview is visible.
   * @param bounds - Optional logical viewport bounds.
   * @returns Completion once the visibility transition settles.
   */
  setVisibility(visible: boolean, bounds?: ElectronTabBounds): Promise<void>
  /**
   * Reparent the tab between hidden offscreen host window and dock window.
   * @param mode - Destination container (`'hidden'` or `'dock'`).
   * @param bounds - Optional logical viewport bounds.
   * @param signal - Optional cancellation signal.
   * @returns Completion once reparenting settles.
   */
  reparent(mode: ElectronTabReparentMode, bounds?: ElectronTabBounds, signal?: AbortSignal): Promise<void>
  /**
   * Inspect DOM metadata and Accessibility tree for password, OTP/2FA, WebAuthn, or SSO cues without reading `.value`.
   * @param signal - Optional cancellation signal.
   * @returns Structured detection result.
   */
  inspectAuthSurface(signal?: AbortSignal): Promise<AuthSurfaceDetection>
  /**
   * Begin human sign-in handoff: lock agent CDP input, log `computer/takeover { target: 'tab', reason: 'signin' }`,
   * and reparent the live `WebContentsView` into the primary Electron dock rect when available.
   * @param options - Optional pre-computed detection, dock bounds, and cancellation signal.
   * @returns Active sign-in handoff state.
   */
  beginSignInHandoff(options?: BeginSignInHandoffOptions): Promise<AgentTabSignInHandoffState>
  /**
   * End human sign-in handoff: detach the view back offscreen, release the takeover lease, log return, and resume the agent.
   * @param options - Optional return reason (defaults to `'human'`) and cancellation signal.
   * @returns Handoff completion details including elapsed duration.
   */
  completeSignInHandoff(options?: CompleteSignInHandoffOptions): Promise<CompleteSignInHandoffResult>
  /**
   * Update the primary-window dock rect bounds while the tab is reparented into `'dock'` mode.
   * @param bounds - Updated dock rect in logical DIPs.
   * @param signal - Optional cancellation signal.
   * @returns Completion once bounds are forwarded.
   */
  updateDockBounds(bounds: ElectronTabBounds, signal?: AbortSignal): Promise<void>
  /**
   * Subscribe to in-memory screencast frames while the dock preview is visible.
   * @param listener - Callback receiving frames.
   * @returns Disposer removing the listener.
   */
  subscribeScreencast(listener: (frame: ScreencastFrame) => void): () => void
}

/** Service Definition of `ctx.agentBrowserTabs`. */
export interface AgentBrowserTabsService {
  /**
   * Read an Agent's already-open browser tab handle synchronously without opening a new tab.
   * @param agent - Exact live Agent to inspect.
   * @returns The open handle, or `undefined` when no tab is currently open.
   */
  inspect(agent: Agent): AgentBrowserTabHandle | undefined
  /**
   * Open (or reuse) one live Agent's isolated Electron browser tab and bearer-authenticated loopback CDP relay.
   * @param agent - Exact live Agent that owns the tab.
   * @param signal - Optional cancellation for this wait.
   * @returns The Agent's live {@link AgentBrowserTabHandle}.
   */
  open(agent: Agent, signal?: AbortSignal): Promise<AgentBrowserTabHandle>
  /**
   * Run one operation against the Agent's browser tab serialized after earlier operations on the same Agent.
   * @param agent - Exact live Agent that owns the tab.
   * @param signal - Cancellation for this operation.
   * @param operation - Callback using the opened tab handle.
   * @returns The operation's result.
   */
  run<R>(
    agent: Agent,
    signal: AbortSignal,
    operation: (tab: AgentBrowserTabHandle, signal: AbortSignal) => Promise<R>,
  ): Promise<R>
  /**
   * Set dock visibility for an Agent's open browser tab (immediately stopping screencast to 0 fps when collapsed).
   * @param agent - Exact live Agent whose tab visibility is changing.
   * @param visible - Whether the dock preview is expanded.
   * @param bounds - Optional logical viewport bounds.
   * @returns Completion once the visibility change settles (no-op when the Agent has no open tab).
   */
  setScreencastVisibility(agent: Agent, visible: boolean, bounds?: ElectronTabBounds): Promise<void>
  /**
   * Begin human sign-in handoff on an Agent's open browser tab.
   * @param agent - Exact live Agent owning the tab.
   * @param options - Optional detection metadata, dock bounds, and cancellation signal.
   * @returns Active sign-in handoff state.
   */
  beginSignInHandoff(agent: Agent, options?: BeginSignInHandoffOptions): Promise<AgentTabSignInHandoffState>
  /**
   * Complete human sign-in handoff and return control of the browser tab to the Agent.
   * @param agent - Exact live Agent owning the tab.
   * @param options - Optional return reason and cancellation signal.
   * @returns Completion result with elapsed duration.
   */
  completeSignInHandoff(agent: Agent, options?: CompleteSignInHandoffOptions): Promise<CompleteSignInHandoffResult>
  /**
   * Read the current runtime site policy applied to newly opened agent browser tabs.
   * @returns Current site navigation policy snapshot.
   */
  getSitePolicy(): SitePolicyConfig
  /**
   * Update the runtime site policy applied to newly opened agent browser tabs.
   * @param policy - Partial or full site policy update.
   * @returns Validated effective site policy.
   */
  updateSitePolicy(policy: SitePolicyConfigInput): SitePolicyConfig
  /**
   * Close open tabs using `partitionKey` and invoke the optional partition storage cleanup hook.
   * @param partitionKey - Agent or resident partition key to reset.
   * @returns Completion once tabs closed and storage cleared.
   */
  clearPartition(partitionKey: string): Promise<void>
  /**
   * Close an Agent's open browser tab, screencast controller, and loopback CDP gateway immediately.
   * @param agent - Exact live Agent whose tab should close.
   * @returns Completion once teardown finishes (idempotent when no tab is open).
   */
  close(agent: Agent): Promise<void>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Agent-owned Electron `WebContentsView` browser tabs behind scoped loopback CDP relays. */
    agentBrowserTabs: AgentBrowserTabsService
  }
}

/** Same-process dependencies accepted by {@link createAgentBrowserTabsPlugin}. */
export interface AgentBrowserTabsPluginOptions {
  /** Injectable Electron tab bridge; defaults to {@link HostIpcElectronTabBridge}. */
  readonly bridge?: ElectronTabBridge | undefined
  /** Resolves an Agent's partition key and bound workspace directory; defaults to `agent.id` and `process.cwd()`. */
  readonly resolvePlacement?: ((agent: Agent) => AgentBrowserTabPlacement) | undefined
  /** Returns the authenticated Orsus Host loopback URL that agent tabs may never request. */
  readonly hostLoopbackUrl?: (() => string | undefined) | undefined
  /** Clock used for screencast frame-rate pacing; defaults to `Date.now`. */
  readonly now?: (() => number) | undefined
  /** Optional hook clearing persistent cookies and storage for an isolated agent partition. */
  readonly clearPartitionStorage?: ((partitionKey: string) => Promise<void>) | undefined
}

/** Cordis plugin object providing `ctx.agentBrowserTabs`. */
export interface AgentBrowserTabsPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  /**
   * Mount `ctx.agentBrowserTabs` and reserve the exclusive `ctx.browserUse` provider slot.
   * @param ctx - Host Cordis context.
   * @param config - Validated plugin configuration.
   */
  apply(ctx: Context, config: ConfigInput | Config): void
}

interface EnvironmentTakeoverLike {
  start(
    agent: Agent,
    surface: 'browser' | 'desktop',
    viewId?: string,
    options?: { readonly target?: 'host' | 'environment' | 'tab'; readonly reason?: 'mouse' | 'keyboard' | 'manual' | 'signin'; readonly tabId?: string },
  ): { readonly id: string; readonly startedAt: number }
  returnControl(sessionId: string, returnReason: 'human' | 'timeout' | 'released'): Promise<unknown>
}

interface EnvironmentInputLeaseLike {
  beginTargetExclusiveInput?(
    target: { readonly kind: 'tab'; readonly tabId: string },
    owner: string,
    options?: { readonly reason?: 'mouse' | 'keyboard' | 'manual' | 'signin' },
  ): Promise<{ readonly token: string }>
  endTargetExclusiveInput?(
    target: { readonly kind: 'tab'; readonly tabId: string },
    token: string,
    returnReason?: 'human' | 'timeout' | 'released',
  ): boolean
}

function resolveEnvironmentTakeover(ctx: Context): EnvironmentTakeoverLike | undefined {
  const candidate: unknown = ctx.get('environmentTakeover' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  const record = candidate as Record<string, unknown>
  if (typeof record.start !== 'function' || typeof record.returnControl !== 'function') return undefined
  return candidate as EnvironmentTakeoverLike
}

function resolveEnvironmentLeaseBackend(ctx: Context): EnvironmentInputLeaseLike | undefined {
  const candidate: unknown = ctx.get('environments' as string)
  if (typeof candidate !== 'object' || candidate === null) return undefined
  return candidate
}

function emitSignInState(ctx: Context, state: AgentTabSignInHandoffState): void {
  const emitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
  emitter.emit('agent-tab/signin-state', state)
}

interface ActiveSignInRecord {
  readonly takeoverId: string
  readonly startedAt: number
  readonly viaTakeoverService: boolean
  readonly leaseToken: string | undefined
  readonly wasScreencastRunning: boolean
  reparentedToDock: boolean
  kind: AuthSurfaceDetection['kind']
  siteOrigin: string | undefined
  cue: string | undefined
}

interface ActiveTabResources {
  readonly tabId: string
  readonly partitionKey: string
  readonly gateway: AgentTabCdpGateway
  readonly screencast: ScreencastController
  readonly handle: AgentBrowserTabHandle
  signIn: ActiveSignInRecord | undefined
}

class AgentTabSessionSlot {
  private active: ActiveTabResources | undefined
  private opening: Promise<ActiveTabResources> | undefined
  private closing: Promise<void> | undefined
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly agent: Agent,
    private readonly getConfig: () => ResolvedConfig,
    private readonly bridge: ElectronTabBridge,
    private readonly resolvePlacement: (agent: Agent) => AgentBrowserTabPlacement,
    private readonly hostLoopbackUrl: (() => string | undefined) | undefined,
    private readonly now: (() => number) | undefined,
    private readonly warn: (message: string, error?: unknown) => void,
  ) {}

  currentHandle(): AgentBrowserTabHandle | undefined {
    return this.active?.handle
  }

  currentPartitionKey(): string | undefined {
    return this.active?.partitionKey
  }

  async ensureOpen(signal?: AbortSignal): Promise<AgentBrowserTabHandle> {
    this.assertNotDisposed()
    signal?.throwIfAborted()
    if (this.closing !== undefined) await this.closing
    this.assertNotDisposed()
    if (this.active !== undefined) return this.active.handle
    const current = this.opening ??= this.openFresh(signal).finally(() => {
      if (this.opening === current) this.opening = undefined
    })
    const opened = await current
    return opened.handle
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new AgentBrowserTabError('Agent browser tab session is closed.', 'AGENT_TAB_CLOSED')
    }
  }

  async setVisibility(visible: boolean, bounds?: ElectronTabBounds): Promise<void> {
    if (this.active === undefined) return
    if (this.active.signIn?.reparentedToDock === true) return
    await this.active.screencast.setVisibility(visible, bounds)
  }

  private signInStateOf(resources: ActiveTabResources): AgentTabSignInHandoffState {
    const active = resources.signIn
    if (active === undefined) {
      return {
        active: false,
        tabId: resources.tabId,
        sessionId: this.agent.id,
        reparentedToDock: false,
      }
    }
    return {
      active: true,
      tabId: resources.tabId,
      sessionId: this.agent.id,
      takeoverId: active.takeoverId,
      ...(active.kind === undefined ? {} : { kind: active.kind }),
      ...(active.siteOrigin === undefined ? {} : { siteOrigin: active.siteOrigin }),
      ...(active.cue === undefined ? {} : { cue: active.cue }),
      startedAt: active.startedAt,
      reparentedToDock: active.reparentedToDock,
    }
  }

  async beginSignIn(resources: ActiveTabResources, options: BeginSignInHandoffOptions = {}): Promise<AgentTabSignInHandoffState> {
    const existing = resources.signIn
    if (existing !== undefined) {
      if (options.bounds !== undefined) {
        try {
          await this.bridge.reparentTab(resources.tabId, 'dock', options.bounds, options.signal)
          existing.reparentedToDock = true
        } catch (_dockUnavailable) {
          // Headless or web environments without an Electron dock window keep input lockout active.
        }
      }
      const snapshot = this.signInStateOf(resources)
      emitSignInState(this.ctx, snapshot)
      return snapshot
    }

    const nowMs = this.now?.() ?? Date.now()
    const wasScreencastRunning = resources.screencast.isRunning
    resources.gateway.setInputLocked(true, 'signin')
    if (wasScreencastRunning) {
      await resources.screencast.setVisibility(false).catch(() => undefined)
    }

    let takeoverId: string = randomUUID()
    let startedAt = nowMs
    let viaTakeoverService = false
    let leaseToken: string | undefined

    const takeoverService = resolveEnvironmentTakeover(this.ctx)
    if (takeoverService !== undefined) {
      const record = takeoverService.start(this.agent, 'browser', undefined, {
        target: 'tab',
        reason: 'signin',
        tabId: resources.tabId,
      })
      takeoverId = record.id
      startedAt = record.startedAt
      viaTakeoverService = true
    } else {
      const leaseBackend = resolveEnvironmentLeaseBackend(this.ctx)
      if (leaseBackend?.beginTargetExclusiveInput !== undefined) {
        const lease = await leaseBackend.beginTargetExclusiveInput(
          { kind: 'tab', tabId: resources.tabId },
          takeoverId,
          { reason: 'signin' },
        )
        leaseToken = lease.token
      }
      const startedPayload = {
        phase: 'started' as const,
        takeoverId,
        target: 'tab' as const,
        reason: 'signin' as const,
        startedAt,
        surface: 'browser' as const,
      }
      const session = this.agent.session as { append(type: string, data: Record<string, unknown>): unknown }
      session.append('computer/takeover', startedPayload)
      const emitter = this.ctx as Context & { emit(name: string, sessionId: string, data: Record<string, unknown>): void }
      emitter.emit('computer/takeover', this.agent.id, startedPayload)
    }

    let reparentedToDock = false
    try {
      await this.bridge.reparentTab(resources.tabId, 'dock', options.bounds, options.signal)
      reparentedToDock = true
    } catch (_dockUnavailable) {
      // Dock reparenting is optional when running headless or in Web mode; lockout and takeover still hold.
      reparentedToDock = false
    }

    const siteOrigin = options.detection?.siteOrigin ?? (
      URL.canParse(resources.gateway.url) ? new URL(resources.gateway.url).origin : undefined
    )
    resources.signIn = {
      takeoverId,
      startedAt,
      viaTakeoverService,
      leaseToken,
      wasScreencastRunning,
      reparentedToDock,
      kind: options.detection?.kind,
      siteOrigin,
      cue: options.detection?.cue,
    }
    const snapshot = this.signInStateOf(resources)
    emitSignInState(this.ctx, snapshot)
    return snapshot
  }

  async completeSignIn(
    resources: ActiveTabResources,
    options: CompleteSignInHandoffOptions = {},
  ): Promise<CompleteSignInHandoffResult> {
    const returnReason = options.returnReason ?? 'human'
    const active = resources.signIn
    if (active === undefined) {
      return {
        state: this.signInStateOf(resources),
        durationMs: 0,
        returnReason,
      }
    }
    resources.signIn = undefined

    if (active.reparentedToDock) {
      await this.bridge.reparentTab(resources.tabId, 'hidden', undefined, options.signal).catch((error: unknown) => {
        this.warn(`Agent browser tab "${resources.tabId}" failed to return offscreen after sign-in.`, error)
      })
    }

    resources.gateway.setInputLocked(false)

    const endedAt = this.now?.() ?? Date.now()
    const durationMs = Math.max(0, endedAt - active.startedAt)

    if (active.viaTakeoverService) {
      const takeoverService = resolveEnvironmentTakeover(this.ctx)
      await takeoverService?.returnControl(this.agent.id, returnReason)
    } else {
      const returnedPayload = {
        phase: 'returned' as const,
        takeoverId: active.takeoverId,
        target: 'tab' as const,
        reason: 'signin' as const,
        returnReason,
        startedAt: active.startedAt,
        endedAt,
        durationMs,
        surface: 'browser' as const,
      }
      const session = this.agent.session as { append(type: string, data: Record<string, unknown>): unknown }
      session.append('computer/takeover', returnedPayload)
      const emitter = this.ctx as Context & { emit(name: string, sessionId: string, data: Record<string, unknown>): void }
      emitter.emit('computer/takeover', this.agent.id, returnedPayload)
      if (active.leaseToken !== undefined) {
        const leaseBackend = resolveEnvironmentLeaseBackend(this.ctx)
        leaseBackend?.endTargetExclusiveInput?.({ kind: 'tab', tabId: resources.tabId }, active.leaseToken, returnReason)
      }
    }

    if (active.wasScreencastRunning) {
      await resources.screencast.setVisibility(true).catch(() => undefined)
    }

    const state = this.signInStateOf(resources)
    emitSignInState(this.ctx, state)
    return {
      state,
      takeoverId: active.takeoverId,
      durationMs,
      returnReason,
    }
  }

  closeCurrent(): Promise<void> {
    return this.closing ??= (async () => {
      const config = this.getConfig()
      const inflight = this.opening
      if (inflight !== undefined) {
        await inflight.catch(() => undefined)
      }
      const active = this.active
      this.active = undefined
      if (active === undefined) return
      const errors: unknown[] = []
      if (active.signIn !== undefined) {
        try {
          await this.completeSignIn(active, { returnReason: 'released' })
        } catch (error) {
          errors.push(error)
        }
      }
      try { await active.screencast.dispose() } catch (error) { errors.push(error) }
      try { await active.gateway.close() } catch (error) { errors.push(error) }
      try {
        await this.bridge.closeTab(active.tabId, AbortSignal.timeout(config.commandTimeoutMs))
      } catch (error) {
        errors.push(error)
      }
      if (errors.length > 0) {
        this.warn(`Agent browser tab "${active.tabId}" reported cleanup errors.`, errors[0])
      }
    })().finally(() => { this.closing = undefined })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.closeCurrent()
  }

  private async openFresh(signal?: AbortSignal): Promise<ActiveTabResources> {
    const config = this.getConfig()
    const placement = this.resolvePlacement(this.agent)
    const tabId = `agent-tab-${this.agent.id}-${randomBytes(6).toString('hex')}`
    const siteFields = toElectronSitePolicy(config.sitePolicy)
    const openSignal = signal === undefined
      ? AbortSignal.timeout(config.commandTimeoutMs)
      : AbortSignal.any([signal, AbortSignal.timeout(config.commandTimeoutMs)])
    const opened = await this.bridge.openTab({
      tabId,
      partitionKey: placement.partitionKey,
      workspaceDir: placement.workspaceDir,
      ...(placement.initialUrl === undefined ? {} : { initialUrl: placement.initialUrl }),
      ...siteFields,
    }, openSignal)

    let gateway: AgentTabCdpGateway | undefined
    let screencast: ScreencastController | undefined
    const resourcesRef: { current?: ActiveTabResources } = {}
    try {
      gateway = await AgentTabCdpGateway.listen({
        port: config.listenPort,
        tabId: opened.tabId,
        targetId: opened.targetId,
        partition: opened.partition,
        initialUrl: opened.url,
        initialTitle: opened.title,
        requireBearerAuth: config.requireBearerAuth,
        maxConnections: config.maxConnections,
        maxMessageBytes: config.maxMessageBytes,
        commandTimeoutMs: config.commandTimeoutMs,
        sitePolicy: config.sitePolicy,
        hostLoopbackUrl: this.hostLoopbackUrl?.(),
        bridge: this.bridge,
        beforeAuthSensitiveInput: async (_method, cmdSignal) => {
          const activeRes = resourcesRef.current
          const fallbackOrigin = activeRes !== undefined && URL.canParse(activeRes.gateway.url)
            ? new URL(activeRes.gateway.url).origin
            : undefined
          const detection = await inspectTabAuthSurface(this.bridge, opened.tabId, cmdSignal, fallbackOrigin)
          if (detection.detected && activeRes !== undefined) {
            await this.beginSignIn(activeRes, { detection, signal: cmdSignal })
          }
          return detection
        },
        warn: this.warn,
      })
      screencast = new ScreencastController({
        tabId: opened.tabId,
        bridge: this.bridge,
        settings: {
          maxFps: config.screencastMaxFps,
          quality: config.screencastQuality,
          maxWidth: config.screencastMaxWidth,
          maxHeight: config.screencastMaxHeight,
          format: config.screencastFormat,
          commandTimeoutMs: config.commandTimeoutMs,
        },
        now: this.now,
        warn: this.warn,
      })
    } catch (error) {
      await screencast?.dispose().catch(() => undefined)
      await gateway?.close().catch(() => undefined)
      await this.bridge.closeTab(opened.tabId, AbortSignal.timeout(config.commandTimeoutMs)).catch(() => undefined)
      throw error
    }

    if (this.disposed) {
      await screencast.dispose().catch(() => undefined)
      await gateway.close().catch(() => undefined)
      await this.bridge.closeTab(opened.tabId, AbortSignal.timeout(config.commandTimeoutMs)).catch(() => undefined)
      throw new AgentBrowserTabError('Agent browser tab session closed while opening.', 'AGENT_TAB_CLOSED')
    }

    const activeGateway = gateway
    const activeScreencast = screencast
    const readSignInState = (): AgentTabSignInHandoffState => this.signInStateOf(resources)
    const handle: AgentBrowserTabHandle = {
      tabId: opened.tabId,
      targetId: opened.targetId,
      partition: opened.partition,
      endpoint: activeGateway.endpoint,
      tokenizedEndpoint: activeGateway.tokenizedEndpoint,
      wsEndpoint: activeGateway.wsEndpoint,
      tokenizedWsEndpoint: activeGateway.tokenizedWsEndpoint,
      bearerSecret: activeGateway.bearerSecret,
      get url(): string { return activeGateway.url },
      get title(): string { return activeGateway.title },
      get screencastRunning(): boolean { return activeScreencast.isRunning },
      get inputLocked(): boolean { return activeGateway.inputLocked },
      get signInState(): AgentTabSignInHandoffState { return readSignInState() },
      setVisibility: (visible, bounds) => this.setVisibility(visible, bounds),
      reparent: (mode, bounds, reparentSignal) => this.bridge.reparentTab(opened.tabId, mode, bounds, reparentSignal),
      inspectAuthSurface: (inspectSignal) => {
        const effectiveSignal = inspectSignal ?? AbortSignal.timeout(config.commandTimeoutMs)
        const fallbackOrigin = URL.canParse(activeGateway.url) ? new URL(activeGateway.url).origin : undefined
        return inspectTabAuthSurface(this.bridge, opened.tabId, effectiveSignal, fallbackOrigin)
      },
      beginSignInHandoff: handoffOptions => this.beginSignIn(resources, handoffOptions),
      completeSignInHandoff: handoffOptions => this.completeSignIn(resources, handoffOptions),
      updateDockBounds: async (bounds, boundsSignal) => {
        if (resources.signIn?.reparentedToDock !== true) return
        await this.bridge.reparentTab(opened.tabId, 'dock', bounds, boundsSignal)
      },
      subscribeScreencast: listener => activeScreencast.subscribe(listener),
    }
    const resources: ActiveTabResources = {
      tabId: opened.tabId,
      partitionKey: placement.partitionKey,
      gateway: activeGateway,
      screencast: activeScreencast,
      signIn: undefined,
      handle,
    }
    resourcesRef.current = resources
    this.active = resources
    return resources
  }
}

/**
 * Create the Cordis plugin object over explicit collaborators for testing or custom desktop wiring.
 * @param options - Optional bridge, placement resolver, Host loopback resolver, and clock.
 * @returns Cordis plugin providing `ctx.agentBrowserTabs`.
 */
export function createAgentBrowserTabsPlugin(
  options: AgentBrowserTabsPluginOptions = {},
): AgentBrowserTabsPlugin {
  return {
    name,
    inject,
    Config,
    apply: (ctx, config) => { start(ctx, config, options) },
  }
}

/**
 * Mount `ctx.agentBrowserTabs` using the default Host-IPC Electron tab bridge.
 * @param ctx - Host Cordis context.
 * @param config - Validated plugin configuration.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  start(ctx, config, {})
}

function start(ctx: Context, input: ConfigInput | Config, options: AgentBrowserTabsPluginOptions): void {
  let config = resolveConfig(input)
  const getConfig = (): ResolvedConfig => config
  const warn = (message: string, error?: unknown): void => {
    if (error === undefined) ctx.logger.warn(message)
    else ctx.logger.warn(message, { error })
  }
  const ownsBridge = options.bridge === undefined
  const bridge = options.bridge ?? new HostIpcElectronTabBridge({
    commandTimeoutMs: config.commandTimeoutMs,
  })
  const resolvePlacement = options.resolvePlacement ?? ((agent: Agent): AgentBrowserTabPlacement => ({
    partitionKey: agent.id,
    workspaceDir: process.cwd(),
  }))
  const slots = new Map<Agent, AgentTabSessionSlot>()
  let resources!: SessionResources<AgentTabSessionSlot>

  ctx.effect(function* () {
    yield ctx.browserUse.register(BROWSER_USE_PROVIDER_NAME)
    resources = new SessionResources<AgentTabSessionSlot>(ctx, {
      label: name,
      exclusive: false,
      open(agent: Agent) {
        const slot = new AgentTabSessionSlot(
          ctx,
          agent,
          getConfig,
          bridge,
          resolvePlacement,
          options.hostLoopbackUrl,
          options.now,
          warn,
        )
        slots.set(agent, slot)
        return Promise.resolve({
          value: slot,
          close: async () => {
            slots.delete(agent)
            await slot.dispose()
          },
        })
      },
    })
    yield async () => {
      await resources.dispose()
      if (ownsBridge) {
        await bridge.dispose?.()
      }
    }
  }, `${name}.runtime`)

  const service: AgentBrowserTabsService = {
    inspect(agent) {
      return slots.get(agent)?.currentHandle()
    },
    async open(agent, signal) {
      const slot = await resources.get(agent, signal)
      return await slot.ensureOpen(signal)
    },
    run(agent, signal, operation) {
      return resources.run(agent, signal, async (slot: AgentTabSessionSlot, combined: AbortSignal) => {
        const handle = await slot.ensureOpen(combined)
        return await operation(handle, combined)
      })
    },
    async setScreencastVisibility(agent, visible, bounds) {
      const slot = slots.get(agent)
      if (slot === undefined) return
      await slot.setVisibility(visible, bounds)
    },
    async beginSignInHandoff(agent, handoffOptions) {
      const handle = await service.open(agent, handoffOptions?.signal)
      return await handle.beginSignInHandoff(handoffOptions)
    },
    async completeSignInHandoff(agent, handoffOptions) {
      const handle = slots.get(agent)?.currentHandle()
      if (handle === undefined) {
        return {
          state: { active: false, tabId: '', sessionId: agent.id, reparentedToDock: false },
          durationMs: 0,
          returnReason: handoffOptions?.returnReason ?? 'human',
        }
      }
      return await handle.completeSignInHandoff(handoffOptions)
    },
    getSitePolicy() {
      return {
        mode: config.sitePolicy.mode,
        allow: [...config.sitePolicy.allow],
        deny: [...config.sitePolicy.deny],
      }
    },
    updateSitePolicy(policy) {
      config = resolveConfig({
        ...config,
        sitePolicy: {
          mode: policy.mode ?? config.sitePolicy.mode,
          allow: policy.allow ?? [...config.sitePolicy.allow],
          deny: policy.deny ?? [...config.sitePolicy.deny],
        },
      })
      return service.getSitePolicy()
    },
    async clearPartition(partitionKey) {
      const targetKey = partitionKey.trim()
      if (targetKey.length === 0) return
      for (const slot of [...slots.values()]) {
        if (slot.currentPartitionKey() === targetKey) {
          await slot.closeCurrent()
        }
      }
      await options.clearPartitionStorage?.(targetKey)
    },
    async close(agent) {
      const slot = slots.get(agent)
      if (slot === undefined) return
      await slot.closeCurrent()
    },
  }

  ctx.provide('agentBrowserTabs', service)
}
