/**
 * Page screenshot over the Agent's browser endpoint: a minimal DevTools Protocol client that opens one page in the
 * Agent's browser context, waits for its load event, captures a PNG, and closes the page.
 * @module @moonweaveai/cantilune-experimental-render/look-url
 */

import { Buffer } from 'node:buffer'
import { RenderError } from './errors.ts'

/** Inputs of {@link captureUrl}. */
export interface CaptureSpec {
  /** HTTP debugging URL of the Agent's browser endpoint. */
  readonly endpoint: string
  /** Absolute `http` or `https` URL to open. */
  readonly url: string
  /** Viewport width in pixels. */
  readonly width: number
  /** Viewport height in pixels. */
  readonly height: number
  /** Milliseconds to wait after the load event. */
  readonly settleMs: number
  /** Milliseconds the page close command gets before the connection is dropped. */
  readonly closeMs: number
  /** Cancels the capture; the page is closed and the call rejects with the abort reason. */
  readonly signal: AbortSignal
}

interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly message?: string }
  readonly sessionId?: string
}

/** One browser-level DevTools connection with request/response matching and one-shot event waits. */
class Connection {
  private nextId = 1
  private readonly pending = new Map<number, PromiseWithResolvers<Record<string, unknown>>>()
  private readonly waiters = new Map<string, PromiseWithResolvers<void>>()

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => { this.receive(String(event.data)) })
    socket.addEventListener('close', () => { this.fail(new Error('the browser connection closed')) })
  }

  /** Open a connection to a browser WebSocket URL. */
  static open(url: string, signal: AbortSignal): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      const abort = (): void => { socket.close(); reject(abortError(signal)) }
      signal.addEventListener('abort', abort, { once: true })
      socket.addEventListener('open', () => {
        signal.removeEventListener('abort', abort)
        resolve(new Connection(socket))
      }, { once: true })
      socket.addEventListener('error', () => {
        signal.removeEventListener('abort', abort)
        reject(new Error('the browser connection could not open'))
      }, { once: true })
    })
  }

  /** Send a command and wait for its result. */
  send(method: string, params: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.nextId++
    const reply = Promise.withResolvers<Record<string, unknown>>()
    this.pending.set(id, reply)
    // A command sent after the socket closed is dropped by the runtime; the caller's own time limit ends the wait.
    this.socket.send(JSON.stringify({ id, method, params, ...sessionId === undefined ? {} : { sessionId } }))
    return reply.promise
  }

  /** Register interest in an event before the command that triggers it. */
  expect(method: string): Promise<void> {
    const waiter = Promise.withResolvers<void>()
    // The caller may fail before it awaits the event; its own error is the one reported.
    waiter.promise.catch((_unawaited: unknown) => undefined)
    this.waiters.set(method, waiter)
    return waiter.promise
  }

  /** Whether commands can still be sent. */
  get open(): boolean {
    return this.socket.readyState === WebSocket.OPEN
  }

  close(): void {
    this.socket.close()
  }

  private receive(text: string): void {
    let message: CdpMessage
    try {
      message = JSON.parse(text) as CdpMessage
    } catch (error: unknown) {
      // A frame that is not JSON cannot be matched to any command; the connection is unusable.
      this.fail(new Error('the browser sent a malformed message', { cause: error }))
      this.socket.close()
      return
    }
    if (message.id !== undefined) {
      const reply = this.pending.get(message.id)
      this.pending.delete(message.id)
      if (message.error !== undefined) reply?.reject(new Error(message.error.message ?? 'the browser refused the command'))
      else reply?.resolve(message.result ?? {})
      return
    }
    if (message.method !== undefined) this.waiters.get(message.method)?.resolve()
  }

  private fail(error: Error): void {
    for (const reply of this.pending.values()) reply.reject(error)
    this.pending.clear()
    for (const waiter of this.waiters.values()) waiter.reject(error)
    this.waiters.clear()
  }
}

function text(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`the browser returned no ${what}`)
  return value
}

/** The abort reason as an Error, which a rejection must be. */
function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('the capture was aborted')
}

/** Run `step`, rejecting early with the abort reason when the signal fires first. */
async function until<T>(signal: AbortSignal, step: Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const onAbort = (): void => { aborted.reject(signal.reason) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([step, aborted.promise])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Wait `ms` unless the signal aborts first. */
function settle(ms: number, signal: AbortSignal): Promise<void> {
  const done = Promise.withResolvers<void>()
  const timer = setTimeout(() => { done.resolve() }, ms)
  return until(signal, done.promise).finally(() => { clearTimeout(timer) })
}

/**
 * Capture a PNG screenshot of a page.
 * @param spec - endpoint, URL, viewport, and cancellation.
 * @returns PNG bytes of the viewport after the browser confirms the screenshot tab has closed.
 * @throws RenderError `LOOK_CAPTURE_FAILED` when capture fails or tab closure is unconfirmed.
 */
export async function captureUrl(spec: CaptureSpec): Promise<Uint8Array> {
  const { signal } = spec
  let connection: Connection | undefined
  let targetId: string | undefined
  let captureError: unknown
  try {
    const version = await until(signal, fetch(`${spec.endpoint}/json/version`, { signal })).then(response => response.json()) as { webSocketDebuggerUrl?: unknown }
    const opened = await Connection.open(text(version.webSocketDebuggerUrl, 'debugging address'), signal)
    connection = opened
    const created = await until(signal, opened.send('Target.createTarget', { url: 'about:blank' }))
    targetId = text(created.targetId, 'page id')
    const attached = await until(signal, opened.send('Target.attachToTarget', { targetId, flatten: true }))
    const sessionId = text(attached.sessionId, 'session id')
    const send = (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> =>
      until(signal, opened.send(method, params, sessionId))
    await send('Page.enable', {})
    await send('Emulation.setDeviceMetricsOverride', { width: spec.width, height: spec.height, deviceScaleFactor: 1, mobile: false })
    const loaded = opened.expect('Page.loadEventFired')
    const navigated = await send('Page.navigate', { url: spec.url })
    if (typeof navigated.errorText === 'string') throw new Error(`the page did not load: ${navigated.errorText}`)
    await until(signal, loaded)
    await settle(spec.settleMs, signal)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    return Buffer.from(text(shot.data, 'screenshot'), 'base64')
  } catch (error: unknown) {
    captureError = signal.aborted ? signal.reason
      : new RenderError(`the browser could not capture the page: ${(error as Error).message}`, 'LOOK_CAPTURE_FAILED', { cause: error })
    throw captureError
  } finally {
    try {
      if (connection !== undefined && targetId !== undefined) {
        if (!connection.open) throw new Error('the connection closed before it could close the tab')
        const closed = await until(AbortSignal.timeout(spec.closeMs), connection.send('Target.closeTarget', { targetId }))
        if (closed.success !== true) throw new Error('the browser did not confirm the tab was closed')
      }
    } catch (error: unknown) {
      const cause = captureError === undefined ? error : new AggregateError([captureError, error])
      throw new RenderError('could not confirm the screenshot tab was closed; check open tabs in the environment browser', 'LOOK_CAPTURE_FAILED', { cause })
    } finally {
      connection?.close()
    }
  }
}
