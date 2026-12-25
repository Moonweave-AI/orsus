/** Parts whose picture the person changes at once, without a model: table, views, slider, calculation, checklist. */

import { useContext, useId, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Checkbox, figureValue, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, Input, SegmentedControl, Slider, Tabs,
} from '@moonweaveai/orsus-client-ui-primitives'
import { useFormName, useGetFieldValue, useSetDefaultValue, useSetFieldValue } from '@openuidev/react-lang'
import { calculate, figureText } from '../calc.ts'
import { LIMITS } from '../schema.ts'
import { useBlock } from './context.ts'
import { useField } from './fields.tsx'
import { Children, Depth, type PartProps } from './parts.tsx'
import { isFigure, list, number, record, text } from './values.ts'
import css from './interface.module.css'

/** A table is filterable from this many rows. */
const FILTER_FROM = 7

/** The words of a cell, whether it is a value or a part. */
function cellText(cell: unknown): string {
  if (typeof cell !== 'object' || cell === null) return text(cell)
  const props = record(record(cell).props)
  return text(props.label ?? props.text ?? props.value)
}

function sortValue(cell: unknown): number | string {
  const shown = cellText(cell)
  const sized = figureValue(shown)
  if (sized !== undefined) return sized
  const figure = Number(shown.replace(/[^\d.\-−]/g, '').replace('−', '-'))
  return isFigure(shown) && Number.isFinite(figure) ? figure : shown.toLocaleLowerCase()
}

/** Rows of cells that sort by a column, filter by text, and open to their detail. */
export function Table({ props, renderNode }: PartProps): ReactNode {
  const { t } = useBlock()
  const depth = useContext(Depth)
  const [sort, setSort] = useState<{ at: number; down: boolean }>()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set())
  if (depth >= LIMITS.depth) return null
  const columns = list(props.columns, LIMITS.columns).items.map(column => text(column))
  const rows = list(props.rows, LIMITS.rows)
  const details = list(props.details, LIMITS.rows).items.map(detail => text(detail, LIMITS.text))
  const cells = rows.items.map((row, index) => ({ index, row: list(row, LIMITS.columns).items }))
  const width = Math.max(columns.length, ...cells.map(entry => entry.row.length))
  const figures = Array.from({ length: width }, (_, at) => {
    const column = cells.map(entry => entry.row[at]).filter(cell => cell !== undefined && cell !== null && cell !== '')
    return column.length > 0 && column.every(isFigure)
  })
  const wanted = query.trim().toLocaleLowerCase()
  const shown = cells.filter(entry => wanted === '' || entry.row.some(cell => cellText(cell).toLocaleLowerCase().includes(wanted)))
  if (sort !== undefined) {
    shown.sort((a, b) => {
      const [left, right] = [sortValue(a.row[sort.at]), sortValue(b.row[sort.at])]
      const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right))
      return sort.down ? -order : order
    })
  }
  const opens = details.some(Boolean)
  return (
    <div className={css.scroll}>
      {cells.length >= FILTER_FROM && (
        <Input className={css.control ?? ''} type="search" aria-label={t('table.filter')} placeholder={t('table.filter')}
          value={query} onChange={(event) => { setQuery(event.target.value) }} />
      )}
      <table className={css.table}>
        <thead>
          <tr>
            {opens && <th className={css.opener} />}
            {columns.map((column, at) => (
              <th key={at} scope="col" data-figure={figures[at] || undefined}
                aria-sort={sort?.at === at ? (sort.down ? 'descending' : 'ascending') : undefined}>
                <button type="button" className={css.sort}
                  onClick={() => { setSort(sort?.at === at ? (sort.down ? undefined : { at, down: true }) : { at, down: false }) }}>
                  {column}
                  {sort?.at === at && <span aria-hidden="true">{sort.down ? ' ↓' : ' ↑'}</span>}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <Depth.Provider value={depth + 1}>
          <tbody>
            {shown.flatMap(({ index, row }) => {
              const detail = details[index] ?? ''
              const expanded = open.has(index)
              const toggle = () => {
                const next = new Set(open)
                if (!next.delete(index)) next.add(index)
                setOpen(next)
              }
              const Chevron = expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
              const main = (
                <tr key={index}>
                  {opens && (
                    <td className={css.opener}>
                      {detail !== '' && (
                        <button type="button" className={css.sort} aria-expanded={expanded}
                          aria-label={t('table.detail', { row: cellText(row[0]) })} onClick={toggle}>
                          <Chevron aria-hidden="true" />
                        </button>
                      )}
                    </td>
                  )}
                  {Array.from({ length: width }, (_, at) => (
                    <td key={at} data-figure={figures[at] || undefined}>
                      {typeof row[at] === 'object' ? renderNode(row[at]) : text(row[at])}
                    </td>
                  ))}
                </tr>
              )
              return expanded && detail !== ''
                ? [main, <tr key={`${index}-detail`}><td /><td colSpan={width} className={css.detail}>{detail}</td></tr>]
                : [main]
            })}
          </tbody>
        </Depth.Provider>
      </table>
      {shown.length === 0 && wanted !== '' && <span className={css.note}>{t('table.none')}</span>}
      {rows.cut > 0 && <span className={css.note}>{t('block.cut', { count: rows.cut })}</span>}
    </div>
  )
}

/** Views of which one shows, chosen by tabs or by a compact switch beside the title. */
export function TabSet({ props, renderNode }: PartProps): ReactNode {
  const { t } = useBlock()
  const id = useId()
  const [chosen, setChosen] = useState('0')
  const items = list(props.items, LIMITS.tabs).items.map(record)
  const value = Number(chosen) < items.length ? chosen : '0'
  const title = text(props.title)
  const panel = (index: number) => (
    <div className={css.column}><Children values={items[index]?.children} renderNode={renderNode} /></div>
  )
  if (props.style === 'switch') {
    return (
      <div className={css.column}>
        <div className={css.between}>
          <strong className={css.section}>{title}</strong>
          <SegmentedControl id={id} label={title === '' ? t('tabs.label') : title} value={value} onChange={setChosen}
            options={items.map((item, index) => ({ value: String(index), label: text(item.label) }))} />
        </div>
        {items.length > 0 && (
          <div id={`${id}-${value}-panel`} role="tabpanel" aria-labelledby={`${id}-${value}`}>{panel(Number(value))}</div>
        )}
      </div>
    )
  }
  return (
    <Tabs ariaLabel={title === '' ? t('tabs.label') : title} value={value} onChange={setChosen}
      tabs={items.map((item, index) => ({ id: String(index), label: text(item.label), panel: panel(index) }))} />
  )
}

/** A range control whose value a calculation reads. */
export function SliderField({ props }: PartProps): ReactNode {
  const min = number(props.min) ?? 0
  const max = Math.max(min, number(props.max) ?? 100)
  const start = Math.min(max, Math.max(min, number(props.value) ?? min))
  const field = useField<number>('Slider', text(props.name), start)
  const value = number(field.value) ?? start
  const label = text(props.label)
  return (
    <div className={css.field}>
      <span className={css.slideHead}>
        <span className={css.meta}>{label}</span>
        <strong className={css.section}>{figureText(value, text(props.unit))}</strong>
      </span>
      <Slider className={css.slider} ariaLabel={label} min={min} max={max} step={number(props.step)} value={value}
        onChange={field.set} />
    </div>
  )
}

/** A result that follows the named fields. */
export function Calc({ props }: PartProps): ReactNode {
  const formName = useFormName()
  const read = useGetFieldValue()
  const result = calculate(props.operation, props.values, (name) => {
    const inForm: unknown = formName === undefined ? undefined : read(formName, name)
    return inForm ?? read(undefined, name)
  })
  const unit = text(props.unit)
  const before = number(props.before)
  const better = before === undefined || result === undefined || result === before || props.better === undefined
    ? undefined
    : (result < before) === (props.better === 'lower')
  return (
    <div className={css.between}>
      <span className={css.meta}>{text(props.label)}</span>
      <output className={css.result} data-tone={better === undefined ? undefined : better ? 'good' : 'bad'}>
        {before !== undefined && `${figureText(before, unit)} → `}
        {result === undefined ? '–' : figureText(result, unit)}
      </output>
    </div>
  )
}

/** Things to tick off, with the count done. */
export function Checklist({ props }: PartProps): ReactNode {
  const { t } = useBlock()
  const formName = useFormName()
  const read = useGetFieldValue()
  const write = useSetFieldValue()
  const name = text(props.name)
  const items = list(props.items).items.map(record).map(item => ({ label: text(item.label), done: item.done === true }))
  const stored: unknown = read(formName, name)
  const done = items.filter(item => item.done).map(item => item.label)
  const ticked: string[] = Array.isArray(stored) ? stored.map(entry => text(entry)) : done
  // A button of the form sends what is ticked, also when the person changed nothing.
  useSetDefaultValue({
    ...(formName === undefined ? {} : { formName }),
    componentType: 'Checklist', name, existingValue: stored, defaultValue: done.length === 0 ? undefined : done,
  })
  return (
    <fieldset className={css.checklist}>
      <legend className={css.meta}>{t('checklist.count', { done: items.filter(item => ticked.includes(item.label)).length, all: items.length })}</legend>
      {items.map((item, index) => (
        <Checkbox key={index} label={item.label} checked={ticked.includes(item.label)}
          onChange={(next) => {
            write(formName, 'Checklist', name, next ? [...ticked, item.label] : ticked.filter(label => label !== item.label))
          }} />
      ))}
    </fieldset>
  )
}
