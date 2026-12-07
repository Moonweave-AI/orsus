/** Shared provider display order for the composer and command model pickers. */

/**
 * Put the account provider first, preserving every other relative order.
 * @param groups - Provider groups in catalog order.
 * @returns a sorted copy; model order within each group is unchanged.
 */
export function orderModelProviders<T extends { readonly id: string }>(groups: readonly T[]): T[] {
  return groups.toSorted((left, right) =>
    (left.id === 'orsus-account' ? 0 : 1) - (right.id === 'orsus-account' ? 0 : 1))
}
