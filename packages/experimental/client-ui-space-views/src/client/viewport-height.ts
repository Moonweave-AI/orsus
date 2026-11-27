/** Height tracking for views that render only the rows near their scroll viewport. */

import { useLayoutEffect, useState } from 'react'

/**
 * Track the visible height of a scroll container.
 * @param scroller - mounted container, or null before it mounts.
 * @returns its client height, kept current where the platform can observe resizes; 0 before the first measurement.
 */
export function useViewportHeight(scroller: HTMLElement | null): number {
  const [viewport, setViewport] = useState(0)
  useLayoutEffect(() => {
    if (scroller === null) return undefined
    const measure = (): void => { setViewport(scroller.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => { observer.disconnect() }
  }, [scroller])
  return viewport
}
