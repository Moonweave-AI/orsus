/** One Agent's browser context and Host loopback endpoint. @module */

import { randomBytes } from 'node:crypto'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { BrowserHandle, BrowserPool } from './browsers.ts'
import type { Config } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { CdpGateway, type GatewayTarget } from './gateway.ts'

/** Where an Agent's browser runs. */
export interface BrowserPlacement {
  /** Bound environment. */
  readonly environmentId: EnvironmentId
  /** Working directory inside it. */
  readonly workspace: string
}

/** Facts of a started browser context. */
export interface BrowserReady {
  /** Environment whose browser serves the Agent. */
  readonly environmentId: EnvironmentId
  /** The Agent's browser context in that browser. */
  readonly contextId: string
}

/** One Agent's browser as providers see it. */
export interface BrowserEndpoint {
  /** HTTP debugging URL on Host loopback; attach clients to it as to any remote Chromium. */
  readonly endpoint: string
  /**
   * Start the environment browser and the Agent's context when they are not running.
   * @returns the serving environment and context.
   * @throws BrowserEnvironmentError when the Agent is unbound, the browser cannot start, or the session closed.
   */
  ready(): Promise<BrowserReady>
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
}

/** The context, endpoint, and browser reference of one live Agent. */
export class AgentBrowserSession implements BrowserEndpoint {
  private active: Active | undefined
  private readying: Promise<Active> | undefined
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
    deps.place()
    const created = Promise.withResolvers<AgentBrowserSession>()
    const gateway = await CdpGateway.listen({
      port: deps.config.listenPort,
      token: randomBytes(24).toString('hex'),
      maxConnections: deps.config.maxConnections,
      maxMessageBytes: deps.config.maxMessageBytes,
      ready: async () => (await (await created.promise).ensure()).target,
    })
    const session = new AgentBrowserSession(deps, gateway)
    created.resolve(session)
    return session
  }

  /** HTTP debugging URL on Host loopback. */
  get endpoint(): string {
    return this.gateway.endpoint
  }

  async ready(): Promise<BrowserReady> {
    const { environmentId, target } = await this.ensure()
    return { environmentId, contextId: target.contextId }
  }

  /**
   * Close client connections and drop the context after the Agent's binding changed. A context that cannot be
   * disposed is reported and left to end with its browser, so this never rejects.
   * @returns resolution once the stale context is released.
   */
  async reset(): Promise<void> {
    await this.readying?.catch(() => undefined)
    await this.drop()
  }

  /**
   * Stop the endpoint, dispose the context, and release the browser reference. Idempotent.
   * @returns resolution once the endpoint is closed.
   */
  close(): Promise<void> {
    return this.closing ??= (async () => {
      this.abort.abort(new BrowserEnvironmentError('The browser session is closing.', 'BROWSER_ENV_CLOSED'))
      await this.readying?.catch(() => undefined)
      await this.drop()
      await this.gateway.close()
    })()
  }

  private ensure(): Promise<Active> {
    return this.readying ??= this.prepare().finally(() => { this.readying = undefined })
  }

  private async prepare(): Promise<Active> {
    this.abort.signal.throwIfAborted()
    const { environmentId, workspace } = this.deps.place()
    const current = this.active
    if (current?.environmentId === environmentId && current.handle.browser.alive) return current
    await this.drop()
    const handle = await this.deps.pool.acquire(environmentId, workspace, this.abort.signal)
    try {
      const created = await handle.browser.call('Target.createBrowserContext', { disposeOnDetach: false })
      const contextId = created.browserContextId
      if (typeof contextId !== 'string') throw new BrowserEnvironmentError('The browser returned no context id.', 'BROWSER_ENV_CONTEXT')
      this.abort.signal.throwIfAborted()
      const target = { browser: handle.browser, contextId }
      this.active = { handle, target, environmentId }
      return this.active
    } catch (error) {
      handle.release()
      throw error
    }
  }

  private async drop(): Promise<void> {
    const active = this.active
    this.active = undefined
    if (active === undefined) return
    this.gateway.terminateConnections()
    try {
      if (active.handle.browser.alive) {
        await active.handle.browser.call('Target.disposeBrowserContext', { browserContextId: active.target.contextId })
      }
    } catch (error) {
      this.deps.warn('An Agent browser context could not be disposed; it ends with the browser.', error)
    } finally {
      active.handle.release()
    }
  }
}
