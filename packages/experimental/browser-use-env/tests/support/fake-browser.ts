/** A fake Chromium debugging interface: HTTP discovery and a browser-level CDP WebSocket with per-context cookies. */
import { createServer, type Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'

interface Message { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string }

/** A browser the tests start on an ephemeral loopback port. */
export class FakeBrowser {
  readonly contexts = new Set<string>()
  readonly cookies = new Map<string, Array<Record<string, unknown>>>()
  readonly targets = new Map<string, { targetId: string; browserContextId: string; type: string; url: string }>()
  readonly requests: Message[] = []
  readonly clients = new Set<WebSocket>()
  versionOverride: object | undefined
  rawVersion: string | undefined
  /** Send an incomplete discovery response until the relay closes. */
  stallVersion = false
  contextless = false
  /** Number of `/json/version` requests answered with a document. */
  versionRequests = 0
  readonly failMethods = new Set<string>()
  readonly noResult = new Set<string>()
  /** Raw reply bodies by method, sent in place of the usual answer. */
  readonly replies = new Map<string, object>()
  readonly ignored = new Set<string>()
  readonly dropMethods = new Set<string>()
  /** Hold the reply after Chromium creates a context. */
  contextCreated?: (contextId: string) => Promise<void>
  autoAttach: { waitForDebuggerOnStart: boolean } | undefined
  resumed: string[] = []
  detached: string[] = []
  /** Number of `/json/version` answers to refuse before succeeding. */
  refuse = 0
  private sequence = 0
  private readonly server: Server
  private readonly sockets = new WebSocketServer({ noServer: true })
  port = 0

  constructor() {
    this.server = createServer((request, response) => {
      if (request.url === '/json/version' && this.refuse > 0) { this.refuse -= 1; response.writeHead(503); response.end(); return }
      if (request.url !== '/json/version') { response.writeHead(404); response.end(); return }
      this.versionRequests += 1
      response.writeHead(200, { 'content-type': 'application/json' })
      if (this.stallVersion) { response.write('{'); return }
      if (this.rawVersion !== undefined) { response.end(this.rawVersion); return }
      response.end(JSON.stringify(this.versionOverride ?? {
        Browser: 'FakeChrome/1.0', 'Protocol-Version': '1.3', 'User-Agent': 'fake',
        webSocketDebuggerUrl: `ws://${request.headers.host}/devtools/browser/fake`,
      }))
    })
    this.server.on('upgrade', (request, socket, head) => {
      this.sockets.handleUpgrade(request, socket, head, (ws) => { this.attach(ws) })
    })
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen({ host: '127.0.0.1', port: 0 }, () => { this.server.off('error', reject); resolve() })
    })
    this.port = (this.server.address() as { port: number }).port
    return this.port
  }

  async close(): Promise<void> {
    for (const client of this.clients) client.terminate()
    this.sockets.close()
    this.server.closeAllConnections()
    await new Promise<void>(resolve => this.server.close(() => { resolve() }))
  }

  /** Emit an event to every client as the browser would. */
  emit(method: string, params: Record<string, unknown>, sessionId?: string): void {
    for (const client of this.clients) client.send(JSON.stringify({ method, params, ...sessionId === undefined ? {} : { sessionId } }))
  }

  /** Create a page in a context and announce it as the browser does. */
  openPage(browserContextId: string, url = 'about:blank'): string {
    const targetId = `target-${++this.sequence}`
    const info = { targetId, browserContextId, type: 'page', url }
    this.targets.set(targetId, info)
    this.emit('Target.targetCreated', { targetInfo: info })
    if (this.autoAttach !== undefined) {
      this.emit('Target.attachedToTarget', { sessionId: `session-${targetId}`, targetInfo: info, waitingForDebugger: this.autoAttach.waitForDebuggerOnStart })
    }
    return targetId
  }

  private attach(ws: WebSocket): void {
    this.clients.add(ws)
    ws.on('close', () => { this.clients.delete(ws) })
    ws.on('message', (data) => {
      const message = JSON.parse((data as Buffer).toString('utf8')) as Message
      this.requests.push(message)
      const send = (body: object): void => {
        ws.send(JSON.stringify({ id: message.id, ...message.sessionId === undefined ? {} : { sessionId: message.sessionId }, ...body }))
      }
      const params = message.params ?? {}
      if (this.ignored.has(message.method as string)) return
      if (this.dropMethods.has(message.method as string)) {  ws.terminate(); return }
      if (this.noResult.has(message.method as string)) {  send({}); return }
      const canned = this.replies.get(message.method as string)
      if (canned !== undefined) {  send(canned); return }
      if (this.failMethods.has(message.method as string)) {  send({ error: { code: -1, message: 'nope' } }); return }
      switch (message.method) {
        case 'Target.createBrowserContext': {
          if (this.contextless) {  send({ result: {} }); return }
          const id = `context-${++this.sequence}`
          this.contexts.add(id)
          const sendContext = (): void => { send({ result: { browserContextId: id } }) }
          if (this.contextCreated === undefined) sendContext()
          else void this.contextCreated(id).then(sendContext)
          return
        }
        case 'Target.disposeBrowserContext':
          this.contexts.delete(params.browserContextId as string)
          {  send({ result: {} }); return }
        case 'Target.createTarget': {
          const targetId = this.openPage(params.browserContextId as string, params.url as string)
          send({ result: { targetId } }); return
        }
        case 'Target.getTargets':
        {  send({ result: { targetInfos: [...this.targets.values()] } }); return }
        case 'Target.setAutoAttach':
          this.autoAttach = { waitForDebuggerOnStart: params.waitForDebuggerOnStart === true }
          {  send({ result: {} }); return }
        case 'Runtime.runIfWaitingForDebugger':
          this.resumed.push(message.sessionId as string)
          {  send({ result: {} }); return }
        case 'Target.detachFromTarget':
          this.detached.push(params.sessionId as string)
          {  send({ result: {} }); return }
        case 'Storage.setCookies': {
          const key = params.browserContextId as string
          this.cookies.set(key, [...this.cookies.get(key) ?? [], ...params.cookies as Array<Record<string, unknown>>])
          send({ result: {} }); return
        }
        case 'Storage.getCookies':
        {  send({ result: { cookies: this.cookies.get(params.browserContextId as string) ?? [] } }); return }
        case 'Test.noisy':
          ws.send(JSON.stringify({ id: 999, result: {} }))
          {  send({ result: {} }); return }
        case 'Page.navigate':
        {  send({ result: { frameId: 'f' } }); return }
        default:
        {  send({ result: {} }); return }
      }
    })
  }
}
