/** Saved-view filter clause shared by the board and list views: equals one value, or equals any value of a list. */

/** One filter clause of a saved view. A row passes an `in` clause when its value is one of the entries. */
export type FilterClause =
  | { readonly property: string; readonly equals: string }
  | { readonly property: string; readonly in: readonly string[] }

/**
 * Read one stored clause.
 * @param clause - the stored JSON value.
 * @returns the clause, or an empty list when it is neither an `equals` string nor a non-empty `in` list of strings.
 */
export function parseClause(clause: unknown): FilterClause[] {
  if (typeof clause !== 'object' || clause === null) return []
  const { property, equals, in: any } = clause as Record<string, unknown>
  if (typeof property !== 'string') return []
  if (typeof equals === 'string') return [{ property, equals }]
  if (Array.isArray(any) && any.length > 0 && any.every(entry => typeof entry === 'string')) return [{ property, in: any as string[] }]
  return []
}

/**
 * Test a row's value against a clause.
 * @param clause - the clause.
 * @param actual - the row's text for the clause's property; empty when the row has none.
 * @returns whether the row passes.
 */
export function clauseHolds(clause: FilterClause, actual: string): boolean {
  return 'in' in clause ? clause.in.includes(actual) : actual === clause.equals
}
