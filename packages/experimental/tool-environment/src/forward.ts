/**
 * Port forwards from the Host to a dev server inside an Agent's bound environment. Each forward owns one loopback
 * listener on the Host, one placement target, and a relay tunnel that starts one relay process in the environment
 * per accepted connection.
 * @module @moonweaveai/orsus-experimental-tool-environment/forward
 */

import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { McpPlacementTarget } from '@moonweaveai/orsus-mcp-client'
import { RelayTunnel, type RelaySocket } from '@moonweaveai/orsus-mcp-client'
import { EnvironmentToolError } from './errors.ts'

/** Loopback address every forward listens on; a forward is never reachable from another machine. */
const LOOPBACK = '127.0.0.1'

/** Tunables of the forwards, validated by the plugin `Config`. */
export interface ForwardSettings {
  /** Maximum simultaneous forwards of one Agent. */
  readonly maxForwards: number
  /** Maximum simultaneously open connections of one forward. */
  readonly maxConnections: number
  /** Executable inside the environment that runs the relay source. */
  readonly relayCommand: string
  /** Milliseconds a relay process may take to exit before it is terminated. */
  readonly relayGraceMs: number
}

/** What the model learns about one forward. */
export interface ForwardInfo {
  /** Port inside the environment. */
  readonly port: number
  /** URL that reaches it from the Host, for the Host browser pane. */
  readonly url: string
}

interface LiveForward {
  readonly info: ForwardInfo
  readonly close: () => Promise<void>
}

/**
 * Owns every forward of the plugin; disposing the plugin closes them all. A forward holds a placement lease on the
 * environment, so the tool closes an Agent's forwards before it applies a change that restarts the environment.
 * The listener binds the loopback address only and accepts any local connection without authentication.
 */
export class ForwardRegistry {
  private readonly forwards = new Map<Agent, Map<number, LiveForward>>()
  private readonly opening = new Map<Agent, Set<number>>()
  private readonly retired = new WeakSet<Agent>()
  private stopped = false

  /**
   * @param ctx - context that supplies the optional `mcpPlacement` provider.
   * @param settings - validated forward tunables.
   */
  constructor(private readonly ctx: Context, private readonly settings: ForwardSettings) {}

  /**
   * List the live forwards of an Agent.
   * @param agent - the Agent.
   * @returns its forwards ordered by port.
   */
  list(agent: Agent): readonly ForwardInfo[] {
    return [...this.forwards.get(agent)?.values() ?? []].map(forward => forward.info).sort((a, b) => a.port - b.port)
  }

  /**
   * Open a forward, or return the live one for the same port.
   * @param agent - the Agent whose bound environment runs the server.
   * @param port - TCP port inside the environment.
   * @param signal - cancels the open.
   * @returns the forward the Host can reach.
   * @throws Error when no placement provider is mounted, the Agent is at its forward limit, or the listener cannot start.
   */
  async open(agent: Agent, port: number, signal: AbortSignal): Promise<ForwardInfo> {
    const existing = this.forwards.get(agent)?.get(port)
    if (existing !== undefined) return existing.info
    const placement = this.ctx.get('mcpPlacement')
    const sshDirect = placement === undefined ? this.resolveSshDirectTarget(agent) : undefined
    if (placement === undefined && sshDirect === undefined) {
      throw new EnvironmentToolError('forward_port needs a placement provider; mount @moonweaveai/orsus-experimental-mcp-environment.')
    }
    const pending = this.opening.get(agent) ?? new Set<number>()
    this.opening.set(agent, pending)
    if (pending.has(port)) {
      throw new EnvironmentToolError(`forward_port for port ${port} is already opening; wait for that call to finish.`)
    }
    if ((this.forwards.get(agent)?.size ?? 0) + pending.size >= this.settings.maxForwards) {
      throw new EnvironmentToolError(`forward_port is limited to ${this.settings.maxForwards} forwards at a time; close one first.`)
    }
    pending.add(port)
    try {
      const target = placement !== undefined
        ? await placement.open({ owner: agent, serverName: `forward:${port}`, signal })
        : sshDirect as McpPlacementTarget
      const live = await this.listen(agent, port, target, signal)
      if (this.stopped || this.retired.has(agent)) {
        await live.close()
        throw new EnvironmentToolError('The forward was closed while it was opening because its Agent or the plugin ended.')
      }
      const forwards = this.forwards.get(agent) ?? new Map<number, LiveForward>()
      forwards.set(port, live)
      this.forwards.set(agent, forwards)
      return live.info
    } finally {
      pending.delete(port)
    }
  }

  /**
   * Build a direct placement target over an SSH-bound Agent's isolated subprocess provider when
   * `mcpPlacement` is not mounted, allowing TCP port forwarding directly through the SSH helper.
   */
  private resolveSshDirectTarget(agent: Agent): McpPlacementTarget | undefined {
    const binding = this.ctx.get('environmentBindings')?.current(agent)
    if (binding === undefined || binding.data.provider !== 'ssh') return undefined
    const presets: unknown = this.ctx.get('agentPresets' as string)
    if (typeof presets !== 'object' || presets === null || !('serviceFor' in presets) || typeof presets.serviceFor !== 'function') {
      return undefined
    }
    const serviceFor = presets.serviceFor as (target: Agent, name: string) => unknown
    const subprocess = serviceFor(agent, 'subprocess') as McpPlacementTarget['subprocess'] | undefined
    if (subprocess === undefined) return undefined
    const ended = Promise.withResolvers<void>()
    const offChanged = this.ctx.on('environment/changed', (sessionId) => {
      if (sessionId === agent.id) ended.resolve(undefined)
    })
    const offDisposed = this.ctx.on('agent/disposed', ({ agent: disposed }) => {
      if (disposed === agent) ended.resolve(undefined)
    })
    return {
      world: 'environment',
      subprocess,
      workspace: binding.data.workspacePath,
      closed: ended.promise,
      close: () => {
        offChanged()
        offDisposed()
        ended.resolve(undefined)
        return Promise.resolve()
      },
    }
  }

  /**
   * Close one forward.
   * @param agent - the Agent.
   * @param port - port inside the environment.
   * @returns whether a forward was open for that port.
   */
  async close(agent: Agent, port: number): Promise<boolean> {
    const live = this.forwards.get(agent)?.get(port)
    if (live === undefined) return false
    await live.close()
    return true
  }

  /**
   * Close every forward of an Agent, including one still opening, and refuse later opens for it.
   * Failures are logged because no caller awaits an Agent's disposal.
   * @param agent - the disposed Agent.
   * @returns resolution once every listener, relay, and placement target is released or its failure is logged.
   */
  async retire(agent: Agent): Promise<void> {
    this.retired.add(agent)
    try {
      await this.closeAgent(agent)
    } catch (error: unknown) {
      this.ctx.logger.warn(`environment tool: closing the forwards of Agent '${agent.id}' failed.`, error)
    }
  }

  /**
   * Close every forward of an Agent.
   * @param agent - the Agent.
   * @returns resolution once every listener, relay, and placement target is released.
   * @throws AggregateError when any forward could not release everything; every forward is still closed.
   */
  async closeAgent(agent: Agent): Promise<void> {
    const results = await Promise.allSettled([...this.forwards.get(agent)?.values() ?? []].map(live => live.close()))
    throwFailures(results, `Closing the forwards of Agent '${agent.id}' failed.`)
  }

  /**
   * Close every forward of every Agent and refuse later opens.
   * @returns resolution once everything is released.
   * @throws AggregateError when any forward could not release everything.
   */
  async closeAll(): Promise<void> {
    this.stopped = true
    const results = await Promise.allSettled([...this.forwards.keys()].map(agent => this.closeAgent(agent)))
    throwFailures(results, 'Closing the forwards failed.')
  }

  private async listen(agent: Agent, port: number, target: McpPlacementTarget, signal: AbortSignal): Promise<LiveForward> {
    const { maxConnections, relayCommand, relayGraceMs } = this.settings
    const tunnel = new RelayTunnel({
      runtime: target.subprocess, relayCommand, cwd: target.workspace, endpoint: { host: LOOPBACK, port },
      graceMs: relayGraceMs, maxConnections,
    })
    const clients = new Set<Socket>()
    const server = createServer((client) => {
      clients.add(client)
      client.once('close', () => { clients.delete(client) })
      this.relay(client, tunnel)
    })
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= (async () => {
      const forwards = this.forwards.get(agent)
      forwards?.delete(port)
      if (forwards?.size === 0) this.forwards.delete(agent)
      for (const client of clients) client.destroy()
      // Release all three resources even when one release fails.
      const failures: unknown[] = []
      for (const release of [() => closeServer(server), () => tunnel.close(), () => target.close()]) {
        try {
          await release()
        } catch (error: unknown) {
          failures.push(error)
        }
      }
      if (failures.length > 0) throw new AggregateError(failures, `Releasing the forward of port ${port} failed.`)
    })()
    try {
      await listening(server, signal)
    } catch (error) {
      try {
        await close()
      } catch (releaseError: unknown) {
        // The listener failure below is the reported cause; the release failure is logged.
        this.ctx.logger.warn(`environment tool: releasing the forward of port ${port} failed.`, releaseError)
      }
      throw error
    }
    // The placement ended on its own initiative: no caller awaits the close, so a failure is logged.
    const closeReporting = (): Promise<void> => close().catch((error: unknown) => {
      this.ctx.logger.warn(`environment tool: releasing the forward of port ${port} failed.`, error)
    })
    void target.closed.then(closeReporting, closeReporting)
    const { port: hostPort } = server.address() as AddressInfo
    return { info: { port, url: `http://${LOOPBACK}:${hostPort}` }, close }
  }

  private relay(client: Socket, tunnel: RelayTunnel): void {
    const controller = new AbortController()
    let relay: RelaySocket
    try {
      relay = tunnel.open(controller.signal)
    } catch (error: unknown) {
      // The tunnel refuses past its connection cap or after it closed; the browser sees a reset connection.
      this.ctx.logger.debug(`forward connection refused: ${String(error)}`)
      client.destroy()
      return
    }
    const end = (): void => {
      controller.abort()
      client.destroy()
      relay.destroy()
    }
    client.pipe(relay)
    relay.pipe(client)
    client.once('error', end)
    relay.once('error', end)
    client.once('close', end)
    relay.once('close', end)
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => { server.close(() => { resolve() }) })
}

function throwFailures(results: readonly PromiseSettledResult<void>[], message: string): void {
  const failures: unknown[] = []
  for (const result of results) {
    if (result.status === 'rejected') failures.push(result.reason)
  }
  if (failures.length > 0) throw new AggregateError(failures, message)
}

function listening(server: Server, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    server.once('error', reject)
    server.listen(0, LOOPBACK, () => {
      server.off('error', reject)
      resolve()
    })
  })
}
