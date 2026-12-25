/** Live DOM ownership for docked and floating sidebar pages. */
import type { LayoutState, PaneId, TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TabOccurrence } from './tab-domain.ts'

/** A page captured from the currently mounted Session and its current occurrence. */
export interface SidebarRightTarget {
  readonly sessionId: SessionId
  readonly paneId: PaneId
  readonly host: 'dock' | 'float'
  readonly tabId: TabId | undefined
  readonly occurrence: TabOccurrence | undefined
  readonly navigationRevision: number | undefined
}

/** Elements that name their pane: its body, a floating window, and its tabs, which stand in the shared strip outside the body. */
const PANE_OWNER = '[data-dockkit-pane], [data-dockkit-float], [data-dockkit-pane-of]'

/**
 * Find the element that names the pane an element belongs to.
 * @param element - element inside a pane body, a floating window or a tab strip.
 * @returns the owner element and its pane, or undefined outside every pane.
 */
export function sidebarPaneOwner(
  element: Element | null | undefined,
): { readonly owner: HTMLElement; readonly paneId: PaneId } | undefined {
  const owner = element?.closest<HTMLElement>(PANE_OWNER)
  const paneId = owner?.dataset.dockkitPane ?? owner?.dataset.dockkitFloat ?? owner?.dataset.dockkitPaneOf
  return owner === null || owner === undefined || paneId === undefined ? undefined : { owner, paneId: paneId as PaneId }
}

/**
 * Read pane and tab identity from live owner markup, including an embedding iframe.
 * @param element - focused or pointer-activated element in the product document.
 * @param sessionId - Session currently drawn by the sidebar.
 * @param layout - current committed layout for that Session.
 * @param occurrence - current occurrence lookup for a committed tab.
 * @returns the captured page, or undefined for stale, hidden, or outside elements.
 */
export function sidebarTargetFromElement(
  element: Element | null,
  sessionId: SessionId,
  layout: LayoutState,
  occurrence: (tabId: TabId) => TabOccurrence,
): SidebarRightTarget | undefined {
  if (element === null || !element.isConnected) return undefined
  const owner = element.closest<HTMLElement>('[data-sidebar-right-session]')
  if (owner?.dataset.sidebarRightSession !== sessionId) return undefined
  const container = sidebarPaneOwner(element)
  if (container === undefined || container.owner.closest('[hidden], [aria-hidden="true"]') !== null) return undefined
  const { paneId } = container
  const pane = layout.nodes[paneId]
  if (pane?.kind !== 'pane' || (pane.host === 'dock' && !layout.expanded)) return undefined
  const tabElement = element.closest<HTMLElement>('[data-dockkit-tab], [data-sidebar-right-tab]')
  const tabId = (tabElement?.dataset.dockkitTab ?? tabElement?.dataset.sidebarRightTab ?? pane.activeTabId) as TabId | undefined
  if (tabId !== undefined && (!pane.tabs.includes(tabId) || layout.tabs[tabId] === undefined)) return undefined
  const held = tabId === undefined ? undefined : occurrence(tabId)
  const marker = element.closest<HTMLElement>('[data-sidebar-right-occurrence]')
    ?? tabElement?.querySelector<HTMLElement>('[data-sidebar-right-occurrence]')
  if (marker !== null && marker !== undefined && marker.dataset.sidebarRightOccurrence !== held?.id) return undefined
  return { sessionId, paneId, host: pane.host, tabId, occurrence: held,
    navigationRevision: held?.navigation.getSnapshot().revision }
}

/**
 * Find a visible pane of one Session, preferring the requested pane over the active fallback.
 * @param document - product document containing docked and floating panes.
 * @param sessionId - Session whose panes may receive focus.
 * @param paneId - preferred pane before an operation changed the layout.
 * @returns a surviving visible pane, or undefined when the Session has none.
 */
export function visibleSidebarPane(document: Document, sessionId: SessionId, paneId: PaneId): HTMLElement | undefined {
  const panes = [...document.querySelectorAll<HTMLElement>('[data-dockkit-pane], [data-dockkit-float]')]
    .filter((pane) => {
      const owner = pane.closest<HTMLElement>('[data-sidebar-right-session]')
      return owner?.dataset.sidebarRightSession === sessionId
        && pane.closest('[hidden], [aria-hidden="true"]') === null
        && (pane.hasAttribute('data-dockkit-float') || owner.hasAttribute('data-sidebar-right-open'))
    })
  return panes.find(pane => (pane.dataset.dockkitPane ?? pane.dataset.dockkitFloat) === paneId)
    ?? panes.find(pane => pane.hasAttribute('data-dockkit-pane-active') || pane.hasAttribute('data-dockkit-float-active')) ?? panes[0]
}

/**
 * Observe pane focus and retain it when its DOM node is replaced, preserving text selections.
 * @param document - product document whose sidebar owns the listener lifetime.
 * @returns disposer for every document/window listener.
 */
export function observeSidebarFocus(document: Document): () => void {
  let active = true
  let focused: { element: Element; sessionId: SessionId; paneId: PaneId; occurrence: string | undefined } | undefined
  const removal = new MutationObserver(() => {
    if (focused === undefined || focused.element.isConnected) return
    const previous = focused
    focused = undefined
    removal.disconnect()
    if (document.activeElement !== document.body) return
    const moved = previous.occurrence === undefined ? undefined
      : [...document.querySelectorAll<HTMLElement>('[data-sidebar-right-occurrence]')]
        .find(marker => marker.dataset.sidebarRightOccurrence === previous.occurrence)
    visibleSidebarPane(document, previous.sessionId, sidebarPaneOwner(moved)?.paneId ?? previous.paneId)?.focus({ preventScroll: true })
  })
  const capture = (): void => {
    removal.disconnect()
    focused = undefined
    const element = document.activeElement
    const pane = sidebarPaneOwner(element)
    if (element === null || pane === undefined) return
    const owner = pane.owner.closest<HTMLElement>('[data-sidebar-right-session]')
    const sessionId = owner?.dataset.sidebarRightSession as SessionId | undefined
    if (owner === null || sessionId === undefined) return
    const { paneId } = pane
    const tab = element.closest<HTMLElement>('[data-dockkit-tab]') ?? pane.owner.querySelector<HTMLElement>('[data-dockkit-float-title]')
      ?? [...owner.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"], [data-dockkit-tab-shown]')]
        .find(chip => sidebarPaneOwner(chip)?.paneId === paneId)
    const marker = element.closest<HTMLElement>('[data-sidebar-right-occurrence]')
      ?? tab?.querySelector<HTMLElement>('[data-sidebar-right-occurrence]')
    focused = { element, sessionId, paneId, occurrence: marker?.dataset.sidebarRightOccurrence }
    removal.observe(owner, { childList: true, subtree: true })
    // Observe removal of the whole Session seat as well as its tab bodies.
    if (owner.parentElement !== null) removal.observe(owner.parentElement, { childList: true })
  }
  const focusout = (event: FocusEvent): void => {
    if (event.relatedTarget === null && focused?.element.isConnected) { focused = undefined; removal.disconnect() }
  }
  const pointer = (event: PointerEvent): void => {
    const element = event.composedPath().find(value => value instanceof Element)
    if (!(element instanceof Element)) return
    const session = element.closest<HTMLElement>('[data-sidebar-right-session]')?.dataset.sidebarRightSession as SessionId | undefined
    const found = session === undefined ? undefined : sidebarPaneOwner(element)
    if (session === undefined || found === undefined) { focused = undefined; removal.disconnect(); return }
    // The strip's empty area stands for the pane it belongs to; only the pane's own element takes focus.
    const pane = found.owner.dataset.dockkitPaneOf === undefined ? found.owner : visibleSidebarPane(document, session, found.paneId)
    const control = element.closest('button, input, textarea, select, a, [contenteditable], [tabindex], iframe')
    if (pane !== undefined && (control === null || control === pane)) {
      pane.focus({ preventScroll: true })
    }
  }
  const blur = (): void => { queueMicrotask(() => { if (active) capture() }) }
  document.addEventListener('focusin', capture)
  document.addEventListener('focusout', focusout)
  document.addEventListener('pointerdown', pointer, true)
  document.defaultView?.addEventListener('blur', blur)
  document.defaultView?.addEventListener('focus', capture)
  capture()
  return () => {
    active = false
    removal.disconnect()
    document.removeEventListener('focusin', capture)
    document.removeEventListener('focusout', focusout)
    document.removeEventListener('pointerdown', pointer, true)
    document.defaultView?.removeEventListener('blur', blur)
    document.defaultView?.removeEventListener('focus', capture)
  }
}
