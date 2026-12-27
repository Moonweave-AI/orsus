/** Safe Markdown block and inline renderer with `EntityRichText` chip support and 3-line folding for Goal descriptions. */
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EntityRichText } from '@moonweaveai/orsus-client-ui-primitives'
import css from './Goals.module.css'

const INLINE_TOKEN_RE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/gu

function renderInlineMarkdown(text: string, interactive: boolean): ReactNode[] {
  const out: ReactNode[] = []
  let cursor = 0
  let key = 0
  INLINE_TOKEN_RE.lastIndex = 0
  for (let match = INLINE_TOKEN_RE.exec(text); match !== null; match = INLINE_TOKEN_RE.exec(text)) {
    if (match.index > cursor) {
      const before = text.slice(cursor, match.index)
      out.push(<EntityRichText key={`t-${key++}`} text={before} interactive={interactive} />)
    }
    const token = match[0]
    if (token.startsWith('**') && token.endsWith('**')) {
      out.push(<strong key={`b-${key++}`} className={css.mdStrong}><EntityRichText text={token.slice(2, -2)} interactive={interactive} /></strong>)
    } else if (token.startsWith('`') && token.endsWith('`')) {
      out.push(<code key={`c-${key++}`} className={css.mdCode}>{token.slice(1, -1)}</code>)
    } else if (match[2] !== undefined && match[3] !== undefined) {
      out.push(
        <a key={`a-${key++}`} className={css.mdLink} href={match[3]} target="_blank" rel="noreferrer"
          onClick={(e) => { e.stopPropagation() }}>
          {match[2]}
        </a>,
      )
    }
    cursor = match.index + token.length
  }
  if (cursor < text.length) {
    out.push(<EntityRichText key={`t-${key++}`} text={text.slice(cursor)} interactive={interactive} />)
  }
  return out
}

type MdBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'ul'; readonly items: readonly string[] }
  | { readonly kind: 'ol'; readonly items: readonly string[] }
  | { readonly kind: 'quote'; readonly text: string }
  | { readonly kind: 'p'; readonly lines: readonly string[] }

function parseMarkdownBlocks(raw: string): readonly MdBlock[] {
  const lines = raw.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: MdBlock[] = []
  let idx = 0
  while (idx < lines.length) {
    const line = lines[idx] ?? ''
    const trimmed = line.trim()
    if (trimmed === '') {
      idx += 1
      continue
    }
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      idx += 1
      while (idx < lines.length && !(lines[idx] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[idx] ?? '')
        idx += 1
      }
      if (idx < lines.length) idx += 1
      blocks.push({ kind: 'code', text: codeLines.join('\n') })
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/u.exec(trimmed)
    if (heading !== null && heading[1] !== undefined && heading[2] !== undefined) {
      const level = Math.min(3, heading[1].length) as 1 | 2 | 3
      blocks.push({ kind: 'heading', level, text: heading[2].trim() })
      idx += 1
      continue
    }
    if (/^[-*+]\s+/u.test(trimmed)) {
      const items: string[] = []
      while (idx < lines.length && /^[-*+]\s+/u.test((lines[idx] ?? '').trim())) {
        items.push((lines[idx] ?? '').trim().replace(/^[-*+]\s+/u, ''))
        idx += 1
      }
      blocks.push({ kind: 'ul', items })
      continue
    }
    if (/^\d+\.\s+/u.test(trimmed)) {
      const items: string[] = []
      while (idx < lines.length && /^\d+\.\s+/u.test((lines[idx] ?? '').trim())) {
        items.push((lines[idx] ?? '').trim().replace(/^\d+\.\s+/u, ''))
        idx += 1
      }
      blocks.push({ kind: 'ol', items })
      continue
    }
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (idx < lines.length && (lines[idx] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[idx] ?? '').trim().replace(/^>\s?/u, ''))
        idx += 1
      }
      blocks.push({ kind: 'quote', text: quoteLines.join(' ') })
      continue
    }
    const paraLines: string[] = []
    while (idx < lines.length) {
      const cur = (lines[idx] ?? '').trim()
      if (cur === '' || cur.startsWith('```') || /^#{1,4}\s+/u.test(cur) || /^[-*+]\s+/u.test(cur) || /^\d+\.\s+/u.test(cur) || cur.startsWith('>')) break
      paraLines.push(cur)
      idx += 1
    }
    if (paraLines.length > 0) blocks.push({ kind: 'p', lines: paraLines })
  }
  return blocks
}

function estimateExceedsThreeLines(raw: string, blocks: readonly MdBlock[]): boolean {
  const nonEmptyLines = raw.split(/\r?\n/u).filter(line => line.trim() !== '')
  if (nonEmptyLines.length > 3 || blocks.length > 2) return true
  return raw.trim().length > 180
}

/** Props for {@link GoalMarkdownDescription}. */
export interface GoalMarkdownDescriptionProps {
  readonly text: string
  readonly placeholder: string
  readonly ariaLabel: string
  readonly showMoreLabel: string
  readonly showLessLabel: string
  readonly readOnly: boolean
  readonly onEdit: () => void
}

/**
 * Render a Goal's Markdown description with `orsus://` entity chips, folded after three lines with Show more / Show less.
 * @param props - raw Markdown text, localized labels, read-only flag, and edit trigger.
 * @returns folded or expanded description element.
 */
export function GoalMarkdownDescription({
  text, placeholder, ariaLabel, showMoreLabel, showLessLabel, readOnly, onEdit,
}: GoalMarkdownDescriptionProps): ReactNode {
  const clean = text.trim()
  const blocks = useMemo(() => (clean === '' ? [] : parseMarkdownBlocks(clean)), [clean])
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(() => estimateExceedsThreeLines(clean, blocks))
  const bodyRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (clean === '') {
      setOverflows(false)
      return
    }
    const estimated = estimateExceedsThreeLines(clean, blocks)
    if (el === null || expanded) {
      setOverflows(prev => prev || estimated)
      return
    }
    const measured = el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0
    setOverflows(measured || estimated)
  }, [clean, blocks, expanded])

  const folded = !expanded && overflows

  return (
    <div className={css.descWrap}>
      <div
        ref={bodyRef}
        className={`${css.detailDesc} ${css.descRich}`}
        data-folded={folded || undefined}
        data-empty={clean === '' || undefined}
        data-ph={placeholder}
        role={readOnly ? undefined : 'button'}
        tabIndex={readOnly ? undefined : 0}
        aria-label={ariaLabel}
        onClick={(event) => {
          if (!readOnly && (event.target as HTMLElement).closest('button, a, [data-entity-chip]') === null) {
            onEdit()
          }
        }}
        onKeyDown={(event) => {
          if (!readOnly && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
            onEdit()
          }
        }}
      >
        {blocks.map((block, index) => {
          if (block.kind === 'heading') {
            return (
              <div key={index} className={css.mdHeading} data-level={block.level}>
                {renderInlineMarkdown(block.text, true)}
              </div>
            )
          }
          if (block.kind === 'code') {
            return <pre key={index} className={css.mdPre}><code>{block.text}</code></pre>
          }
          if (block.kind === 'ul') {
            return (
              <ul key={index} className={css.mdList}>
                {block.items.map((item, itemIdx) => <li key={itemIdx}>{renderInlineMarkdown(item, true)}</li>)}
              </ul>
            )
          }
          if (block.kind === 'ol') {
            return (
              <ol key={index} className={css.mdList}>
                {block.items.map((item, itemIdx) => <li key={itemIdx}>{renderInlineMarkdown(item, true)}</li>)}
              </ol>
            )
          }
          if (block.kind === 'quote') {
            return <blockquote key={index} className={css.mdQuote}>{renderInlineMarkdown(block.text, true)}</blockquote>
          }
          return (
            <p key={index} className={css.mdPara}>
              {block.lines.map((line, lineIdx) => (
                <Fragment key={lineIdx}>
                  {lineIdx > 0 && ' '}
                  {renderInlineMarkdown(line, true)}
                </Fragment>
              ))}
            </p>
          )
        })}
      </div>
      {overflows && (
        <button
          type="button"
          className={css.descFoldBtn}
          aria-expanded={expanded}
          onClick={() => { setExpanded(prev => !prev) }}
        >
          {expanded ? showLessLabel : showMoreLabel}
        </button>
      )}
    </div>
  )
}
