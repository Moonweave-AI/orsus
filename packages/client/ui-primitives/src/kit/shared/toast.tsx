/** Toast seam of the lab kit: components push notices, and SwipeToast wraps stacked toast cards for drag-to-dismiss. */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import css from '../kit.module.css'

/** One notice a kit component asks the application to show. */
export interface LabToast {
  v: 'info' | 'success' | 'error' | 'warning' | 'loading'
  /** Caller-localized title. */
  title: string
  desc?: string
  action?: string
  onAction?: () => void
  sticky?: boolean
  /** Aborting takes the notice away, for one whose action a later action makes void. */
  signal?: AbortSignal
}

/** Pushes a notice into the application's toast host. */
export type LabToastPush = (toast: LabToast) => void

/** Supplies the application's toast host to kit components; without a provider notices are dropped. */
export const LabToastContext = createContext<LabToastPush>(() => undefined)

/**
 * Read the toast host.
 * @returns the push function.
 */
export function useLabToast(): LabToastPush {
  return useContext(LabToastContext)
}

/** Props of {@link SwipeToast}. */
export interface SwipeToastProps {
  /** Milliseconds until the toast dismisses itself; 0 keeps it until the person closes it. */
  duration: number
  /** Called once when the time is up or the toast is dragged past the 80px dismiss threshold. */
  onDismiss: () => void
  /** Toast card content. */
  children: ReactNode
}

/**
 * Wrapper of one stacked toast: it dismisses itself after `duration`, and dragging it more than 80px to the
 * right dismisses it at once. Pointing at the toast or focusing inside it holds the time, which starts again
 * in full afterwards. Animates transform and opacity only.
 * @param props - time on screen, dismiss callback and toast card content.
 * @returns the draggable toast wrapper.
 */
export function SwipeToast({ duration, onDismiss, children }: SwipeToastProps) {
  const [dx, setDx] = useState(0)
  const [drag, setDrag] = useState(false)
  const [gone, setGone] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const start = useRef(0)
  const dismiss = useRef(onDismiss)
  useLayoutEffect(() => { dismiss.current = onDismiss }, [onDismiss])
  useEffect(() => {
    if (gone) {
      const timer = setTimeout(() => { dismiss.current() }, 200)
      return () => { clearTimeout(timer) }
    }
    if (hovered || focused || drag || duration === 0) return
    const timer = setTimeout(() => { dismiss.current() }, duration)
    return () => { clearTimeout(timer) }
  }, [gone, hovered, focused, drag, duration])
  const end = () => {
    setDrag(false)
    if (dx > 80) setGone(true)
    else setDx(0)
  }
  return (
    <div
      className={css.toastSwipe}
      data-gone={gone || undefined}
      data-drag={drag || undefined}
      style={{
        transform: gone ? 'translateX(120%)' : dx > 0 ? `translateX(${dx}px)` : undefined,
        opacity: gone ? 0 : 1 - Math.min(dx, 160) / 260,
        touchAction: 'pan-y',
      }}
      onPointerEnter={() => { setHovered(true) }}
      onPointerLeave={() => { setHovered(false) }}
      onFocus={() => { setFocused(true) }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('button,a,input') !== null) return
        start.current = event.clientX - dx
        setDrag(true)
        if (typeof event.currentTarget.setPointerCapture === 'function') event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => { if (drag) setDx(Math.max(0, event.clientX - start.current)) }}
      onPointerUp={end}
      onPointerCancel={() => { setDrag(false); setDx(0) }}
    >
      {children}
    </div>
  )
}
