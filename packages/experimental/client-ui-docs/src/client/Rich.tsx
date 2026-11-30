/** Read-only page blocks the editor does not edit: a paragraph with links, file references and mentions, and a table. */
import type { ReactNode } from 'react'
import { FileTypeIcon, IconLinkOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import { parseInline, parseTable } from './markdown.ts'
import type { Person } from './types.ts'
import css from './Docs.module.css'

const { Avatar, I } = lab

/** Props of {@link RichParagraph}. */
export interface RichParagraphProps {
  readonly text: string
  readonly people: readonly Person[]
  /** Open another doc, named by a `page:` link. */
  readonly onOpen: (id: string) => void
}

/**
 * Render a paragraph whose Markdown links become chips: `dsh-file:` targets as file chips, `mention:` targets as member
 * or agent chips (an id the Space does not list is an agent), `page:` targets as doc links, and other targets as external links.
 * @param props - paragraph Markdown, the Space's people, and the doc opener.
 * @returns the paragraph.
 */
export function RichParagraph({ text, people, onOpen }: RichParagraphProps): ReactNode {
  return (
    <p className={css.rich}>
      {parseInline(text).map((part, index) => {
        switch (part.kind) {
          case 'text': return part.text
          case 'file': return <span key={index} className={css.fileChip} title={part.target}><FileTypeIcon path={part.label} size={14} />{part.label}</span>
          case 'mention': {
            const person = people.find(candidate => candidate.id === part.target)
            const name = part.label.replace(/^@/, '') || person?.name || part.target
            return <span key={index} className={css.mention}><Avatar kind={person?.kind ?? 'agent'} name={name} size={14} />{name}</span>
          }
          case 'doc': return <button key={index} type="button" className={css.docLink} onClick={() => { onOpen(part.target) }}>{part.label}</button>
          case 'link': return <a key={index} className={css.link} href={part.target} target="_blank" rel="noreferrer noopener"><I icon={IconLinkOutlineRegular} size={12} />{part.label}</a>
        }
      })}
    </p>
  )
}

/**
 * Render a Markdown table: the first row is the header.
 * @param props.text - the table's pipe-delimited lines.
 * @returns the table.
 */
export function TableBlock({ text }: { readonly text: string }): ReactNode {
  const [head = [], ...body] = parseTable(text)
  const columns = { gridTemplateColumns: `repeat(${head.length}, minmax(0, 1fr))` }
  return (
    <div className={css.table} role="table">
      <div role="row" className={`${css.tr} ${css.th}`} style={columns}>{head.map((cell, index) => <span key={index} role="columnheader">{cell}</span>)}</div>
      {body.map((row, index) => <div role="row" key={index} className={css.tr} style={columns}>{row.map((cell, at) => <span key={at} role="cell" data-first={at === 0 || undefined}>{cell}</span>)}</div>)}
    </div>
  )
}
