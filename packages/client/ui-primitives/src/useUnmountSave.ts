/** Saving for fields that store on blur, when the field leaves the page without one. */

import { useEffect, useMemo, useRef } from 'react'

/** Holds the save that is still owed for a field's typed text. */
export interface UnmountSave {
  /** Replace the held save with the one for the newest text. */
  hold(save: () => void): void
  /** Forget the held save, because the text was stored or discarded. */
  drop(): void
}

/**
 * Run a field's pending save when its component unmounts, for example after a keyboard shortcut opens another page.
 * Removing a focused element raises no React blur event, so a save that waits for blur would be lost.
 * @returns the holder; call `hold` as the person types and `drop` on blur and on Escape.
 */
export function useUnmountSave(): UnmountSave {
  const held = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => {
    const save = held.current
    held.current = undefined
    save?.()
  }, [])
  return useMemo(() => ({
    hold: (save) => { held.current = save },
    drop: () => { held.current = undefined },
  }), [])
}
