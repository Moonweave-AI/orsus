import { useCallback, useState } from 'react'

/**
 * Open a failed call's body until the reader toggles it, without changing the
 * owner's disclosure state.
 * @param expanded - the owner's disclosure state.
 * @param toggle - the owner's disclosure toggle.
 * @param failed - whether the call settled with an error.
 * @returns the effective open state and a toggle that first records the reader's choice.
 */
export function useErrorAutoOpen(expanded: boolean, toggle: () => void, failed: boolean): {
  open: boolean
  toggle: () => void
} {
  const [touched, setTouched] = useState(false)
  const auto = failed && !touched && !expanded
  const onToggle = useCallback(() => {
    setTouched(true)
    if (!auto) toggle()
  }, [auto, toggle])
  return { open: expanded || auto, toggle: onToggle }
}
