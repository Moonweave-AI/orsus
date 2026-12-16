/**
 * Agent-owned Electron `WebContentsView` browser tabs behind a bearer-authenticated, single-target loopback CDP relay.
 * Registers exclusively in `ctx.browserUse` and exposes `ctx.agentBrowserTabs` for per-agent tab lifecycle,
 * serialized operations, visibility-gated screencast control, and reparenting hooks.
 * @module @moonweaveai/orsus-experimental-browser-use-electron-tab
 */

import { randomBytes } from 'node:crypto'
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
import { Config, resolveConfig, type ConfigInput, type ResolvedConfig } from './config.ts'
import { AgentBrowserTabError } from './errors.ts'
import { AgentTabCdpGateway } from './gateway.ts'
import { toElectronSitePolicy } from './policy.ts'
import { ScreencastController, type ScreencastFrame } from './screencast.ts'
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
  /** Whether screencast capture is currently active on this tab. */
  readonly screencastRunning: boolean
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
   * Subscribe to in-memory screencast frames while the dock preview is visible.
   * @param listener - Callback receiving frames.
   * @returns Disposer removing the listener.
   */
  subscribeScreencast(listener: (frame: ScreencastFrame) => void): () => void
}

/** Service Definition of `ctx.agentBrowserTabs`. */
export interface AgentBrowserTabsService {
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

interface ActiveTabResources {
  readonly tabId: string
  readonly gateway: AgentTabCdpGateway
  readonly screencast: ScreencastController
  readonly handle: AgentBrowserTabHandle
}

class AgentTabSessionSlot {
  private active: ActiveTabResources | undefined
  private opening: Promise<ActiveTabResources> | undefined
  private closing: Promise<void> | undefined
  private disposed = false

  constructor(
    private readonly agent: Agent,
    private readonly config: ResolvedConfig,
    private readonly bridge: ElectronTabBridge,
    private readonly resolvePlacement: (agent: Agent) => AgentBrowserTabPlacement,
    private readonly hostLoopbackUrl: (() => string | undefined) | undefined,
    private readonly now: (() => number) | undefined,
    private readonly warn: (message: string, error?: unknown) => void,
  ) {}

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
    await this.active.screencast.setVisibility(visible, bounds)
  }

  closeCurrent(): Promise<void> {
    return this.closing ??= (async () => {
      const inflight = this.opening
      if (inflight !== undefined) {
        await inflight.catch(() => undefined)
      }
      const active = this.active
      this.active = undefined
      if (active === undefined) return
      const errors: unknown[] = []
      try { await active.screencast.dispose() } catch (error) { errors.push(error) }
      try { await active.gateway.close() } catch (error) { errors.push(error) }
      try {
        await this.bridge.closeTab(active.tabId, AbortSignal.timeout(this.config.commandTimeoutMs))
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
    const placement = this.resolvePlacement(this.agent)
    const tabId = `agent-tab-${this.agent.id}-${randomBytes(6).toString('hex')}`
    const siteFields = toElectronSitePolicy(this.config.sitePolicy)
    const openSignal = signal === undefined
      ? AbortSignal.timeout(this.config.commandTimeoutMs)
      : AbortSignal.any([signal, AbortSignal.timeout(this.config.commandTimeoutMs)])
    const opened = await this.bridge.openTab({
      tabId,
      partitionKey: placement.partitionKey,
      workspaceDir: placement.workspaceDir,
      ...(placement.initialUrl === undefined ? {} : { initialUrl: placement.initialUrl }),
      ...siteFields,
    }, openSignal)

    let gateway: AgentTabCdpGateway | undefined
    let screencast: ScreencastController | undefined
    try {
      gateway = await AgentTabCdpGateway.listen({
        port: this.config.listenPort,
        tabId: opened.tabId,
        targetId: opened.targetId,
        partition: opened.partition,
        initialUrl: opened.url,
        initialTitle: opened.title,
        requireBearerAuth: this.config.requireBearerAuth,
        maxConnections: this.config.maxConnections,
        maxMessageBytes: this.config.maxMessageBytes,
        commandTimeoutMs: this.config.commandTimeoutMs,
        sitePolicy: this.config.sitePolicy,
        hostLoopbackUrl: this.hostLoopbackUrl?.(),
        bridge: this.bridge,
        warn: this.warn,
      })
      screencast = new ScreencastController({
        tabId: opened.tabId,
        bridge: this.bridge,
        settings: {
          maxFps: this.config.screencastMaxFps,
          quality: this.config.screencastQuality,
          maxWidth: this.config.screencastMaxWidth,
          maxHeight: this.config.screencastMaxHeight,
          format: this.config.screencastFormat,
          commandTimeoutMs: this.config.commandTimeoutMs,
        },
        now: this.now,
        warn: this.warn,
      })
    } catch (error) {
      await screencast?.dispose().catch(() => undefined)
      await gateway?.close().catch(() => undefined)
      await this.bridge.closeTab(opened.tabId, AbortSignal.timeout(this.config.commandTimeoutMs)).catch(() => undefined)
      throw error
    }

    if (this.disposed) {
      await screencast.dispose().catch(() => undefined)
      await gateway.close().catch(() => undefined)
      await this.bridge.closeTab(opened.tabId, AbortSignal.timeout(this.config.commandTimeoutMs)).catch(() => undefined)
      throw new AgentBrowserTabError('Agent browser tab session closed while opening.', 'AGENT_TAB_CLOSED')
    }

    const activeGateway = gateway
    const activeScreencast = screencast
    const handle: AgentBrowserTabHandle = {
      tabId: opened.tabId,
      targetId: opened.targetId,
      partition: opened.partition,
      endpoint: activeGateway.endpoint,
      tokenizedEndpoint: activeGateway.tokenizedEndpoint,
      wsEndpoint: activeGateway.wsEndpoint,
      tokenizedWsEndpoint: activeGateway.tokenizedWsEndpoint,
      bearerSecret: activeGateway.bearerSecret,
      get screencastRunning(): boolean { return activeScreencast.isRunning },
      setVisibility: (visible, bounds) => activeScreencast.setVisibility(visible, bounds),
      reparent: (mode, bounds, reparentSignal) => this.bridge.reparentTab(opened.tabId, mode, bounds, reparentSignal),
      subscribeScreencast: listener => activeScreencast.subscribe(listener),
    }
    const resources: ActiveTabResources = {
      tabId: opened.tabId,
      gateway: activeGateway,
      screencast: activeScreencast,
      handle,
    }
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
export function apply(ctx: Context, config: ConfigInput | Config = {}): void {
  start(ctx, config, {})
}

function start(ctx: Context, input: ConfigInput | Config, options: AgentBrowserTabsPluginOptions): void {
  const config = resolveConfig(input)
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
          agent,
          config,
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
    async close(agent) {
      const slot = slots.get(agent)
      if (slot === undefined) return
      await slot.closeCurrent()
    },
  }

  ctx.provide('agentBrowserTabs', service)
}
