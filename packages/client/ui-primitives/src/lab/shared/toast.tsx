/** Toast seam of the lab kit: components push notices, and SwipeToast wraps stacked toast cards for drag-to-dismiss. */
import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import css from '../lab.module.css'

/** One notice a kit component asks the application to show. */
export interface LabToast {
  v: 'info' | 'success' | 'error' | 'warning' | 'loading'
  /** Caller-localized title. */
  title: string
  desc?: string
  action?: string
  onAction?: () => void
  sticky?: boolean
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
  /** Whether this toast is at the front of the stack and interactive. */
  front: boolean
  /** Stack depth behind the front toast (0 for the front toast). */
  depth: number
  /** Called after the toast is dragged past the 80px dismiss threshold. */
  onDismiss: () => void
  /** Toast card content. */
  children: ReactNode
}

/**
 * Horizontal swipe-to-dismiss wrapper for stacked toasts: drag right more than 80px to dismiss,
 * otherwise it springs back. Animates transform and opacity only.
 * @param props - stack position, dismiss callback and toast card content.
 * @returns the draggable toast wrapper.
 */
export function SwipeToast({ front, depth, onDismiss, children }: SwipeToastProps) {
  const [dx, setDx] = useState(0)
  const [drag, setDrag] = useState(false)
  const [gone, setGone] = useState(false)
  const start = useRef(0)
  const end = () => {
    setDrag(false)
    if (dx > 80) {
      setGone(true)
      window.setTimeout(onDismiss, 200)
    } else {
      setDx(0)
    }
  }
  return (
    <div
      className={css.toastSwipe}
      data-gone={gone || undefined}
      data-drag={drag || undefined}
      style={{
        pointerEvents: front ? 'auto' : 'none',
        transform: gone ? 'translateX(120%)' : dx > 0 ? `translateX(${dx}px)` : front ? undefined : `scale(${1 - depth * 0.03})`,
        opacity: gone ? 0 : front ? 1 - Math.min(dx, 160) / 260 : 0.7,
        touchAction: 'pan-y',
      }}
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
