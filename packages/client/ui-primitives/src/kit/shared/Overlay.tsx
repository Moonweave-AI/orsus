/** Side panel that floats over the page and docks beside it. */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { PagePanelSeatContext } from '../../PagePanelSeatContext.ts'
import { cx } from '../cx.ts'
import { useRemembered } from './Focus.tsx'
import css from '../kit.module.css'

/** A page narrower than this shows its docked panel below the content instead of beside it. */
const BESIDE_MIN_WIDTH = 820

/** Dock state of the surrounding {@link OverlayPanel}. */
export const PanelDockContext = createContext<{ docked: boolean; toggle: () => void } | null>(null)

/**
 * Read the dock state of the enclosing {@link OverlayPanel}.
 * @returns the dock state, or null outside a panel and in a panel that has no room to stand beside its page.
 */
export const usePanelDock = () => useContext(PanelDockContext)

/**
 * Whether a page's panel docks by default, so the list or conversation it belongs to stays readable. Such a panel also
 * moves below the page's content while the page is narrow.
 * @param dockKey - page key.
 * @returns true for list details, messages, inbox, memory facts and the calendar's scheduling tray.
 */
export const defaultDockedFor = (dockKey: string): boolean => /^(peek\.|messages\b|(inbox|memory\.fact|calendar\.tray)$)/.test(dockKey)

/**
 * The element whose width decides where the panel stands: the nearest ancestor with a box of its own.
 * @param panel - the panel element.
 * @returns the ancestor, or null for a detached panel.
 */
function pageOf(panel: HTMLElement | null): HTMLElement | null {
  let owner = panel?.parentElement ?? null
  while (owner !== null && getComputedStyle(owner).display === 'contents') owner = owner.parentElement
  return owner
}

/** Props of {@link OverlayPanel}. */
export interface OverlayPanelProps {
  /** Overrides {@link defaultDockedFor}. */
  defaultDocked?: boolean | undefined
  open: boolean
  /** Called by Escape, from inside the panel only while it is docked, or by a press on empty page area while it floats. */
  onClose: () => void
  /** Page key of the remembered dock choice. */
  dockKey: string
  /** Stand beside the page's top bar too, in the seat the shell offers; without a seat the panel stays in the page. */
  besideBar?: boolean | undefined
  /** Width in px. */
  width?: number | undefined
  className?: string | undefined
  style?: CSSProperties | undefined
  innerRef?: Ref<HTMLDivElement> | undefined
  /** Accessible name. */
  label: string
  children: ReactNode
}

/** Count the compact panels on their parent itself; the returned function releases one. */
function holdStacked(parent: HTMLElement): () => void {
  const change = (by: number): void => {
    const count = Number(parent.getAttribute('data-ovp-stacked') ?? 0) + by
    if (count > 0) parent.setAttribute('data-ovp-stacked', String(count))
    else parent.removeAttribute('data-ovp-stacked')
  }
  change(1)
  return () => { change(-1) }
}

/**
 * Side panel that docks beside the main content or floats over it; the Pin toggle switches, and the choice is remembered
 * per `dockKey`. Mount it inside a position:relative flex container. A key that docks by default stands below the content
 * while its page is narrow, and has no toggle there. A floating panel closes on Escape and on a press on empty area of an
 * element marked `data-page-scroll`; a docked one closes on Escape from inside it.
 * A floating panel's content stays mounted until the exit animation ends. Reduced motion: fade only.
 * @param props - open state, dock key, width, name and content.
 * @returns the panel, or null when closed and finished leaving.
 */
export function OverlayPanel(
  { open, onClose, dockKey, besideBar = false, defaultDocked, width = 440, className, style, innerRef, label, children }: OverlayPanelProps,
) {
  const responsive = defaultDockedFor(dockKey)
  const offered = useContext(PagePanelSeatContext)
  const seat = besideBar ? offered : null
  const [preferred, setPreferred] = useRemembered<boolean>(`dock.${dockKey}`, defaultDocked ?? responsive)
  const [compact, setCompact] = useState(false)
  const docked = preferred && !compact
  const [shown, setShown] = useState(open)
  const [out, setOut] = useState(false)
  const last = useRef<ReactNode>(children)
  if (open) last.current = children
  useEffect(() => {
    if (open) { setShown(true); setOut(false); return }
    if (!shown) return
    if (docked || compact) { setShown(false); return }
    setOut(true)
    const id = window.setTimeout(() => { setShown(false); setOut(false) }, 260)
    return () => { window.clearTimeout(id) }
  }, [open, shown, docked, compact])
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const owner = pageOf(seat ?? ref.current)
    if (!open || !responsive || owner === null) return
    // A page without a rendered box has no width to judge, so the last arrangement stays.
    const measure = () => { if (owner.clientWidth > 0) setCompact(owner.clientWidth < BESIDE_MIN_WIDTH) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(owner)
    return () => { observer.disconnect() }
  }, [open, responsive, seat])
  // The panel's parent stacks while a compact panel stands in it.
  const rendered = open || (shown && !docked && !compact)
  useLayoutEffect(() => {
    const parent = ref.current?.parentElement
    if (!compact || !rendered || parent === null || parent === undefined) return
    return holdStacked(parent)
  }, [compact, rendered, seat])
  useEffect(() => {
    if (!open) return
    const key = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null
      if (event.key === 'Escape' && (!docked || ref.current?.contains(element) === true) && !event.defaultPrevented && element?.closest('input,textarea,[contenteditable],[role=dialog]') == null) onClose()
    }
    const down = (event: PointerEvent) => {
      const element = event.target as HTMLElement | null
      if (docked || compact || element === null || ref.current?.contains(element) === true || element.closest('[data-page-scroll]') === null) return
      if (element.closest('button,a,input,textarea,select,[role],[tabindex],[contenteditable],[data-row]') !== null) return
      onClose()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', down)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', down) }
  }, [open, docked, compact, onClose])
  if (!rendered) return null
  const panel = (
    <PanelDockContext.Provider value={compact ? null : { docked, toggle: () => { setPreferred(!docked) } }}>
      <div ref={(node) => { ref.current = node; if (typeof innerRef === 'function') innerRef(node); else if (innerRef !== undefined && innerRef !== null) (innerRef as { current: HTMLDivElement | null }).current = node }}
        className={cx(css.ovp, className)} data-docked={docked} data-compact={compact || undefined} data-state={out ? 'out' : 'in'} role="complementary" aria-label={label} style={{ width: compact ? '100%' : width, ...style }}>
        {open ? children : last.current}
      </div>
    </PanelDockContext.Provider>
  )
  return seat === null ? panel : createPortal(panel, seat)
}
