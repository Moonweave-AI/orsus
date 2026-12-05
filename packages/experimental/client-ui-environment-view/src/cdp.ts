/**
 * Minimal Chrome DevTools Protocol client for one Agent's browser endpoint: it follows the newest page of the Agent's
 * browser context, streams its screencast, and applies human input to it.
 * @module @moonweaveai/dsh-experimental-client-ui-environment-view/cdp
 */

import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { WebSocket, type RawData } from 'ws'
import { z } from 'zod'
import { EnvironmentViewError } from './errors.ts'
import type { ViewInput } from './types.ts'

/** Receives what the screencast produces. */
export interface CdpSink {
  /**
   * One screencast frame.
   * @param data - base64 JPEG image.
   * @param width - viewport width in CSS pixels.
   * @param height - viewport height in CSS pixels.
   */
  frame(data: string, width: number, height: number): void
  /** The browser has no page to show. */
  waiting(): void
  /**
   * The connection ended.
   * @param error - the failure, or `undefined` when the client closed it.
   */
  closed(error: Error | undefined): void
}

/** Settings of one {@link CdpScreencast}. */
export interface CdpScreencastOptions {
  /** HTTP debugging URL of the Agent's browser endpoint. */
  readonly endpoint: string
  /** JPEG quality, 1 to 100. */
  readonly quality: number
  /** Largest frame width in pixels. */
  readonly maxWidth: number
  /** Largest frame height in pixels. */
  readonly maxHeight: number
  /** Milliseconds the browser may take to answer one request. */
  readonly requestTimeoutMs: number
  /** Largest message accepted from the browser, in bytes. */
  readonly maxMessageBytes: number
  /** Milliseconds a closing socket may take before it is terminated. */
  readonly graceMs: number
  /** Clock owning request and close timers. */
  readonly clock: Clock
  /** Receives frames and the end of the connection. */
  readonly sink: CdpSink
}

const envelope = z.object({
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ message: z.string() }).optional(),
  sessionId: z.string().optional(),
})
const version = z.object({ webSocketDebuggerUrl: z.string() })
const targetInfo = z.object({ targetInfo: z.object({ targetId: z.string(), type: z.string() }) })
const destroyed = z.object({ targetId: z.string() })
const detached = z.object({ sessionId: z.string() })
const attached = z.object({ sessionId: z.string() })
const screencast = z.object({
  data: z.string(),
  sessionId: z.number(),
  metadata: z.object({ deviceWidth: z.number(), deviceHeight: z.number() }),
})

interface Pending {
  readonly resolve: (result: Record<string, unknown>) => void
  readonly reject: (error: Error) => void
  readonly timer: TimerHandle
}

const MOUSE_TYPES = { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' } as const

/** Windows virtual key codes of keys that need one to act; letters and digits derive from `code`. */
const VIRTUAL_KEYS: Readonly<Record<string, number>> = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
}

/**
 * Windows virtual key code of a DOM key.
 * @param code - DOM `KeyboardEvent.code`.
 * @returns the code, or `undefined` for a key the browser acts on through its text alone.
 */
export function virtualKeyCode(code: string): number | undefined {
  const letter = /^Key([A-Z])$/u.exec(code)
  if (letter?.[1] !== undefined) return letter[1].charCodeAt(0)
  const digit = /^Digit([0-9])$/u.exec(code)
  if (digit?.[1] !== undefined) return digit[1].charCodeAt(0)
  return VIRTUAL_KEYS[code]
}

function frameText(data: RawData): string {
  return (data as Buffer).toString('utf8')
}

/** One DevTools connection that follows the Agent's newest page and streams it. */
export class CdpScreencast {
  private readonly pending = new Map<number, Pending>()
  private readonly pages: string[] = []
  private nextId = 0
  private page: { readonly targetId: string; readonly sessionId: string } | undefined
  private selecting: Promise<void> = Promise.resolve()
  private ended = false

  private constructor(private readonly socket: WebSocket, private readonly options: CdpScreencastOptions) {
    socket.on('message', (data) => { this.receive(data) })
    socket.once('close', () => { this.end(undefined) })
    socket.on('error', (error) => { this.end(error) })
  }

  /**
   * Connect to the endpoint and start following its pages.
   * @param options - endpoint and screencast settings.
   * @param signal - cancels the connection attempt and closes the connection once it is open.
   * @returns the connected client.
   * @throws EnvironmentViewError `VIEW_CONNECT` when the endpoint does not answer.
   */
  static async open(options: CdpScreencastOptions, signal: AbortSignal): Promise<CdpScreencast> {
    let url: string
    try {
      const response = await fetch(`${options.endpoint}/json/version`, { signal })
      if (!response.ok) throw new Error(`The browser answered ${response.status}.`)
      url = version.parse(await response.json()).webSocketDebuggerUrl
    } catch (error) {
      throw new EnvironmentViewError('The environment browser did not answer.', 'VIEW_CONNECT', { cause: error })
    }
    const socket = new WebSocket(url, { maxPayload: options.maxMessageBytes, perMessageDeflate: false })
    const client = new CdpScreencast(socket, options)
    signal.addEventListener('abort', () => { void client.close() }, { once: true })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', reject)
        socket.once('close', () => { reject(new Error('The browser closed the connection.')) })
      })
      await client.call('Target.setDiscoverTargets', { discover: true })
      if (client.page === undefined && client.pages.length === 0) options.sink.waiting()
    } catch (error) {
      await client.close()
      throw new EnvironmentViewError('The environment browser did not accept the connection.', 'VIEW_CONNECT', { cause: error })
    }
    return client
  }

  /**
   * Apply one human input to the followed page.
   * @param input - the input; VNC bytes are not browser input.
   * @returns `true` when it was sent, `false` when no page is attached or the input is not for the browser.
   */
  async input(input: ViewInput): Promise<boolean> {
    const page = this.page
    if (page === undefined) return false
    switch (input.type) {
      case 'pointer':
        await this.call('Input.dispatchMouseEvent', {
          type: MOUSE_TYPES[input.action], x: input.x, y: input.y, button: input.button,
          clickCount: input.clicks, modifiers: input.modifiers,
        }, page.sessionId)
        return true
      case 'wheel':
        await this.call('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY, modifiers: input.modifiers,
        }, page.sessionId)
        return true
      case 'key': {
        const keyCode = virtualKeyCode(input.code)
        await this.call('Input.dispatchKeyEvent', {
          type: input.action === 'up' ? 'keyUp' : input.text === undefined ? 'rawKeyDown' : 'keyDown',
          key: input.key, code: input.code, modifiers: input.modifiers,
          ...input.text === undefined ? {} : { text: input.text },
          ...keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode },
        }, page.sessionId)
        return true
      }
      case 'text':
        await this.call('Input.insertText', { text: input.text }, page.sessionId)
        return true
      case 'vnc':
        return false
    }
  }

  /**
   * Close the connection; pending requests fail. Idempotent.
   * @returns resolution once the socket is closed.
   */
  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return
    const closed = new Promise<void>((resolve) => { this.socket.once('close', () => { resolve() }) })
    const timer = this.options.clock.setTimeout(() => { this.socket.terminate() }, this.options.graceMs)
    try {
      if (this.socket.readyState === WebSocket.CONNECTING) this.socket.terminate()
      else this.socket.close()
      await closed
    } finally {
      this.options.clock.clearTimeout(timer)
    }
  }

  private call(method: string, params: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId
      const timer = this.options.clock.setTimeout(() => {
        this.pending.delete(id)
        reject(new EnvironmentViewError(`The browser did not answer ${method}.`, 'VIEW_CONNECT'))
      }, this.options.requestTimeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params, ...sessionId === undefined ? {} : { sessionId } }), (error) => {
        // ws passes `null` on success at runtime although its declarations say `undefined`.
        if (!(error instanceof Error)) return
        this.options.clock.clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      })
    })
  }

  private receive(data: RawData): void {
    const parsed = envelope.safeParse(parseJson(frameText(data)))
    if (!parsed.success) { this.fail(new Error('The browser sent a message that is not CDP JSON.')); return }
    const message = parsed.data
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id)
      if (pending === undefined) return
      this.pending.delete(message.id)
      this.options.clock.clearTimeout(pending.timer)
      if (message.error === undefined) pending.resolve(message.result ?? {})
      else pending.reject(new EnvironmentViewError(`The browser refused a request: ${message.error.message}`, 'VIEW_CONNECT'))
      return
    }
    this.event(message.method ?? '', message.params ?? {}, message.sessionId)
  }

  private event(method: string, params: Record<string, unknown>, sessionId: string | undefined): void {
    switch (method) {
      case 'Target.targetCreated': {
        const created = targetInfo.safeParse(params)
        if (created.success && created.data.targetInfo.type === 'page') {
          this.pages.push(created.data.targetInfo.targetId)
          this.follow()
        }
        return
      }
      case 'Target.targetDestroyed': {
        const gone = destroyed.safeParse(params)
        if (!gone.success) return
        const index = this.pages.indexOf(gone.data.targetId)
        if (index >= 0) this.pages.splice(index, 1)
        if (this.page?.targetId === gone.data.targetId) { this.page = undefined; this.follow() }
        return
      }
      case 'Target.detachedFromTarget': {
        const lost = detached.safeParse(params)
        if (lost.success && this.page?.sessionId === lost.data.sessionId) { this.page = undefined; this.follow() }
        return
      }
      case 'Page.screencastFrame': {
        const frame = screencast.safeParse(params)
        if (!frame.success || sessionId === undefined || sessionId !== this.page?.sessionId) return
        const { data, metadata } = frame.data
        this.options.sink.frame(data, metadata.deviceWidth, metadata.deviceHeight)
        this.call('Page.screencastFrameAck', { sessionId: frame.data.sessionId }, sessionId).catch((error: unknown) => { this.fail(connectionFailure(error)) })
        return
      }
      default:
    }
  }

  /** Show the newest page; selections run one at a time, so a burst of events attaches once. */
  private follow(): void {
    this.selecting = this.selecting.then(async () => {
      if (this.ended) return
      const targetId = this.pages.at(-1)
      if (targetId === undefined) {
        this.page = undefined
        this.options.sink.waiting()
        return
      }
      if (this.page?.targetId === targetId) return
      const previous = this.page
      this.page = undefined
      if (previous !== undefined) {
        try {
          await this.call('Page.stopScreencast', {}, previous.sessionId)
        } catch {
          // The replaced page may be gone already (its target closed); its frames are ignored from here on either way.
        }
      }
      const { sessionId } = attached.parse(await this.call('Target.attachToTarget', { targetId, flatten: true }))
      if (!this.pages.includes(targetId)) {
        // The page closed while the attach was in flight; its session is dead, so choose again.
        this.follow()
        return
      }
      this.page = { targetId, sessionId }
      await this.call('Page.startScreencast', {
        format: 'jpeg', quality: this.options.quality, maxWidth: this.options.maxWidth, maxHeight: this.options.maxHeight, everyNthFrame: 1,
      }, sessionId)
    }).catch((error: unknown) => { this.fail(connectionFailure(error)) })
  }

  private fail(error: Error): void {
    this.end(error)
    this.socket.terminate()
  }

  private end(error: Error | undefined): void {
    if (this.ended) return
    this.ended = true
    for (const [id, pending] of this.pending) {
      this.options.clock.clearTimeout(pending.timer)
      pending.reject(new EnvironmentViewError('The browser connection ended.', 'VIEW_CLOSED'))
      this.pending.delete(id)
    }
    this.options.sink.closed(error)
  }
}

/** Wrap a failed request or selection step as the connection failure the sink reports. */
function connectionFailure(cause: unknown): EnvironmentViewError {
  return new EnvironmentViewError('The browser connection failed.', 'VIEW_CONNECT', { cause })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // The caller reports a message that is not JSON as a protocol failure.
    return undefined
  }
}
