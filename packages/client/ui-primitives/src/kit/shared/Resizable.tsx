/** Resizable panes: width state with persisted size, the keyboard-operable handle, ResizablePane and SplitView. */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Button } from '../../Button.tsx'
import { Glyph } from '../glyphs.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../kit.module.css'

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))

function load(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(`orsus.size.${key}`))
    return value > 0 ? value : fallback
  } catch (error) { void error; return fallback } // storage is a per-viewer convenience
}
function save(key: string, value: number): void {
  try { localStorage.setItem(`orsus.size.${key}`, String(Math.round(value))) } catch (error) { void error } // see load()
}

/** Options of {@link useResizable}. */
export interface ResizableOptions {
  /** Persistence key. */
  id: string
  initial: number
  min: number
  max: number
  /** Pane edge that carries the handle. */
  edge: 'start' | 'end'
  /** Largest share of the parent width. */
  maxRatio?: number | undefined
}

/**
 * Width state for a resizable pane, persisted per id and clamped to min, max and `maxRatio` of the parent.
 * @param options - id, bounds and handle edge.
 * @returns the width, the pane ref, drag state, handle props and a reset function.
 */
export function useResizable({ id, initial, min, max, edge, maxRatio = 0.6 }: ResizableOptions) {
  const [size, setSize] = useState(() => clamp(load(id, initial), min, max))
  const [dragging, setDragging] = useState(false)
  const pane = useRef<HTMLDivElement>(null)
  const limit = useCallback(() => {
    const parentWidth = pane.current?.parentElement?.clientWidth
    return parentWidth === undefined || parentWidth === 0 ? max : Math.max(min, Math.min(max, parentWidth * maxRatio))
  }, [min, max, maxRatio])
  const commit = useCallback((n: number) => { const value = clamp(n, min, limit()); setSize(value); save(id, value) }, [id, min, limit])
  const onPointerDown = (event: ReactPointerEvent) => {
    event.preventDefault()
    ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
    setDragging(true)
    const x0 = event.clientX
    const s0 = size
    const move = (e: PointerEvent) => { setSize(clamp(s0 + (edge === 'start' ? x0 - e.clientX : e.clientX - x0), min, limit())) }
    const up = () => {
      setDragging(false)
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      setSize((current) => { save(id, current); return current })
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
  }
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const step = event.shiftKey ? 64 : 16
    const grow = edge === 'start' ? 'ArrowLeft' : 'ArrowRight'
    const shrink = edge === 'start' ? 'ArrowRight' : 'ArrowLeft'
    if (event.key === grow) { event.preventDefault(); commit(size + step) }
    else if (event.key === shrink) { event.preventDefault(); commit(size - step) }
    else if (event.key === 'Home') { event.preventDefault(); commit(min) }
    else if (event.key === 'End') { event.preventDefault(); commit(limit()) }
    else if (event.key === 'Enter') { event.preventDefault(); commit(initial) }
  }
  const handleProps = {
    role: 'separator' as const, 'aria-orientation': 'vertical' as const, 'aria-valuenow': Math.round(size), 'aria-valuemin': min, 'aria-valuemax': max,
    tabIndex: 0, onPointerDown, onKeyDown, onDoubleClick: () => { commit(initial) },
  }
  return { size, pane, dragging, handleProps, reset: () => { commit(initial) } }
}

/**
 * Drag, arrow-key (Shift for 64px), Home/End and double-click-to-reset handle. Place it inside a position:relative pane.
 * @param props - handle edge, drag state and the props from {@link useResizable}.
 * @returns the separator element.
 */
export function ResizeHandle({ edge, dragging, ...rest }: { edge: 'start' | 'end'; dragging?: boolean | undefined } & ReturnType<typeof useResizable>['handleProps']) {
  const t = useLabT()
  return <div className={css.rz} data-edge={edge} data-dragging={dragging} aria-label={t('resize')} {...rest} />
}

/** Props of {@link ResizablePane}. */
export interface ResizablePaneProps extends ResizableOptions {
  className?: string | undefined
  children: ReactNode
  style?: CSSProperties | undefined
}

/**
 * Fixed-width pane with a resize handle on its inner edge.
 * @param props - persistence id, bounds, edge and content.
 * @returns the pane with its handle.
 */
export function ResizablePane({ id, initial, min, max, edge, className, children, style }: ResizablePaneProps) {
  const resizable = useResizable({ id, initial, min, max, edge })
  return (
    <div
      ref={resizable.pane} className={cx(css.rzPane, className)} style={{ width: resizable.size, ...style }}
      data-dragging={resizable.dragging}
    >
      {children}
      <ResizeHandle edge={edge} dragging={resizable.dragging} {...resizable.handleProps} />
    </div>
  )
}

/** Props of {@link SplitView}. */
export interface SplitViewProps {
  id: string
  list: ReactNode
  reading: ReactNode
  listWidth?: number | undefined
  min?: number | undefined
  max?: number | undefined
  /** Container width in px below which only one pane shows. */
  stackBelow?: number | undefined
  /** Which pane shows when stacked. */
  readingOpen?: boolean | undefined
  onBack?: () => void
}

/**
 * List and reading pane. The list width is resizable and persisted; below `stackBelow` px one pane shows
 * and the reading pane gets a Back button.
 * @param props - panes, bounds and stacked-mode controls.
 * @returns the split layout.
 */
export function SplitView(
  { id, list, reading, listWidth = 360, min = 260, max = 560, stackBelow = 720, readingOpen, onBack }: SplitViewProps,
) {
  const t = useLabT()
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(9999)
  useEffect(() => {
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry !== undefined) setWidth(entry.contentRect.width)
    })
    observer.observe(root.current as HTMLElement)
    return () => { observer.disconnect() }
  }, [])
  const resizable = useResizable({ id, initial: listWidth, min, max, edge: 'end', maxRatio: 0.5 })
  if (width < stackBelow) {
    return (
      <div ref={root} className={css.split} data-stacked="true">
        {readingOpen === true
          ? <div className={css.splitRead}>{onBack !== undefined && <div style={{ padding: '8px 12px' }}><Button size="sm" variant="ghost" icon={<Glyph.arrowLeft size={16} />} onClick={onBack}>{t('backToList')}</Button></div>}{reading}</div>
          : <div className={css.splitList} style={{ flex: 1 }}>{list}</div>}
      </div>
    )
  }
  return (
    <div ref={root} className={css.split}>
      <div
        ref={resizable.pane} className={cx(css.splitList, css.rzPane)} style={{ width: resizable.size }}
        data-dragging={resizable.dragging}
      >
        {list}
        <ResizeHandle edge="end" dragging={resizable.dragging} {...resizable.handleProps} />
      </div>
      <div className={css.splitRead}>{reading}</div>
    </div>
  )
}
