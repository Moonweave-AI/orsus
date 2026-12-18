/**
 * Per-tab Host loopback HTTP + WebSocket CDP relay (`127.0.0.1:0`) with cryptographic bearer authentication.
 * Serves `/json/version`, `/json/list`, and `/devtools/page/<targetId>` strictly scoped to one agent tab,
 * supporting either `Authorization: Bearer <secret>` headers or `/cdp/<secret>` path prefixes.
 * @module
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket as ClientSocket } from 'ws'
import type { ElectronTabBridge } from './bridge.ts'
import { CdpTabScope, parseCdpMessage, type CdpMessage } from './cdp-scope.ts'
import { AgentBrowserTabError } from './errors.ts'
import type { SitePolicy } from './policy.ts'
import { isTabAuthSensitiveInputCommand, type AuthSurfaceDetection } from './signin-handoff.ts'

const LOOPBACK = '127.0.0.1'
const CDP_TOKEN_PREFIX = '/cdp/'
const CDP_REFUSED_CODE = -32000

function constantTimeEqual(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8')
  const actualBuf = Buffer.from(actual, 'utf8')
  if (expectedBuf.length !== actualBuf.length) return false
  return timingSafeEqual(expectedBuf, actualBuf)
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=UTF-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  response.end(text)
}

function frameText(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

/** Inputs required to bind one {@link AgentTabCdpGateway}. */
export interface AgentTabGatewayOptions {
  /** Host loopback port; `0` lets the OS pick an ephemeral port. */
  readonly port: number
  /** Logical agent tab identifier. */
  readonly tabId: string
  /** Single CDP target identifier exposed by this gateway. */
  readonly targetId: string
  /** Isolated Electron session partition identifier of this tab. */
  readonly partition: string
  /** Initial URL of the opened tab. */
  readonly initialUrl: string
  /** Initial title of the opened tab. */
  readonly initialTitle: string
  /** When `true`, require cryptographic bearer auth via header or `/cdp/<secret>` path token. */
  readonly requireBearerAuth: boolean
  /** Optional explicit bearer secret; generated with 256 bits of CSPRNG entropy when omitted and `requireBearerAuth` is `true`. */
  readonly bearerSecret?: string | undefined
  /** Maximum simultaneous WebSocket connections. */
  readonly maxConnections: number
  /** Largest incoming CDP WebSocket frame accepted, in bytes. */
  readonly maxMessageBytes: number
  /** Milliseconds one bridged CDP command may wait before aborting. */
  readonly commandTimeoutMs: number
  /** Site navigation policy enforced on `Page.navigate`. */
  readonly sitePolicy: SitePolicy
  /** Optional authenticated Orsus Host loopback URL that may never be navigated to. */
  readonly hostLoopbackUrl?: string | undefined
  /** Bridge relaying permitted CDP commands and events to Electron main. */
  readonly bridge: ElectronTabBridge
  /**
   * Optional pre-input hook invoked before forwarding `Input.*` typing or value-setting commands.
   * When it returns a positive detection, the CDP command is refused without logging typed text.
   */
  readonly beforeAuthSensitiveInput?: ((method: string, signal: AbortSignal) => Promise<AuthSurfaceDetection | undefined>) | undefined
  /** Optional diagnostic logger. */
  readonly warn?: ((message: string, error?: unknown) => void) | undefined
}

interface AuthResult {
  readonly ok: boolean
  readonly strippedPath: string
  readonly pathPrefix: string
}

/** Loopback HTTP and WebSocket CDP relay bound exclusively to one agent browser tab. */
export class AgentTabCdpGateway {
  /** Bound loopback TCP port serving HTTP discovery and DevTools WebSockets. */
  readonly port: number
  /** Owning Electron tab identifier. */
  readonly tabId: string
  /** Single CDP page target identifier served by this gateway. */
  readonly targetId: string
  /** Isolated Electron session partition backing this tab. */
  readonly partition: string
  /** Per-session bearer secret required for HTTP and WebSocket connections, when enabled. */
  readonly bearerSecret: string | undefined
  private readonly connections = new Set<ClientSocket>()
  private readonly scopes = new Set<CdpTabScope>()
  private readonly cleanups = new Set<() => void>()
  private readonly sockets: WebSocketServer
  private readonly abortAll = new AbortController()
  private latestUrl: string
  private latestTitle: string
  private lockedReason: string | undefined
  private closed = false

  private constructor(
    private readonly server: Server,
    private readonly options: AgentTabGatewayOptions,
    port: number,
    bearerSecret: string | undefined,
  ) {
    this.port = port
    this.tabId = options.tabId
    this.targetId = options.targetId
    this.partition = options.partition
    this.bearerSecret = bearerSecret
    this.latestUrl = options.initialUrl
    this.latestTitle = options.initialTitle
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxMessageBytes,
      perMessageDeflate: false,
    })
    server.on('request', (request, response) => { this.handleHttp(request, response) })
    server.on('upgrade', (request, socket, head) => { this.handleUpgrade(request, socket, head) })
  }

  /**
   * Bind a loopback listener for one agent browser tab.
   * @param options - Listener settings, tab identity, auth requirement, and bridge.
   * @returns Listening {@link AgentTabCdpGateway}.
   * @throws AgentBrowserTabError `AGENT_TAB_LISTEN` when the loopback port cannot be bound.
   */
  static async listen(options: AgentTabGatewayOptions): Promise<AgentTabCdpGateway> {
    const bearerSecret = options.requireBearerAuth
      ? (options.bearerSecret ?? randomBytes(32).toString('hex'))
      : undefined
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        reject(new AgentBrowserTabError(
          `Agent browser tab CDP relay could not listen on 127.0.0.1:${options.port}: ${error.message}`,
          'AGENT_TAB_LISTEN',
          { cause: error },
        ))
      })
      server.listen({ host: LOOPBACK, port: options.port }, resolve)
    })
    const address = server.address()
    /* v8 ignore next 3 -- a TCP listener always exposes an AddressInfo object */
    if (address === null || typeof address === 'string') {
      throw new AgentBrowserTabError('Agent browser tab CDP relay has no TCP address.', 'AGENT_TAB_LISTEN')
    }
    return new AgentTabCdpGateway(server, options, address.port, bearerSecret)
  }

  /** Base HTTP loopback endpoint (pair with `Authorization: Bearer <bearerSecret>`). */
  get endpoint(): string {
    return `http://${LOOPBACK}:${this.port}`
  }

  /** Token-prefixed HTTP loopback endpoint for URL-only clients such as Playwright MCP (`--cdp-endpoint`). */
  get tokenizedEndpoint(): string {
    return this.bearerSecret === undefined
      ? this.endpoint
      : `http://${LOOPBACK}:${this.port}${CDP_TOKEN_PREFIX}${this.bearerSecret}`
  }

  /** Direct page-scoped WebSocket debugger URL (pair with `Authorization: Bearer <bearerSecret>`). */
  get wsEndpoint(): string {
    return `ws://${LOOPBACK}:${this.port}/devtools/page/${this.targetId}`
  }

  /** Token-prefixed page-scoped WebSocket debugger URL. */
  get tokenizedWsEndpoint(): string {
    return this.bearerSecret === undefined
      ? this.wsEndpoint
      : `ws://${LOOPBACK}:${this.port}${CDP_TOKEN_PREFIX}${this.bearerSecret}/devtools/page/${this.targetId}`
  }

  /** Number of currently open CDP WebSocket client connections. */
  get openConnections(): number {
    return this.connections.size
  }

  /** Latest tracked page URL of this tab. */
  get url(): string {
    return this.latestUrl
  }

  /**
   * Publish the latest navigation to every client attached to the tab.
   * @param url - Main page URL observed independently of the agent CDP client.
   * @param title - Document title when the browser history supplies one.
   */
  updatePage(url: string, title?: string): void {
    if (title !== undefined || url !== this.latestUrl) this.latestTitle = title ?? ''
    this.latestUrl = url
    for (const scope of this.scopes) scope.updatePage(url, this.latestTitle)
  }

  /** Latest tracked document title of this tab. */
  get title(): string {
    return this.latestTitle
  }

  /** Whether agent CDP input and script mutations are locked out for human takeover. */
  get inputLocked(): boolean {
    return this.lockedReason !== undefined
  }

  /**
   * Lock or unlock agent CDP input across all active and future connections on this tab.
   * @param locked - `true` during human sign-in takeover, `false` once control returns.
   * @param reason - Optional non-sensitive reason label (`'signin'` or `'manual'`).
   */
  setInputLocked(locked: boolean, reason = 'signin'): void {
    this.lockedReason = locked ? reason : undefined
    for (const scope of this.scopes) {
      scope.setInputLocked(locked, reason)
    }
  }

  /**
   * Stop listening, abort in-flight bridged CDP commands, and terminate all WebSocket connections. Idempotent.
   * @returns Resolution once the loopback listener has closed.
   */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.abortAll.abort(new AgentBrowserTabError('Agent browser tab CDP gateway is closing.', 'AGENT_TAB_CLOSED'))
    for (const connection of [...this.connections]) connection.terminate()
    this.connections.clear()
    for (const cleanup of [...this.cleanups]) cleanup()
    this.cleanups.clear()
    this.sockets.close()
    const closed = new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
    this.server.closeAllConnections()
    await closed
  }

  private allowedHost(request: IncomingMessage): boolean {
    const host = request.headers.host
    return host === `${LOOPBACK}:${this.port}`
      || host === `localhost:${this.port}`
      || host === `[::1]:${this.port}`
  }

  private authenticate(request: IncomingMessage): AuthResult {
    const rawPath = (request.url ?? '/').split('?')[0] ?? '/'
    const expected = this.bearerSecret
    if (expected === undefined) {
      return { ok: true, strippedPath: rawPath, pathPrefix: '' }
    }
    const header = request.headers.authorization
    const headerOk = typeof header === 'string' && header.startsWith('Bearer ')
      && constantTimeEqual(expected, header.slice('Bearer '.length))

    if (rawPath.startsWith(CDP_TOKEN_PREFIX)) {
      const rest = rawPath.slice(CDP_TOKEN_PREFIX.length)
      const slashIdx = rest.indexOf('/')
      const candidateToken = slashIdx === -1 ? rest : rest.slice(0, slashIdx)
      const trailingPath = slashIdx === -1 ? '/' : rest.slice(slashIdx)
      const pathOk = candidateToken.length > 0 && constantTimeEqual(expected, candidateToken)
      if (pathOk) {
        return { ok: true, strippedPath: trailingPath, pathPrefix: `${CDP_TOKEN_PREFIX}${expected}` }
      }
      // A wrong path token is rejected even if a header was also absent or mismatched.
      return { ok: false, strippedPath: rawPath, pathPrefix: '' }
    }

    if (headerOk) {
      return { ok: true, strippedPath: rawPath, pathPrefix: '' }
    }
    return { ok: false, strippedPath: rawPath, pathPrefix: '' }
  }

  private handleHttp(request: IncomingMessage, response: ServerResponse): void {
    if (!this.allowedHost(request) || request.headers.origin !== undefined) {
      sendJson(response, 403, { error: 'host or origin not allowed' })
      return
    }
    const auth = this.authenticate(request)
    if (!auth.ok) {
      sendJson(response, 401, { error: 'unauthorized' })
      return
    }
    if (request.method !== 'GET') {
      sendJson(response, 404, { error: 'not found' })
      return
    }
    const wsUrl = `ws://${LOOPBACK}:${this.port}${auth.pathPrefix}/devtools/page/${this.targetId}`
    if (auth.strippedPath === '/json/version' || auth.strippedPath === '/json/version/') {
      sendJson(response, 200, {
        Browser: 'Orsus-Electron-Tab/1.0',
        'Protocol-Version': '1.3',
        'User-Agent': 'Orsus-Agent-Tab',
        'V8-Version': '',
        'WebKit-Version': '',
        webSocketDebuggerUrl: wsUrl,
      })
      return
    }
    if (auth.strippedPath === '/json/list' || auth.strippedPath === '/json/list/'
      || auth.strippedPath === '/json' || auth.strippedPath === '/json/') {
      sendJson(response, 200, [{
        id: this.targetId,
        type: 'page',
        title: this.latestTitle,
        url: this.latestUrl,
        description: '',
        devtoolsFrontendUrl: '',
        webSocketDebuggerUrl: wsUrl,
      }])
      return
    }
    sendJson(response, 404, { error: 'not found' })
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: string): void => {
      socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
    }
    socket.on('error', () => {
      // Client reset during handshake leaves nothing to report.
    })
    if (!this.allowedHost(request) || request.headers.origin !== undefined) {
      refuse('403 Forbidden')
      return
    }
    const auth = this.authenticate(request)
    if (!auth.ok) {
      refuse('401 Unauthorized')
      return
    }
    const expectedWsPath = `/devtools/page/${this.targetId}`
    if (!constantTimeEqual(expectedWsPath, auth.strippedPath)) {
      refuse('404 Not Found')
      return
    }
    if (this.connections.size >= this.options.maxConnections) {
      refuse('503 Service Unavailable')
      return
    }
    this.sockets.handleUpgrade(request, socket, head, (client) => {
      this.attachClient(client)
    })
  }

  private attachClient(client: ClientSocket): void {
    this.connections.add(client)
    const connectionAbort = new AbortController()
    const scope = new CdpTabScope({
      tabId: this.tabId,
      targetId: this.targetId,
      browserContextId: this.partition,
      initialUrl: this.latestUrl,
      initialTitle: this.latestTitle,
      sitePolicy: this.options.sitePolicy,
      hostLoopbackUrl: this.options.hostLoopbackUrl,
    })
    if (this.lockedReason !== undefined) {
      scope.setInputLocked(true, this.lockedReason)
    }
    this.scopes.add(scope)

    const send = (message: CdpMessage): void => {
      if (client.readyState === client.OPEN) {
        client.send(JSON.stringify(message))
      }
    }

    const unsubscribeEvents = this.options.bridge.onCdpEvent(this.tabId, (event) => {
      if (this.inputLocked || event.method === 'Page.screencastFrame') return
      const delivered = scope.fromBridgeEvent(event)
      this.latestUrl = scope.url
      this.latestTitle = scope.title
      if (delivered !== undefined) send(delivered)
    })

    const cleanup = (): void => {
      this.cleanups.delete(cleanup)
      this.connections.delete(client)
      this.scopes.delete(scope)
      connectionAbort.abort(new AgentBrowserTabError('CDP client disconnected.', 'AGENT_TAB_CLOSED'))
      unsubscribeEvents()
    }
    this.cleanups.add(cleanup)
    client.once('close', cleanup)
    client.on('error', () => { client.terminate() })

    client.on('message', (data, isBinary) => {
      const parsed = isBinary ? undefined : parseCdpMessage(frameText(data), true)
      if (parsed === undefined) {
        client.close(1003, 'Invalid CDP request')
        return
      }
      const decision = scope.fromClient(parsed)
      if (decision.kind === 'reply') {
        send(decision.message)
        if (decision.events !== undefined) {
          for (const event of decision.events) send(event)
        }
        return
      }
      const signal = AbortSignal.any([
        this.abortAll.signal,
        connectionAbort.signal,
        AbortSignal.timeout(this.options.commandTimeoutMs),
      ])
      const forward = async (): Promise<Record<string, unknown>> => {
        if (this.options.beforeAuthSensitiveInput !== undefined
          && isTabAuthSensitiveInputCommand(decision.method, decision.params)) {
          const detected = await this.options.beforeAuthSensitiveInput(decision.method, signal)
          signal.throwIfAborted()
          if (this.inputLocked && !detected?.detected) {
            throw new AgentBrowserTabError('Agent input paused for sign-in.', 'AGENT_TAB_TAKEOVER_ACTIVE')
          }
          if (detected?.detected === true) {
            const origin = detected.siteOrigin ?? 'this site'
            const kind = detected.kind ?? 'password'
            throw new AgentBrowserTabError(
              `AGENT_TAB_SIGNIN_REQUIRED: Sign-in (${kind}) detected on ${origin}; agent input paused for human handoff.`,
              'AGENT_TAB_SIGNIN_REQUIRED',
            )
          }
        }
        return await this.options.bridge.sendCdpCommand(
          this.tabId,
          decision.method,
          decision.params,
          decision.sessionId,
          signal,
        )
      }
      void forward()
        .then(
          (result) => {
            const response = scope.fromBridgeResponse(decision.id, { ok: true, result })
            this.latestUrl = scope.url
            this.latestTitle = scope.title
            if (response !== undefined) send(response)
          },
          (error: unknown) => {
            const message = error instanceof Error ? error.message : String(error)
            const response = scope.fromBridgeResponse(decision.id, {
              ok: false,
              error: { code: CDP_REFUSED_CODE, message },
            })
            if (response !== undefined) send(response)
          },
        )
    })
  }
}
