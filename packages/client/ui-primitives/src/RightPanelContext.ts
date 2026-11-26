/** One-right-panel coordination supplied by the application frame to its trailing-edge sheets. */
import { createContext } from 'react'

/** The frame's single right-side panel slot, as a trailing-edge sheet sees it. */
export interface RightPanelHost {
  /** @returns whether another panel currently holds the slot. */
  occupied(): boolean
  /**
   * Take the slot, first asking the current holder to dismiss itself. The holder
   * dismisses synchronously, so call this outside React rendering and effects
   * while {@link RightPanelHost.occupied} is true.
   * @param requestClose - dismisses this panel and reports whether it closed.
   * @returns the release disposer, or undefined when the holder refused.
   */
  claim(requestClose: () => boolean): (() => void) | undefined
}

/** Optional application integration; without it each sheet opens independently. */
export const RightPanelContext = createContext<RightPanelHost | undefined>(undefined)
