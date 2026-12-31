/**
 * Browser runtime inside the environment bound to an Agent. Chromium starts in the environment on first use with a
 * persistent profile and a managed policy that saves no cards, payment addresses, or passwords. Each Agent gets one
 * browser context in that browser and a Host loopback CDP endpoint confined to it, which the browser-use providers
 * attach to.
 * @module @moonweaveai/orsus-experimental-browser-use-env
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { AgentBrowserTabHandle, AgentBrowserTabsService } from '@moonweaveai/orsus-experimental-browser-use-electron-tab'
import { SessionResources } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { BrowserPool } from './browsers.ts'
import { Config, resolveConfig } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { AgentBrowserSession, type BrowserEndpoint, type BrowserPlacement } from './session.ts'
import { socketProbeOpener, type ProbeOpener } from './takeover-probe.ts'
import { isTakeoverSummarySeam, TakeoverRecorder } from './takeover-summary.ts'
import { markBrowserTargets, registerBrowserTools } from './tools.ts'
import { leasedWorldOpener, type WorldOpener } from './world.ts'
import type {} from '@moonweaveai/orsus-experimental-environment'

export { BROWSER_ENV_PLUGIN, registerBrowserTools } from './tools.ts'

export { BrowserEnvironmentError } from './errors.ts'
export type { BrowserEnvironmentErrorCode } from './errors.ts'
export { Config, resolveConfig } from './config.ts'
export type { ConfigInput } from './config.ts'
export { PROFILE_POLICY, validateProfilePolicy } from './policy.ts'
export {
  chromiumArgv,
  cleanStaleSingletonLocks,
  hostChromiumCandidates,
  isHeadlessShellExecutable,
  residentProfileDir,
  resolveChromiumCommand,
  resolveElectronChromium,
  resolvePathChromium,
  resolvePlaywrightChromium,
  sleep,
} from './chromium.ts'
export type { BrowserStartOptions, BrowserWorld, ChromiumDiscoveryEnv } from './chromium.ts'
export type { GatewayErrorPayload } from './gateway.ts'
export { browserScopeKey, ownerScopeKey } from './browsers.ts'
export type { SupervisedBrowserRegistration } from './browsers.ts'
export type { BrowserEndpoint, BrowserPlacement, BrowserReady } from './session.ts'
export { leasedWorldOpener } from './world.ts'
export type { LeasedWorldOpenerOptions, WorldOpener, WorldRequest } from './world.ts'
export { redactUrl, renderTakeoverSummary, TakeoverRecorder } from './takeover-summary.ts'
export type { TakeoverFacts, TakeoverObservation, TakeoverSummarySeam } from './takeover-summary.ts'
export { isTakeoverSummarySeam } from './takeover-summary.ts'
export type { BrowserProbe, CookieFact, ProbeOpener } from './takeover-probe.ts'

type HostBrowserMode = 'builtin-tab' | 'external-browser'

/** Service Definition of `ctx.browserEnvironment`. */
export interface BrowserEnvironmentService {
  /**
   * Read the current browser choice for authorized Host bindings.
   * @returns the active mode shared by the Dock and tools.
   */
  hostBrowserMode?(): HostBrowserMode
  /**
   * List the browser choices this Host can carry out.
   * @returns `builtin-tab` only where Desktop provides Agent tabs.
   */
  hostBrowserModes?(): readonly HostBrowserMode[]
  /**
   * Change the browser used for subsequent Host operations and cancel outstanding Host commands.
   * @param mode - explicit user choice.
   * @throws BrowserEnvironmentError when Desktop tabs are unavailable or disabled.
   */
  setHostBrowserMode?(mode: HostBrowserMode): void
  /**
   * Whether a Session's live Agent would drive a Desktop tab, so that sharing the person's tab has an effect.
   * @param sessionId - Session that shows the tab.
   * @returns false without a live Agent bound to this computer in built-in browser mode.
   */
  hostTabReady?(sessionId: string): boolean
  /**
   * Open the Agent's current browser endpoint. An authorized Host binding may use a Desktop tab.
   * @param agent - exact live Agent that owns the endpoint.
   * @param signal - stops this caller waiting; the endpoint stays Agent-owned.
   * @returns the endpoint for this binding and browser mode.
   * @throws BrowserEnvironmentError `BROWSER_ENV_NOT_BOUND` or `BROWSER_ENV_UNSUPPORTED` when the Agent has no isolated environment.
   */
  open(agent: Agent, signal?: AbortSignal): Promise<BrowserEndpoint>
  /**
   * Run an operation on the Agent's endpoint after its earlier operations settle; other Agents proceed independently.
   * @param agent - exact live Agent that owns the endpoint.
   * @param signal - cancels this operation.
   * @param operation - work that uses the endpoint; it must keep ownership until it settles.
   * @returns the operation's result.
   */
  run<R>(agent: Agent, signal: AbortSignal, operation: (endpoint: BrowserEndpoint, signal: AbortSignal) => Promise<R>): Promise<R>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Per-Agent browser endpoints served from one Chromium per environment. */
    browserEnvironment: BrowserEnvironmentService
  }
}

/** Cordis plugin name. */
export const name = 'experimental-browser-use-env'

/** Services required before the runtime registers. */
export const inject = ['agents', 'environments', 'environmentBindings', 'remoteHelper']

/** Same-process dependencies accepted by {@link createBrowserEnvironmentPlugin}. */
export interface BrowserEnvironmentPluginOptions {
  /** Clock owning readiness and stop timers; defaults to the system clock. */
  readonly clock?: Clock | undefined
  /** Opens environment execution worlds; defaults to leasing the environment over its remote-helper connection. */
  readonly worlds?: WorldOpener | undefined
  /** Attaches the DevTools probe of browser takeover summaries; defaults to a WebSocket connection to the Agent's endpoint. */
  readonly probes?: ProbeOpener | undefined
}

/** Cordis plugin object providing `ctx.browserEnvironment`. */
export interface BrowserEnvironmentPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Mount `ctx.browserEnvironment`.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   * @throws Error when the configuration is invalid, before anything registers.
   */
  apply(ctx: Context, config: Config): void
}

/**
 * Build the plugin over explicit dependencies; the module itself is the plugin over the system clock.
 * @param options - clock and world opener.
 * @returns Cordis plugin object.
 */
export function createBrowserEnvironmentPlugin(options: BrowserEnvironmentPluginOptions = {}): BrowserEnvironmentPlugin {
  return { name, inject, Config, apply: (ctx, config) => { start(ctx, config, options) } }
}

/**
 * Mount `ctx.browserEnvironment` over the system clock.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  start(ctx, config, {})
}

function start(ctx: Context, input: Config, options: BrowserEnvironmentPluginOptions): void {
  const config = resolveConfig(input)
  const warn = (message: string, error?: unknown): void => {
    if (error === undefined) ctx.logger.warn(message)
    else ctx.logger.warn(message, { error })
  }
  const pool = new BrowserPool(
    options.worlds ?? leasedWorldOpener(ctx, 'browser', { allowHostWorld: config.allowHostWorld }),
    config,
    options.clock ?? systemClock,
    warn,
    browser => ctx.environments.registerSupervisedBrowser(browser),
  )
  const sessions = new Map<SessionId, AgentBrowserSession>()
  let mode: HostBrowserMode = config.useAgentTabForHost ? 'builtin-tab' : 'external-browser'
  const calls = new Map<AbortController, { id: SessionId; host: boolean }>()
  const rebound = (): BrowserEnvironmentError =>
    new BrowserEnvironmentError('The browser binding changed. Inspect the current page before continuing.', 'BROWSER_ENV_REBOUND')
  const desktopTabs = (): AgentBrowserTabsService => {
    const tabs = ctx.get('agentBrowserTabs')
    if (!config.useAgentTabForHost || tabs === undefined) {
      throw new BrowserEnvironmentError('The built-in browser requires the Desktop Agent tab service.', 'BROWSER_ENV_UNSUPPORTED')
    }
    return tabs
  }
  const place = (agent: Agent): BrowserPlacement & { host: boolean; tab: boolean } => {
    const binding = ctx.environmentBindings.current(agent)
    if (binding === undefined) {
      throw new BrowserEnvironmentError(
        `Agent ${agent.id} is not bound to an environment; bind it before it browses (the /environment command or a charter environment section).`,
        'BROWSER_ENV_NOT_BOUND',
      )
    }
    if (binding.data.isolation === 'same-world' && !config.allowHostWorld) {
      throw new BrowserEnvironmentError('The browser runs only inside an isolated environment; the Agent is bound to the Host environment.', 'BROWSER_ENV_UNSUPPORTED')
    }
    const host = binding.data.isolation === 'same-world'
    return {
      host,
      tab: host && mode === 'builtin-tab',
      environmentId: binding.data.environmentId,
      workspace: binding.data.workspacePath,
      owner: binding.data.owner,
      agentId: agent.id,
    }
  }
  const tabEndpoint = (agent: Agent, placement: BrowserPlacement, tab: AgentBrowserTabHandle): BrowserEndpoint => {
    const check = (): void => {
      const current = place(agent)
      if (!current.tab || current.environmentId !== placement.environmentId || desktopTabs().inspect(agent) !== tab) throw rebound()
      if (tab.inputLocked || ctx.environments.isTargetInputBlocked({ kind: 'tab', tabId: tab.tabId })) {
        throw new BrowserEnvironmentError('Wait for the user to return control of this browser tab.', 'BROWSER_ENV_POLICY')
      }
    }
    check()
    if (config.requireBearerAuth && !tab.bearerSecret) {
      throw new BrowserEnvironmentError('Enable bearer authentication on the Desktop Agent tab.', 'BROWSER_ENV_POLICY')
    }
    return {
      endpoint: tab.endpoint,
      bearerSecret: tab.bearerSecret,
      wsEndpoint: tab.wsEndpoint,
      assertControl: check,
      ready() {
        return Promise.resolve().then(() => {
          check()
          return { environmentId: placement.environmentId, contextId: tab.partition }
        })
      },
      async requestSignIn(signal) {
        check()
        await tab.beginSignInHandoff({ signal })
      },
    }
  }
  const resources = new SessionResources<AgentBrowserSession>(ctx, {
    label: name,
    exclusive: false,
    async open(agent) {
      const session = await AgentBrowserSession.open({
        place: () => {
          const placement = place(agent)
          if (placement.tab) throw rebound()
          return placement
        },
        pool, config, warn,
      })
      sessions.set(agent.id, session)
      return {
        value: session,
        close: async () => {
          sessions.delete(agent.id)
          await session.close()
        },
      }
    },
  })
  const service: BrowserEnvironmentService = {
    hostBrowserMode: () => mode,
    hostBrowserModes: () => config.useAgentTabForHost && ctx.get('agentBrowserTabs') !== undefined
      ? ['builtin-tab', 'external-browser'] : ['external-browser'],
    hostTabReady(sessionId) {
      if (mode !== 'builtin-tab' || !config.useAgentTabForHost || ctx.get('agentBrowserTabs') === undefined) return false
      const agent = ctx.agents.get(sessionId as SessionId)
      return agent !== undefined && ctx.environmentBindings.current(agent)?.data.isolation === 'same-world'
    },
    setHostBrowserMode(next) {
      if (next === 'builtin-tab') desktopTabs()
      if (mode === next) return
      mode = next
      for (const [controller, call] of calls) {
        if (call.host) controller.abort(rebound())
      }
      for (const [id, session] of sessions) {
        const agent = ctx.agents.get(id)
        if (agent && ctx.environmentBindings.current(agent)?.data.isolation === 'same-world') void session.reset()
      }
    },
    async open(agent, signal) {
      if (!config.useAgentTabForHost) return await resources.get(agent, signal)
      const placement = place(agent)
      if (!placement.tab) return await resources.get(agent, signal)
      const tab = await desktopTabs().open(agent, signal)
      return tabEndpoint(agent, placement, tab)
    },
    run: async (agent, signal, operation) => {
      const placement = place(agent)
      const guard = ctx.environments.acquireInputLease(placement.environmentId, {
        provider: 'browser',
        holderId: agent.id,
      })
      // The browser of a computer with a screen is one of its on-demand services.
      const release = placement.host ? undefined : ctx.environments.holdGui(placement.environmentId)
      const controller = new AbortController()
      calls.set(controller, { id: agent.id, host: placement.host })
      const active = AbortSignal.any([signal, controller.signal])
      try {
        if (placement.tab) {
          return await desktopTabs().run(agent, active, (tab, combined) => {
            combined.throwIfAborted()
            return operation(tabEndpoint(agent, placement, tab), combined)
          })
        }
        return await resources.run(agent, active, (session, combined) => {
          combined.throwIfAborted()
          const current = place(agent)
          if (current.tab || current.environmentId !== placement.environmentId) throw rebound()
          return operation(session, combined)
        })
      } finally {
        calls.delete(controller)
        release?.()
        guard.release()
      }
    },
  }
  ctx.effect(function* () {
    yield ctx.on('environment/changed', (sessionId) => {
      for (const [controller, call] of calls) {
        if (call.id === sessionId) controller.abort(rebound())
      }
      void sessions.get(sessionId)?.reset()
    })
    yield async () => {
      for (const controller of calls.keys()) controller.abort()
      await resources.dispose()
      await pool.dispose()
    }
  }, `${name}.runtime`)
  ctx.provide('browserEnvironment', service)
  if (config.registerTools) {
    registerBrowserTools(ctx, service)
    markBrowserTargets(ctx, service)
  }
  const clock = options.clock ?? systemClock
  const recorder = new TakeoverRecorder({
    agents: ctx.agents,
    bindings: ctx.environmentBindings,
    browsers: service,
    probes: options.probes ?? socketProbeOpener({
      requestTimeoutMs: config.summaryRequestTimeoutMs, maxMessageBytes: config.maxMessageBytes, graceMs: config.stopGraceMs, clock,
    }),
    config,
    warn,
  })
  // The takeover service belongs to the environment view; without it there is no takeover to summarize.
  ctx.inject(['environmentTakeover'], (child) => {
    const seam: unknown = child.get('environmentTakeover')
    if (!isTakeoverSummarySeam(seam)) {
      throw new BrowserEnvironmentError('The environmentTakeover service lacks registerSummarizer or onStart.', 'BROWSER_ENV_UNSUPPORTED')
    }
    child.effect(() => [
      seam.onStart((takeover, signal) => recorder.begin(takeover, signal)),
      seam.registerSummarizer((takeover, signal) => recorder.summarize(takeover, signal)),
      () => recorder.dispose(),
    ], `${name}.takeover-summary`)
  })
}
