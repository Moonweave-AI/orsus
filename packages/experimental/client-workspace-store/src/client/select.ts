/** Memoized derived sources over an observable snapshot. */

import { shallowEqual } from '@moonweaveai/cantilune-client-store'
import type { Source } from './types.ts'

/**
 * Derive a value from a source. The snapshot keeps its reference until `equals` reports a change, and listeners run only
 * when the derived value changed, so a render that reads it does not repeat for unrelated store changes.
 * @param input - the observed source.
 * @param select - pure function of the input snapshot.
 * @param equals - decides whether two derived values are the same; defaults to `Object.is`.
 * @returns the derived source.
 */
export function deriveSource<In, Out>(
  input: Source<In>,
  select: (value: In) => Out,
  equals: (a: Out, b: Out) => boolean = Object.is,
): Source<Out> {
  let seen = input.getSnapshot()
  let value = select(seen)
  const refresh = (): Out => {
    const current = input.getSnapshot()
    if (current === seen) return value
    seen = current
    const next = select(current)
    if (!equals(value, next)) value = next
    return value
  }
  return {
    getSnapshot: refresh,
    subscribe: (listener) => {
      let last = refresh()
      return input.subscribe(() => {
        const next = refresh()
        if (next === last) return
        last = next
        listener()
      })
    },
  }
}

/**
 * Array equality by element identity.
 * @param a - first array.
 * @param b - second array.
 * @returns true when both hold the same elements in the same order.
 */
export const sameElements = <T>(a: readonly T[], b: readonly T[]): boolean => shallowEqual(a, b)
