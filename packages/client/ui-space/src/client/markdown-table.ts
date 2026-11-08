/** Markdown tables whose column delimiters exclude complete inline mathematics. */
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'
import { mathFromMarkdown } from 'mdast-util-math'
import { math } from 'micromark-extension-math'

type PositionedNode = {
  readonly type: string
  readonly position?: {
    readonly start: { readonly offset?: number | undefined }
    readonly end: { readonly offset?: number | undefined }
  } | undefined
  readonly children?: readonly PositionedNode[] | undefined
}

function mathPipes(source: string): ReadonlySet<number> {
  const pipes = new Set<number>()
  let lineOffset = 0
  for (const line of source.split('\n')) {
    const visit = (node: PositionedNode): void => {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (node.type === 'inlineMath' && start !== undefined && end !== undefined) {
        for (let index = start; index < end; index++) if (line[index] === '|') pipes.add(lineOffset + index)
      } else node.children?.forEach(visit)
    }
    visit(fromMarkdown(line, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] }))
    lineOffset += line.length + 1
  }
  return pipes
}

/**
 * Parse a leading table, preserving each cell's original Markdown and source offsets.
 * Complete single-line math spans own their pipes; unmatched dollars and code spans retain GFM behavior.
 * @param source - Original Markdown beginning at a possible table header.
 * @returns Parsed cells and the consumed source range, or null when no table starts here.
 */
export function parseMarkdownTable(source: string): { rows: string[][]; endLine: number; endOffset: number } | null {
  const pipes = mathPipes(source)
  // Equal-width substitution exists only in the parser view. Cell bytes always come from the original source.
  const view = source.replaceAll('|', (pipe: string, offset: number) => pipes.has(offset) ? '\uFF5C' : pipe)
  const table = fromMarkdown(view, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }).children[0]
  if (table?.type !== 'table' || table.position?.start.offset !== 0 || table.position.end.offset === undefined) return null
  return {
    rows: table.children.map(row => row.children.map(cell => cell.children.length === 0 ? ''
      : source.slice(cell.children[0]?.position?.start.offset, cell.children.at(-1)?.position?.end.offset).trim())),
    endLine: table.position.end.line,
    endOffset: table.position.end.offset,
  }
}

function serializeCell(value: string): string {
  const source = value.replaceAll('\n', '<br>')
  const pipes = mathPipes(source)
  return source.replaceAll('|', (pipe: string, offset: number) => {
    if (pipes.has(offset)) return pipe
    let escapes = 0
    for (let index = offset - 1; source[index] === '\\'; index--) escapes++
    return escapes % 2 === 0 ? '\\|' : pipe
  })
}

/**
 * Serialize editable cell Markdown without changing math pipes into TeX norm delimiters.
 * @param rows - Header and body cells containing Markdown.
 * @returns A Markdown table readable by the same math-aware parser.
 */
export function serializeMarkdownTable(rows: readonly (readonly string[])[]): string {
  const lines = rows.map(row => `| ${row.map(serializeCell).join(' | ')} |`)
  lines.splice(1, 0, `| ${rows[0]?.map(() => '---').join(' | ') ?? '---'} |`)
  return lines.join('\n')
}
