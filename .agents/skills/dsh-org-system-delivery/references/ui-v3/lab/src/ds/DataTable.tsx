/** DataTable and ListRow. */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from './cx.ts'
import { Checkbox } from './Controls.tsx'
import { SkeletonRows } from './Skeleton.tsx'
import { useDsLabels } from './labels.tsx'
import css from './DataTable.module.css'

/** Column definition. `render` falls back to `row[key]`. Numeric columns right-align with tabular figures. */
export interface Column<T> {
  key: string
  header: string
  width?: number | string
  align?: 'start' | 'end' | 'center'
  numeric?: boolean
  /** First column is emphasised automatically; set to override. */
  strong?: boolean
  render?: (row: T) => ReactNode
  /** Hide this column while the table container is narrower than this many pixels. */
  hideBelow?: number
}

/**
 * Bordered r12 table: sticky 36px sunken header, 40px rows (density-scaled), hover overlay, selected rows in accent soft.
 * Horizontal overflow scrolls inside the wrapper, never the page.
 * @param props.rows - items with a stable `id`.
 * @param props.selectable - show a checkbox column; selection is internal unless `selected`/`onSelectionChange` are given.
 * @param props.onRowClick - makes rows focusable buttons (Enter / Space).
 * @param props.empty - node shown when there are no rows.
 * @param props.loading - show skeleton rows.
 */
export function DataTable<T extends { id: string }>({ columns: allColumns, rows, selectable = false, selected, onSelectionChange, onRowClick, empty, loading = false, caption, maxHeight, className }: {
  columns: readonly Column<T>[]
  rows: readonly T[]
  selectable?: boolean
  selected?: readonly string[]
  onSelectionChange?: (ids: string[]) => void
  onRowClick?: (row: T) => void
  empty?: ReactNode
  loading?: boolean
  caption?: string
  maxHeight?: number | string
  className?: string
}) {
  const labels = useDsLabels()
  const [inner, setInner] = useState<string[]>([])
  const sel = selected ?? inner
  const setSel = (ids: string[]) => { if (onSelectionChange !== undefined) onSelectionChange(ids); if (selected === undefined) setInner(ids) }
  const all = rows.length > 0 && rows.every(r => sel.includes(r.id))
  // Columns with `hideBelow` drop out when the table's own container is narrower than that width.
  const wrapRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY)
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (el === null) return undefined
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(entries => { for (const e of entries) setWidth(e.contentRect.width) })
    ro.observe(el)
    return () => { ro.disconnect() }
  }, [])
  const columns = allColumns.filter(c => c.hideBelow === undefined || width >= c.hideBelow)
  const colCount = columns.length + (selectable ? 1 : 0)
  const key = (e: KeyboardEvent<HTMLTableRowElement>, row: T) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRowClick?.(row) } }
  return (
    <div ref={wrapRef} className={cx(css.wrap, className)} style={maxHeight !== undefined ? { maxHeight } : undefined}>
      <table className={css.table}>
        {caption !== undefined && <caption className={css.caption}>{caption}</caption>}
        <thead>
          <tr>
            {selectable && <th className={css.check} scope="col"><Checkbox hideLabel label={labels.selectAll} checked={all} onChange={on => { setSel(on ? rows.map(r => r.id) : []) }} /></th>}
            {columns.map(c => <th key={c.key} scope="col" className={cx(css[c.align ?? (c.numeric ? 'end' : 'start')])} style={c.width !== undefined ? { width: c.width } : undefined}>{c.header}</th>)}
          </tr>
        </thead>
        <tbody>
          {loading
            ? <tr><td colSpan={colCount} className={css.skel}><SkeletonRows rows={4} /></td></tr>
            : rows.length === 0
              ? <tr><td colSpan={colCount} className={css.empty}>{empty}</td></tr>
              : rows.map(row => {
                const on = sel.includes(row.id)
                return (
                  <tr key={row.id} className={cx(onRowClick !== undefined && css.clickable, on && css.selected)} aria-selected={selectable ? on : undefined}
                    tabIndex={onRowClick !== undefined ? 0 : undefined} onClick={onRowClick !== undefined ? () => { onRowClick(row) } : undefined}
                    onKeyDown={onRowClick !== undefined ? e => { if (e.target === e.currentTarget) key(e, row) } : undefined}>
                    {selectable && <td className={css.check} onClick={e => { e.stopPropagation() }}><Checkbox hideLabel label={labels.selectRow} checked={on} onChange={v => { setSel(v ? [...sel, row.id] : sel.filter(i => i !== row.id)) }} /></td>}
                    {columns.map((c, i) => (
                      <td key={c.key} className={cx(css[c.align ?? (c.numeric ? 'end' : 'start')], (c.strong ?? i === 0) && css.strong, c.numeric && css.numeric)}>
                        {c.render !== undefined ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? '')}
                      </td>
                    ))}
                  </tr>
                )
              })}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Two-line list row: leading node, title (+ subtitle), trailing node. Clickable rows are role=button
 * (Enter / Space); trailing controls keep their own clicks.
 */
export function ListRow({ leading, title, subtitle, trailing, onClick, selected = false, className }: {
  leading?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  trailing?: ReactNode
  onClick?: () => void
  selected?: boolean
  className?: string
}) {
  const interactive = onClick !== undefined
  return (
    <div className={cx(css.row, subtitle !== undefined && css.two, interactive && css.rowClickable, selected && css.rowSelected, className)}
      role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined} aria-pressed={interactive && selected ? true : undefined}
      onClick={onClick} onKeyDown={interactive ? (e: KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } } : undefined}>
      {leading !== undefined && <span className={css.leading}>{leading}</span>}
      <span className={css.main}>
        <span className={css.title}>{title}</span>
        {subtitle !== undefined && <span className={css.subtitle}>{subtitle}</span>}
      </span>
      {trailing !== undefined && <span className={css.trailing} onClick={e => { e.stopPropagation() }} onKeyDown={e => { e.stopPropagation() }}>{trailing}</span>}
    </div>
  )
}
