/** Carrier-neutral page navigation and observable state. */
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { DesktopBrowserLeaseId } from '../../types.ts'
import type { BrowserPreview } from './preview.ts'
import type { BrowserTarget } from './url.ts'

/** A loading failure, optionally carrying the underlying browser's diagnostic. */
export interface BrowserLoadError {
  readonly code: number | undefined
  readonly description: string | undefined
}

/** State consumed by common browser chrome, without DOM or carrier identifiers. */
export interface BrowserFrameState {
  readonly target: BrowserTarget | undefined
  readonly address: 'empty' | 'requested' | 'observed' | 'unknown'
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error: BrowserLoadError | undefined
  /** Page magnification; absent means 100%. */
  readonly zoom?: number
  /** Position and number of find-in-page matches. */
  readonly matches?: { readonly active: number; readonly total: number } | undefined
  /** Desktop guest of this page, which permission, key and agent notices name. */
  readonly guest?: DesktopBrowserLeaseId | undefined
  /** Set when the Web carrier shows text instead of a page that refuses embedding. */
  readonly preview?: BrowserPreview | undefined
}

/** Search inside the shown page, offered by carriers that can read it. */
export interface BrowserFinder {
  /** @param text - non-empty words. @param forward - search direction. */
  find(text: string, forward: boolean): void
  /** Remove the highlight. */
  stop(): void
}

/** Navigation owns page lifetime; mounting and hiding belong to BrowserPresentation. */
export interface BrowserFrame extends HostObservable<BrowserFrameState> {
  readonly finder?: BrowserFinder
  /** @param target - validated HTTP(S) address; loading failures are published in state. */
  loadUrl(target: BrowserTarget): void
  /** Move backward when the provider reports an available entry. */
  goBack(): void
  /** Move forward when the provider reports an available entry. */
  goForward(): void
  /** Reload the current address without creating a new history entry. */
  reload(): void
  /** Stop the current load. */
  stop(): void
  /** @param factor - page magnification, 1 for 100%. */
  setZoom(factor: number): void
  /** @returns after the page, listeners and pending initialization have been released; repeated calls join disposal. */
  dispose(): Promise<void>
}

/**
 * Create idle navigation state without a page target.
 * @returns state before any page has been requested.
 */
export function emptyBrowserFrame(): BrowserFrameState {
  return { target: undefined, address: 'empty', loading: false, canGoBack: false, canGoForward: false,
    error: undefined }
}
