/** Reading the exact value of a small or large chart with the pointer or the arrow keys. */
import { useState, type KeyboardEvent, type PointerEvent } from 'react'

/** Handlers and state for one readable plot. */
export interface PlotReading {
  /** Index of the point being read, or `undefined` when nothing is read. */
  at: number | undefined
  /** Attributes for the plot element. */
  handlers: {
    onPointerMove: (event: PointerEvent<HTMLElement>) => void
    onPointerLeave: () => void
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
    onBlur: () => void
  }
}

/**
 * Follow the pointer and the arrow keys over the points of a plot.
 * @param positions - Horizontal place of every point from 0 to 1, in rising order.
 * @returns The point being read, and the handlers for the plot element.
 */
export function usePlotReading(positions: readonly number[]): PlotReading {
  const [chosen, setChosen] = useState<number>()
  const clear = (): void => { setChosen(undefined) }
  return {
    at: chosen !== undefined && chosen < positions.length ? chosen : undefined,
    handlers: {
      onPointerMove: (event) => {
        const box = event.currentTarget.getBoundingClientRect()
        if (box.width === 0) return
        const x = (event.clientX - box.left) / box.width
        let best: number | undefined
        let distance = Infinity
        positions.forEach((position, index) => {
          if (Math.abs(position - x) >= distance) return
          best = index
          distance = Math.abs(position - x)
        })
        setChosen(best)
      },
      onPointerLeave: clear,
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
        setChosen(Math.min(last, Math.max(0, next)))
      },
      onBlur: clear,
    },
  }
}
