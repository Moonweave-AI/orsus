/** Reading the exact value of a small or large chart with the pointer or the arrow keys. */
import { useCallback, useEffect, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type TouchEvent } from 'react'

/** Handlers and state for one readable plot. */
export interface PlotReading {
  /** Index of the point being read, or `undefined` when nothing is read. */
  at: number | undefined
  /** Normalized horizontal pointer position (`0..1`) while the pointer hovers over the plot. */
  pointerX?: number | undefined
  /** Attributes for the plot element. */
  handlers: {
    onPointerMove: (event: PointerEvent<HTMLElement>) => void
    onPointerLeave: () => void
    onMouseLeave: (event: MouseEvent<HTMLElement>) => void
    onPointerCancel: () => void
    onPointerUp: (event: PointerEvent<HTMLElement>) => void
    onTouchEnd: (event: TouchEvent<HTMLElement>) => void
    onTouchCancel: (event: TouchEvent<HTMLElement>) => void
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
    onBlur: () => void
  }
}

/**
 * Follow the pointer and the arrow keys over the points of a plot, clearing immediately on leave, scroll, blur, or touch end.
 * @param positions - Horizontal place of every point from 0 to 1, in rising order.
 * @returns The point being read, live pointer x, and the handlers for the plot element.
 */
export function usePlotReading(positions: readonly number[]): PlotReading {
  const [chosen, setChosen] = useState<number>()
  const [pointerX, setPointerX] = useState<number>()
  const clear = useCallback((): void => {
    setChosen(undefined)
    setPointerX(undefined)
  }, [])

  const active = chosen !== undefined || pointerX !== undefined
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined
    window.addEventListener('scroll', clear, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('scroll', clear, true)
      window.removeEventListener('blur', clear)
    }
  }, [active, clear])

  return {
    at: chosen !== undefined && chosen < positions.length ? chosen : undefined,
    pointerX,
    handlers: {
      onPointerMove: (event) => {
        const box = event.currentTarget.getBoundingClientRect()
        if (box.width === 0) return
        const x = (event.clientX - box.left) / box.width
        if (x < -0.02 || x > 1.02) {
          clear()
          return
        }
        const clampedX = Math.min(1, Math.max(0, x))
        let best: number | undefined
        let distance = Infinity
        positions.forEach((position, index) => {
          if (Math.abs(position - clampedX) >= distance) return
          best = index
          distance = Math.abs(position - clampedX)
        })
        setPointerX(clampedX)
        setChosen(best)
      },
      onPointerLeave: clear,
      onMouseLeave: clear,
      onPointerCancel: clear,
      onPointerUp: (event) => {
        if (event.pointerType === 'touch') clear()
      },
      onTouchEnd: clear,
      onTouchCancel: clear,
      onKeyDown: (event) => {
        const last = positions.length - 1
        const from = chosen ?? last + 1
        const next = event.key === 'ArrowLeft' ? from - 1
          : event.key === 'ArrowRight' ? (chosen === undefined ? 0 : from + 1)
            : event.key === 'Home' ? 0
              : event.key === 'End' ? last
                : undefined
        if (next === undefined || last < 0) return
        event.preventDefault()
        event.stopPropagation()
        setPointerX(undefined)
        setChosen(Math.min(last, Math.max(0, next)))
      },
      onBlur: clear,
    },
  }
}
