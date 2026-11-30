/** Side panel that floats over the page and docks beside it. */
import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { cx } from '../cx.ts'
import { useRemembered } from './Focus.tsx'
import css from '../lab.module.css'

/** Dock state of the surrounding {@link OverlayPanel}. */
export const PanelDockContext = createContext<{ docked: boolean; toggle: () => void } | null>(null)

/**
 * Read the dock state of the enclosing {@link OverlayPanel}.
 * @returns the dock state, or null outside a panel.
 */
export const usePanelDock = () => useContext(PanelDockContext)

/**
 * Conversation pages dock their side panel by default so the thread, approvals and composer are never covered.
 * @param dockKey - page key.
 * @returns true for session and messages keys.
 */
export const defaultDockedFor = (dockKey: string): boolean => /^(peek\.)?(session|messages)/.test(dockKey)

/** Props of {@link OverlayPanel}. */
export interface OverlayPanelProps {
  /** Overrides {@link defaultDockedFor}. */
  defaultDocked?: boolean | undefined
  open: boolean
  /** Called by Escape or a press on empty page area in overlay mode. */
  onClose: () => void
  /** Page key of the remembered dock choice. */
  dockKey: string
  /** Width in px. */
  width?: number | undefined
  className?: string | undefined
  style?: CSSProperties | undefined
  innerRef?: Ref<HTMLDivElement> | undefined
  /** Accessible name. */
  label: string
  children: ReactNode
}

/**
 * Side panel that floats over the main content so the page keeps its layout; the Pin toggle docks it side by side.
 * Mount it inside a position:relative container. Overlay mode closes on Escape and on a press on empty area
 * of an element marked `data-page-scroll`; docked mode never closes that way.
 * The content stays mounted until the exit animation ends. Reduced motion: fade only.
 * @param props - open state, dock key, width, name and content.
 * @returns the panel, or null when closed and finished leaving.
 */
export function OverlayPanel(
  { open, onClose, dockKey, defaultDocked, width = 440, className, style, innerRef, label, children }: OverlayPanelProps,
) {
  const [docked, setDocked] = useRemembered<boolean>(`dock.${dockKey}`, defaultDocked ?? defaultDockedFor(dockKey))
  const [shown, setShown] = useState(open)
  const [out, setOut] = useState(false)
  const last = useRef<ReactNode>(children)
  if (open) last.current = children
  useEffect(() => {
    if (open) { setShown(true); setOut(false); return }
    if (!shown) return
    setOut(true)
    const id = window.setTimeout(() => { setShown(false); setOut(false) }, 260)
    return () => { window.clearTimeout(id) }
  }, [open, shown])
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open || docked) return
    const key = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null
      if (event.key === 'Escape' && !event.defaultPrevented && element?.closest('input,textarea,[contenteditable],[role=dialog]') == null) onClose()
    }
    const down = (event: PointerEvent) => {
      const element = event.target as HTMLElement | null
      if (element === null || ref.current?.contains(element) === true || element.closest('[data-page-scroll]') === null) return
      if (element.closest('button,a,input,textarea,select,[role],[tabindex],[contenteditable],[data-row]') !== null) return
      onClose()
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', down)
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', down) }
  }, [open, docked, onClose])
  if (!shown && !open) return null
  return (
    <PanelDockContext.Provider value={{ docked, toggle: () => { setDocked(!docked) } }}>
      <div ref={(node) => { ref.current = node; if (typeof innerRef === 'function') innerRef(node); else if (innerRef !== undefined && innerRef !== null) (innerRef as { current: HTMLDivElement | null }).current = node }}
        className={cx(css.ovp, className)} data-docked={docked} data-state={out ? 'out' : 'in'} role="complementary" aria-label={label} style={{ width, ...style }}>
        {open ? children : last.current}
      </div>
    </PanelDockContext.Provider>
  )
}
