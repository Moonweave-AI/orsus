/** The keys that decide an approval card: Cmd/Ctrl+Enter approves and D denies, outside text fields. Esc never decides. */
import type { KeyboardEvent, RefObject } from 'react'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'

/**
 * Read the decision a keydown asks for and consume the event when it is a decision key.
 * @param event - keydown on the card, which must hold the focus.
 * @param composing - whether an IME composition is running.
 * @param compositionEnded - whether a composition ended with this keydown.
 * @returns the decision, or undefined for other keys, key repeat and IME input.
 */
export function reviewShortcut(
  event: KeyboardEvent<HTMLElement>, composing: RefObject<boolean>, compositionEnded: RefObject<boolean>,
): 'approve' | 'deny' | undefined {
  const element = event.target as Element
  if (event.defaultPrevented || !event.currentTarget.contains(event.currentTarget.ownerDocument.activeElement)
    || element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null) return
  const approve = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
  const deny = (event.key === 'd' || event.key === 'D') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
  if (!approve && !deny) return
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat || composing.current || compositionEnded.current || isComposingKey(event)) return
  return approve ? 'approve' : 'deny'
}
