import { useLayoutEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { databaseSystemFields } from '@moonweaveai/dsh-space/types'
import { LIST_NS, type SpaceListKey } from './locales.ts'
import {
  availableColumns, buildList, cellContext, cellText, fieldValue, indexValues, initialColumns, isField, listSettings,
  type ListCellContext, type ListColumn, type ListMember, type ListProperty,
} from './model.ts'
import { LIST_ROW_HEIGHT, listWindow } from './window.ts'
import css from './ListView.module.css'

/** Saves one cell value; resolves to false when the value was not saved. */
export type ListCellSaver = (pageId: string, propertyId: string, text: string, expectedText: string | null) => Promise<boolean>

/** Props of the list renderer: the slot owner props plus optional editing and people lookups. */
export type ListViewProps = SpaceViewOwnerProps & PropsLocale<typeof LIST_NS> & {
  /** People that `person` and `created-by` cells can name. */
  readonly members?: readonly ListMember[] | undefined
  /**
   * Saves a cell value from the status and select columns. Without it those cells are read-only.
   * `expectedText` is the value the change was made from, or null when the cell had none.
   */
  readonly onCell?: ListCellSaver | undefined
}

type Translate = ListViewProps['t']

const NO_MEMBERS: readonly ListMember[] = []
const NO_SET: ReadonlySet<string> = new Set()
const STATUS_LABELS = {
  draft: 'status.draft', queued: 'status.queued', running: 'status.running', waiting: 'status.waiting',
  paused: 'status.paused', failed: 'status.failed', rework: 'status.rework', review: 'status.review',
  done: 'status.done', cancelled: 'status.cancelled',
} as const satisfies Record<string, SpaceListKey>
const MIN_TITLE = 220
const MIN_COLUMN = 120
const INDENT = 20

function cellKey(pageId: string, propertyId: string): string {
  return `${pageId}\u0000${propertyId}`
}

function toggleIn(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(set)
  if (!next.delete(key)) next.add(key)
  return next
}

function isEditable(property: ListProperty): boolean {
  return property.type === 'status' || property.type === 'select'
}

/**
 * Draw a saved `list` view: rows grouped by a property, collapsible groups, expandable subtasks, a column chooser,
 * and inline status changes. Only the lines near the viewport are rendered, so the cost per frame follows the
 * viewport, not the row count.
 * @param props - the slot owner props, the translator, and optional members and cell saving.
 * @returns the list for the selected view; its state resets when another view is selected.
 */
export function ListView(props: ListViewProps): ReactNode {
  return <ListBody key={props.view.id} {...props} />
}

function ListBody({ view, properties, rows, values, onOpen, members = NO_MEMBERS, onCell, t }: ListViewProps): ReactNode {
  const settings = useMemo(() => listSettings(view), [view])
  const [groupBy, setGroupBy] = useState<string | null>(
    settings.groupBy !== null && isField(settings.groupBy, properties) ? settings.groupBy : null)
  const [columns, setColumns] = useState<readonly string[]>(() => initialColumns(settings, view, properties))
  const [chooser, setChooser] = useState(false)
  const [collapsed, setCollapsed] = useState(NO_SET)
  const [toggled, setToggled] = useState(NO_SET)
  const [pending, setPending] = useState(NO_SET)
  const [failed, setFailed] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(0)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    if (scroller === null) return undefined
    const measure = (): void => { setViewport(scroller.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => { observer.disconnect() }
  }, [scroller])

  const valueIndex = useMemo(() => indexValues(values), [values])
  const context = useMemo(() => cellContext(properties, valueIndex, rows, members), [properties, valueIndex, rows, members])
  const { items, total } = useMemo(() => buildList({
    rows, view, context, filter: settings.filter, groupBy, collapsedGroups: collapsed,
    expandByDefault: settings.expandSubtasks, toggledRows: toggled,
  }), [rows, view, context, settings, groupBy, collapsed, toggled])
  const available = useMemo(() => availableColumns(properties), [properties])
  const shown = columns.flatMap(id => available.filter(column => column.id === id))
  const choiceCache = useMemo(() => new Map<string, string[]>(), [rows, valueIndex])
  const choicesOf = (property: ListProperty): string[] => {
    let known = choiceCache.get(property.id)
    if (known === undefined) {
      known = [...new Set(rows.flatMap(row => valueIndex.get(cellKey(row.id, property.id)) ?? []))]
        .filter(text => text !== '').sort((left, right) => left.localeCompare(right))
      choiceCache.set(property.id, known)
    }
    return known
  }
  const range = listWindow(items.length, scrollTop, viewport)

  const columnLabel = ({ id, property }: ListColumn): string => {
    if (property !== null) return property.name
    return id === databaseSystemFields.status ? t('list.system.status') : t('list.system.assignee')
  }
  const valueLabel = (id: string, key: string): string => {
    if (key === '') return id === databaseSystemFields.assignee ? t('list.unassigned') : t('list.noValue')
    return id === databaseSystemFields.status && key in STATUS_LABELS ? t(STATUS_LABELS[key as keyof typeof STATUS_LABELS]) : key
  }
  const changeCell = async (save: ListCellSaver, row: SpaceViewRow, property: ListProperty, text: string): Promise<void> => {
    const key = cellKey(row.id, property.id)
    setPending(current => new Set(current).add(key))
    setFailed(false)
    try {
      if (!(await save(row.id, property.id, text, valueIndex.get(key) ?? null))) setFailed(true)
    } catch {
      // The saver reports why through its own surface; the list keeps the stored value and shows the in-place notice.
      setFailed(true)
    } finally {
      setPending((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }
  const style: CSSProperties & Record<'--list-columns' | '--list-min' | '--list-row', string> = {
    '--list-columns': `minmax(${MIN_TITLE}px, 2fr)${shown.map(() => ` minmax(${MIN_COLUMN}px, 1fr)`).join('')}`,
    '--list-min': `${MIN_TITLE + shown.length * MIN_COLUMN}px`,
    '--list-row': `${LIST_ROW_HEIGHT}px`,
  }
  const closeChooser = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') setChooser(false)
  }

  return (
    <section className={css.list} aria-label={t('list.label')} style={style}>
      <div className={css.toolbar} onKeyDown={closeChooser}>
        <label className={css.field}>
          <span>{t('list.groupBy')}</span>
          <select
            className={css.select}
            value={groupBy ?? ''}
            onChange={(event) => { setGroupBy(event.target.value === '' ? null : event.target.value) }}
          >
            <option value="">{t('list.groupNone')}</option>
            {available.map(column => <option key={column.id} value={column.id}>{columnLabel(column)}</option>)}
          </select>
        </label>
        <div className={css.chooser}>
          <button type="button" className={css.button} aria-expanded={chooser} onClick={() => { setChooser(open => !open) }}>
            {t('list.columns')}
          </button>
          {chooser
            ? (
              <fieldset className={css.panel}>
                <legend>{t('list.columnsChooser')}</legend>
                {available.map(column => (
                  <label key={column.id} className={css.choice}>
                    <input
                      type="checkbox"
                      checked={shown.includes(column)}
                      onChange={(event) => {
                        setColumns(current => event.target.checked ? [...current, column.id] : current.filter(item => item !== column.id))
                      }}
                    />
                    <span>{columnLabel(column)}</span>
                  </label>
                ))}
              </fieldset>
            )
            : null}
        </div>
        <span className={css.count} role="status">{t('list.count', { count: total })}</span>
      </div>
      {failed
        ? (
          <div className={css.notice} role="alert">
            <span>{t('list.saveFailed')}</span>
            <button type="button" className={css.button} onClick={() => { setFailed(false) }}>{t('list.saveDismiss')}</button>
          </div>
        )
        : null}
      {items.length === 0
        ? <p className={css.empty} role="status">{t('list.empty')}</p>
        : (
          <div ref={setScroller} className={css.scroller} onScroll={(event) => { setScrollTop(event.currentTarget.scrollTop) }}>
            <div role="treegrid" className={css.grid} aria-label={t('list.label')} aria-rowcount={items.length + 1} aria-colcount={shown.length + 1}>
              <div className={css.head} role="row" aria-rowindex={1}>
                <div role="columnheader" className={css.cell}>{t('list.title')}</div>
                {shown.map(column => <div key={column.id} role="columnheader" className={css.cell}>{columnLabel(column)}</div>)}
              </div>
              <div className={css.body} style={{ height: items.length * LIST_ROW_HEIGHT }}>
                {items.slice(range.start, range.end).map((item, offset) => {
                  const index = range.start + offset
                  const top = { top: index * LIST_ROW_HEIGHT }
                  if (item.kind === 'group') {
                    const name = valueLabel(item.reference, item.key)
                    return (
                      <div key={`group:${item.key}`} className={css.group} role="row" aria-rowindex={index + 2} aria-expanded={!item.collapsed} style={top}>
                        <div role="gridcell" aria-colspan={shown.length + 1}>
                          <button
                            type="button"
                            className={css.groupToggle}
                            aria-expanded={!item.collapsed}
                            aria-label={t('list.groupToggle', { name, count: item.count })}
                            onClick={() => { setCollapsed(current => toggleIn(current, item.key)) }}
                          >
                            <span className={css.chevron} data-open={!item.collapsed} aria-hidden="true" />
                            <span className={css.groupName}>{name}</span>
                            <span className={css.groupCount} aria-hidden="true">{item.count}</span>
                          </button>
                        </div>
                      </div>
                    )
                  }
                  const { row, depth } = item
                  const title = row.title === '' ? t('list.untitled') : row.title
                  return (
                    <div
                      key={row.id}
                      className={css.row}
                      role="row"
                      aria-rowindex={index + 2}
                      aria-level={depth + 1}
                      aria-expanded={item.hasChildren ? item.expanded : undefined}
                      style={top}
                    >
                      <div role="gridcell" className={css.cell} style={{ paddingInlineStart: depth * INDENT }}>
                        {item.hasChildren
                          ? (
                            <button
                              type="button"
                              className={css.disclosure}
                              aria-expanded={item.expanded}
                              aria-label={t(item.expanded ? 'list.subtasksHide' : 'list.subtasksShow', { name: title })}
                              onClick={() => { setToggled(current => toggleIn(current, row.id)) }}
                            >
                              <span className={css.chevron} data-open={item.expanded} aria-hidden="true" />
                            </button>
                          )
                          : <span className={css.disclosure} aria-hidden="true" />}
                        <button type="button" className={css.title} title={title} onClick={() => { onOpen(row.id) }}>{title}</button>
                      </div>
                      {shown.map(column => (
                        <div key={column.id} role="gridcell" className={css.cell}>
                          <ListCell
                            row={row}
                            column={column}
                            context={context}
                            label={column.property === null ? valueLabel(column.id, fieldValue(row, column.id, context)) : ''}
                            choicesOf={choicesOf}
                            busy={pending.has(cellKey(row.id, column.id))}
                            title={title}
                            t={t}
                            onChange={onCell === undefined
                              ? undefined
                              : (property, text) => { void changeCell(onCell, row, property, text) }}
                          />
                        </div>
                      ))}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        )}
    </section>
  )
}

interface ListCellProps {
  readonly row: SpaceViewRow
  readonly column: ListColumn
  readonly context: ListCellContext
  /** Localized text of a system column's value. */
  readonly label: string
  /** Distinct values stored in a column, sorted. */
  readonly choicesOf: (property: ListProperty) => string[]
  readonly busy: boolean
  /** Row title, used in the control's accessible name. */
  readonly title: string
  readonly t: Translate
  /** Saves a changed value; undefined when the list cannot save, which makes every cell read-only. */
  readonly onChange: ((property: ListProperty, text: string) => void) | undefined
}

function ListCell({ row, column, context, label, choicesOf, busy, title, t, onChange }: ListCellProps): ReactNode {
  const { property } = column
  if (property === null) return <span className={css.text} title={label}>{label}</span>
  const text = cellText(row, property, context)
  if (onChange === undefined || !isEditable(property)) return <span className={css.text} title={text}>{text}</span>
  return (
    <select
      className={css.select}
      value={text}
      disabled={busy}
      aria-label={t('list.cellChange', { column: property.name, name: title })}
      onChange={(event) => { onChange(property, event.target.value) }}
    >
      <option value="">{t('list.noValue')}</option>
      {choicesOf(property).map(choice => <option key={choice} value={choice}>{choice}</option>)}
    </select>
  )
}
