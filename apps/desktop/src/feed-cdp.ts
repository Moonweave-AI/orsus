/** Private, single-client CDP transport for a feed browser guest. */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
interface FeedCdpContents {
  isDestroyed(): boolean
  once(event: 'destroyed', listener: () => void): void
  removeListener(event: 'destroyed', listener: () => void): void
  debugger: {
    attach(version: string): void
    detach(): void
    isAttached(): boolean
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
    on(event: 'message', listener: (event: Electron.Event, method: string, params: object, sessionId?: string) => void): void
    removeListener(event: 'message', listener: (event: Electron.Event, method: string, params: object, sessionId?: string) => void): void
  }
}
import { WebSocket, WebSocketServer, type RawData } from 'ws'

const methods = new Set([
  'Emulation.clearDeviceMetricsOverride', 'Emulation.setDeviceMetricsOverride',
  'Network.enable', 'Network.getCookies', 'Network.getRequestPostData', 'Network.getResponseBody',
  'Page.addScriptToEvaluateOnNewDocument', 'Page.captureScreenshot', 'Page.enable',
  'Page.getLayoutMetrics', 'Page.navigate', 'Runtime.enable', 'Runtime.evaluate', 'Storage.getCookies',
])

/** Attach a private CDP endpoint to one guest.
 * @param contents Guest whose debugger receives commands.
 * @param signal Cancels and closes the endpoint.
 * @param maxMessageBytes Maximum size of an incoming WebSocket message.
 * @returns Endpoint and an idempotent asynchronous close operation.
 */
export async function attachFeedCdp(
  contents: FeedCdpContents, signal: AbortSignal, maxMessageBytes: number,
): Promise<{ endpoint: string; close(): Promise<void> }> {
  const unavailable = () => signal.aborted || contents.isDestroyed()
  if (unavailable()) throw new Error('Feed browser is unavailable')
  if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes <= 0) throw new Error('Invalid CDP message limit')
  const path = `/${randomUUID()}`
  const server = createServer((_request, response) => { response.writeHead(404); response.end() })
  const sockets = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes })
  const pending = new Set<Promise<void>>()
  const scripts = new Set<string>()
  let client: WebSocket | undefined
  let closing: Promise<void> | undefined
  contents.debugger.attach('1.3')
  const send = (ws: WebSocket, value: object) => {
    if (ws.readyState !== WebSocket.OPEN) return
    const message = JSON.stringify(value)
    if (Buffer.byteLength(message) > maxMessageBytes) { ws.terminate(); return }
    ws.send(message, (error) => { if (error) ws.terminate() })
  }
  const onMessage = (_event: Electron.Event, method: string, params: object, sessionId?: string) => {
    if (client) send(client, { method, params, ...(sessionId ? { sessionId } : {}) })
  }
  contents.debugger.on('message', onMessage)
  const close = (): Promise<void> => {
    if (closing) return closing
    closing = (async () => {
      signal.removeEventListener('abort', onAbort)
      contents.removeListener('destroyed', onAbort)
      contents.debugger.removeListener('message', onMessage)
      client?.terminate()
      const serverClosed = new Promise<void>(resolve => server.close(() =>{  resolve() }))
      let cleanupError: unknown
      if (!unavailable() && contents.debugger.isAttached() && scripts.size) {
        let cancel: (() => void) | undefined
        try {
          const stopped = new Promise<never>((_resolve, reject) => {
            cancel = () => { reject(new Error('Feed CDP cleanup cancelled')) }
            signal.addEventListener('abort', cancel, { once: true })
          })
          const removals = Promise.all([...scripts].map(identifier =>
            contents.debugger.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier })))
          await Promise.race([removals, stopped])
        } catch (error) { if (!unavailable()) cleanupError = error }
        finally {
          if (cancel) signal.removeEventListener('abort', cancel)
        }
      }
      try { if (contents.debugger.isAttached()) contents.debugger.detach() } catch { /* The guest may already be destroyed. */ }
      await Promise.allSettled([...pending])
      await serverClosed
      await new Promise<void>((resolve) =>{  sockets.close(() =>{  resolve() }) })
      if (cleanupError) throw cleanupError instanceof Error ? cleanupError : new Error('Feed CDP script cleanup failed')
    })()
    return closing
  }
  const onAbort = () => { void close().catch(() => {}) }
  server.on('error', onAbort)
  sockets.on('error', onAbort)
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== path || client || closing) { socket.destroy(); return }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      client = ws
      ws.on('error', onAbort)
      ws.on('close', onAbort)
      ws.on('message', (data: RawData, binary: boolean) => {
        if (binary || closing) { ws.terminate(); return }
        let parsed: unknown
        try {
          const buffer = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data
          parsed = JSON.parse(buffer.toString('utf8'))
        } catch { ws.terminate(); return }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { ws.terminate(); return }
        const request = parsed as { id?: unknown; method?: unknown; params?: unknown }
        if (!Number.isSafeInteger(request.id) || typeof request.method !== 'string' || !methods.has(request.method) || (request.params !== undefined && (typeof request.params !== 'object' || request.params === null || Array.isArray(request.params)))) {
          ws.terminate(); return
        }
        const id = request.id
        const command = contents.debugger.sendCommand(request.method, request.params as Record<string, unknown> | undefined).then(
          (result: unknown) => {
            if (request.method === 'Page.addScriptToEvaluateOnNewDocument' && result && typeof result === 'object'
              && 'identifier' in result && typeof result.identifier === 'string') scripts.add(result.identifier)
            send(ws, { id, result })
          },
          (error: unknown) => { send(ws, { id, error: { message: error instanceof Error ? error.message : String(error) } }) },
        )
        pending.add(command)
        void command.then(() => { pending.delete(command) }, () => { pending.delete(command) })
      })
    })
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve() }) })
    signal.addEventListener('abort', onAbort, { once: true })
    contents.once('destroyed', onAbort)
    if (closing || unavailable()) { await close(); throw new Error('Feed browser is unavailable') }
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Feed CDP listener unavailable')
    return { endpoint: `ws://127.0.0.1:${address.port}${path}`, close }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}
