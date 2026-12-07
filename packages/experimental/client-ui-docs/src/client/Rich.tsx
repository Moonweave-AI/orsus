/* oxlint-disable @stylistic/max-len -- inline renderers stay concise */
/** Rich inline rendering for paragraphs and editable Markdown tables with chips, wikilinks, mentions, and formatting. */
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { EntityChip, FileTypeIcon, IconLinkOutlineRegular, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { parseInline, parseTable, serializeTable } from './markdown.ts'
import { docIcon } from './tree.ts'
import type { DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { AgentAvatar, Avatar, Button, I } = lab

/** Props of {@link RichParagraph}. */
export interface RichParagraphProps {
  readonly text: string
  readonly people: readonly Person[]
  /** Live docs used to resolve inline doc chip icons and wikilinks. */
  readonly docs?: readonly DocEntity[]
  /** Open another doc, named by a `page:` link or `[[wikilink]]`. */
  readonly onOpen: (id: string) => void
  /** Open a file named by a `dsh-file:` link. */
  readonly onOpenFile?: (id: string) => void
  /** Open a task named by a `task:` link or bare task key. */
  readonly onOpenTask?: (id: string) => void
}

/** Props of {@link TableBlock}. */
export interface TableBlockProps {
  readonly text: string
  readonly people?: readonly Person[]
  readonly docs?: readonly DocEntity[]
  readonly onOpen?: (id: string) => void
  readonly onOpenFile?: (id: string) => void
  readonly onOpenTask?: (id: string) => void
  /** Called with updated pipe-delimited Markdown when a cell, row, or column is edited. */
  readonly onChange?: (nextMarkdown: string) => void
  /** Localized label for the Add Row footer button. */
  readonly addRowLabel?: string
  /** Localized label for the Add Column footer button. */
  readonly addColLabel?: string
  /** Localized accessible label for deleting a row. */
  readonly deleteRowLabel?: string
  /** Localized accessible label for deleting a column. */
  readonly deleteColLabel?: string
  /** Localized default header label generator when appending a new column. */
  readonly newColLabel?: (index: number) => string
}

const FORMAT_TOKEN = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|`[^`\n]+`)/g

function renderFormattedText(chunk: string, keyPrefix: string): ReactNode {
  const parts: ReactNode[] = []
  let last = 0
  for (const match of chunk.matchAll(FORMAT_TOKEN)) {
    if (match.index > last) parts.push(chunk.slice(last, match.index))
    const token = match[0]
    const key = `${keyPrefix}-${match.index}`
    if (token.startsWith('**') && token.endsWith('**')) parts.push(<strong key={key}>{token.slice(2, -2)}</strong>)
    else if (token.startsWith('~~') && token.endsWith('~~')) parts.push(<del key={key}>{token.slice(2, -2)}</del>)
    else if (token.startsWith('`') && token.endsWith('`')) parts.push(<code key={key} className={css.inlineCode}>{token.slice(1, -1)}</code>)
    else if (token.startsWith('*') && token.endsWith('*')) parts.push(<em key={key}>{token.slice(1, -1)}</em>)
    else parts.push(token)
    last = match.index + token.length
  }
  if (last < chunk.length) parts.push(chunk.slice(last))
  return parts.length === 1 ? parts[0] : parts
}

/**
 * Render inline Markdown segments (chips, wikilinks, mentions, tasks, external links, and bold/italic/strike/code).
 * @param text - inline Markdown string.
 * @param people - Space members and agents.
 * @param docs - Space docs for resolving wikilinks and icons.
 * @param onOpen - callback when clicking a doc chip or wikilink.
 * @param onOpenFile - callback when clicking a file chip.
 * @param onOpenTask - callback when clicking a task chip.
 * @returns rendered inline nodes.
 */
export function renderInline(
  text: string,
  people: readonly Person[],
  docs: readonly DocEntity[],
  onOpen: (id: string) => void,
  onOpenFile?: (id: string) => void,
  onOpenTask?: (id: string) => void,
): ReactNode {
  return parseInline(text).map((part, index) => {
    switch (part.kind) {
      case 'text': return <Fragment key={index}>{renderFormattedText(part.text, `t${index}`)}</Fragment>
      case 'file': return onOpenFile === undefined
        ? <EntityChip key={index} kind="file" id={part.target} label={part.label} size="sm" />
        : (
          <button key={index} type="button" className={css.fileChip} title={part.target} onClick={() => { onOpenFile(part.target) }}>
            <FileTypeIcon path={part.label} size={14} />{part.label}
          </button>
        )
      case 'mention': {
        const person = people.find(candidate => candidate.id === part.target)
        const name = part.label.replace(/^@/, '') || person?.name || part.target
        const kind = person?.kind ?? 'agent'
        return (
          <span key={index} className={css.mention}>
            {kind === 'agent'
              ? <AgentAvatar agentId={part.target} name={name} size={14} presence={false} />
              : <Avatar kind="human" name={name} size={14} />}
            {name}
          </span>
        )
      }
      case 'doc': {
        const linked = docs.find(candidate => candidate.id === part.target)
        return (
          <button key={index} type="button" className={css.docLink} onClick={() => { onOpen(part.target) }}>
            {docIcon(linked ?? { kind: 'page' }, 13)}<span>{part.label}</span>
          </button>
        )
      }
      case 'wikilink': {
        const needle = part.target.trim().toLowerCase()
        const linked = docs.find(candidate => candidate.trashed !== true && (candidate.id === part.target || candidate.title.trim().toLowerCase() === needle))
        return (
          <button key={index} type="button" className={css.docLink} onClick={() => { onOpen(linked?.id ?? part.target) }}>
            {docIcon(linked ?? { kind: 'page' }, 13)}<span>{part.label}</span>
          </button>
        )
      }
      case 'task': return onOpenTask === undefined
        ? <EntityChip key={index} kind="task" id={part.target} label={part.label} size="sm" />
        : (
          <button key={index} type="button" className={css.taskChip} onClick={() => { onOpenTask(part.target) }}>
            {part.label}
          </button>
        )
      case 'date': return (
        <span key={index} className={css.dateChip}>
          {part.label || part.target}
        </span>
      )
      case 'link': return <a key={index} className={css.link} href={part.target} target="_blank" rel="noreferrer noopener"><I icon={IconLinkOutlineRegular} size={12} />{part.label}</a>
    }
  })
}

/**
 * Render a paragraph whose Markdown links and wikilinks become interactive chips.
 * @param props - paragraph Markdown, people, docs, and link openers.
 * @returns the paragraph.
 */
export function RichParagraph({ text, people, docs = [], onOpen, onOpenFile, onOpenTask }: RichParagraphProps): ReactNode {
  return (
    <p className={css.rich} data-be-text="">
      {renderInline(text, people, docs, onOpen, onOpenFile, onOpenTask)}
    </p>
  )
}

/**
 * Render a Markdown table that is editable in-place: click any cell to edit it, navigate with Tab/Shift+Tab/Enter,
 * and add or delete rows and columns.
 * @param props - table Markdown, people, docs, link openers, labels, and optional onChange callback.
 * @returns the table.
 */
export function TableBlock(props: TableBlockProps): ReactNode {
  const {
    text, people = [], docs = [], onOpen = () => undefined, onOpenFile, onOpenTask, onChange,
    addRowLabel, addColLabel, deleteRowLabel, deleteColLabel, newColLabel,
  } = props
  const rows = parseTable(text)
  const [head = [], ...body] = rows
  const colCount = Math.max(1, head.length)
  const [editing, setEditing] = useState<{ readonly r: number; readonly c: number; readonly val: string } | null>(null)
  const movingRef = useRef(false)
  const columns = { gridTemplateColumns: head.length === 4 ? '1.3fr 0.8fr 1.1fr 1.4fr' : `repeat(${colCount}, minmax(0, 1fr))` }

  const buildUpdatedRows = (r: number, c: number, val: string): string[][] =>
    rows.map((row, ri) => {
      const padded = Array.from({ length: colCount }, (_, ci) => row[ci] ?? '')
      if (ri === r) padded[c] = val
      return padded
    })

  const commitCell = (r: number, c: number, val: string): void => {
    setEditing(null)
    if (onChange === undefined) return
    onChange(serializeTable(buildUpdatedRows(r, c, val)))
  }

  const moveFromCell = (r: number, c: number, val: string, nextTarget: 'tab' | 'shiftTab' | 'enter'): void => {
    movingRef.current = true
    const updated = buildUpdatedRows(r, c, val)
    if (nextTarget === 'tab') {
      if (c + 1 < colCount) {
        onChange?.(serializeTable(updated))
        setEditing({ r, c: c + 1, val: updated[r]?.[c + 1] ?? '' })
      } else if (r + 1 < updated.length) {
        onChange?.(serializeTable(updated))
        setEditing({ r: r + 1, c: 0, val: updated[r + 1]?.[0] ?? '' })
      } else {
        const appended = [...updated, Array.from({ length: colCount }, () => '')]
        onChange?.(serializeTable(appended))
        setEditing({ r: r + 1, c: 0, val: '' })
      }
    } else if (nextTarget === 'shiftTab') {
      onChange?.(serializeTable(updated))
      if (c > 0) setEditing({ r, c: c - 1, val: updated[r]?.[c - 1] ?? '' })
      else if (r > 0) setEditing({ r: r - 1, c: colCount - 1, val: updated[r - 1]?.[colCount - 1] ?? '' })
      else setEditing(null)
    } else {
      onChange?.(serializeTable(updated))
      if (r + 1 < updated.length) setEditing({ r: r + 1, c, val: updated[r + 1]?.[c] ?? '' })
      else setEditing(null)
    }
    queueMicrotask(() => { movingRef.current = false })
  }

  const addRow = (): void => {
    if (onChange === undefined) return
    const next = [...rows.map(r => [...r]), Array.from({ length: colCount }, () => '')]
    onChange(serializeTable(next))
  }

  const addCol = (): void => {
    if (onChange === undefined) return
    const nextColIndex = colCount + 1
    const headerLabel = newColLabel ? newColLabel(nextColIndex) : String(nextColIndex)
    const next = rows.map((row, ri) => [...row, ri === 0 ? headerLabel : ''])
    onChange(serializeTable(next))
  }

  const deleteRow = (rowIndex: number): void => {
    if (onChange === undefined || rows.length <= 1 || rowIndex === 0) return
    setEditing(null)
    onChange(serializeTable(rows.filter((_, idx) => idx !== rowIndex)))
  }

  const deleteCol = (colIndex: number): void => {
    if (onChange === undefined || colCount <= 1) return
    setEditing(null)
    onChange(serializeTable(rows.map(row => row.filter((_, idx) => idx !== colIndex))))
  }

  const renderCell = (r: number, c: number, cell: string): ReactNode => {
    if (editing?.r === r && editing.c === c) {
      return (
        <input
          key={`${r}:${c}`}
          autoFocus
          className={css.tableCellInput}
          value={editing.val}
          onClick={(e) => { e.stopPropagation() }}
          onBeforeInput={(e) => { e.stopPropagation() }}
          onInput={(e) => { e.stopPropagation() }}
          onChange={(e) => { e.stopPropagation(); setEditing({ r, c, val: e.target.value }) }}
          onBlur={() => { if (!movingRef.current) commitCell(r, c, editing.val) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Tab') {
              e.preventDefault()
              moveFromCell(r, c, editing.val, e.shiftKey ? 'shiftTab' : 'tab')
            } else if (e.key === 'Enter') {
              e.preventDefault()
              moveFromCell(r, c, editing.val, 'enter')
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setEditing(null)
            }
          }}
        />
      )
    }
    return renderInline(cell, people, docs, onOpen, onOpenFile, onOpenTask)
  }

  return (
    <div className={css.table} role="table" onKeyDown={(e) => { e.stopPropagation() }}>
      <div role="row" className={`${css.tr} ${css.th}`} style={columns}>
        {head.map((cell, ci) => (
          <span
            key={ci}
            role="columnheader"
            className={css.tableCell}
            onClick={(e) => {
              if (onChange === undefined || (e.target as HTMLElement).closest('button, a, input')) return
              setEditing({ r: 0, c: ci, val: cell })
            }}
          >
            <span className={css.grow}>{renderCell(0, ci, cell)}</span>
            {onChange !== undefined && colCount > 1 && (
              <button
                type="button"
                className={css.tableDelBtn}
                aria-label={deleteColLabel}
                title={deleteColLabel}
                onClick={(e) => { e.stopPropagation(); deleteCol(ci) }}
              >
                <X size={11} />
              </button>
            )}
          </span>
        ))}
      </div>
      {body.map((row, bi) => (
        <div role="row" key={bi} className={css.tr} style={columns}>
          {row.map((cell, ci) => (
            <span
              key={ci}
              role="cell"
              className={css.tableCell}
              data-first={ci === 0 || undefined}
              onClick={(e) => {
                if (onChange === undefined || (e.target as HTMLElement).closest('button, a, input')) return
                setEditing({ r: bi + 1, c: ci, val: cell })
              }}
            >
              <span className={css.grow}>{renderCell(bi + 1, ci, cell)}</span>
              {onChange !== undefined && ci === row.length - 1 && (
                <button
                  type="button"
                  className={css.tableDelBtn}
                  aria-label={deleteRowLabel}
                  title={deleteRowLabel}
                  onClick={(e) => { e.stopPropagation(); deleteRow(bi + 1) }}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
        </div>
      ))}
      {onChange !== undefined && (
        <div className={css.tableFooter}>
          {addRowLabel !== undefined && <Button v="ghost" size="xs" onClick={addRow}>{addRowLabel}</Button>}
          {addColLabel !== undefined && <Button v="ghost" size="xs" onClick={addCol}>{addColLabel}</Button>}
        </div>
      )}
    </div>
  )
}
