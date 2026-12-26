/** A DevTools endpoint on loopback: `/json/version` plus a WebSocket that answers CDP requests and emits events on demand. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

/** One request the client sent. */
export interface CdpCall {
  readonly id: number
  readonly method: string
  readonly params: Record<string, unknown>
  readonly sessionId: string | undefined
}

/** Controllable fake browser. */
export class FakeCdpBrowser {
  readonly calls: CdpCall[] = []
  /** Methods answered with a CDP error. */
  readonly refuse = new Set<string>()
  /** Results by method; other methods answer with an empty one. */
  readonly results = new Map<string, Record<string, unknown>>()
  /** Methods never answered. */
  readonly ignore = new Set<string>()
  /** Methods answered without a result member. */
  readonly bare = new Set<string>()
  /** Methods whose replies wait until `releaseHeld`. */
  readonly hold = new Set<string>()
  private readonly held: Array<() => void> = []
  /** Pages announced on `Target.setDiscoverTargets`. */
  readonly pages: string[] = []
  versionStatus = 200
  versionBody: unknown
  /** Optional bearer secret required on both `/json/version` and WebSocket upgrade. */
  requiredBearerSecret: string | undefined
  private readonly server: Server
  private readonly sockets = new Set<WebSocket>()
  private port = 0

  private constructor() {
    this.server = createServer((request, response) => {
      if (this.requiredBearerSecret !== undefined && request.headers.authorization !== `Bearer ${this.requiredBearerSecret}`) {
        response.writeHead(401, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      if (request.url !== '/json/version') { response.writeHead(404).end(); return }
      response.writeHead(this.versionStatus, { 'content-type': 'application/json' })
      response.end(JSON.stringify(this.versionBody ?? { webSocketDebuggerUrl: `ws://127.0.0.1:${this.port}/devtools/browser/x` }))
    })
    const wss = new WebSocketServer({ noServer: true })
    this.server.on('upgrade', (request, socket, head) => {
      if (this.requiredBearerSecret !== undefined && request.headers.authorization !== `Bearer ${this.requiredBearerSecret}`) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
        return
      }
      wss.handleUpgrade(request, socket, head, (ws) => { wss.emit('connection', ws, request) })
    })
    wss.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => { this.sockets.delete(socket) })
      socket.on('message', (data) => { this.handle(socket, (data as Buffer).toString('utf8')) })
    })
  }

  /**
   * Start the fake on a free loopback port.
   * @returns the running fake.
   */
  static async start(): Promise<FakeCdpBrowser> {
    const browser = new FakeCdpBrowser()
    await new Promise<void>((resolve) => { browser.server.listen(0, '127.0.0.1', resolve) })
    browser.port = (browser.server.address() as AddressInfo).port
    return browser
  }

  get endpoint(): string { return `http://127.0.0.1:${this.port}` }

  /** Number of open client sockets. */
  get open(): number { return this.sockets.size }

  /**
   * Methods the client sent, in order.
   * @param method - filter, or every method when omitted.
   * @returns matching calls.
   */
  sent(method?: string): CdpCall[] { return this.calls.filter(call => method === undefined || call.method === method) }

  /**
   * Emit a CDP event to every client.
   * @param method - event name.
   * @param params - event parameters.
   * @param sessionId - flat session the event belongs to.
   */
  emit(method: string, params: Record<string, unknown>, sessionId?: string): void {
    this.broadcast(JSON.stringify({ method, params, ...sessionId === undefined ? {} : { sessionId } }))
  }

  /**
   * Send raw text to every client.
   * @param text - the text.
   */
  broadcast(text: string): void { for (const socket of this.sockets) socket.send(text) }

  /** Announce a page target. */
  createPage(targetId: string, type = 'page'): void { this.emit('Target.targetCreated', { targetInfo: { targetId, type } }) }

  /** Remove a page target. */
  destroyPage(targetId: string): void { this.emit('Target.targetDestroyed', { targetId }) }

  /** Send one screencast frame of a session. */
  frame(sessionId: string, data = 'AAAA', width = 800, height = 600, frameId = 1): void {
    this.emit('Page.screencastFrame', { data, sessionId: frameId, metadata: { deviceWidth: width, deviceHeight: height } }, sessionId)
  }

  /** Send the replies held back so far, in order. */
  releaseHeld(): void { for (const reply of this.held.splice(0)) reply() }

  /** Close every client socket from the browser side. */
  dropClients(): void { for (const socket of this.sockets) socket.close() }

  /** Stop the server and its sockets. */
  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.terminate()
    await new Promise<void>((resolve) => { this.server.close(() => { resolve() }) })
  }

  private handle(socket: WebSocket, text: string): void {
    const request = JSON.parse(text) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string }
    this.calls.push({ id: request.id, method: request.method, params: request.params ?? {}, sessionId: request.sessionId })
    if (this.ignore.has(request.method)) return
    if (this.refuse.has(request.method)) {
      socket.send(JSON.stringify({ id: request.id, error: { message: `${request.method} refused` } }))
      return
    }
    const targetId = request.params?.targetId
    const result = request.method === 'Target.attachToTarget' && typeof targetId === 'string'
      ? { sessionId: `S-${targetId}` }
      : this.results.get(request.method) ?? {}
    const body = this.bare.has(request.method) ? { id: request.id } : { id: request.id, result }
    const reply = (): void => { socket.send(JSON.stringify(body)) }
    if (this.hold.has(request.method)) this.held.push(reply)
    else reply()
    if (request.method === 'Target.setDiscoverTargets') for (const page of this.pages) this.createPage(page)
  }
}
