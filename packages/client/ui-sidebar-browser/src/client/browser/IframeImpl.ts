/** Iframe navigation provider with bounded application-known history. */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { IframePresentation } from '../view/IframePresentation.ts'
import { emptyBrowserFrame, type BrowserFrame, type BrowserFrameState, type BrowserLoadError } from './BrowserFrame.ts'
import type { BrowserPageOptions } from './BrowserPage.ts'
import { BrowserNavigation } from './BrowserNavigation.ts'
import type { BrowserInspect, BrowserPreview } from './preview.ts'
import type { BrowserTarget } from './url.ts'
import { isLoopbackHostname } from '../../types.ts'

/** Owns iframe navigation; the view reports loads without reading cross-origin content. */
export class IframeImpl implements BrowserFrame {
  private readonly navigation: BrowserNavigation
  private readonly store: SnapshotStore<BrowserFrameState>
  private stopped = false
  private zoom = 1
  private preview: BrowserPreview | undefined
  private error: BrowserLoadError | undefined
  private disposed = false
  private disposal: Promise<void> | undefined

  /**
   * @param options - initial checkpoint and persistence writer.
   * @param presentation - iframe DOM adapter.
   * @param inspect - asks the Host whether a page allows embedding; absent embeds every page.
   * @param secure - whether the application is HTTPS, which cannot embed an HTTP page.
   */
  constructor(private readonly options: BrowserPageOptions, private readonly presentation: IframePresentation,
    private readonly inspect?: BrowserInspect,
    private readonly secure: boolean = globalThis.location.protocol === 'https:') {
    this.navigation = new BrowserNavigation(options.initial)
    this.store = createSnapshotStore(emptyBrowserFrame())
  }

  /**
   * Record a controlled load or a later navigation to an unreadable address.
   * @param revision - document generation whose iframe emitted load.
   */
  handleLoaded(revision: number): void {
    if (this.disposed) return
    this.navigation.frameLoaded(revision)
    this.publish()
  }

  /**
   * Publish a failure only for the current document generation.
   * @param revision - document generation whose iframe reported failure.
   */
  handleLoadFailed(revision: number): void {
    if (this.disposed || this.navigation.snapshot.request?.revision !== revision) return
    this.error = { code: undefined, description: undefined }
    this.publish()
  }

  /** @returns immutable navigation state. */
  getSnapshot = (): BrowserFrameState => this.store.getSnapshot()
  /** @param listener - state invalidation. @returns unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener)

  /** @param target - validated address; submitting the current address reloads it. */
  loadUrl(target: BrowserTarget): void {
    if (this.disposed) return
    const request = BrowserNavigation.current(this.navigation.snapshot)?.url === target.url
      ? this.navigation.reload() : this.navigation.navigate(target)
    this.load(request)
  }

  /** Move through application-known history while the iframe address remains known. */
  goBack(): void { if (!this.disposed) this.load(this.navigation.back()) }
  /** Move through application-known history while the iframe address remains known. */
  goForward(): void { if (!this.disposed) this.load(this.navigation.forward()) }
  /** Reload the last application-known address. */
  reload(): void { if (!this.disposed) this.load(this.navigation.reload()) }

  /** Abandon the current load and remove the partly loaded document. */
  stop(): void {
    if (this.disposed || !this.store.getSnapshot().loading) return
    this.stopped = true
    this.presentation.clear()
    this.publish()
  }

  /** @param factor - page magnification. */
  setZoom(factor: number): void {
    if (this.disposed) return
    this.zoom = factor
    this.presentation.zoom(factor)
    this.store.set({ ...this.store.getSnapshot(), zoom: factor })
  }

  /** @returns after the presentation has been removed; repeated calls join disposal. */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.disposed = true
    this.presentation.dispose()
    this.disposal = Promise.resolve()
    return this.disposal
  }

  private load(request: ReturnType<BrowserNavigation['navigate']> | undefined): void {
    if (request === undefined) return
    this.error = undefined
    this.stopped = false
    this.preview = undefined
    this.publish()
    // Loopback HTTP is exempt from mixed-content blocking.
    if (this.secure && request.target.kind === 'http' && !isLoopbackHostname(new URL(request.target.url).hostname)) {
      this.showPreview(request.revision, { reason: 'insecure', title: '', description: '', text: [] })
    } else this.presentation.show({ target: request.target, revision: request.revision })
    void this.checkEmbedding(request)
  }

  // The frame cannot report a refusal itself: a refused page fires `load` over an empty document.
  private async checkEmbedding(request: NonNullable<ReturnType<BrowserNavigation['navigate']>>): Promise<void> {
    if (this.inspect === undefined) return
    const preview = await this.inspect(request.target.url, this.secure)
    if (preview === undefined || this.disposed || this.navigation.snapshot.request?.revision !== request.revision) return
    if (preview.reason !== 'unchecked') { this.showPreview(request.revision, preview); return }
    // A mixed-content page stays text even when the Host could not fetch it.
    if (this.preview !== undefined) return
    this.preview = preview
    this.publish()
  }

  private showPreview(revision: number, preview: BrowserPreview): void {
    const shown = this.preview !== undefined
    this.preview = preview
    this.presentation.clear()
    // A second report for the same document must not count as a second load.
    if (!shown) this.navigation.frameLoaded(revision)
    this.publish()
  }

  private snapshot(): BrowserFrameState {
    const state = this.navigation.snapshot
    const target = BrowserNavigation.current(state)
    return { target, address: target === undefined ? 'empty' : state.navigation.status === 'unknown' ? 'unknown' : 'requested',
      loading: state.navigation.status === 'loading' && this.error === undefined && !this.stopped,
      canGoBack: this.navigation.canGoBack, canGoForward: this.navigation.canGoForward,
      error: this.error, ...this.zoom === 1 ? {} : { zoom: this.zoom },
      ...this.preview === undefined ? {} : { preview: this.preview } }
  }

  private publish(): void {
    this.store.set(this.snapshot())
    this.options.persist(this.navigation.snapshot)
  }
}
