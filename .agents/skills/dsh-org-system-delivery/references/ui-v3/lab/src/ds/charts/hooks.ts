/** Hooks shared by the chart kit. */
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

/**
 * Track an element's content size with a ResizeObserver.
 * @returns a ref for the element and its current `{ width, height }` (0 until measured).
 */
export function useSize<T extends HTMLElement>(): { ref: RefObject<T>; width: number; height: number } {
  const ref = useRef<T | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return undefined
    const read = (): void => {
      const w = Math.round(el.clientWidth)
      const h = Math.round(el.clientHeight)
      setSize((s) => (s.width === w && s.height === h ? s : { width: w, height: h }))
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])
  return { ref, ...size }
}

/**
 * Series visibility state: controlled when `controlled` is given, otherwise local.
 * @param controlled - hidden ids owned by the parent. @param onChange - notified with the next hidden ids.
 * @returns the hidden id set and a toggle function that never hides the last visible id.
 */
export function useHidden(allIds: readonly string[], controlled?: readonly string[] | undefined, onChange?: ((next: string[]) => void) | undefined): { hidden: ReadonlySet<string>; toggle: (id: string) => void } {
  const [local, setLocal] = useState<string[]>([])
  const current = controlled ?? local
  const toggle = useCallback((id: string) => {
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    if (allIds.every((x) => next.includes(x))) return
    if (controlled === undefined) setLocal(next)
    onChange?.(next)
  }, [current, controlled, onChange, allIds])
  return { hidden: new Set(current), toggle }
}

/**
 * Format a list of numbers for the screen-reader summary.
 * @returns min, max and last values of the finite numbers.
 */
export function extent(values: readonly (number | null)[]): { min: number; max: number; last: number } {
  const nums = values.filter((v): v is number => v !== null && Number.isFinite(v))
  return { min: Math.min(...nums), max: Math.max(...nums), last: nums.at(-1) ?? 0 }
}
