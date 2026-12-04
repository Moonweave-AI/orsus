/** A minimal CDP client over a real WebSocket, for tests. */
import { WebSocket } from 'ws'

interface Incoming {
  id?: number
  method?: string
  params?: Record<string, unknown>
  sessionId?: string
  result?: Record<string, unknown>
  error?: { message: string }
}

/** Connected client with request/response matching and an event log. */
export class CdpClient {
  readonly events: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = []
  private sequence = 0
  private readonly waiting = new Map<number, (message: { result?: Record<string, unknown>; error?: { message: string } }) => void>()
  closed = false

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const message = JSON.parse((data as Buffer).toString('utf8')) as Incoming
      if (message.id !== undefined) {
        this.waiting.get(message.id)?.(message)
        return
      }
      const event = { method: message.method as string, params: message.params ?? {} }
      this.events.push(message.sessionId === undefined ? event : { ...event, sessionId: message.sessionId })
    })
    ws.on('close', () => { this.closed = true })
  }

  /** Connect to a WebSocket URL, resolving once it opens. */
  static connect(url: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      ws.once('open', () => { resolve(new CdpClient(ws)) })
      ws.once('error', reject)
      ws.once('unexpected-response', (_request, response) => { reject(new Error(`HTTP ${String(response.statusCode)}`)) })
    })
  }

  /** Send one request; resolves with its result or rejects with the error message. */
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (message) => {
        if (message.result !== undefined) resolve(message.result)
        else reject(new Error(message.error?.message ?? 'no result'))
      })
      this.ws.send(JSON.stringify({ id, method, params, ...sessionId === undefined ? {} : { sessionId } }))
    })
  }

  /** Send raw text. */
  raw(data: string | Buffer): void {
    this.ws.send(data)
  }

  /** Close the socket and wait until it has closed. */
  async close(): Promise<void> {
    if (this.closed) return
    const closed = new Promise<void>(resolve => this.ws.once('close', () => { resolve() }))
    this.ws.close()
    await closed
  }
}
