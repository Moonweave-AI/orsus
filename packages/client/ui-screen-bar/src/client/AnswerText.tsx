/** Markdown of an answer as compact React elements for the narrow sheet under the bar. */

import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { parseGfm } from '@moonweaveai/orsus-client-ui-primitives'
import css from './AnswerCard.module.css'

type AnswerNode = ReturnType<typeof parseGfm>['children'][number]

const LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

/** Props accepted by {@link AnswerText}. */
export interface AnswerTextProps {
  /** Markdown source; an unfinished construct reads as plain text until its end arrives. */
  readonly text: string
  /** Opens an `http`, `https`, or `mailto` address outside Orsus. */
  readonly onOpenLink: (url: string) => void
}

function linkTarget(url: string): string | undefined {
  return URL.canParse(url) && LINK_PROTOCOLS.has(new URL(url).protocol) ? url : undefined
}

function renderAll(nodes: readonly AnswerNode[], open: (url: string) => void): ReactNode {
  return nodes.map((node, index) => <Fragment key={index}>{renderNode(node, open)}</Fragment>)
}

function renderNode(node: AnswerNode, open: (url: string) => void): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value
    case 'paragraph':
      return <p>{renderAll(node.children, open)}</p>
    case 'heading':
      return <p role="heading" aria-level={Math.min(6, node.depth + 2)} className={css.heading}>{renderAll(node.children, open)}</p>
    case 'strong':
      return <strong>{renderAll(node.children, open)}</strong>
    case 'emphasis':
      return <em>{renderAll(node.children, open)}</em>
    case 'delete':
      return <del>{renderAll(node.children, open)}</del>
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'code':
      return <pre><code>{node.value}</code></pre>
    case 'break':
      return <br />
    case 'thematicBreak':
      return <hr />
    case 'blockquote':
      return <blockquote>{renderAll(node.children, open)}</blockquote>
    case 'list': {
      const items = node.children.map((item, index) => (
        <li key={index} data-task={typeof item.checked === 'boolean' ? 'true' : undefined}>
          {typeof item.checked === 'boolean' && <input type="checkbox" checked={item.checked} readOnly tabIndex={-1} />}
          <div>{renderAll(item.children, open)}</div>
        </li>
      ))
      return node.ordered === true ? <ol start={node.start ?? 1}>{items}</ol> : <ul>{items}</ul>
    }
    case 'link': {
      const target = linkTarget(node.url)
      return target === undefined ? renderAll(node.children, open) : (
        <a href={target} title={target} onClick={(event) => { event.preventDefault(); open(target) }}>
          {renderAll(node.children, open)}
        </a>
      )
    }
    case 'linkReference':
      return renderAll(node.children, open)
    case 'image':
    case 'imageReference':
      return node.alt ?? ''
    case 'table': {
      const [head, ...rows] = node.children
      return (
        <div className={css.tableScroll}>
          <table>
            {head !== undefined && (
              <thead><tr>{head.children.map((cell, index) => <th key={index}>{renderAll(cell.children, open)}</th>)}</tr></thead>
            )}
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>{row.children.map((cell, column) => <td key={column}>{renderAll(cell.children, open)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'html':
      return node.value
    default:
      // Definitions, footnotes, and front matter carry nothing to read in a short answer.
      return null
  }
}

/** Render the markdown of one answer; raw HTML stays text and images show their description. */
export const AnswerText = memo(function AnswerText({ text, onOpenLink }: AnswerTextProps) {
  const nodes = useMemo(() => parseGfm(text).children, [text])
  return <div className={css.text}>{renderAll(nodes, onOpenLink)}</div>
})
