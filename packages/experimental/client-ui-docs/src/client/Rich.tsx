/* oxlint-disable @stylistic/max-len -- inline renderers stay concise */
/** Rich inline rendering (canonical `orsus://` EntityChip, inline KaTeX `$...$`, wikilinks, mentions, formatting) and editable Markdown tables with header-row toggle. */
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { Columns3, X } from 'lucide-react'
import { EntityChip, FileTypeIcon, IconLinkOutlineRegular, kit, renderTexToReact, Button, IconButton, isComposingKey, useUnmountSave } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsT } from './locales.ts'
import { parseInline, parseTable, serializeTable, tableHasHeader } from './markdown.ts'
import { docIcon } from './tree.ts'
import type { DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { I, PersonAvatar } = kit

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
  /** Called with updated pipe-delimited Markdown when a cell, row, column, or header toggle is edited. */
  readonly onChange?: (nextMarkdown: string) => void
  /** Localized label for the Add Row footer button. */
  readonly addRowLabel?: string
  /** Localized label for the Add Column footer button. */
  readonly addColLabel?: string
  /** Localized label for toggling the header row style. */
  readonly headerRowLabel?: string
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
 * Render inline Markdown segments: canonical `orsus://` entity chips, inline KaTeX math (`$...$`),
 * legacy file/doc/wikilink/mention/task/date chips, external links, and bold/italic/strike/code.
 * @param text - inline Markdown string.
 * @param people - Space members and agents.
 * @param docs - Space docs for resolving wikilinks and icons.
 * @param onOpen - callback when clicking a doc chip or wikilink.
 * @param onOpenFile - callback when clicking a file chip.
 * @param onOpenTask - callback when clicking a task chip.
 * @param mentionAvatar - avatar size of a mention in pixels.
 * @returns rendered inline nodes.
 */
export function renderInline(
  text: string,
  people: readonly Person[],
  docs: readonly DocEntity[],
  onOpen: (id: string) => void,
  onOpenFile?: (id: string) => void,
  onOpenTask?: (id: string) => void,
  mentionAvatar = 14,
): ReactNode {
  return parseInline(text).map((part, index) => {
    switch (part.kind) {
      case 'text': return <Fragment key={index}>{renderFormattedText(part.text, `t${index}`)}</Fragment>
      case 'math': return (
        <span key={index} className={css.inlineMath} data-inline-math={part.tex}>
          {renderTexToReact(part.tex, false)}
        </span>
      )
      case 'entity': return (
        <EntityChip
          key={index}
          kind={part.entityKind}
          id={part.entityId}
          spaceId={part.spaceId}
          anchor={part.anchor}
          label={part.label}
          size="sm"
        />
      )
      case 'file': return onOpenFile === undefined
        ? <EntityChip key={index} kind="file" id={part.target} label={part.label} size="sm" />
        : (
          <button key={index} type="button" className={css.fileChip} title={part.target} onClick={() => { onOpenFile(part.target) }}>
            <FileTypeIcon path={part.label} size={14} />{part.label}
          </button>
        )
      case 'mention': {
        const person = people.find(candidate => candidate.id === part.target)
        const name = person?.name ?? (part.label.replace(/^@/, '') || part.target)
        const kind = person?.kind ?? (part.target.startsWith('agent') ? 'agent' : 'human')
        return (
          <span key={index} className={css.mention}>
            <PersonAvatar id={part.target} name={name} kind={kind} avatar={person?.avatar} size={mentionAvatar} presence />
            {name}
          </span>
        )
      }
      case 'doc': {
        const linked = docs.find(candidate => candidate.id === part.target)
        return (
          <button key={index} type="button" className={css.docLink} onClick={() => { onOpen(part.target) }}>
            {docIcon(linked ?? { kind: 'page' }, 14)}<span>{linked?.title || part.label}</span>
          </button>
        )
      }
      case 'wikilink': {
        const needle = part.target.trim().toLowerCase()
        const linked = docs.find(candidate => candidate.trashed !== true && (candidate.id === part.target || candidate.title.trim().toLowerCase() === needle))
        return (
          <button key={index} type="button" className={css.docLink} onClick={() => { onOpen(linked?.id ?? part.target) }}>
            {docIcon(linked ?? { kind: 'page' }, 14)}<span>{part.label}</span>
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
      case 'link': return <a key={index} className={css.link} href={/^(?:javascript|vbscript|data):/iu.test(part.target.replace(/[\u0000-\u0020]/gu, '')) ? undefined : part.target} target="_blank" rel="noreferrer noopener"><I icon={IconLinkOutlineRegular} size={12} />{part.label}</a>
    }
  })
}

/**
 * Render multi-line nested Markdown text (headings, bullets, numbered items, checkboxes, quotes, paragraphs)
 * using {@link renderInline} for rich inline chips, `orsus://` links, and inline KaTeX math.
 * @param props - markdown body, people, docs, and navigation callbacks.
 * @returns rendered nested rich content nodes.
 */
export function RichMarkdownBody({
  text,
  people,
  docs = [],
  onOpen,
  onOpenFile,
  onOpenTask,
}: RichParagraphProps): ReactNode {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  return (
    <div className={css.richBody}>
      {lines.map((rawLine, idx) => {
        const line = rawLine
        if (line.trim() === '') return <div key={idx} className={css.richGap} />
        const todo = /^[-*] \[([ xX])\] ?(.*)$/.exec(line)
        if (todo !== null) {
          const checked = todo[1] !== ' '
          return (
            <div key={idx} className={css.richTodo} data-done={checked || undefined}>
              <span className={css.richTodoBox} aria-hidden="true">{checked ? '✓' : ''}</span>
              <span>{renderInline(todo[2] ?? '', people, docs, onOpen, onOpenFile, onOpenTask)}</span>
            </div>
          )
        }
        const bullet = /^[-*] (.*)$/.exec(line)
        if (bullet !== null) {
          return (
            <div key={idx} className={css.richBullet}>
              <span className={css.dim} aria-hidden="true">•</span>
              <span>{renderInline(bullet[1] ?? '', people, docs, onOpen, onOpenFile, onOpenTask)}</span>
            </div>
          )
        }
        const heading = /^(#{1,3}) (.*)$/.exec(line)
        if (heading !== null) {
          const lvl = (heading[1] ?? '#').length
          return (
            <div key={idx} className={css.richHeading} data-level={lvl}>
              {renderInline(heading[2] ?? '', people, docs, onOpen, onOpenFile, onOpenTask)}
            </div>
          )
        }
        const quote = /^> ?(.*)$/.exec(line)
        if (quote !== null) {
          return (
            <blockquote key={idx} className={css.richQuote}>
              {renderInline(quote[1] ?? '', people, docs, onOpen, onOpenFile, onOpenTask)}
            </blockquote>
          )
        }
        return (
          <p key={idx} className={css.rich}>
            {renderInline(line, people, docs, onOpen, onOpenFile, onOpenTask)}
          </p>
        )
      })}
    </div>
  )
}

/**
 * Render a paragraph whose Markdown links, `orsus://` URIs, inline KaTeX, and wikilinks become interactive elements.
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
 * toggle header row styling, and add or delete rows and columns.
 * @param props - table Markdown, people, docs, link openers, labels, and optional onChange callback.
 * @returns the table.
 */
export function TableBlock(props: TableBlockProps): ReactNode {
  const {
    text, people = [], docs = [], onOpen = () => undefined, onOpenFile, onOpenTask, onChange,
    addRowLabel, addColLabel, headerRowLabel, deleteRowLabel, deleteColLabel, newColLabel,
  } = props
  const hasHeader = tableHasHeader(text)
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

  const owed = useUnmountSave()
  const commitCell = (r: number, c: number, val: string): void => {
    owed.drop()
    setEditing(null)
    if (onChange === undefined) return
    onChange(serializeTable(buildUpdatedRows(r, c, val), hasHeader))
  }
  // A save held for unmount must write into the newest table, not the one shown while typing.
  const commitCellRef = useRef(commitCell)
  commitCellRef.current = commitCell

  const moveFromCell = (r: number, c: number, val: string, nextTarget: 'tab' | 'shiftTab' | 'enter'): void => {
    movingRef.current = true
    owed.drop()
    const updated = buildUpdatedRows(r, c, val)
    if (nextTarget === 'tab') {
      if (c + 1 < colCount) {
        onChange?.(serializeTable(updated, hasHeader))
        setEditing({ r, c: c + 1, val: updated[r]?.[c + 1] ?? '' })
      } else if (r + 1 < updated.length) {
        onChange?.(serializeTable(updated, hasHeader))
        setEditing({ r: r + 1, c: 0, val: updated[r + 1]?.[0] ?? '' })
      } else {
        const appended = [...updated, Array.from({ length: colCount }, () => '')]
        onChange?.(serializeTable(appended, hasHeader))
        setEditing({ r: r + 1, c: 0, val: '' })
      }
    } else if (nextTarget === 'shiftTab') {
      onChange?.(serializeTable(updated, hasHeader))
      if (c > 0) setEditing({ r, c: c - 1, val: updated[r]?.[c - 1] ?? '' })
      else if (r > 0) setEditing({ r: r - 1, c: colCount - 1, val: updated[r - 1]?.[colCount - 1] ?? '' })
      else setEditing(null)
    } else {
      onChange?.(serializeTable(updated, hasHeader))
      if (r + 1 < updated.length) setEditing({ r: r + 1, c, val: updated[r + 1]?.[c] ?? '' })
      else setEditing(null)
    }
    queueMicrotask(() => { movingRef.current = false })
  }

  const addRow = (): void => {
    if (onChange === undefined) return
    const next = [...rows.map(r => [...r]), Array.from({ length: colCount }, () => '')]
    onChange(serializeTable(next, hasHeader))
  }

  const addCol = (): void => {
    if (onChange === undefined) return
    const nextColIndex = colCount + 1
    const headerLabel = newColLabel ? newColLabel(nextColIndex) : String(nextColIndex)
    const next = rows.map((row, ri) => [...row, ri === 0 ? headerLabel : ''])
    onChange(serializeTable(next, hasHeader))
  }

  const toggleHeader = (): void => {
    if (onChange === undefined) return
    onChange(serializeTable(rows, !hasHeader))
  }

  const deleteRow = (rowIndex: number): void => {
    if (onChange === undefined || rows.length <= 1 || rowIndex === 0) return
    setEditing(null)
    onChange(serializeTable(rows.filter((_, idx) => idx !== rowIndex), hasHeader))
  }

  const deleteCol = (colIndex: number): void => {
    if (onChange === undefined || colCount <= 1) return
    setEditing(null)
    onChange(serializeTable(rows.map(row => row.filter((_, idx) => idx !== colIndex)), hasHeader))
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
          onChange={(e) => {
            e.stopPropagation()
            const val = e.target.value
            setEditing({ r, c, val })
            owed.hold(() => { commitCellRef.current(r, c, val) })
          }}
          onBlur={() => { if (!movingRef.current) commitCell(r, c, editing.val) }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (isComposingKey(e)) return
            if (e.key === 'Tab') {
              e.preventDefault()
              moveFromCell(r, c, editing.val, e.shiftKey ? 'shiftTab' : 'tab')
            } else if (e.key === 'Enter') {
              e.preventDefault()
              moveFromCell(r, c, editing.val, 'enter')
            } else if (e.key === 'Escape') {
              e.preventDefault()
              owed.drop()
              setEditing(null)
            }
          }}
        />
      )
    }
    return renderInline(cell, people, docs, onOpen, onOpenFile, onOpenTask, 18)
  }

  return (
    <div className={css.table} role="table" data-has-header={hasHeader} onKeyDown={(e) => { e.stopPropagation() }}>
      <div role="row" className={hasHeader ? `${css.tr} ${css.th}` : css.tr} style={columns}>
        {head.map((cell, ci) => (
          <span
            key={ci}
            role={hasHeader ? 'columnheader' : 'cell'}
            className={css.tableCell}
            onClick={(e) => {
              if (onChange === undefined || (e.target as HTMLElement).closest('button, a, input')) return
              setEditing({ r: 0, c: ci, val: cell })
            }}
          >
            <span className={css.grow}>{renderCell(0, ci, cell)}</span>
            {onChange !== undefined && colCount > 1 && (
              <span className={css.tableDelBtn} onClick={(e) => { e.stopPropagation() }}>
                <IconButton size="xs" icon={X} label={deleteColLabel ?? ''} onClick={() => { deleteCol(ci) }} />
              </span>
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
                <span className={css.tableDelBtn} onClick={(e) => { e.stopPropagation() }}>
                  <IconButton size="xs" icon={X} label={deleteRowLabel ?? ''} onClick={() => { deleteRow(bi + 1) }} />
                </span>
              )}
            </span>
          ))}
        </div>
      ))}
      {onChange !== undefined && (
        <div className={css.tableFooter}>
          {addRowLabel !== undefined && <Button variant="ghost" size="xs" onClick={addRow}>{addRowLabel}</Button>}
          {addColLabel !== undefined && <Button variant="ghost" size="xs" onClick={addCol}>{addColLabel}</Button>}
          <span className={css.grow} />
          {headerRowLabel !== undefined && (
            <Button variant="ghost" size="xs" icon={<Columns3 size={14} />} aria-pressed={hasHeader} onClick={toggleHeader}>
              {headerRowLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Render a {@link TableBlock} wired to `docs` namespace labels and Space navigation handlers.
 * @param props - Markdown table text, translator, read-only state, Space entities, navigation handlers, and edit callback.
 * @returns localized table block element.
 */
export function LocalizedTableBlock(props: {
  readonly text: string
  readonly t: DocsT
  readonly readOnly: boolean
  readonly people: readonly Person[]
  readonly docs: readonly DocEntity[]
  readonly onOpen: (id: string) => void
  readonly onOpenFile?: ((id: string) => void) | undefined
  readonly onOpenTask?: ((id: string) => void) | undefined
  readonly onChangeText: (nextMarkdown: string) => void
}): ReactNode {
  const { text, t, readOnly, people, docs, onOpen, onOpenFile, onOpenTask, onChangeText } = props
  return (
    <TableBlock
      text={text}
      people={people}
      docs={docs}
      onOpen={onOpen}
      {...(onOpenFile === undefined ? {} : { onOpenFile })}
      {...(onOpenTask === undefined ? {} : { onOpenTask })}
      addRowLabel={t('table.addRow')}
      addColLabel={t('table.addCol')}
      headerRowLabel={t('table.headerRow')}
      deleteRowLabel={t('table.deleteRow')}
      deleteColLabel={t('table.deleteCol')}
      newColLabel={index => t('table.col', { n: index })}
      {...(readOnly ? {} : { onChange: onChangeText })}
    />
  )
}
