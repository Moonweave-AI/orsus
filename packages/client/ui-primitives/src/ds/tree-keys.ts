/** Keyboard navigation for the file tree: arrow keys, Home/End, and typeahead over the visible rows. */

/** Longest pause between typed characters that still extends the typeahead prefix. */
export const TYPEAHEAD_MS = 700

/** One focusable row, in display order. */
export interface TreeRow {
  /** Row label matched by typeahead. */
  readonly name: string
  /** Nesting depth, 0 for the first level. */
  readonly depth: number
  /** Whether the row is a directory. */
  readonly directory: boolean
  /** Whether a directory row is expanded. */
  readonly expanded: boolean
}

/** What the tree should do after a key press. */
export type TreeKeyAction =
  | { readonly kind: 'focus'; readonly index: number }
  | { readonly kind: 'expand'; readonly index: number }
  | { readonly kind: 'collapse'; readonly index: number }
  | { readonly kind: 'typeahead'; readonly index: number; readonly prefix: string }

/**
 * Resolve one key press against the visible rows.
 * @param rows - visible rows in display order.
 * @param current - index of the focused row.
 * @param key - the pressed key value.
 * @param prefix - typeahead prefix typed so far, already expired by the caller.
 * @returns the action to apply, or undefined when the key is not a tree key.
 */
export function treeKeyAction(rows: readonly TreeRow[], current: number, key: string, prefix: string): TreeKeyAction | undefined {
  const row = rows[current]
  if (row === undefined) return undefined
  switch (key) {
    case 'ArrowDown': return { kind: 'focus', index: Math.min(rows.length - 1, current + 1) }
    case 'ArrowUp': return { kind: 'focus', index: Math.max(0, current - 1) }
    case 'Home': return { kind: 'focus', index: 0 }
    case 'End': return { kind: 'focus', index: rows.length - 1 }
    case 'ArrowRight':
      if (row.directory && !row.expanded) return { kind: 'expand', index: current }
      return row.directory && rows[current + 1] !== undefined ? { kind: 'focus', index: current + 1 } : undefined
    case 'ArrowLeft': {
      if (row.directory && row.expanded) return { kind: 'collapse', index: current }
      const parent = rows.findLastIndex((candidate, index) => index < current && candidate.depth === row.depth - 1)
      return parent === -1 ? undefined : { kind: 'focus', index: parent }
    }
    default: {
      if (key.length !== 1 || key === ' ') return undefined
      const next = (prefix + key).toLocaleLowerCase()
      // A repeated single letter cycles through the rows that start with it.
      const cycling = Array.from(next).every(letter => letter === next[0])
      const needle = cycling ? next.slice(0, 1) : next
      const ordered = [...rows.keys()].map(offset => (cycling ? current + 1 + offset : current + offset) % rows.length)
      const match = ordered.find(index => rows[index]?.name.toLocaleLowerCase().startsWith(needle) === true)
      return match === undefined ? undefined : { kind: 'typeahead', index: match, prefix: next }
    }
  }
}
