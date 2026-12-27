/** Carrier-independent tab commands and renderer-facing state. */
import { createSnapshotStore, type BoundActions, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { BrowserFrameState } from './BrowserFrame.ts'
import type { BrowserPage, BrowserPageFactory } from './BrowserPage.ts'
import { currentBrowserTarget, type BrowserTabState } from './BrowserPersistence.ts'
import type { BrowserStore } from './store.ts'
import type { DesktopFeed } from './desktop-feed.ts'
import type { ShareAccess } from './share-access.ts'
import { createRecentPages, type RecentPages } from './recent.ts'
import { parseBrowserAddress, type BrowserAddressFailure, type BrowserTarget } from './url.ts'

/** Live tab state; navigation comes from its provider and draft validation stays local. */
export interface BrowserControllerState {
  readonly frame: BrowserFrameState
  /** Address of a page that crashed, loaded again only when the person asks. */
  readonly restoreTarget: BrowserTarget | undefined
  readonly addressFailure: BrowserAddressFailure | undefined
  readonly addressRevision: number
}

/** Construction inputs for one tab occurrence. */
export interface BrowserControllerOptions {
  readonly tabId: TabId
  readonly signal: AbortSignal
  readonly applicationOrigin: string
  readonly initial: BrowserTabState | undefined
  readonly actions: BoundActions<BrowserStore>
  readonly createPage: BrowserPageFactory
  readonly openTab: (url: string) => void
  /** Search address for words typed into the address bar, read at each submit so it follows the language. */
  readonly searchUrl?: (() => string) | undefined
  /** Records a page that finished loading. */
  readonly visited?: ((target: BrowserTarget) => void) | undefined
}

/** Owns input validation and page lifetime without inspecting the carrier type. */
export class BrowserController implements HostObservable<BrowserControllerState> {
  private readonly page: BrowserPage
  private readonly store: SnapshotStore<BrowserControllerState>
  private readonly unsubscribe: () => void
  private actions: BoundActions<BrowserStore>
  private checkpoint: BrowserTabState | undefined
  private started = false
  private disposed = false
  private disposal: Promise<void> | undefined
  private readonly abort = (): void => { void this.dispose() }

  /** @param options - identity, persistence, page factory and source-tab navigation. */
  constructor(private readonly options: BrowserControllerOptions) {
    this.actions = options.actions
    this.checkpoint = options.initial
    this.page = options.createPage({
      initial: options.initial,
      persist: (state) => {
        if (this.disposed) return
        this.checkpoint = state
        this.actions.replace(options.tabId, state)
      },
      openRequested: (value) => {
        if (this.disposed) return
        const result = parseBrowserAddress(value, options.applicationOrigin)
        if (!result.ok) { this.addressFailed(result.reason); return }
        options.openTab(result.target.url)
      },
    })
    this.store = createSnapshotStore({ frame: this.page.frame.getSnapshot(),
      restoreTarget: crashedTarget(this.checkpoint), addressFailure: undefined, addressRevision: 0 })
    this.unsubscribe = this.page.frame.subscribe(() => {
      if (this.disposed) return
      const current = this.store.getSnapshot()
      const frame = this.page.frame.getSnapshot()
      const changed = frame.target?.url !== current.frame.target?.url
      if (!frame.loading && frame.error === undefined && frame.target !== undefined) options.visited?.(frame.target)
      this.store.set({ frame, restoreTarget: frame.target === undefined ? crashedTarget(this.checkpoint) : undefined,
        addressFailure: changed ? undefined : current.addressFailure,
        addressRevision: current.addressRevision + Number(changed) })
    })
    options.signal.addEventListener('abort', this.abort, { once: true })
  }

  /** @returns immutable state for the common toolbar. */
  getSnapshot = (): BrowserControllerState => this.store.getSnapshot()
  /** @param listener - state invalidation. @returns unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  /**
   * Attach the page without transferring ownership of its tab occurrence.
   * @param viewportId - mounted content container.
   * @returns physical attachment cleanup only.
   */
  mount(viewportId: string): () => void {
    this.publishSaved()
    return this.page.presentation.mount(viewportId)
  }

  /**
   * Consume initial navigation once: a saved page loads as in any browser, unless it crashed.
   * @param initialUrl - explicit typed-open address, used while nothing is saved.
   */
  start(initialUrl: string | undefined): void {
    if (this.started || this.disposed) return
    this.started = true
    const saved = currentBrowserTarget(this.options.initial)
    if (saved === undefined) {
      if (initialUrl !== undefined) this.loadUrl(initialUrl)
    } else if (this.options.initial?.failure?.kind !== 'crash') {
      // The saved title and icon show until the page reports its own.
      const parsed = parseBrowserAddress(saved.url, this.options.applicationOrigin)
      if (!parsed.ok) this.addressFailed(parsed.reason)
      else this.command(() => { this.page.frame.loadUrl(saved) })
    }
  }

  /** Load a crashed page again. */
  restore(): void {
    const target = this.store.getSnapshot().restoreTarget
    if (target !== undefined) this.loadUrl(target.url)
  }

  /**
   * Validate an address before navigation, publishing invalid input for correction.
   * @param value - address-bar or typed-open input.
   */
  loadUrl(value: string): void {
    if (this.disposed) return
    const parsed = parseBrowserAddress(value, this.options.applicationOrigin, this.options.searchUrl?.())
    if (!parsed.ok) { this.addressFailed(parsed.reason); return }
    this.command(() => { this.page.frame.loadUrl(parsed.target) })
  }

  /** Delegate Back to the page's navigation provider. */
  goBack(): void { this.command(() => { this.page.frame.goBack() }) }
  /** Delegate Forward to the page's navigation provider. */
  goForward(): void { this.command(() => { this.page.frame.goForward() }) }
  /** Restore a saved address, or reload the already requested page. */
  reload(): void {
    if (this.store.getSnapshot().restoreTarget !== undefined) this.restore()
    else this.command(() => { this.page.frame.reload() })
  }

  /** Stop the current load. */
  stop(): void { if (!this.disposed) this.page.frame.stop() }

  /**
   * Set the magnification of the page and tell the carrier.
   * @param factor - page magnification, limited to 25%-500%.
   */
  setZoom(factor: number): void {
    if (!this.disposed) this.page.frame.setZoom(Math.min(5, Math.max(0.25, Math.round(factor * 100) / 100)))
  }

  /**
   * Whether the page has a search the toolbar can offer.
   * @returns whether this carrier can search inside the page.
   */
  get canFind(): boolean { return this.page.frame.finder !== undefined }

  /**
   * Highlight the next match inside the page; carriers that cannot read the page ignore it.
   * @param text - words to find; empty clears the highlight.
   * @param forward - search direction.
   */
  find(text: string, forward: boolean): void {
    if (this.disposed) return
    if (text === '') this.page.frame.finder?.stop()
    else this.page.frame.finder?.find(text, forward)
  }

  /**
   * Redirect future checkpoint writes to a replacement Session binding.
   * @param actions - replacement persistence writer.
   */
  rebind(actions: BoundActions<BrowserStore>): void { this.actions = actions }

  /**
   * Release the page and detach occurrence and state listeners.
   * @returns after page teardown; repeated callers join the same disposal.
   */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.disposed = true
    this.options.signal.removeEventListener('abort', this.abort)
    this.unsubscribe()
    this.disposal = this.page.frame.dispose()
    return this.disposal
  }

  private publishSaved(): void {
    if (this.checkpoint !== undefined) this.actions.replace(this.options.tabId, this.checkpoint)
  }

  private addressFailed(reason: BrowserAddressFailure): void {
    this.store.set({ ...this.store.getSnapshot(), addressFailure: reason })
  }

  private command(run: () => void): void {
    if (this.disposed) return
    const current = this.store.getSnapshot()
    this.store.set({ ...current, addressFailure: undefined, addressRevision: current.addressRevision + 1 })
    run()
  }
}

// Only a crashed page waits to be asked.
function crashedTarget(state: BrowserTabState | undefined): BrowserTarget | undefined {
  return state?.failure?.kind === 'crash' ? currentBrowserTarget(state) : undefined
}

/** Values available once a Sidebar body has committed its content container. */
export interface BrowserMountRequest {
  readonly tabId: TabId
  readonly signal: AbortSignal
  readonly viewportId: string
  readonly applicationOrigin: string
  readonly initial: BrowserTabState | undefined
  readonly initialUrl: string | undefined
  readonly openTab: (url: string) => void
}

/** Plain Slot callbacks and a framework-bound state source, not a desktop protocol. */
export interface BrowserInjected {
  readonly keyedHooks: {
    readonly browserState: (key: string) => HostObservable<BrowserControllerState> | undefined
  }
  /** @param request - committed tab and container. @returns ends physical attachment without closing the tab. */
  mount(request: BrowserMountRequest): () => void
  /** @returns after every page has been disposed. */
  dispose(): Promise<void>
  /** @param actions - writer from a recreated Session binding. */
  rebind(actions: BoundActions<BrowserStore>): void
  /** @param tabId - owning tab. @param value - address input. */
  loadUrl(tabId: TabId, value: string): void
  /** @param tabId - tab whose saved address the user requested to restore. */
  restore(tabId: TabId): void
  /** @param tabId - owning tab. */
  goBack(tabId: TabId): void
  /** @param tabId - owning tab. */
  goForward(tabId: TabId): void
  /** Restore a saved address or reload its page. @param tabId - owning tab. */
  reload(tabId: TabId): void
  /** @param tabId - owning tab whose load is stopped. */
  stop(tabId: TabId): void
  /** @param tabId - owning tab. @param factor - page magnification. */
  setZoom(tabId: TabId, factor: number): void
  /** Recently visited pages, shown on the start page. */
  readonly recent: RecentPages
  /** Downloads, permission questions, page keys and agent use; absent outside Desktop. */
  readonly desktop: DesktopFeed | undefined
  /** Whether an agent of this Session can drive a tab; absent outside Desktop. */
  readonly shareAccess?: ShareAccess | undefined
  /** @param tabId - owning tab. @returns whether the page can be searched. */
  canFind(tabId: TabId): boolean
  /** @param tabId - owning tab. @param text - words, empty to clear. @param forward - direction. */
  find(tabId: TabId, text: string, forward: boolean): void
}

/**
 * Own tab-occurrence controllers behind Session-scoped callbacks.
 * @param actions - persisted view-state writer.
 * @param createPage - composition-selected provider.
 * @param isTabOpen - authoritative layout membership, independent of mounted bodies and plugin lifetime.
 * @param searchUrl - search address for typed words; absent treats every value as an address.
 * @param services - recent pages and Desktop notices shared by every Session.
 * @returns tab callbacks.
 */
export function createBrowserControllers(actions: BoundActions<BrowserStore>, createPage: BrowserPageFactory,
  isTabOpen: (tabId: TabId) => boolean, searchUrl?: () => string,
  services: {
    readonly recent?: RecentPages
    readonly desktop?: DesktopFeed | undefined
    readonly shareAccess?: ShareAccess | undefined
  } = {}): BrowserInjected {
  const recent = services.recent ?? createRecentPages()
  let currentActions = actions
  const controllers = new Map<TabId, {
    readonly signal: AbortSignal
    readonly controller: BrowserController
    readonly forget: () => void
  }>()
  const controller = (id: TabId): BrowserController | undefined => controllers.get(id)?.controller
  return {
    keyedHooks: { browserState: key => controller(key as TabId) },
    mount(request) {
      const { tabId, signal } = request
      if (signal.aborted) return () => {}
      let held = controllers.get(tabId)
      if (held?.signal !== signal) {
        if (held !== undefined) {
          held.signal.removeEventListener('abort', held.forget)
          void held.controller.dispose()
        }
        const created = new BrowserController({ ...request, actions: currentActions, createPage, searchUrl, visited: recent.add })
        const forget = (): void => {
          controllers.delete(tabId)
          // Plugin unload also aborts occurrences; only layout removal deletes saved navigation.
          if (!isTabOpen(tabId)) currentActions.forget(tabId)
        }
        held = { signal, controller: created, forget }
        controllers.set(tabId, held)
        signal.addEventListener('abort', forget, { once: true })
      }
      const hide = held.controller.mount(request.viewportId)
      held.controller.start(request.initialUrl)
      return hide
    },
    dispose: async () => {
      const pending = [...controllers.values()].map(({ signal, controller, forget }) => {
        signal.removeEventListener('abort', forget)
        return controller.dispose()
      })
      controllers.clear()
      await Promise.all(pending)
    },
    rebind: (actions) => {
      currentActions = actions
      for (const { controller } of controllers.values()) controller.rebind(actions)
    },
    loadUrl: (id, value) => { controller(id)?.loadUrl(value) },
    restore: (id) => { controller(id)?.restore() },
    goBack: (id) => { controller(id)?.goBack() },
    goForward: (id) => { controller(id)?.goForward() },
    reload: (id) => { controller(id)?.reload() },
    stop: (id) => { controller(id)?.stop() },
    setZoom: (id, factor) => { controller(id)?.setZoom(factor) },
    recent,
    desktop: services.desktop,
    shareAccess: services.shareAccess,
    canFind: id => controller(id)?.canFind === true,
    find: (id, text, forward) => { controller(id)?.find(text, forward) },
  }
}
