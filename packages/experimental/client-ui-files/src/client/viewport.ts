/** Viewport width as an external-store hook. */

import { useSyncExternalStore } from 'react'

const subscribe = (listener: () => void): (() => void) => {
  window.addEventListener('resize', listener)
  return () => { window.removeEventListener('resize', listener) }
}

/**
 * Observe the inner width of the window.
 * @returns the width in CSS pixels.
 */
export function useViewportWidth(): number {
  return useSyncExternalStore(subscribe, () => window.innerWidth)
}
