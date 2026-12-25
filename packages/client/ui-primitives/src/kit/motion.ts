/** Lab motion hooks: drag lift and FLIP list motion (transform and opacity only, skipped under reduced motion). */
import { useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent, type RefObject } from 'react'
import css from './kit.module.css'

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
 * Re-measures when `dep` changes, when the container or one of its children resizes, and when a child is added or removed.
 * @param selector - CSS selector of the active child, for example `[aria-selected="true"]`.
 * @param dep - value that changes when the active item changes.
 * @returns a ref for the container, which needs `position: relative`.
 */
export function useIndicator<T extends HTMLElement>(selector: string, dep: unknown): RefObject<T> {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const container = ref.current
    if (container === null) return
    const watched = new WeakSet<Element>()
    const measure = () => {
      for (const child of container.children) {
        if (sizes === undefined || watched.has(child)) continue
        watched.add(child)
        sizes.observe(child)
      }
      const active = container.querySelector<HTMLElement>(selector)
      if (active === null) { container.removeAttribute('data-ind'); return }
      container.style.setProperty('--ix', `${active.offsetLeft}px`)
      container.style.setProperty('--iw', `${active.offsetWidth}px`)
      if (container.dataset['ind'] === undefined) {
        container.dataset['ind'] = 'set'
        // Without animation frames the indicator stays unanimated.
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { container.dataset['ind'] = 'ready' })
      }
    }
    // Without ResizeObserver the indicator still follows `dep` and added or removed children.
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    const items = new MutationObserver(measure)
    measure()
    sizes?.observe(container)
    items.observe(container, { childList: true })
    return () => { sizes?.disconnect(); items.disconnect() }
  }, [selector, dep])
  return ref
}
