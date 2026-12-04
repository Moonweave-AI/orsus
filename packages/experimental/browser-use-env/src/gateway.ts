/**
 * Host loopback CDP endpoint of one Agent. HTTP discovery and WebSocket upgrades are served locally; each
 * WebSocket is bridged to the environment browser through relay processes and confined to the Agent's browser context.
 * @module
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket as ClientSocket } from 'ws'
import { WebSocketServer } from 'ws'
import { CdpContextScope, type CdpMessage } from './cdp-scope.ts'
import type { EnvironmentBrowser } from './chromium.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { frameText } from './relay.ts'

/** The browser and context a connection is served from. */
export interface GatewayTarget {
  /** Running environment browser. */
  readonly browser: EnvironmentBrowser
  /** The Agent's browser context in that browser. */
  readonly contextId: string
}

/** Inputs of one {@link CdpGateway}. */
export interface GatewayOptions {
  /** Host loopback port; `0` lets the system choose. */
  readonly port: number
  /** Unguessable path segment of the WebSocket URL. */
  readonly token: string
  /** Maximum simultaneous WebSocket connections. */
  readonly maxConnections: number
  /** Largest message accepted from a client, in bytes. */
  readonly maxMessageBytes: number
  /**
   * Start the browser and context on first use, or reuse them.
   * @returns the browser and context to serve from.
   */
  readonly ready: () => Promise<GatewayTarget>
}

/** Loopback address; a protocol constant, never a tunable: the endpoint carries no authentication of its own. */
const LOOPBACK = '127.0.0.1'

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

function failureOf(error: unknown): { status: number; body: { error: string } } {
  return { status: 502, body: { error: error instanceof BrowserEnvironmentError ? `${error.code}: ${error.message}` : 'The browser is not available.' } }
}

/** A Host loopback endpoint that serves one Agent's context-scoped CDP connections. */
export class CdpGateway {
  private readonly connections = new Set<ClientSocket>()
  private readonly sockets: WebSocketServer

  private constructor(private readonly server: Server, private readonly options: GatewayOptions, readonly port: number) {
    this.sockets = new WebSocketServer({ noServer: true, maxPayload: options.maxMessageBytes, perMessageDeflate: false })
    server.on('request', (request, response) => { void this.handle(request, response) })
    server.on('upgrade', (request, socket, head) => { void this.upgrade(request, socket, head) })
  }

  /**
   * Bind the loopback listener.
   * @param options - port, token, limits, and the readiness callback.
   * @returns the listening gateway.
   * @throws BrowserEnvironmentError `BROWSER_ENV_LISTEN` when the port cannot be bound.
   */
  static async listen(options: GatewayOptions): Promise<CdpGateway> {
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        reject(new BrowserEnvironmentError(`The browser endpoint could not listen on port ${options.port}: ${error.message}`, 'BROWSER_ENV_LISTEN', { cause: error }))
      })
      server.listen({ host: LOOPBACK, port: options.port }, resolve)
    })
    const address = server.address()
    /* v8 ignore next -- a TCP listener always reports an address object */
    if (address === null || typeof address === 'string') throw new BrowserEnvironmentError('The browser endpoint has no TCP address.', 'BROWSER_ENV_LISTEN')
    return new CdpGateway(server, options, address.port)
  }

  /** HTTP URL clients attach to. */
  get endpoint(): string {
    return `http://${LOOPBACK}:${this.port}`
  }

  /** Number of open client connections. */
  get openConnections(): number {
    return this.connections.size
  }

  /** Close every client connection; the listener keeps serving, and the next connection starts fresh. */
  terminateConnections(): void {
    for (const connection of this.connections) connection.terminate()
  }

  /**
   * Stop listening and close every connection.
   * @returns resolution once the listener has closed.
   */
  async close(): Promise<void> {
    this.terminateConnections()
    this.sockets.close()
    const closed = new Promise<void>(resolve => this.server.close(() => { resolve() }))
    this.server.closeAllConnections()
    await closed
  }

  private allowedHost(request: IncomingMessage): boolean {
    const host = request.headers.host
    return host === `${LOOPBACK}:${this.port}` || host === `localhost:${this.port}` || host === `[::1]:${this.port}`
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.allowedHost(request)) {  sendJson(response, 403, { error: 'host not allowed' }); return }
    const path = String(request.url).split('?')[0]
    if (request.method !== 'GET' || (path !== '/json/version' && path !== '/json/version/')) {  sendJson(response, 404, { error: 'not found' }); return }
    try {
      const { browser } = await this.options.ready()
      const version = await browser.readVersion()
      sendJson(response, 200, {
        ...version.Browser === undefined ? {} : { Browser: version.Browser },
        ...version['Protocol-Version'] === undefined ? {} : { 'Protocol-Version': version['Protocol-Version'] },
        ...version['User-Agent'] === undefined ? {} : { 'User-Agent': version['User-Agent'] },
        webSocketDebuggerUrl: `ws://${LOOPBACK}:${this.port}/devtools/browser/${this.options.token}`,
      })
    } catch (error) {
      const { status, body } = failureOf(error)
      sendJson(response, status, body)
    }
  }

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refuse = (status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`) }
    // A client that resets the connection while the browser starts has nothing left to be told.
    socket.on('error', () => {})
    if (!this.allowedHost(request) || request.headers.origin !== undefined) {  refuse('403 Forbidden'); return }
    if (request.url !== `/devtools/browser/${this.options.token}`) {  refuse('404 Not Found'); return }
    if (this.connections.size >= this.options.maxConnections) {  refuse('503 Service Unavailable'); return }
    let target: GatewayTarget
    try {
      target = await this.options.ready()
    } catch {
      // The failure is already recorded by the readiness owner; the client sees only the refused upgrade.
      refuse('502 Bad Gateway'); return
    }
    this.sockets.handleUpgrade(request, socket, head, (client) => { this.bridge(client, target) })
  }

  private bridge(client: ClientSocket, target: GatewayTarget): void {
    this.connections.add(client)
    const scope = new CdpContextScope(target.contextId)
    const upstream = target.browser.connect()
    const backlog: string[] = []
    let upstreamOpen = false
    const toBrowser = (message: CdpMessage): void => {
      const text = JSON.stringify(message)
      if (upstreamOpen) upstream.send(text)
      else backlog.push(text)
    }
    const end = (): void => { client.terminate(); upstream.terminate() }
    upstream.once('open', () => {
      upstreamOpen = true
      for (const text of backlog.splice(0)) upstream.send(text)
    })
    client.on('message', (data, isBinary) => {
      let message: CdpMessage
      try {
        if (isBinary) throw new Error('binary message')
        message = JSON.parse(frameText(data)) as CdpMessage
      } catch {
        // A frame that is not a JSON message cannot be answered; the connection ends.
        client.close(1003, 'JSON text frames only')
        return
      }
      const decision = scope.fromClient(message)
      if (decision.kind === 'forward') toBrowser(decision.message)
      else client.send(JSON.stringify(decision.message))
    })
    upstream.on('message', (data) => {
      let message: CdpMessage
      try {
        message = JSON.parse(frameText(data)) as CdpMessage
      } catch {
        // The browser spoke something other than CDP JSON; nothing downstream can use it.
        end()
        return
      }
      const decision = scope.fromBrowser(message)
      for (const reply of decision.toBrowser) toBrowser(reply)
      if (decision.deliver !== undefined && client.readyState === client.OPEN) client.send(JSON.stringify(decision.deliver))
    })
    client.once('close', () => { this.connections.delete(client); upstream.terminate() })
    upstream.once('close', () => { client.terminate() })
    client.on('error', end)
    upstream.on('error', end)
  }
}
