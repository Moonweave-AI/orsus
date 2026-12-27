/**
 * Minimal Chrome DevTools Protocol client for one Agent's browser endpoint: it follows the newest page of the Agent's
 * browser context, streams its screencast, and applies human input to it.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/cdp
 */

import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { WebSocket, type RawData } from 'ws'
import { z } from 'zod'
import { EnvironmentViewError } from './errors.ts'
import type { BrowserMetaState, ViewInput } from './types.ts'

/** Receives what the screencast produces. */
export interface CdpSink {
  /**
   * One screencast frame.
   * @param data - base64 JPEG image.
   * @param width - viewport width in CSS pixels.
   * @param height - viewport height in CSS pixels.
   */
  frame(data: string, width: number, height: number): void
  /**
   * Browser navigation bar metadata updated (URL, title, history state, and open tabs).
   * @param meta - latest browser metadata snapshot.
   */
  browserMeta?(meta: BrowserMetaState): void
  /** The browser has no page to show. */
  waiting(): void
  /**
   * One DevTools event of the followed page.
   * @param method - event name.
   * @param params - event parameters.
   */
  pageEvent?(method: string, params: Record<string, unknown>): void
  /** The view stops following its page, to follow another one or none. */
  pageLeft?(): void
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
  /** Optional per-instance bearer secret sent as `Authorization: Bearer <secret>` on HTTP and WebSocket requests. */
  readonly bearerSecret?: string | undefined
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
  /** Create an initial page when the browser context has no page targets yet. */
  readonly ensureStandbyPage?: boolean | undefined
  /** Initial URL opened for standby/new pages (e.g. local SearXNG); falls back to Orsus Start Page when absent. */
  readonly startUrl?: string | undefined
  /** Search engine origin used when the human types a natural search query into the omnibox. */
  readonly searchEngineOrigin?: string | undefined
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
const targetInfo = z.object({
  targetInfo: z.object({
    targetId: z.string(),
    type: z.string(),
    url: z.string().optional(),
    title: z.string().optional(),
  }),
})
const navigationHistory = z.object({
  currentIndex: z.number(),
  entries: z.array(z.object({
    id: z.number(),
    url: z.string(),
    title: z.string().optional(),
  })),
})
const frameNavigated = z.object({
  frame: z.object({
    id: z.string(),
    parentId: z.string().optional(),
    url: z.string(),
  }),
})
const destroyed = z.object({ targetId: z.string() })
const detached = z.object({ sessionId: z.string() })
const attached = z.object({ sessionId: z.string() })
const screencast = z.object({
  data: z.string(),
  sessionId: z.number(),
  metadata: z.object({ deviceWidth: z.number(), deviceHeight: z.number() }),
})

const DEFAULT_SEARCH_ENGINE_ORIGIN = 'http://127.0.0.1:8080'

interface Pending {
  readonly method: string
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

/**
 * Normalize an omnibox URL, bare hostname, or natural-language search query into a navigable URL.
 * - Explicit `http://`, `https://`, `about:`, `file://`, and `data:` URLs are preserved.
 * - Loopback/local hosts (`localhost`, `127.*`, `0.0.0.0`, `[::1]`, `host.docker.internal`) and bare IPv4 default to `http://`.
 * - Bare hostnames with a valid domain label (`example.com/docs`) default to `https://`.
 * - Natural search queries (words with spaces, non-URL keywords, Chinese/Unicode queries) route to `<searchOrigin>/search?q=<encoded>`.
 * @param raw - raw URL, hostname, or search query entered by the user.
 * @param searchOrigin - search engine origin for non-URL queries; defaults to `http://127.0.0.1:8080`.
 * @returns normalized navigation URL.
 */
export function normalizeNavigationUrl(raw: string, searchOrigin: string = DEFAULT_SEARCH_ENGINE_ORIGIN): string {
  const trimmed = raw.trim()
  if (/^(?:https?:\/\/|about:|file:\/\/|data:|chrome:\/\/)/iu.test(trimmed)) return trimmed
  if (!/\s/u.test(trimmed)) {
    if (/^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|host\.docker\.internal)(?::\d+)?(?:\/.*)?$/iu.test(trimmed)) {
      return `http://${trimmed}`
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/u.test(trimmed)) {
      return `http://${trimmed}`
    }
    if (/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/iu.test(trimmed)) {
      return `https://${trimmed}`
    }
  }
  const base = searchOrigin.replace(/\/+$/u, '')
  if (new URL(base).hostname === 'duckduckgo.com') {
    return `${base}/?q=${encodeURIComponent(trimmed)}`
  }
  return `${base}/search?q=${encodeURIComponent(trimmed)}`
}

function frameText(data: RawData): string {
  return (data as Buffer).toString('utf8')
}

/** One DevTools connection that follows the Agent's newest page and streams it. */
export class CdpScreencast {
  private readonly pending = new Map<number, Pending>()
  private readonly pages: string[] = []
  private readonly targetUrls = new Map<string, string>()
  private readonly targetTitles = new Map<string, string>()
  private readonly framedSessions = new Set<string>()
  private nextId = 0
  private page: { readonly targetId: string; readonly sessionId: string } | undefined
  private preferredTargetId: string | undefined
  /** The page this view opened because the browser had none, with the addresses it shows while unused. */
  private standby: { readonly targetId: string; readonly urls: readonly string[] } | undefined
  private canGoBack = false
  private canGoForward = false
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
    const headers: Record<string, string> = options.bearerSecret === undefined
      ? {}
      : { authorization: `Bearer ${options.bearerSecret}` }
    let url: string
    try {
      const response = await fetch(`${options.endpoint}/json/version`, { headers, signal })
      if (!response.ok) {
        const body = (await response.text().catch(() => '')).trim().slice(0, 300)
        throw new Error(body === '' ? `The browser answered ${response.status}.` : `The browser answered ${response.status}: ${body}`)
      }
      url = version.parse(await response.json()).webSocketDebuggerUrl
    } catch (error) {
      throw new EnvironmentViewError('The environment browser did not answer.', 'VIEW_CONNECT', { cause: error })
    }
    const socket = new WebSocket(url, { headers, maxPayload: options.maxMessageBytes, perMessageDeflate: false })
    const client = new CdpScreencast(socket, options)
    signal.addEventListener('abort', () => { void client.close() }, { once: true })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve)
        socket.once('error', reject)
        socket.once('close', () => { reject(new Error('The browser closed the connection.')) })
      })
      await client.call('Target.setDiscoverTargets', { discover: true })
      if (options.ensureStandbyPage === true && client.page === undefined && client.pages.length === 0) {
        const initialUrl = options.startUrl ?? 'about:blank'
        try {
          const created = await client.call('Target.createTarget', { url: initialUrl })
          const createdId = typeof created['targetId'] === 'string' ? created['targetId'] : undefined
          if (createdId !== undefined && !client.pages.includes(createdId)) {
            client.targetUrls.set(createdId, initialUrl)
            client.pages.push(createdId)
            client.follow()
          }
          client.standby = createdId === undefined ? undefined : { targetId: createdId, urls: ['', 'about:blank', initialUrl] }
          client.dropStandby()
        } catch (_createUnavailable) {
          // Endpoints that refuse Target.createTarget remain in waiting until the Agent opens a page.
        }
      }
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
    if (input.type === 'select-tab') {
      if (!this.pages.includes(input.targetId)) return false
      this.preferredTargetId = input.targetId
      this.follow()
      await this.selecting
      try {
        await this.call('Target.activateTarget', { targetId: input.targetId })
      } catch (_activateUnavailable) {
        // Fake or headless endpoints may not implement Target.activateTarget.
      }
      if (this.page !== undefined) await this.refreshBrowserMeta(this.page.sessionId)
      return this.page?.targetId === input.targetId
    }
    await this.selecting
    const page = this.page
    if (page === undefined) return false
    switch (input.type) {
      case 'pointer':
        await this.callPage('Input.dispatchMouseEvent', {
          type: MOUSE_TYPES[input.action], x: input.x, y: input.y, button: input.button,
          clickCount: input.clicks, modifiers: input.modifiers,
        })
        return true
      case 'wheel':
        await this.callPage('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY, modifiers: input.modifiers,
        })
        return true
      case 'key': {
        const keyCode = virtualKeyCode(input.code)
        await this.callPage('Input.dispatchKeyEvent', {
          type: input.action === 'up' ? 'keyUp' : input.text === undefined ? 'rawKeyDown' : 'keyDown',
          key: input.key, code: input.code, modifiers: input.modifiers,
          ...input.text === undefined ? {} : { text: input.text },
          ...keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode },
        })
        return true
      }
      case 'text':
        await this.callPage('Input.insertText', { text: input.text })
        return true
      case 'navigate': {
        const url = normalizeNavigationUrl(input.url, this.options.searchEngineOrigin)
        await this.callPage('Page.navigate', { url })
        const active = this.page
        if (active !== undefined) {
          this.targetUrls.set(active.targetId, url)
          await this.refreshBrowserMeta(active.sessionId)
        }
        return true
      }
      case 'browser-nav': {
        if (input.action === 'new-tab') {
          const initialUrl = this.options.startUrl ?? 'about:blank'
          this.standby = undefined
          const created = await this.call('Target.createTarget', { url: initialUrl })
          const createdId = typeof created['targetId'] === 'string' ? created['targetId'] : undefined
          if (createdId !== undefined) {
            if (!this.pages.includes(createdId)) this.pages.push(createdId)
            this.targetUrls.set(createdId, initialUrl)
            this.preferredTargetId = createdId
            this.follow()
            await this.selecting
          }
          return true
        }
        if (input.action === 'reload') {
          await this.callPage('Page.reload', {})
          if (this.page !== undefined) await this.refreshBrowserMeta(this.page.sessionId)
          return true
        }
        const rawHistory = await this.callPage('Page.getNavigationHistory', {})
        const parsed = navigationHistory.safeParse(rawHistory)
        if (!parsed.success) return true
        const targetIndex = input.action === 'back' ? parsed.data.currentIndex - 1 : parsed.data.currentIndex + 1
        const entry = parsed.data.entries[targetIndex]
        if (entry !== undefined) {
          await this.callPage('Page.navigateToHistoryEntry', { entryId: entry.id })
          if (this.page !== undefined) await this.refreshBrowserMeta(this.page.sessionId)
        }
        return true
      }
      case 'viewport':
      case 'vnc':
        return false
    }
  }

  private async callPage(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const page = this.page
    if (page === undefined) throw new EnvironmentViewError('No browser page is attached.', 'VIEW_CLOSED')
    try {
      return await this.call(method, params, page.sessionId)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('Not attached to an active page') || this.ended) {
        throw error
      }
      // Chromium can transiently detach a page session during BFCache or RenderFrameHost swap; re-attach once.
      await new Promise<void>((resolve) => { this.options.clock.setTimeout(resolve, 60) })
      await this.selecting
      const current = this.page
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- async calls above can end the connection.
      if (current === undefined || this.ended) throw error
      const { targetId } = current
      const { sessionId } = attached.parse(await this.call('Target.attachToTarget', { targetId, flatten: true }))
      this.page = { targetId, sessionId }
      try {
        await this.call('Page.enable', {}, sessionId)
      } catch (_enableUnavailable) {
        // Ignore when endpoint does not require Page.enable.
      }
      try {
        await this.call('Page.startScreencast', {
          format: 'jpeg', quality: this.options.quality, maxWidth: this.options.maxWidth, maxHeight: this.options.maxHeight, everyNthFrame: 1,
        }, sessionId)
      } catch (_screencastUnavailable) {
        // Ignore if screencast is already active or unavailable.
      }
      return await this.call(method, params, sessionId)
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
      this.pending.set(id, { method, resolve, reject, timer })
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
      else pending.reject(new EnvironmentViewError(`The browser refused ${pending.method}: ${message.error.message}`, 'VIEW_CONNECT'))
      return
    }
    this.event(message.method ?? '', message.params ?? {}, message.sessionId)
  }

  /** Close the unused standby page once the Agent has opened a page of its own at the same moment. */
  private dropStandby(): void {
    const standby = this.standby
    if (standby === undefined || !this.pages.some(targetId => targetId !== standby.targetId)) return
    this.standby = undefined
    if (!standby.urls.includes(this.targetUrls.get(standby.targetId) ?? '')) return
    // A page that is gone already needs no closing.
    this.call('Target.closeTarget', { targetId: standby.targetId }).catch((_gone: unknown) => {})
  }

  private event(method: string, params: Record<string, unknown>, sessionId: string | undefined): void {
    if (sessionId !== undefined && sessionId === this.page?.sessionId) this.options.sink.pageEvent?.(method, params)
    switch (method) {
      case 'Target.targetCreated': {
        const created = targetInfo.safeParse(params)
        if (created.success && created.data.targetInfo.type === 'page') {
          const { targetId, url, title } = created.data.targetInfo
          this.targetUrls.set(targetId, url ?? '')
          this.targetTitles.set(targetId, title ?? '')
          if (!this.pages.includes(targetId)) this.pages.push(targetId)
          this.preferredTargetId = undefined
          this.follow()
          this.dropStandby()
        }
        return
      }
      case 'Target.targetInfoChanged': {
        const changed = targetInfo.safeParse(params)
        if (changed.success && changed.data.targetInfo.type === 'page') {
          const { targetId, url, title } = changed.data.targetInfo
          if (url !== undefined) this.targetUrls.set(targetId, url)
          if (title !== undefined) this.targetTitles.set(targetId, title)
          if (this.page !== undefined) {
            this.emitBrowserMeta()
            if (this.page.targetId === targetId) void this.refreshBrowserMeta(this.page.sessionId)
          }
        }
        return
      }
      case 'Target.targetDestroyed': {
        const gone = destroyed.safeParse(params)
        if (!gone.success) return
        this.targetUrls.delete(gone.data.targetId)
        this.targetTitles.delete(gone.data.targetId)
        if (this.preferredTargetId === gone.data.targetId) this.preferredTargetId = undefined
        const index = this.pages.indexOf(gone.data.targetId)
        if (index >= 0) this.pages.splice(index, 1)
        if (this.page?.targetId === gone.data.targetId) { this.page = undefined; this.follow() }
        else if (this.page !== undefined) this.emitBrowserMeta()
        return
      }
      case 'Target.detachedFromTarget': {
        const lost = detached.safeParse(params)
        if (lost.success && this.page?.sessionId === lost.data.sessionId) { this.page = undefined; this.follow() }
        return
      }
      case 'Page.frameNavigated': {
        const navigated = frameNavigated.safeParse(params)
        if (!navigated.success || sessionId === undefined || sessionId !== this.page?.sessionId) return
        if (navigated.data.frame.parentId === undefined) {
          this.targetUrls.set(this.page.targetId, navigated.data.frame.url)
          this.emitBrowserMeta()
          void this.refreshBrowserMeta(sessionId)
        }
        return
      }
      case 'Page.domContentEventFired':
      case 'Page.loadEventFired': {
        if (sessionId !== undefined && sessionId === this.page?.sessionId) {
          void this.refreshBrowserMeta(sessionId)
        }
        return
      }
      case 'Page.screencastFrame': {
        const frame = screencast.safeParse(params)
        if (!frame.success || sessionId === undefined || sessionId !== this.page?.sessionId) return
        this.framedSessions.add(sessionId)
        const { data, metadata } = frame.data
        this.options.sink.frame(data, metadata.deviceWidth, metadata.deviceHeight)
        this.call('Page.screencastFrameAck', { sessionId: frame.data.sessionId }, sessionId).catch((error: unknown) => { this.fail(connectionFailure(error)) })
        return
      }
      default:
    }
  }

  /** Show the preferred or newest page; selections run one at a time, so a burst of events attaches once. */
  private follow(): void {
    this.selecting = this.selecting.then(async () => {
      if (this.ended) return
      const targetId = this.preferredTargetId !== undefined && this.pages.includes(this.preferredTargetId)
        ? this.preferredTargetId
        : this.pages.at(-1)
      if (targetId === undefined) {
        this.page = undefined
        this.options.sink.pageLeft?.()
        this.canGoBack = false
        this.canGoForward = false
        this.options.sink.waiting()
        return
      }
      if (this.page?.targetId === targetId) return
      const previous = this.page
      this.page = undefined
      this.options.sink.pageLeft?.()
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
      try {
        await this.call('Page.enable', {}, sessionId)
      } catch (_pageEnableUnavailable) {
        // Fake or restricted CDP endpoints may not implement Page.enable.
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- async calls above can close or replace the active page.
      if (!this.ended && this.page?.sessionId === sessionId) {
        await this.refreshBrowserMeta(sessionId)
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- async calls above can close or replace the active page.
      if (!this.framedSessions.has(sessionId) && !this.ended && this.page?.sessionId === sessionId) {
        try {
          const shot = await this.call('Page.captureScreenshot', { format: 'jpeg', quality: this.options.quality }, sessionId)
          if (typeof shot['data'] === 'string' && shot['data'].length > 0 && !this.framedSessions.has(sessionId)) {
            this.framedSessions.add(sessionId)
            this.options.sink.frame(shot['data'], this.options.maxWidth, Math.round(this.options.maxWidth * 0.7))
          }
        } catch (_screenshotUnavailable) {
          // Fake or restricted CDP endpoints rely solely on Page.screencastFrame events.
        }
      }
    }).catch((error: unknown) => { this.fail(connectionFailure(error)) })
  }

  private async refreshBrowserMeta(sessionId: string): Promise<void> {
    if (this.ended || this.page?.sessionId !== sessionId) return
    const targetId = this.page.targetId
    try {
      const rawHistory = await this.call('Page.getNavigationHistory', {}, sessionId)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- async call above can end or replace the active page.
      if (this.ended || this.page?.sessionId !== sessionId) return
      const parsed = navigationHistory.safeParse(rawHistory)
      if (parsed.success) {
        const { currentIndex, entries } = parsed.data
        this.canGoBack = currentIndex > 0
        this.canGoForward = currentIndex >= 0 && currentIndex < entries.length - 1
        const activeEntry = entries[currentIndex]
        if (activeEntry !== undefined) {
          if (activeEntry.url !== '') this.targetUrls.set(targetId, activeEntry.url)
          if (activeEntry.title !== undefined && activeEntry.title !== '') {
            const currentTitle = this.targetTitles.get(targetId) ?? ''
            const isProvisionalHostTitle = activeEntry.url.includes(activeEntry.title)
            if (currentTitle === '' || !isProvisionalHostTitle) {
              this.targetTitles.set(targetId, activeEntry.title)
            }
          }
        }
      }
    } catch (_historyUnavailable) {
      // Fake or restricted CDP endpoints may not implement Page.getNavigationHistory.
    }
    this.emitBrowserMeta()
  }

  private emitBrowserMeta(): void {
    const activePage = this.page
    if (activePage === undefined || this.ended) return
    const url = this.targetUrls.get(activePage.targetId) ?? ''
    const title = this.targetTitles.get(activePage.targetId) ?? ''
    const tabs = this.pages.map(targetId => ({
      targetId,
      title: this.targetTitles.get(targetId) ?? '',
      url: this.targetUrls.get(targetId) ?? '',
      active: targetId === activePage.targetId,
    }))
    this.options.sink.browserMeta?.({
      url,
      title,
      canGoBack: this.canGoBack,
      canGoForward: this.canGoForward,
      tabs,
    })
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
