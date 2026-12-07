/** Lightweight viewport windowing hook keeping DOM node counts bounded for high-volume Swarm telemetry lists. */

import { useCallback, useEffect, useRef, useState, type CSSProperties, type UIEvent } from 'react'

/** Configuration for {@link useVirtualWindow}. */
export interface VirtualWindowOptions {
  /** Total item count in the list. */
  readonly count: number
  /** Estimated uniform height of each row in pixels. */
  readonly itemHeight: number
  /** Number of extra rows rendered above and below the visible viewport. */
  readonly overscan?: number | undefined
  /** Maximum height of the scrollable viewport in pixels when virtualization activates. */
  readonly maxViewportHeight?: number | undefined
  /** Minimum item count required before virtualization engages; below this all rows render directly. */
  readonly threshold?: number | undefined
}

/** Computed visible index window and scroll container bindings returned by {@link useVirtualWindow}. */
export interface VirtualWindowResult {
  /** True when the list exceeds `threshold` and only a windowed slice is mounted. */
  readonly virtualized: boolean
  /** Inclusive start index of the rendered slice. */
  readonly startIndex: number
  /** Exclusive end index of the rendered slice. */
  readonly endIndex: number
  /** Pixel height of the spacer before the first rendered item. */
  readonly topSpacerHeight: number
  /** Pixel height of the spacer after the last rendered item. */
  readonly bottomSpacerHeight: number
  /** Ref callback to attach to the scroll container element. */
  readonly containerRef: (node: HTMLDivElement | null) => void
  /** Scroll handler coalesced via `requestAnimationFrame`. */
  readonly onScroll: (event: UIEvent<HTMLDivElement>) => void
  /** Inline style constraining the scroll container height when virtualized. */
  readonly containerStyle: CSSProperties | undefined
}

/**
 * Compute a bounded visible slice `[startIndex, endIndex)` for long Swarm span, handoff, or task lists
 * so rendering 5,000–10,000+ records keeps DOM size O(viewport) and maintains 60fps scrolling.
 * @param options - item count, row height, overscan buffer, viewport height, and activation threshold.
 * @returns windowed indices, spacer heights, and scroll container bindings.
 */
export function useVirtualWindow(options: VirtualWindowOptions): VirtualWindowResult {
  const {
    count,
    itemHeight,
    overscan = 8,
    maxViewportHeight = 520,
    threshold = 40,
  } = options
  const virtualized = count > threshold
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(maxViewportHeight)
  const nodeRef = useRef<HTMLDivElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const pendingScrollTopRef = useRef(0)

  const containerRef = useCallback((node: HTMLDivElement | null) => {
    nodeRef.current = node
    if (node !== null && node.clientHeight > 0) {
      setViewportHeight(prev => (prev === node.clientHeight ? prev : node.clientHeight))
    }
  }, [])

  useEffect(() => {
    if (!virtualized) return
    const node = nodeRef.current
    if (node === null || typeof ResizeObserver === 'undefined') return
    let resizeRaf: number | null = null
    const observer = new ResizeObserver(() => {
      if (resizeRaf !== null) return
      const flush = (): void => {
        resizeRaf = null
        const h = node.clientHeight
        if (h > 0) setViewportHeight(prev => (prev === h ? prev : h))
      }
      if (typeof requestAnimationFrame === 'function') {
        resizeRaf = requestAnimationFrame(flush)
      } else {
        flush()
      }
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      if (resizeRaf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(resizeRaf)
      }
    }
  }, [virtualized])

  useEffect(() => () => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    if (!virtualized) return
    pendingScrollTopRef.current = event.currentTarget.scrollTop
    if (rafRef.current !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null
        const nextTop = pendingScrollTopRef.current
        setScrollTop(prev => (prev === nextTop ? prev : nextTop))
      })
    } else {
      const nextTop = pendingScrollTopRef.current
      setScrollTop(prev => (prev === nextTop ? prev : nextTop))
    }
  }, [virtualized])

  if (!virtualized) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: count,
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      containerRef,
      onScroll,
      containerStyle: undefined,
    }
  }

  const safeRowHeight = Math.max(16, itemHeight)
  const effectiveViewport = Math.max(safeRowHeight * 4, viewportHeight || maxViewportHeight)
  const totalHeight = count * safeRowHeight
  const clampedScrollTop = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - effectiveViewport)))
  const visibleCount = Math.ceil(effectiveViewport / safeRowHeight)
  const startIndex = Math.max(0, Math.floor(clampedScrollTop / safeRowHeight) - overscan)
  const endIndex = Math.min(count, startIndex + visibleCount + overscan * 2)
  const topSpacerHeight = startIndex * safeRowHeight
  const bottomSpacerHeight = Math.max(0, (count - endIndex) * safeRowHeight)

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    containerRef,
    onScroll,
    containerStyle: {
      maxHeight: `${maxViewportHeight}px`,
      overflowY: 'auto',
      contain: 'strict',
      height: `${Math.min(maxViewportHeight, totalHeight)}px`,
    },
  }
}
