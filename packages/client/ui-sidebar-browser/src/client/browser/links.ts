/** Opens web links of any Orsus page, file view or terminal in the built-in browser. */

import { closeTopModal } from '@moonweaveai/orsus-client-ui-primitives'

/** Event other Client packages dispatch on `window` to open an address; `preventDefault` reports it was taken. */
export const OPEN_LINK_EVENT = 'orsus:open-link'

/** Facts about one click on a link. */
export interface LinkClick {
  readonly href: string
  readonly applicationOrigin: string
  readonly button: number
  /** Ctrl, Cmd, Shift or Alt held: the person wants it outside. */
  readonly modified: boolean
  /** Already handled by the component that shows the link. */
  readonly handled: boolean
  /** A download, or a link marked `data-external-link` (sign-in, payment). */
  readonly external: boolean
}

/**
 * Decide whether a click opens a built-in browser tab.
 * @param click - the link and the gesture.
 * @returns whether the built-in browser takes it; other links keep their default.
 */
export function opensInBrowserTab(click: LinkClick): boolean {
  if (click.handled || click.modified || click.external || click.button !== 0 || !URL.canParse(click.href)) return false
  const url = new URL(click.href)
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== click.applicationOrigin
}

/**
 * Listen after component handlers for plain clicks on web links.
 * @param open - opens a tab next to the element; `false` when none can be shown there.
 * @returns removes the listeners.
 */
export function installLinkOpening(open: (url: string, from: Element | null) => boolean): () => void {
  const onClick = (event: MouseEvent): void => {
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!(anchor instanceof HTMLAnchorElement)) return
    if (!opensInBrowserTab({
      href: anchor.href, applicationOrigin: window.location.origin, button: event.button,
      modified: event.ctrlKey || event.metaKey || event.shiftKey || event.altKey, handled: event.defaultPrevented,
      external: anchor.hasAttribute('download') || anchor.closest('[data-external-link]') !== null,
    })) return
    const dialog = anchor.closest('[role="dialog"][aria-modal="true"]')
    // Closing a form would lose what was typed, and behind it the new tab would stay unseen.
    if (dialog?.querySelector('input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable="true"]')) return
    if (!open(anchor.href, anchor)) return
    event.preventDefault()
    if (dialog !== null) closeTopModal(anchor.ownerDocument)
  }
  const onRequest = (event: Event): void => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : undefined
    if (typeof detail !== 'object' || detail === null || !('url' in detail) || typeof detail.url !== 'string') return
    if (open(detail.url, document.activeElement)) event.preventDefault()
  }
  document.addEventListener('click', onClick)
  window.addEventListener(OPEN_LINK_EVENT, onRequest)
  return () => {
    document.removeEventListener('click', onClick)
    window.removeEventListener(OPEN_LINK_EVENT, onRequest)
  }
}
