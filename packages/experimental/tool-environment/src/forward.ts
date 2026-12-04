/**
 * Port forwards from the Host to a dev server inside an Agent's bound environment. Each forward owns one loopback
 * listener on the Host, one placement target, and a relay tunnel that starts one relay process in the environment
 * per accepted connection.
 * @module @moonweaveai/dsh-experimental-tool-environment/forward
 */

import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type { McpPlacementTarget } from '@moonweaveai/dsh-mcp-client'
import { RelayTunnel, type RelaySocket } from '@moonweaveai/dsh-mcp-client/src/relay.ts'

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

/** Owns every forward of the plugin; disposing the plugin closes them all. */
export class ForwardRegistry {
  private readonly forwards = new Map<Agent, Map<number, LiveForward>>()
  private readonly opening = new Map<Agent, Set<number>>()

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
    if (placement === undefined) {
      throw new Error('forward_port needs a placement provider; mount @moonweaveai/dsh-experimental-mcp-environment.')
    }
    const pending = this.opening.get(agent) ?? new Set<number>()
    this.opening.set(agent, pending)
    if (pending.has(port) || (this.forwards.get(agent)?.size ?? 0) + pending.size >= this.settings.maxForwards) {
      throw new Error(`forward_port is limited to ${this.settings.maxForwards} forwards at a time; close one first.`)
    }
    pending.add(port)
    try {
      const target = await placement.open({ owner: agent, serverName: `forward:${port}`, signal })
      const live = await this.listen(agent, port, target, signal)
      const forwards = this.forwards.get(agent) ?? new Map<number, LiveForward>()
      forwards.set(port, live)
      this.forwards.set(agent, forwards)
      return live.info
    } finally {
      pending.delete(port)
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
   * Close every forward of an Agent.
   * @param agent - the Agent.
   * @returns resolution once every listener, relay, and placement target is released.
   */
  async closeAgent(agent: Agent): Promise<void> {
    await Promise.all([...this.forwards.get(agent)?.values() ?? []].map(live => live.close()))
  }

  /**
   * Close every forward of every Agent.
   * @returns resolution once everything is released.
   */
  async closeAll(): Promise<void> {
    await Promise.all([...this.forwards.keys()].map(agent => this.closeAgent(agent)))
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
      try {
        await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
        await tunnel.close()
      } finally {
        await target.close()
      }
    })()
    try {
      await listening(server, signal)
    } catch (error) {
      await close()
      throw error
    }
    void target.closed.then(close, close)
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
