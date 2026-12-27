/** Portal popover anchored to an element, and the Dropdown button built on it. */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { focusWithoutRing } from '../../focus.ts'
import { useOverlayDocument, windowOf } from '../../overlay-document.ts'
import { overlayTopMargin } from '../../overlay-top-margin.ts'
import { cx } from '../cx.ts'
import css from '../kit.module.css'
import { isComposingKey } from '../../keyboard-composition.ts'

const MENU_ROLES = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"]'
const ITEMS = '[role="menuitem"]:not([data-s="disabled"]):not([data-menu-back]),[role="menuitemradio"]:not([data-s="disabled"]):not([data-menu-back]),[role="menuitemcheckbox"]:not([data-s="disabled"]):not([data-menu-back]),[role="option"]:not([data-s="disabled"])'
const OVERLAY_LAYERS = '[data-popover-portal], [role="dialog"][aria-modal="true"]'
const EDITABLE_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/** Props of {@link Popover}. */
export interface PopoverProps {
  /** Number keys 1 to 9 activate the first nine items and show their number. */
  numberKeys?: boolean | undefined
  anchor: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  align?: 'start' | 'end' | undefined
  width?: number | undefined
  /** Use the anchor's width. */
  matchWidth?: boolean | undefined
  children: ReactNode
  role?: 'menu' | 'listbox' | 'presentation' | undefined
  /** Accessible name. */
  label?: string | undefined
}

/**
 * Popover anchored to an element. It flips above when it would overflow; arrow keys, Home and End move focus between items;
 * outside pointer presses close it; Escape returns one submenu level, then closes it and returns focus to the anchor.
 * @param props - anchor, open state, close handler, alignment, size and content.
 * @returns the portal element, or null while closed.
 */
export function Popover({ anchor, open, onClose, align = 'start', width, matchWidth, children, role = 'menu', label, numberKeys }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const pressInside = useRef<PointerEvent | null>(null)
  const overlayDocument = useOverlayDocument()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [pos, setPos] = useState<{ top: number; left: number; w: number | undefined; maxH: number; origin: string } | null>(null)
  useLayoutEffect(() => {
    if (!open || anchor.current === null || ref.current === null) return
    const view = windowOf(anchor.current)
    const place = () => {
      if (anchor.current === null || ref.current === null) return
      const a = anchor.current.getBoundingClientRect()
      const topMargin = overlayTopMargin(8, view.document)
      const maxH = Math.max(120, view.innerHeight - topMargin - 8)
      const rawW = matchWidth === true ? a.width : width
      const w = rawW === undefined ? undefined : Math.min(rawW, Math.max(0, view.innerWidth - 16))
      // Layout size: the opening animation scales the rendered box.
      const popWidth = w ?? ref.current.offsetWidth
      const height = Math.min(ref.current.offsetHeight, maxH)
      const left = Math.max(8, Math.min(align === 'end' ? a.right - popWidth : a.left, Math.max(8, view.innerWidth - popWidth - 8)))
      const below = a.bottom + 4
      const flip = below + height > view.innerHeight - 8 && a.top - topMargin > view.innerHeight - a.bottom
      const top = Math.max(topMargin, Math.min(flip ? a.top - 4 - height : below, Math.max(topMargin, view.innerHeight - height - 8)))
      setPos({ top, left, w, maxH, origin: `${flip ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}` })
    }
    // Moving between menu levels changes the popover's size while it stays open.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    observer?.observe(ref.current)
    observer?.observe(anchor.current)
    place()
    view.addEventListener('resize', place)
    view.addEventListener('scroll', place, true)
    return () => { observer?.disconnect(); view.removeEventListener('resize', place); view.removeEventListener('scroll', place, true) }
  }, [open, anchor, align, width, matchWidth])
  useEffect(() => {
    if (!open) return
    const trigger = anchor.current
    const focusFirst = () => {
      const searchInput = ref.current?.querySelector<HTMLElement>('[data-sel-search] input')
      if (searchInput != null) { searchInput.focus(); return }
      const target = ref.current?.querySelector<HTMLElement>(`[aria-checked="true"],[aria-selected="true"],${MENU_ROLES},[role="option"]`)
      if (target != null) focusWithoutRing(target)
    }
    const raf = requestAnimationFrame(() => {
      focusFirst()
      if (numberKeys === true) ref.current?.querySelectorAll<HTMLElement>(ITEMS).forEach((node, i) => { if (i < 9) node.dataset['num'] = String(i + 1) })
    })
    const down = (event: PointerEvent) => {
      const target = event.target as Node
      if (scrimRef.current?.contains(target) === true) return
      // A menu or dialog opened from this popover stands elsewhere in the document but belongs to it.
      if (pressInside.current === event) return
      if (ref.current?.contains(target) !== true && trigger?.contains(target) !== true) onCloseRef.current()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event) || event.defaultPrevented) return
      const current = ref.current
      const layers = owner.body.querySelectorAll(OVERLAY_LAYERS)
      if (layers.length > 0 && layers[layers.length - 1] !== current) return
      const active = owner.activeElement
      if (active !== null && current?.contains(active) === true && active.closest(EDITABLE_FIELD) !== null
        && active.closest('[data-sel-search]') === null) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      // Inside a submenu, Escape returns one level before it closes the menu.
      const back = current?.querySelector<HTMLElement>('[data-menu-back]')
      if (back != null) { back.click(); return }
      onCloseRef.current()
      trigger?.focus({ preventScroll: true })
    }
    const owner = windowOf(trigger).document
    owner.addEventListener('pointerdown', down)
    owner.addEventListener('keydown', key, true)
    return () => { cancelAnimationFrame(raf); owner.removeEventListener('pointerdown', down); owner.removeEventListener('keydown', key, true) }
  }, [open, anchor, numberKeys])
  if (!open) return null
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation()
    if (isComposingKey(event)) return
    const inField = (event.target as HTMLElement | null)?.closest('input, textarea') !== null
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)]
    const index = items.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement)
    if (numberKeys === true && /^[1-9]$/.test(event.key) && !inField && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const item = items[Number(event.key) - 1]
      if (item !== undefined) { event.preventDefault(); item.click() }
      return
    }
    const go = (n: number) => { event.preventDefault(); items[(n + items.length) % items.length]?.focus() }
    if (event.key === 'ArrowDown') go(index + 1)
    else if (event.key === 'ArrowUp') go(index < 0 ? items.length - 1 : index - 1)
    else if (event.key === 'Home' && !inField) go(0)
    else if (event.key === 'End' && !inField) go(items.length - 1)
    else if (event.key === 'Tab' && (role === 'menu' || role === 'listbox') && !inField) onCloseRef.current()
  }
  return createPortal(
    <>
      <div
        ref={scrimRef}
        aria-hidden="true"
        data-popover-scrim=""
        style={{ position: 'fixed', inset: 0, zIndex: 1099, background: 'transparent' }}
        onPointerDown={(event) => {
          event.stopPropagation()
          event.preventDefault()
          onClose()
        }}
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
      />
      <div
        ref={ref} className={cx(css.pop, css.popoverPortal)} data-popover-portal="" data-nk={numberKeys === true ? true : undefined} role={role}
        aria-label={role === 'presentation' ? undefined : label} onKeyDown={onKeyDown}
        onPointerDownCapture={(event) => { pressInside.current = event.nativeEvent }}
        onClick={(event) => { event.stopPropagation() }}
        style={{
          position: 'fixed',
          zIndex: 1100,
          top: pos?.top ?? -9999,
          left: pos?.left ?? -9999,
          width: pos?.w,
          maxWidth: 'calc(100vw - 16px)',
          ...(pos === null ? {} : { maxHeight: pos.maxH }),
          transformOrigin: pos?.origin,
          visibility: pos === null ? 'hidden' : 'visible',
        }}>
        {children}
      </div>
    </>,
    (overlayDocument ?? document).body,
  )
}

/** Props the trigger render function receives from {@link Dropdown} and {@link Menu}. */
export interface MenuTriggerProps {
  ref: RefObject<HTMLButtonElement>
  onClick: (event?: ReactMouseEvent) => void
  open: boolean
  'aria-haspopup': 'menu'
  'aria-expanded': boolean
}

/** Props of {@link Dropdown}. */
export interface DropdownProps {
  trigger: (props: MenuTriggerProps) => ReactNode
  /** Menu rows; a function receives `close`. Activating a `menuitem` row closes the menu. */
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'start' | 'end' | undefined
  width?: number | undefined
  label?: string | undefined
  numberKeys?: boolean | undefined
}

/**
 * Button that opens a popover menu.
 * @param props - trigger renderer, rows, alignment and size.
 * @returns the trigger and its popover.
 */
export function Dropdown({ trigger, children, align, width, label, numberKeys }: DropdownProps) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => { setOpen(false) }
  return (
    <>
      {trigger({ ref: ref, onClick: (event) => { event?.stopPropagation(); setOpen(o => !o) }, open, 'aria-haspopup': 'menu', 'aria-expanded': open })}
      <Popover
        anchor={ref} open={open} onClose={close} width={width ?? 220} {...(align === undefined ? {} : { align })}
        {...(label === undefined ? {} : { label })} {...(numberKeys === undefined ? {} : { numberKeys })}
      >
        <div onClick={(event) => { if ((event.target as HTMLElement).closest(MENU_ROLES) !== null) close() }}>{typeof children === 'function' ? children(close) : children}</div>
      </Popover>
    </>
  )
}
