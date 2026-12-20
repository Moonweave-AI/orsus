/** Portal popover anchored to an element, and the Dropdown button built on it. */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../cx.ts'
import css from '../kit.module.css'

const ITEMS = '[role="menuitem"]:not([data-s="disabled"]),[role="option"]:not([data-s="disabled"])'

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
 * Escape and outside pointer presses close it, and Escape returns focus to the anchor.
 * @param props - anchor, open state, close handler, alignment, size and content.
 * @returns the portal element, or null while closed.
 */
export function Popover({ anchor, open, onClose, align = 'start', width, matchWidth, children, role = 'menu', label, numberKeys }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [pos, setPos] = useState<{ top: number; left: number; w: number | undefined; origin: string } | null>(null)
  useLayoutEffect(() => {
    if (!open || anchor.current === null || ref.current === null) return
    const place = () => {
      if (anchor.current === null || ref.current === null) return
      const a = anchor.current.getBoundingClientRect()
      const p = ref.current.getBoundingClientRect()
      const maxW = Math.max(120, innerWidth - 16)
      const rawW = matchWidth === true ? a.width : width
      const w = rawW === undefined ? undefined : Math.min(rawW, maxW)
      const popWidth = Math.min(w ?? p.width, maxW)
      const left = Math.max(8, Math.min(align === 'end' ? a.right - popWidth : a.left, innerWidth - popWidth - 8))
      const below = a.bottom + 4
      const flip = below + p.height > innerHeight - 8 && a.top - 4 - p.height > 8
      const top = Math.max(8, flip ? a.top - 4 - p.height : below)
      setPos({ top, left, w, origin: `${flip ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}` })
    }
    place()
    addEventListener('resize', place)
    addEventListener('scroll', place, true)
    return () => { removeEventListener('resize', place); removeEventListener('scroll', place, true) }
  }, [open, anchor, align, width, matchWidth])
  useEffect(() => {
    if (!open) return
    const trigger = anchor.current
    const focusFirst = () => {
      const target = ref.current?.querySelector<HTMLElement>('[data-sel-search] input') ?? ref.current?.querySelector<HTMLElement>('[aria-selected="true"],[role="menuitem"],[role="option"]')
      target?.focus()
    }
    const raf = requestAnimationFrame(() => {
      focusFirst()
      if (numberKeys === true) ref.current?.querySelectorAll<HTMLElement>(ITEMS).forEach((node, i) => { if (i < 9) node.dataset['num'] = String(i + 1) })
    })
    const down = (event: PointerEvent) => {
      const target = event.target as Node
      if (scrimRef.current?.contains(target) === true) return
      if (ref.current?.contains(target) !== true && trigger?.contains(target) !== true) onCloseRef.current()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
      trigger?.focus()
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key, true)
    return () => { cancelAnimationFrame(raf); document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key, true) }
  }, [open, anchor, numberKeys])
  if (!open) return null
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    const inField = (event.target as HTMLElement | null)?.closest('input, textarea') !== null
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)]
    const index = items.indexOf(document.activeElement as HTMLElement)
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
    else if (event.key === 'Tab') onCloseRef.current()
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
        onClick={(event) => { event.stopPropagation() }}
        style={{
          position: 'fixed',
          zIndex: 1100,
          top: pos?.top ?? -9999,
          left: pos?.left ?? -9999,
          width: pos?.w,
          maxWidth: 'calc(100vw - 16px)',
          transformOrigin: pos?.origin,
          visibility: pos === null ? 'hidden' : 'visible',
        }}>
        {children}
      </div>
    </>,
    document.body,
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
        <div onClick={(event) => { if ((event.target as HTMLElement).closest('[role="menuitem"]') !== null) close() }}>{typeof children === 'function' ? children(close) : children}</div>
      </Popover>
    </>
  )
}
