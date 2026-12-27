import type { ReactNode } from 'react'
import { useRowWindow, type RowWindow } from '@moonweaveai/orsus-client-ui-primitives'

/** Lists up to this many rows are drawn whole. */
const DRAW_ALL = 30

/** Attributes a row element spreads: its key and, in a list drawn in parts, its place as a list item. */
export type RowPlace = ReturnType<RowWindow['row']> & { readonly role?: 'listitem' }

/** Props of {@link WindowRows}. */
export interface WindowRowsProps<T extends { readonly id: string }> {
  readonly items: readonly T[]
  /** Height taken for a row that was not drawn yet, in pixels. */
  readonly estimate: number
  /** Rows that stay drawn wherever the list is scrolled, such as the chosen or the dragged one. */
  readonly pinned?: readonly (string | null | undefined)[] | undefined
  readonly className?: string | undefined
  /** Drawn after the rows, inside the same box. */
  readonly after?: ReactNode
  /** One row; its outermost element spreads `place`. */
  readonly children: (item: T, place: RowPlace) => ReactNode
}

/**
 * A list of rows that draws only those near the window when it is long.
 * @param props - rows and how one is drawn.
 * @returns the box with the rows.
 */
export function WindowRows<T extends { readonly id: string }>({ items, estimate, pinned, className, after, children }: WindowRowsProps<T>) {
  const rows = useRowWindow({ keys: items.map(item => item.id), estimate, pinned, threshold: DRAW_ALL })
  return (
    <div ref={rows.ref} className={className} role={rows.windowed ? 'list' : undefined}>
      {rows.segments.map(segment => segment.index === undefined
        ? <div key={segment.key} aria-hidden="true" style={{ height: segment.space }} />
        : children(items[segment.index] as T, rows.windowed ? { ...rows.row(segment.index), role: 'listitem' } : rows.row(segment.index)))}
      {after}
    </div>
  )
}
