/**
 * Read-only DevTools probe of one Agent's browser endpoint: the page addresses it navigates to and the cookies of its
 * browser context. The probe sees the context-scoped endpoint, so it never learns of another Agent's pages.
 * @module
 */

import { createHash } from 'node:crypto'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { WebSocket } from 'ws'
import { BrowserEnvironmentError } from './errors.ts'
import { frameText } from './relay.ts'

/** One cookie as the summary may know it: the value only as a digest, compared and never shown. */
export interface CookieFact {
  /** Cookie name. */
  readonly name: string
  /** Cookie domain. */
  readonly domain: string
  /** Path of the cookie; part of its identity. */
  readonly path: string
  /** SHA-256 digest of the value, kept to detect a changed cookie. */
  readonly digest: string
}

/** What a takeover recorder reads from the browser. */
export interface BrowserProbe {
  /**
   * Page addresses navigated to since the probe attached, in order, without repeats of the previous address of a page.
   * @returns the addresses as the browser reports them, or undefined if the probe lost the connection.
   */
  visited(): readonly string[] | undefined
  /**
   * Read the cookies of the Agent's browser context.
   * @returns the cookies now.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` when the browser does not answer.
   */
  cookies(): Promise<readonly CookieFact[]>
  /**
   * Close the connection. Idempotent.
   * @returns resolution once the socket is closed.
   */
  close(): Promise<void>
}

/**
 * Attach a probe to an endpoint.
 * @param endpoint - HTTP debugging URL of the Agent's endpoint on Host loopback.
 * @param signal - cancels the attachment and closes the probe once it is open.
 * @param bearerSecret - optional per-instance bearer secret when gateway bearer authentication is enabled.
 * @returns the attached probe; the caller closes it.
 * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` when the endpoint does not answer.
 */
export type ProbeOpener = (endpoint: string, signal: AbortSignal, bearerSecret?: string) => Promise<BrowserProbe>

/** Settings of {@link socketProbeOpener}. */
export interface SocketProbeOptions {
  /** Milliseconds one request may take. */
  readonly requestTimeoutMs: number
  /** Largest message accepted from the browser, in bytes. */
  readonly maxMessageBytes: number
  /** Milliseconds a closing socket may take before it is terminated. */
  readonly graceMs: number
  /** Clock owning the timers. */
  readonly clock: Clock
}

interface Reply {
  readonly resolve: (result: Record<string, unknown>) => void
  readonly reject: (error: Error) => void
  readonly timer: TimerHandle
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined

function contextError(message: string, cause?: unknown): BrowserEnvironmentError {
  return new BrowserEnvironmentError(message, 'BROWSER_ENV_CONTEXT', cause === undefined ? undefined : { cause })
}

/** The DevTools connection behind {@link socketProbeOpener}. */
class SocketProbe implements BrowserProbe {
  private readonly replies = new Map<number, Reply>()
  private readonly urls: string[] = []
  private readonly lastUrl = new Map<string, string>()
  private nextId = 0
  private armed = false
  private failed = false
  private closing: Promise<void> | undefined

  constructor(private readonly socket: WebSocket, private readonly options: SocketProbeOptions) {
    socket.on('message', (data) => { this.receive(frameText(data)) })
    socket.once('close', () => { this.fail(contextError('The browser connection closed.')) })
    socket.on('error', (error) => { this.fail(contextError('The browser connection failed.', error)) })
  }

  /** Connect, discover the context's pages, and mark the pages open now as the baseline. */
  static async open(endpoint: string, options: SocketProbeOptions, signal: AbortSignal, bearerSecret?: string): Promise<SocketProbe> {
    const headers: Record<string, string> = bearerSecret === undefined
      ? {}
      : { authorization: `Bearer ${bearerSecret}` }
    let url: string
    try {
      const response = await fetch(`${endpoint}/json/version`, { headers, signal })
      const body: unknown = await response.json()
      const address = isRecord(body) ? text(body.webSocketDebuggerUrl) : undefined
      if (!response.ok || address === undefined) throw new Error(`The browser answered ${response.status}.`)
      url = address
    } catch (error) {
      throw contextError('The environment browser did not answer.', error)
    }
    const socket = new WebSocket(url, { headers, maxPayload: options.maxMessageBytes, perMessageDeflate: false })
    const probe = new SocketProbe(socket, options)
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', (error) => { reject(contextError('The environment browser did not answer.', error)) })
        signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true })
      })
      signal.throwIfAborted()
      await probe.call('Target.setDiscoverTargets', { discover: true })
      probe.armed = true
      signal.addEventListener('abort', () => { void probe.close() }, { once: true })
      return probe
    } catch (error) {
      await probe.close()
      throw error
    }
  }

  visited(): readonly string[] | undefined {
    return this.failed ? undefined : [...this.urls]
  }

  async cookies(): Promise<readonly CookieFact[]> {
    const result = await this.call('Storage.getCookies', {})
    if (!Array.isArray(result.cookies)) throw contextError('The browser returned an invalid cookie listing.')
    return result.cookies.map((entry: unknown): CookieFact => {
      if (!isRecord(entry)) throw contextError('The browser returned an invalid cookie.')
      const name = text(entry.name)
      const domain = text(entry.domain)
      const path = text(entry.path)
      const value = text(entry.value)
      if (name === undefined || domain === undefined || path === undefined || value === undefined) {
        throw contextError('The browser returned an invalid cookie.')
      }
      return { name, domain, path, digest: createHash('sha256').update(value).digest('hex') }
    })
  }

  close(): Promise<void> {
    return this.closing ??= new Promise<void>((resolve) => {
      this.fail(contextError('The probe is closed.'))
      if (this.socket.readyState === WebSocket.CLOSED) { resolve(); return }
      const timer = this.options.clock.setTimeout(() => { this.socket.terminate() }, this.options.graceMs)
      this.socket.once('close', () => { this.options.clock.clearTimeout(timer); resolve() })
      this.socket.close()
    })
  }

  private call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = this.options.clock.setTimeout(() => {
        this.replies.delete(id)
        reject(contextError(`${method} timed out.`))
      }, this.options.requestTimeoutMs)
      this.replies.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params }), (error) => {
        if (!(error instanceof Error)) return
        this.options.clock.clearTimeout(timer)
        this.replies.delete(id)
        reject(contextError(`${method} could not be sent.`, error))
      })
    })
  }

  private receive(raw: string): void {
    let message: unknown
    try {
      message = JSON.parse(raw)
    } catch {
      // A frame that is not JSON is not a DevTools message; nothing waits on it.
      return
    }
    if (!isRecord(message)) return
    const { id, method, params } = message
    if (typeof id === 'number') {
      const reply = this.replies.get(id)
      if (reply === undefined) return
      this.replies.delete(id)
      this.options.clock.clearTimeout(reply.timer)
      if (isRecord(message.result)) reply.resolve(message.result)
      else reply.reject(contextError(`The browser refused a request: ${isRecord(message.error) ? text(message.error.message) ?? 'no result' : 'no result'}.`))
      return
    }
    if ((method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') && isRecord(params) && isRecord(params.targetInfo)) {
      this.notePage(params.targetInfo)
    }
  }

  private notePage(info: Record<string, unknown>): void {
    const targetId = text(info.targetId)
    const url = text(info.url)
    if (info.type !== 'page' || targetId === undefined || url === undefined) return
    const previous = this.lastUrl.get(targetId)
    this.lastUrl.set(targetId, url)
    if (this.armed && previous !== url && /^https?:/iu.test(url)) this.urls.push(url)
  }

  private fail(error: Error): void {
    this.failed = true
    for (const reply of this.replies.values()) {
      this.options.clock.clearTimeout(reply.timer)
      reply.reject(error)
    }
    this.replies.clear()
  }
}

/**
 * Build the opener that attaches a WebSocket probe.
 * @param options - request timeout, message limit, close grace, and clock.
 * @returns the opener.
 */
export function socketProbeOpener(options: SocketProbeOptions): ProbeOpener {
  return (endpoint, signal, bearerSecret) => SocketProbe.open(endpoint, options, signal, bearerSecret)
}
