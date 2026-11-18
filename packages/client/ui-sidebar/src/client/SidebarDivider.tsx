/** Pointer and keyboard adjustment of the sidebar's navigation share. */
import { useRef, useState } from 'react'
import css from './SidebarRoot.module.css'

interface SidebarDividerProps {
  label: string
  value: number
  onChange: (value: number) => void
}

const MIN_SHARE = 20
const MAX_SHARE = 60
const DEFAULT_SHARE = 35

/**
 * Resize two sidebar panes without changing their scroll positions.
 * @param props - Localized accessible name, navigation percentage, and update callback.
 * @returns A focusable horizontal separator; Enter or double-click restores 7:13.
 */
export function SidebarDivider({ label, value, onChange }: SidebarDividerProps) {
  const drag = useRef<{ id: number; y: number; height: number; initial: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const change = (next: number): void => { onChange(Math.min(MAX_SHARE, Math.max(MIN_SHARE, next))) }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={MIN_SHARE}
      aria-valuemax={MAX_SHARE}
      aria-valuenow={Math.round(value)}
      className={css.divider}
      data-dragging={dragging || undefined}
      onDoubleClick={() => { onChange(DEFAULT_SHARE) }}
      onKeyDown={(event) => {
        const next = event.key === 'ArrowUp' ? value - 5
          : event.key === 'ArrowDown' ? value + 5
            : event.key === 'Home' ? MIN_SHARE
              : event.key === 'End' ? MAX_SHARE
                : event.key === 'Enter' ? DEFAULT_SHARE : undefined
        if (next === undefined) return
        event.preventDefault()
        change(next)
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        const parent = event.currentTarget.parentElement
        if (parent === null) return
        // Pointer displacement needs the pane height at drag start; no layout effect or observer is needed.
        const height = parent.clientHeight - event.currentTarget.offsetHeight
        if (height <= 0) return
        event.preventDefault()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, y: event.clientY, height, initial: value }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start === null || start.id !== event.pointerId) return
        change(start.initial + (event.clientY - start.y) / start.height * 100)
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return
        drag.current = null
        setDragging(false)
        event.currentTarget.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={() => {
        if (drag.current !== null) onChange(drag.current.initial)
        drag.current = null
        setDragging(false)
      }}
      onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
    />
  )
}
