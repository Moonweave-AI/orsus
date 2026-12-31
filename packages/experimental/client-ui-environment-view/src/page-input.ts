/** Orders a person's input to a browser page, so that a reload never overtakes a Back or Forward press. @module */
import { z } from 'zod'
import type { TakeoverId, ViewInput } from './types.ts'

const started = z.object({ frameId: z.string(), loaderId: z.string(), url: z.string(), navigationType: z.string() })
const navigated = z.object({ type: z.string().optional(), frame: z.object({ loaderId: z.string(), url: z.string() }) })
const moved = z.object({ frameId: z.string() })

/** A history navigation that Chromium has started and whose page is not shown yet. */
interface HistorySwitch extends z.infer<typeof started> {
  /** Milliseconds since the epoch after which the page is no longer awaited. */
  readonly expiresAt: number
  /** Takeover in which the person pressed Reload meanwhile. */
  reloadBy?: TakeoverId
}

/** An input that has not been sent yet and still takes in a later one. */
interface WaitingInput {
  input: ViewInput
  sent: Promise<boolean>
}

/** What {@link PageInput} needs from the view that owns the page. */
export interface PageInputOptions {
  /**
   * Send one input to the page.
   * @param input - the input.
   * @returns whether the page accepted it.
   */
  send(input: ViewInput): Promise<boolean>
  /** @returns the takeover in which this viewer controls the page, or `undefined` while it only watches. */
  holder(): TakeoverId | undefined
  /** @returns milliseconds since the epoch. */
  now(): number
  /** Longest wait for a history page, in milliseconds. */
  readonly limitMs: number
  /** @param error - why a reload that waited for its page could not be sent. */
  warn(error: unknown): void
}

/**
 * Sends input in order and holds a reload back while a Back or Forward page is on its way. Chromium cancels that
 * navigation when it receives a reload, and then reloads the page being left. The reload is sent once the page is shown,
 * also when that is a redirect or an error page. A second press sends it at once. Any other navigation, the end of the
 * person's takeover, and the time limit drop it. Pointer moves in a row and scrolls in a row that wait for a busy page
 * become one.
 */
export class PageInput {
  private pending: HistorySwitch | undefined
  private waiting: WaitingInput | undefined
  private last: Promise<unknown> = Promise.resolve()

  /** @param options - the page, its controller and the time limit. */
  constructor(private readonly options: PageInputOptions) {}

  /**
   * Apply one input after the inputs before it.
   * @param input - the input.
   * @returns whether the page accepted it; `true` for a reload that is held back.
   */
  apply(input: ViewInput): Promise<boolean> {
    const joined = this.waiting === undefined ? undefined : joinInputs(this.waiting.input, input)
    if (this.waiting !== undefined && joined !== undefined) {
      this.waiting.input = joined
      return this.waiting.sent
    }
    const entry: WaitingInput = { input, sent: Promise.resolve(false) }
    this.waiting = entry
    entry.sent = this.enqueue(() => {
      if (this.waiting === entry) this.waiting = undefined
      return this.deliver(entry.input)
    })
    return entry.sent
  }

  private deliver(input: ViewInput): Promise<boolean> {
    if (input.type === 'browser-nav' && input.action === 'reload') {
      const { pending } = this
      const holder = this.options.holder()
      if (pending !== undefined && holder !== undefined && pending.reloadBy !== holder && this.options.now() < pending.expiresAt) {
        pending.reloadBy = holder
        return Promise.resolve(true)
      }
    }
    if (input.type === 'browser-nav' || input.type === 'navigate' || input.type === 'select-tab') this.leave()
    return this.options.send(input)
  }

  /**
   * Follow the navigations of the page.
   * @param method - name of a DevTools event of the page.
   * @param params - its parameters.
   */
  observe(method: string, params: unknown): void {
    if (method === 'Page.frameStartedNavigating') {
      const { data } = started.safeParse(params)
      if (data?.navigationType.startsWith('history') === true) {
        this.pending = { ...data, expiresAt: this.options.now() + this.options.limitMs }
      } else if (data !== undefined && data.frameId === this.pending?.frameId) this.leave()
    } else if (method === 'Page.frameNavigated') {
      const { data } = navigated.safeParse(params)
      if (data === undefined || this.pending === undefined) return
      // A page restored from the back/forward cache keeps the loader of its first visit.
      const shown = data.type === 'BackForwardCacheRestore'
        ? data.frame.url === this.pending.url.split('#', 1)[0]
        : data.frame.loaderId === this.pending.loaderId
      if (shown) this.shown(this.pending)
    } else if (method === 'Page.navigatedWithinDocument' && this.pending?.navigationType === 'historySameDocument') {
      if (moved.safeParse(params).data?.frameId === this.pending.frameId) this.shown(this.pending)
    }
  }

  /** Forget the history navigation and a reload that waits for it, as when the view follows another page. */
  leave(): void {
    this.pending = undefined
  }

  private shown({ reloadBy, expiresAt }: HistorySwitch): void {
    this.leave()
    if (reloadBy === undefined || this.options.now() >= expiresAt) return
    this.enqueue(() => this.options.holder() === reloadBy
      ? this.options.send({ type: 'browser-nav', action: 'reload' })
      : Promise.resolve(false)).catch((error: unknown) => { this.options.warn(error) })
  }

  private enqueue(send: () => Promise<boolean>): Promise<boolean> {
    const sent = this.last.then(send)
    this.last = sent.catch((_reportedToTheCaller: unknown) => {})
    return sent
  }
}

/** One input with the effect of two in a row, or `undefined` when both must be sent. */
function joinInputs(first: ViewInput, next: ViewInput): ViewInput | undefined {
  if (first.type === 'pointer' && next.type === 'pointer') {
    return first.action === 'move' && next.action === 'move' && first.button === next.button && first.modifiers === next.modifiers
      ? next : undefined
  }
  if (first.type === 'wheel' && next.type === 'wheel' && first.modifiers === next.modifiers) {
    return { ...next, deltaX: first.deltaX + next.deltaX, deltaY: first.deltaY + next.deltaY }
  }
  return undefined
}
