/** Keyboard navigation of the circle picker. */

/** Visible assignment to reveal in the organization chart. */
export type OrgRoleReveal =
  | { readonly residentId: string }
  | { readonly roleId: string }

/**
 * Pick the index a vertical roving-tabindex list moves to.
 * @param key - `KeyboardEvent.key`.
 * @param index - current index.
 * @param count - number of items.
 * @returns the target index, or undefined when the key does not navigate or the list is empty.
 */
export function pickerTarget(key: string, index: number, count: number): number | undefined {
  if (count === 0) return undefined
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === 'ArrowDown') return Math.min(count - 1, index + 1)
  if (key === 'ArrowUp') return Math.max(0, index - 1)
  return undefined
}
