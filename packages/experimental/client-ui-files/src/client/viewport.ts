/** Viewport width as an external-store hook. */

import { useSyncExternalStore } from 'react'

/** Below this width the open sidebar drawer covers the page; ui-layout keeps an icon rail or a wider page from here on. */
export const DRAWER_COVERS_PAGE_BELOW = 860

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
