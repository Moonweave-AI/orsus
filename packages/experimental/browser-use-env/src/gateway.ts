/**
 * Host loopback CDP endpoint of one Agent. HTTP discovery and WebSocket upgrades are served locally; each
 * WebSocket is bridged to the environment browser through relay processes and confined to the Agent's browser context.
 * @module
 */

import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { WebSocket as ClientSocket } from 'ws'
import { WebSocketServer } from 'ws'
import { parseCdpMessage, type CdpMessage } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import { CdpContextScope } from './cdp-scope.ts'
import type { EnvironmentBrowser } from './chromium.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { frameText } from './relay.ts'

function constantTimeEqual(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8')
  const actualBuf = Buffer.from(actual, 'utf8')
  if (expectedBuf.length !== actualBuf.length) return false
  return timingSafeEqual(expectedBuf, actualBuf)
}

/** The browser and context a connection is served from. */
export interface GatewayTarget {
  /** Running environment browser. */
  readonly browser: EnvironmentBrowser
  /** The Agent's browser context in that browser. */
  readonly contextId: string
}

/** Structured JSON error payload returned by {@link CdpGateway} on startup or upstream failures. */
export interface GatewayErrorPayload {
  /** Human-readable error summary including error code when available. */
  readonly error: string
  /** Stable failure code identifying the fault category. */
  readonly code: string
  /** Underlying diagnostic message and cause chain. */
  readonly detail: string
}

/** Inputs of one {@link CdpGateway}. */
export interface GatewayOptions {
  /** Host loopback port; `0` lets the system choose. */
  readonly port: number
  /** Unguessable path segment required for discovery and WebSocket upgrades. */
  readonly token: string
  /** Optional per-instance bearer secret required via `Authorization: Bearer <secret>` on HTTP and WebSocket requests. */
  readonly bearerSecret?: string | undefined
  /** Optional owning Agent identifier enforced by {@link CdpGateway.authorizeAgent}. */
  readonly agentId?: string | undefined
  /** Maximum simultaneous WebSocket connections, including upgrades waiting for the browser. */
  readonly maxConnections: number
  /** Largest message accepted from a client, in bytes. */
  readonly maxMessageBytes: number
  /**
   * Start the browser and context on first use, or reuse them.
   * @returns the browser and context to serve from.
   */
  readonly ready: () => Promise<GatewayTarget>
  /** Optional hook that invalidates a dead browser target so one retry can launch a fresh instance. */
  readonly recover?: (() => Promise<void>) | undefined
  /** Optional diagnostic logger called when discovery or WebSocket bridging fails. */
  readonly warn?: ((message: string, error?: unknown) => void) | undefined
}

/** Host loopback address of every gateway. */
const LOOPBACK = '127.0.0.1'

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=UTF-8', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

function formatUnknown(value: unknown): string {
  if (value instanceof Error) return value.message.trim()
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value)
    } catch (_unserializable) {
      // Circular or non-serializable thrown object falls back to empty detail.
      return ''
    }
  }
  return ''
}

function collectCauseChain(error: unknown): string[] {
  const chain: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = error instanceof Error ? error.cause : undefined
  while (current !== undefined && !seen.has(current) && chain.length < 4) {
    seen.add(current)
    const text = formatUnknown(current)
    if (text !== '' && !chain.includes(text)) chain.push(text)
    current = current instanceof Error ? current.cause : undefined
  }
  return chain
}

function failureOf(error: unknown): { status: number; body: GatewayErrorPayload } {
  const causes = collectCauseChain(error)
  if (error instanceof BrowserEnvironmentError) {
    const base = error.message.trim() || 'Browser environment operation failed.'
    const detail = causes.length > 0 ? `${base} (${causes.join(' -> ')})` : base
    return {
      status: 502,
      body: {
        error: `${error.code}: ${detail}`,
        code: error.code,
        detail,
      },
    }
  }
  if (error instanceof Error) {
    const rawCode = 'code' in error && typeof error.code === 'string' && error.code !== ''
      ? error.code
      : 'BROWSER_ENV_GATEWAY_ERROR'
    const base = error.message.trim() || 'The browser failed to start.'
    const detail = causes.length > 0 ? `${base} (${causes.join(' -> ')})` : base
    return {
      status: 502,
      body: {
        error: `${rawCode}: ${detail}`,
        code: rawCode,
        detail,
      },
    }
  }
  const detail = formatUnknown(error) || 'The browser failed to start.'
  return {
    status: 502,
    body: {
      error: `BROWSER_ENV_GATEWAY_ERROR: ${detail}`,
      code: 'BROWSER_ENV_GATEWAY_ERROR',
      detail,
    },
  }
}

/** A Host loopback endpoint that serves one Agent's context-scoped CDP connections. */
export class CdpGateway {
  private readonly connections = new Set<ClientSocket>()
  private readonly upgrading = new Set<Duplex>()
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

  /** Private HTTP URL clients attach to. */
  get endpoint(): string {
    return `http://${LOOPBACK}:${this.port}/${this.options.token}`
  }

  /** Per-instance bearer secret when header authentication is required, else `undefined`. */
  get bearerSecret(): string | undefined {
    return this.options.bearerSecret
  }

  /** Owning Agent identifier bound to this gateway, when configured. */
  get agentId(): string | undefined {
    return this.options.agentId
  }

  /**
   * Verify that a caller matches this gateway's bound Agent identity and secret credentials in constant time.
   * @param agentId - candidate Agent identifier.
   * @param token - candidate path token.
   * @param bearerSecret - candidate bearer secret when header authentication is enabled.
   * @returns `true` only when Agent identity, path token, and required bearer secret all match.
   */
  authorizeAgent(agentId: string, token: string, bearerSecret?: string): boolean {
    if (this.options.agentId !== undefined && this.options.agentId !== agentId) return false
    if (!constantTimeEqual(this.options.token, token)) return false
    if (this.options.bearerSecret !== undefined) {
      if (bearerSecret === undefined) return false
      return constantTimeEqual(this.options.bearerSecret, bearerSecret)
    }
    return true
  }

  /** Number of open client connections. */
  get openConnections(): number {
    return this.connections.size
  }

  /** Close every client connection; the listener keeps serving, and the next connection starts fresh. */
  terminateConnections(): void {
    for (const connection of this.connections) connection.terminate()
  }

  /** Cancel upgrades awaiting readiness and close clients of the previous binding. */
  invalidateConnections(): void {
    for (const socket of this.upgrading) socket.destroy()
    this.terminateConnections()
  }

  /**
   * Stop listening and close every connection.
   * @returns resolution once the listener has closed.
   */
  async close(): Promise<void> {
    this.invalidateConnections()
    this.sockets.close()
    const closed = new Promise<void>(resolve => this.server.close(() => { resolve() }))
    this.server.closeAllConnections()
    await closed
  }

  private allowedHost(request: IncomingMessage): boolean {
    const host = request.headers.host
    return host === `${LOOPBACK}:${this.port}` || host === `localhost:${this.port}` || host === `[::1]:${this.port}`
  }

  private authorizedBearer(request: IncomingMessage): boolean {
    if (this.options.bearerSecret === undefined) return true
    const header = request.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    return constantTimeEqual(this.options.bearerSecret, header.slice('Bearer '.length))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.allowedHost(request) || request.headers.origin !== undefined) { sendJson(response, 403, { error: 'host not allowed' }); return }
    if (!this.authorizedBearer(request)) { sendJson(response, 401, { error: 'unauthorized' }); return }
    const path = String(request.url).split('?')[0] ?? ''
    const versionPath = `/${this.options.token}/json/version`
    const matchesPath = constantTimeEqual(versionPath, path) || constantTimeEqual(`${versionPath}/`, path)
    if (request.method !== 'GET' || !matchesPath) { sendJson(response, 404, { error: 'not found' }); return }
    try {
      const version = await this.readVersionWithRecovery()
      response.setHeader('cache-control', 'no-store')
      sendJson(response, 200, {
        ...version.Browser === undefined ? {} : { Browser: version.Browser },
        ...version['Protocol-Version'] === undefined ? {} : { 'Protocol-Version': version['Protocol-Version'] },
        ...version['User-Agent'] === undefined ? {} : { 'User-Agent': version['User-Agent'] },
        webSocketDebuggerUrl: `ws://${LOOPBACK}:${this.port}/devtools/browser/${this.options.token}`,
      })
    } catch (error) {
      const { status, body } = failureOf(error)
      this.options.warn?.(`CDP gateway /json/version failed (${body.code}): ${body.detail}`, error)
      sendJson(response, status, body)
    }
  }

  private async readVersionWithRecovery(): Promise<Awaited<ReturnType<EnvironmentBrowser['readVersion']>>> {
    const { browser } = await this.options.ready()
    try {
      return await browser.readVersion()
    } catch (error) {
      if (this.options.recover === undefined) throw error
      this.options.warn?.('CDP gateway browser became unreachable during /json/version; recovering once.', error)
      await this.options.recover()
      const next = await this.options.ready()
      return await next.browser.readVersion()
    }
  }

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refuse = (status: string, jsonBody?: unknown): void => {
      if (jsonBody === undefined) {
        socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
        return
      }
      const text = JSON.stringify(jsonBody)
      socket.end(
        `HTTP/1.1 ${status}\r\ncontent-type: application/json; charset=UTF-8\r\nconnection: close\r\ncontent-length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
      )
    }
    // A client that resets the connection while the browser starts has nothing left to be told.
    socket.on('error', () => {})
    if (!this.allowedHost(request) || request.headers.origin !== undefined) { refuse('403 Forbidden'); return }
    if (!this.authorizedBearer(request)) { refuse('401 Unauthorized'); return }
    if (!constantTimeEqual(`/devtools/browser/${this.options.token}`, request.url ?? '')) { refuse('404 Not Found'); return }
    if (this.connections.size + this.upgrading.size >= this.options.maxConnections) { refuse('503 Service Unavailable'); return }
    this.upgrading.add(socket)
    socket.once('close', () => { this.upgrading.delete(socket) })
    try {
      const target = await this.options.ready()
      if (socket.destroyed) return
      this.sockets.handleUpgrade(request, socket, head, (client) => {
        try {
          this.bridge(client, target)
        } catch (error) {
          // A closed or saturated relay prevents this client from browsing.
          this.options.warn?.('CDP gateway failed to bridge client WebSocket to browser.', error)
          client.close(1011, 'Browser connection unavailable')
        }
      })
    } catch (error) {
      const { body } = failureOf(error)
      this.options.warn?.(`CDP gateway WebSocket upgrade failed (${body.code}): ${body.detail}`, error)
      if (!socket.destroyed) refuse('502 Bad Gateway', body)
    } finally {
      this.upgrading.delete(socket)
    }
  }

  private bridge(client: ClientSocket, target: GatewayTarget): void {
    this.connections.add(client)
    client.once('close', () => { this.connections.delete(client) })
    client.on('error', () => { client.terminate() })
    const upstream = target.browser.connect()
    const scope = new CdpContextScope(target.contextId)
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
      const message = isBinary ? undefined : parseCdpMessage(frameText(data), true)
      if (message === undefined) {
        client.close(1003, 'Invalid CDP request')
        return
      }
      try {
        const decision = scope.fromClient(message)
        if (decision.kind === 'forward') toBrowser(decision.message)
        else client.send(JSON.stringify(decision.message))
      } catch {
        end()
      }
    })
    upstream.on('message', (data, isBinary) => {
      const message = isBinary ? undefined : parseCdpMessage(frameText(data))
      if (message === undefined) { end(); return }
      try {
        const decision = scope.fromBrowser(message)
        for (const reply of decision.toBrowser) toBrowser(reply)
        if (decision.deliver !== undefined && client.readyState === client.OPEN) client.send(JSON.stringify(decision.deliver))
      } catch {
        end()
      }
    })
    client.once('close', () => { upstream.terminate() })
    upstream.once('close', () => { client.terminate() })
    upstream.on('error', end)
  }
}
