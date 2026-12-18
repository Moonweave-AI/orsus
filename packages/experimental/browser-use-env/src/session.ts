/** One Agent's browser context and Host loopback endpoint. @module */

import { randomBytes } from 'node:crypto'
import type { EnvironmentId, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import { browserScopeKey, type BrowserHandle, type BrowserPool } from './browsers.ts'
import type { EnvironmentBrowser } from './chromium.ts'
import type { Config } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { CdpGateway, type GatewayTarget } from './gateway.ts'

/** Where an Agent's browser runs. */
export interface BrowserPlacement {
  /** Bound environment. */
  readonly environmentId: EnvironmentId
  /** Working directory inside it. */
  readonly workspace: string
  /** Owning principal (for example a resident) isolating browser supervision and persistent profile storage. */
  readonly owner?: EnvironmentOwner | undefined
  /** Owning Agent identifier bound to the authenticated CDP gateway. */
  readonly agentId?: string | undefined
}

/** Facts of a started browser context. */
export interface BrowserReady {
  /** Environment whose browser serves the Agent. */
  readonly environmentId: EnvironmentId
  /** The Agent's browser context in that browser. */
  readonly contextId: string
  /** Owner-scoped persistent Chromium profile directory inside the environment. */
  readonly profileDir?: string | undefined
}

/** One Agent's browser as providers see it. */
export interface BrowserEndpoint {
  /** Private HTTP debugging URL on Host loopback. Keep its full path when attaching a client. */
  readonly endpoint: string
  /** Direct authenticated page socket for a single isolated Desktop tab. */
  readonly wsEndpoint?: string
  /** Reject stale or human-controlled tabs before sending a command or returning its result. */
  assertControl?(): void
  /**
   * Request human sign-in when a tool detects a sensitive field.
   * @param signal - cancel the request.
   * @returns completion once the tab has been handed to its owner.
   */
  requestSignIn?(signal: AbortSignal): Promise<void>
  /** Per-instance bearer secret required in `Authorization: Bearer <secret>` when `requireBearerAuth` is enabled. */
  readonly bearerSecret?: string | undefined
  /**
   * Verify whether a caller matches this endpoint's bound Agent identity and secret credentials.
   * @param agentId - candidate Agent identifier.
   * @param token - candidate path token.
   * @param bearerSecret - candidate bearer secret when header authentication is enabled.
   * @returns `true` only when identity and credentials match.
   */
  authorizeAgent?(agentId: string, token: string, bearerSecret?: string): boolean
  /**
   * Start the environment browser and the Agent's context when they are not running.
   * @returns the serving environment and context.
   * @throws BrowserEnvironmentError when the Agent is unbound, the browser cannot start, the binding changes, or the session closes.
   */
  ready(): Promise<BrowserReady>
  /**
   * Invalidate a dead or unresponsive browser entry so the next CDP call launches a fresh browser instance.
   * @returns resolution once the stale browser handle has been released.
   */
  recover?(): Promise<void>
}

/** Collaborators of one {@link AgentBrowserSession}. */
export interface SessionDeps {
  /** Resolves the Agent's current placement. */
  readonly place: () => BrowserPlacement
  /** Shared environment browsers. */
  readonly pool: BrowserPool
  /** Resolved settings. */
  readonly config: Readonly<Config>
  /** Reports a failure nobody can be told about. */
  readonly warn: (message: string, error: unknown) => void
}

interface Active {
  readonly handle: BrowserHandle
  readonly target: GatewayTarget
  readonly environmentId: EnvironmentId
  readonly scopeKey: string
}

/** The context, endpoint, and browser reference of one live Agent. */
export class AgentBrowserSession implements BrowserEndpoint {
  private active: Active | undefined
  private readying: Promise<Active> | undefined
  private resetting: Promise<void> | undefined
  private generation = 0
  private closing: Promise<void> | undefined
  private readonly abort = new AbortController()

  private constructor(private readonly deps: SessionDeps, private readonly gateway: CdpGateway) {}

  /**
   * Resolve the placement and bind the loopback endpoint; nothing starts in the environment yet.
   * @param deps - collaborators.
   * @returns the session.
   * @throws BrowserEnvironmentError when the Agent has no usable environment or the port cannot be bound.
   */
  static async open(deps: SessionDeps): Promise<AgentBrowserSession> {
    const initial = deps.place()
    const created = Promise.withResolvers<AgentBrowserSession>()
    const gateway = await CdpGateway.listen({
      port: deps.config.listenPort,
      token: randomBytes(32).toString('hex'),
      ...(deps.config.requireBearerAuth ? { bearerSecret: randomBytes(32).toString('hex') } : {}),
      ...(initial.agentId === undefined ? {} : { agentId: initial.agentId }),
      maxConnections: deps.config.maxConnections,
      maxMessageBytes: deps.config.maxMessageBytes,
      ready: async () => (await (await created.promise).ensure()).target,
      recover: async () => { await (await created.promise).recover() },
      warn: deps.warn,
    })
    const session = new AgentBrowserSession(deps, gateway)
    created.resolve(session)
    return session
  }

  /** Private HTTP debugging URL on Host loopback. */
  get endpoint(): string {
    return this.gateway.endpoint
  }

  /** Per-instance bearer secret when header authentication is required, else `undefined`. */
  get bearerSecret(): string | undefined {
    return this.gateway.bearerSecret
  }

  /**
   * Verify whether a caller matches this session's bound Agent identity and secret credentials.
   * @param agentId - candidate Agent identifier.
   * @param token - candidate path token.
   * @param bearerSecret - candidate bearer secret when header authentication is enabled.
   * @returns `true` only when identity and credentials match.
   */
  authorizeAgent(agentId: string, token: string, bearerSecret?: string): boolean {
    return this.gateway.authorizeAgent(agentId, token, bearerSecret)
  }

  async ready(): Promise<BrowserReady> {
    const generation = this.generation
    const { environmentId, target } = await this.ensure()
    this.checkCurrent(generation)
    return { environmentId, contextId: target.contextId, profileDir: target.browser.profileDir }
  }

  /**
   * Invalidate the current browser target and evict it from the pool so the next request launches a fresh browser.
   * @returns resolution once the dead handle is dropped.
   */
  async recover(): Promise<void> {
    this.gateway.invalidateConnections()
    await this.readying?.catch(() => undefined)
    const stale = this.active
    if (stale !== undefined) {
      await this.deps.pool.invalidate(stale.environmentId, stale.handle.browser, stale.handle.browser.owner)
    }
    await this.drop()
  }

  /**
   * Close client connections and drop the context after the Agent's binding changed. A context that cannot be
   * disposed is reported and left to end with its browser, so this never rejects.
   * @returns resolution once the stale context is released.
   */
  reset(): Promise<void> {
    this.generation += 1
    this.gateway.invalidateConnections()
    return this.resetting ??= (async () => {
      await this.readying?.catch(() => undefined)
      await this.drop()
    })().finally(() => { this.resetting = undefined })
  }

  /**
   * Stop the endpoint, dispose the context, and release the browser reference. Idempotent.
   * @returns resolution once the endpoint is closed.
   */
  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.abort.abort(new BrowserEnvironmentError('The browser session is closing.', 'BROWSER_ENV_CLOSED'))
      this.gateway.invalidateConnections()
      await this.resetting
      await this.readying?.catch(() => undefined)
      await this.drop()
      await this.gateway.close()
    })()
  }

  private async ensure(): Promise<Active> {
    const generation = this.generation
    if (this.resetting !== undefined) await this.resetting
    this.checkCurrent(generation)
    const active = await (this.readying ??= this.prepare(generation).finally(() => { this.readying = undefined }))
    this.checkCurrent(generation)
    return active
  }

  private checkCurrent(generation: number): void {
    this.abort.signal.throwIfAborted()
    if (generation !== this.generation) {
      throw new BrowserEnvironmentError('The Agent changed environments while opening the browser. Open it again in the current environment.', 'BROWSER_ENV_REBOUND')
    }
  }

  private async prepare(generation: number): Promise<Active> {
    const { environmentId, workspace, owner } = this.deps.place()
    const scopeKey = browserScopeKey(environmentId, owner)
    const current = this.active
    if (current?.scopeKey === scopeKey && current.handle.browser.alive) return current
    await this.drop()
    this.checkCurrent(generation)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const handle = await this.deps.pool.acquire(environmentId, workspace, this.abort.signal, owner)
      const { browser } = handle
      try {
        this.checkCurrent(generation)
        return await browser.withConnection(async (call) => {
          const { browserContextId: contextId } = await call('Target.createBrowserContext', { disposeOnDetach: false })
          if (typeof contextId !== 'string') throw new BrowserEnvironmentError('The browser returned no context id.', 'BROWSER_ENV_CONTEXT')
          try {
            this.checkCurrent(generation)
          } catch (error) {
            await this.disposeContext(browser, contextId, call)
            throw error
          }
          const active = { handle, target: { browser, contextId }, environmentId, scopeKey }
          this.active = active
          return active
        })
      } catch (error) {
        handle.release()
        if (attempt === 0 && !browser.alive && !this.abort.signal.aborted && generation === this.generation) {
          await this.deps.pool.invalidate(environmentId, browser, owner)
          continue
        }
        throw error
      }
    }
    /* v8 ignore next -- loop returns or throws within two attempts */
    throw new BrowserEnvironmentError('The browser exited before creating a browser context.', 'BROWSER_ENV_CONTEXT')
  }

  private async drop(): Promise<void> {
    const active = this.active
    this.active = undefined
    if (active === undefined) return
    this.gateway.terminateConnections()
    try {
      await this.disposeContext(active.handle.browser, active.target.contextId)
    } finally {
      active.handle.release()
    }
  }

  private async disposeContext(browser: EnvironmentBrowser, contextId: string, call = browser.call.bind(browser)): Promise<void> {
    try {
      if (browser.alive) {
        await call('Target.disposeBrowserContext', { browserContextId: contextId })
      }
    } catch (error) {
      this.deps.warn('An Agent browser context could not be disposed; it ends with the browser.', error)
    }
  }
}
