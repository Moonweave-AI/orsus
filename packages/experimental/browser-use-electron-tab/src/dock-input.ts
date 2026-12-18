/** Human interaction with one Electron page through the authenticated environment view. @module */
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ElectronTabBridge } from './bridge.ts'
import { AgentBrowserTabError } from './errors.ts'
import { checkSiteNavigationPolicy, type SitePolicy } from './policy.ts'

interface Point {
  readonly x: number
  readonly y: number
  readonly modifiers: number
}

/** Browser events accepted from a human who owns the environment view input lease. */
export type DockInput =
  | (Point & { readonly type: 'pointer'; readonly action: 'move' | 'down' | 'up'; readonly button: 'none' | 'left' | 'middle' | 'right'; readonly clicks: number })
  | (Point & { readonly type: 'wheel'; readonly deltaX: number; readonly deltaY: number })
  | { readonly type: 'key'; readonly action: 'down' | 'up'; readonly key: string; readonly code: string; readonly text?: string; readonly modifiers: number; readonly windowsVirtualKeyCode?: number }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'navigate'; readonly url: string }
  | { readonly type: 'browser-nav'; readonly action: 'back' | 'forward' | 'reload' | 'new-tab' }
  | { readonly type: 'select-tab'; readonly targetId: string }

function isEntry(value: unknown): value is { id: number; url: string; title?: string } {
  return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'number'
    && 'url' in value && typeof value.url === 'string' && (!('title' in value) || typeof value.title === 'string')
}

/** Restricts the dock to the current tab, including history navigation. */
export class DockPage {
  /** Whether Chromium reported an earlier history entry. */
  canGoBack = false
  /** Whether Chromium reported a later history entry. */
  canGoForward = false
  private revision = 0
  private readonly closed = new AbortController()

  /** @param options - Tab ownership, policy and page metadata callbacks. */
  constructor(private readonly options: {
    bridge: ElectronTabBridge
    tabId: string
    targetId: string
    timeoutMs: number
    policy: () => SitePolicy
    loopbackUrl: string | undefined
    assertInput: () => void
    update: (url: string, title?: string) => void
    warn: (message: string, error?: unknown) => void
  }) {}

  /**
   * Track main page navigation even when the agent CDP connection is idle.
   * @returns Disposer for event subscriptions and outstanding commands.
   */
  watch(): () => void {
    const { bridge, tabId, timeoutMs, warn } = this.options
    const refresh = (): void => {
      if (this.closed.signal.aborted) return
      void this.history(AbortSignal.any([this.closed.signal, AbortSignal.timeout(timeoutMs)])).catch(report)
    }
    const report = (error: unknown): void => {
      if (!this.closed.signal.aborted) warn('Unable to read browser tab history.', error)
    }
    const unsubscribe = bridge.onCdpEvent(tabId, (event) => {
      if (event.sessionId !== undefined) return
      const frame = event.params?.frame
      if (event.method === 'Page.frameNavigated' && typeof frame === 'object' && frame !== null && !('parentId' in frame)
        && 'url' in frame && typeof frame.url === 'string') this.options.update(frame.url)
      if (event.method === 'Page.loadEventFired' || event.method === 'Page.navigatedWithinDocument') refresh()
    })
    void bridge.sendCdpCommand(tabId, 'Page.enable', {}, undefined, AbortSignal.any([
      this.closed.signal, AbortSignal.timeout(timeoutMs),
    ])).then(refresh, report)
    return () => {
      this.closed.abort()
      unsubscribe()
    }
  }

  private async history(signal: AbortSignal) {
    const { bridge, tabId } = this.options
    const revision = ++this.revision
    const { entries, currentIndex } = await bridge.sendCdpCommand(tabId, 'Page.getNavigationHistory', {}, undefined, signal)
    signal.throwIfAborted()
    if (!Array.isArray(entries) || typeof currentIndex !== 'number') return
    const current: unknown = entries[currentIndex]
    if (!isEntry(current)) return
    if (revision === this.revision) {
      this.canGoBack = currentIndex > 0
      this.canGoForward = currentIndex + 1 < entries.length
      this.options.update(current.url, current.title)
    }
    return { entries, currentIndex }
  }

  private allow(url: string): string {
    const decision = checkSiteNavigationPolicy(url, this.options.policy(), this.options.loopbackUrl)
    if (!decision.allowed) throw new AgentBrowserTabError(decision.reason, 'AGENT_TAB_NAVIGATION_BLOCKED')
    return decision.normalizedUrl
  }

  /**
   * Forward one authorized input to the current page.
   * @param input - Human event from the dock.
   * @param signal - Cancel on client disconnect or loss of input ownership.
   * @returns Completion after Chromium accepts the command.
   */
  async send(input: DockInput, signal: AbortSignal): Promise<void> {
    const { bridge, tabId, timeoutMs, assertInput } = this.options
    const live = AbortSignal.any([signal, this.closed.signal, AbortSignal.timeout(timeoutMs)])
    assertInput()
    live.throwIfAborted()
    const command = async (method: string, params: Record<string, unknown>): Promise<void> => {
      assertInput()
      live.throwIfAborted()
      const result = await bridge.sendCdpCommand(tabId, method, params, undefined, live)
      if (result.errorText) throw new AgentBrowserTabError('Browser navigation failed.', 'AGENT_TAB_CDP_REFUSED')
    }
    switch (input.type) {
      case 'pointer':
        return command('Input.dispatchMouseEvent', {
          type: { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' }[input.action],
          x: input.x, y: input.y, button: input.button, clickCount: input.clicks, modifiers: input.modifiers,
        })
      case 'wheel':
        return command('Input.dispatchMouseEvent', {
          type: 'mouseWheel', x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY, modifiers: input.modifiers,
        })
      case 'key':
        return command('Input.dispatchKeyEvent', {
          type: input.action === 'up' ? 'keyUp' : input.text ? 'keyDown' : 'rawKeyDown',
          key: input.key, code: input.code, modifiers: input.modifiers,
          ...(input.action === 'down' && input.text ? { text: input.text } : {}),
          ...(input.windowsVirtualKeyCode === undefined ? {} : { windowsVirtualKeyCode: input.windowsVirtualKeyCode }),
        })
      case 'text':
        return command('Input.insertText', { text: input.text })
      case 'navigate':
        return command('Page.navigate', { url: this.allow(input.url) })
      case 'select-tab':
        if (input.targetId === this.options.targetId) return
        throw new AgentBrowserTabError('Cannot access another browser tab.', 'AGENT_TAB_CDP_REFUSED')
      case 'browser-nav': {
        if (input.action === 'new-tab') throw new AgentBrowserTabError('Only one agent tab is available.', 'AGENT_TAB_CDP_REFUSED')
        if (input.action === 'reload') return command('Page.reload', {})
        const history = await this.history(live)
        const entry: unknown = history?.entries[history.currentIndex + (input.action === 'back' ? -1 : 1)]
        if (!isEntry(entry)) throw new AgentBrowserTabError('History entry unavailable.', 'AGENT_TAB_CDP_REFUSED')
        this.allow(entry.url)
        return command('Page.navigateToHistoryEntry', { entryId: entry.id })
      }
      default:
        return assertNever(input)
    }
  }
}
