/**
 * The per-tab context menu, opened by a secondary press on the chip. It carries
 * the close gesture and whatever the embedder appends; the copy and float
 * gestures have no menu item — copying is an embedder API, floating is a drag
 * released clear of the surface. A menu that would hold no item at all renders
 * no popup, so a secondary press on a chip with nothing to offer shows nothing.
 * Presentational — it renders what its props supply and dismisses itself on
 * outside presses or an unmodified Escape, returning menu focus to its tab.
 *
 * It renders in a portal, positioned against the control that opened it. The tab
 * strip clips its overflow on purpose (so it never becomes a scroll container
 * that claims a drag), and a menu drawn inside the strip would be clipped with
 * it; a portal puts it above every clipping ancestor. React still bubbles the
 * portal's synthetic events through the strip, which is why the press guards
 * below remain necessary.
 */
import { MenuSurface } from '@moonweaveai/orsus-client-ui-primitives'
import { Children, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { focusWithoutRing, modalSelector, observeComposition } from '@moonweaveai/orsus-client-ui-primitives'
import type { DockLabels } from '../contract/adapter.ts'
import css from './dockkit.module.css'

/** Gap between the opening control and the menu. */
const MENU_GAP = 4

/** Distance kept between the menu and each viewport edge. */
const MENU_MARGIN = 8

/** What the menu offers, where it anchors, and how it closes. */
export interface TabMenuProps {
  readonly labels: DockLabels
  /** The control that opened the menu. */
  readonly anchor: HTMLElement
  /** Close the tab; `undefined` removes the kit's item, leaving the extras only. */
  readonly onClose: (() => void) | undefined
  /** Dismiss without acting. */
  readonly onDismiss: () => void
  /** Embedder items, rendered after the kit's own; absent means none. */
  readonly extras: ReactNode
  /** The anchor is a strip control, not a tab: its own click closes the menu again, and the menu ends at its right edge. */
  readonly anchorToggles?: boolean
}

/**
 * Coordinates of the menu: below the control, or above it when only that side has room, always inside the viewport.
 * A tab's menu starts at the tab's left edge; the menu of a control in the strip ends at the control's right edge.
 */
function placeMenu(anchor: HTMLElement, menu: HTMLElement, atEnd: boolean): CSSProperties {
  const rect = anchor.getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = menu
  const left = atEnd ? rect.right - width : rect.left
  const above = rect.bottom + MENU_GAP + height > window.innerHeight - MENU_MARGIN && rect.top > window.innerHeight - rect.bottom
  const top = above ? rect.top - MENU_GAP - height : rect.bottom + MENU_GAP
  return {
    top: Math.max(MENU_MARGIN, Math.min(top, window.innerHeight - height - MENU_MARGIN)),
    left: Math.max(MENU_MARGIN, Math.min(left, window.innerWidth - width - MENU_MARGIN)),
  }
}

/** The actions menu body, anchored to the control that opened it. */
export function TabMenu({ labels, anchor, onClose, onDismiss, extras, anchorToggles = false }: TabMenuProps): ReactNode {
  const self = useRef<HTMLDivElement | null>(null)
  const [position, setPosition] = useState<CSSProperties | undefined>(undefined)
  const hasItems = onClose !== undefined || Children.toArray(extras).some(item => item !== '')

  useLayoutEffect(() => {
    if (self.current === null) return
    setPosition(placeMenu(anchor, self.current, anchorToggles))
  }, [anchor, hasItems, anchorToggles])

  useEffect(() => {
    const menu = self.current
    /* v8 ignore next -- the ref is attached by effect time: the menu renders unconditionally. */
    if (menu === null) return undefined
    const document = menu.ownerDocument
    const composition = observeComposition(document)
    const onKeyDown = (event: KeyboardEvent): void => {
      if (composition.guards(event) || event.defaultPrevented || event.key !== 'Escape'
        || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      const top = [...document.querySelectorAll(modalSelector)].at(-1)
      if (top !== menu) return
      event.preventDefault()
      if (event.repeat) return
      const restoreFocus = menu.contains(document.activeElement)
      onDismiss()
      if (restoreFocus) focusWithoutRing(anchor)
    }
    document.addEventListener('keydown', onKeyDown, true)
    // A press anywhere but inside the menu dismisses it; one with no element
    // target (dispatched to the window itself) counts as outside.
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && (menu.contains(event.target) || (anchorToggles && anchor.contains(event.target)))) return
      onDismiss()
    }
    // Capture phase: a press on a tab chip starts a drag on its own handler,
    // so the menu must be gone before that handler runs.
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      composition.dispose()
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [anchor, onDismiss, hasItems, anchorToggles])

  if (!hasItems) return null
  return createPortal(
    <MenuSurface
      className={css.menu}
      ref={self}
      role="menu"
      data-dockkit-tab-menu
      // Unplaced for one layout pass: measured, then positioned.
      style={position ?? { visibility: 'hidden', top: 0, left: 0 }}
      // React bubbles a portal's events to its tab chip, so both halves of a
      // press must stop here: the press would otherwise start a tab drag and
      // capture the pointer, which retargets the release and swallows this
      // item's click; the click would otherwise also focus a tab the item may
      // have removed.
      onPointerDown={(event) => { event.stopPropagation() }}
      onClick={(event) => { event.stopPropagation() }}
    >
      {onClose !== undefined && (
        <button type="button" role="menuitem" className={css.menuItem} data-dockkit-menu-close onClick={onClose}>
          {labels.closeTab}
        </button>
      )}
      {/* Embedder items last: the kit's own item is the same in every menu, so
          a reader looks for it in the same place every time. */}
      {extras}
    </MenuSurface>,
    document.body,
  )
}
