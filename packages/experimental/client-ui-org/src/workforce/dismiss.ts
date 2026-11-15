/** Escape dismissal and focus return shared by the Workforce forms, decision view, and wizard. */

import { useEffect, useState, type KeyboardEvent } from 'react'

/** Escape handling of one dismissible surface. */
export interface EscapeDismiss {
  /** Key handler for the surface root. */
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  /** True after a first Escape on a dirty surface; the next Escape discards. */
  readonly confirming: boolean
}

/**
 * Dismiss on Escape unless the key was handled, an input method is composing, a native select owns the key, or a
 * request is in flight. A dirty surface needs a second Escape; any other key withdraws the first one.
 * @param options.busy - whether a request is in flight.
 * @param options.dirty - whether the surface holds input that dismissal would discard.
 * @param options.onDismiss - leave the surface.
 * @returns the key handler and the confirmation flag.
 */
export function useEscapeDismiss(options: {
  readonly busy: boolean
  readonly dirty: boolean
  readonly onDismiss: () => void
}): EscapeDismiss {
  const { busy, dirty, onDismiss } = options
  const [armed, setArmed] = useState(false)
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape') {
      setArmed(false)
      return
    }
    if (event.defaultPrevented || event.nativeEvent.isComposing || busy || event.target instanceof HTMLSelectElement) return
    event.preventDefault()
    if (dirty && !armed) {
      setArmed(true)
      return
    }
    onDismiss()
  }
  return { onKeyDown, confirming: armed && dirty }
}

/** Return keyboard focus to the element that was focused when the surface mounted, once it unmounts. */
export function useReturnFocus(): void {
  useEffect(() => {
    const opener = document.activeElement
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])
}
