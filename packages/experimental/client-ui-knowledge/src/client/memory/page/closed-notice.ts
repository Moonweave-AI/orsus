/** A notice the person can close: it stays away until the state it reports changes. */
import { useState } from 'react'

/**
 * Remember in browser storage which state of one notice the person closed.
 * @param key - browser storage key of this notice.
 * @param state - the state the notice reports, `null` when there is nothing to report, and `undefined` while unknown.
 * @returns whether the person closed the notice for this state, and the action that closes it.
 */
export function useClosedNotice(
  key: string, state: string | null | undefined,
): { readonly closed: boolean; readonly close: () => void } {
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(key))
  // A report that has not arrived yet says nothing about whether the closed state is over.
  if (state === null && dismissed !== null) {
    localStorage.removeItem(key)
    setDismissed(null)
  }
  return {
    closed: typeof state === 'string' && dismissed === state,
    close: () => {
      if (typeof state !== 'string') return
      localStorage.setItem(key, state)
      setDismissed(state)
    },
  }
}
