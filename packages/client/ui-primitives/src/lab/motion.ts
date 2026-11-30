/** Lab motion hooks: drag lift and FLIP list motion (transform and opacity only, skipped under reduced motion). */
import { useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type RefObject } from 'react'
import css from './lab.module.css'

/**
 * FLIP list motion. After each render, children carrying `[data-flip-key]` that moved are animated from their previous position,
 * so removals make followers rise, reorders glide and items moved to another grid cell travel there. Skipped under reduced motion.
 * @param dep - value that changes when the list changes, for example the joined key array.
 * @returns a ref for the list container.
 */
export function useFlip<T extends HTMLElement>(dep: unknown): RefObject<T> {
  const ref = useRef<T>(null)
  const previous = useRef(new Map<string, { x: number; y: number }>())
  useLayoutEffect(() => {
    const container = ref.current
    if (container === null) return
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, { x: number; y: number }>()
    container.querySelectorAll<HTMLElement>('[data-flip-key]').forEach((element) => {
      const key = element.dataset['flipKey'] ?? ''
      const rect = element.getBoundingClientRect()
      next.set(key, { x: rect.left, y: rect.top })
      const before = previous.current.get(key)
      if (before === undefined || reduce) return
      const dx = before.x - rect.left
      const dy = before.y - rect.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
    })
    previous.current = next
  }, [dep])
  return ref
}

/**
 * Drag lift for cards and blocks. While dragging, `data-dragging="true"` lifts the element; on drop or cancel it settles back.
 * Uses native HTML drag and drop so pages keep their own drop logic.
 * @param onStart - called with the drag event.
 * @param onEnd - called after drop or cancel.
 * @returns props to spread on the draggable element.
 */
export function useDragLift(onStart?: (event: ReactDragEvent) => void, onEnd?: () => void): {
  readonly className: string | undefined
  readonly draggable: true
  readonly 'data-dragging': boolean
  readonly onDragStart: (event: ReactDragEvent) => void
  readonly onDragEnd: () => void
} {
  const [dragging, setDragging] = useState(false)
  return {
    className: css.dragLift, draggable: true as const, 'data-dragging': dragging,
    onDragStart: (event: ReactDragEvent) => { setDragging(true); event.dataTransfer.effectAllowed = 'move'; onStart?.(event) },
    onDragEnd: () => { setDragging(false); onEnd?.() },
  }
}

/**
 * Sliding indicator for tab-like rows. The container exposes `--ix` and `--iw` (left offset and width of the element matching `selector`);
 * CSS draws one pseudo-element at those values and transitions it. The first measurement does not animate
 * (`data-ind="ready"` is set a frame later).
 * Re-measures when `dep` changes and when the container resizes.
 * @param selector - CSS selector of the active child, for example `[aria-selected="true"]`.
 * @param dep - value that changes when the active item changes.
 * @returns a ref for the container, which needs `position: relative`.
 */
export function useIndicator<T extends HTMLElement>(selector: string, dep: unknown): RefObject<T> {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const container = ref.current
    if (container === null) return
    const measure = () => {
      const active = container.querySelector<HTMLElement>(selector)
      if (active === null) { container.removeAttribute('data-ind'); return }
      container.style.setProperty('--ix', `${active.offsetLeft}px`)
      container.style.setProperty('--iw', `${active.offsetWidth}px`)
      if (container.dataset['ind'] === undefined) {
        container.dataset['ind'] = 'set'
        requestAnimationFrame(() => { container.dataset['ind'] = 'ready' })
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => { observer.disconnect() }
  }, [selector, dep])
  return ref
}
