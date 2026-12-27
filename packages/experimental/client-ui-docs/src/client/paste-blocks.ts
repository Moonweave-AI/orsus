/**
 * Paste from Notion, Word, web pages and Markdown files: the clipboard becomes blocks instead of a run of plain lines.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/paste-blocks
 */
import { newBlockId, parseBlocks, serializeTable, type Block } from './markdown.ts'

const MARKDOWN_LINE = /^\s*(?:#{1,4} |[-*] |\d+\. |> |```|\|.*\|)/mu
const STRUCTURE = 'h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,img,p + p,div + div,strong,b,em,i,a[href],code'
const SKIPPED = new Set(['STYLE', 'SCRIPT', 'META', 'TITLE', 'HEAD', 'TEMPLATE', 'NOSCRIPT'])
const BLOCK_TAGS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE', 'FIGURE', 'LI', 'UL', 'OL', 'TABLE', 'PRE', 'BLOCKQUOTE', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BODY'])

/**
 * A Markdown link whose label and address cannot end the link early.
 * @param label - visible text.
 * @param url - address.
 * @returns the link token.
 */
export function markdownLink(label: string, url: string): string {
  const address = url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20')
  return `[${label.replace(/[[\]\r\n]+/gu, ' ').trim() || address}](${address})`
}

/** Wrap text in a mark, keeping the surrounding spaces outside it. */
function marked(text: string, mark: string): string {
  const inner = text.trim()
  if (inner === '' || inner.includes('\n')) return text
  return text.replace(inner, () => `${mark}${inner}${mark}`)
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/gu, ' ')
  if (!(node instanceof Element) || SKIPPED.has(node.tagName)) return ''
  if (node.tagName === 'BR') return '\n'
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? ''
    return /^https?:\/\//iu.test(src) ? `\n![${node.getAttribute('alt') ?? ''}](${src.replace(/\)/g, '%29').replace(/\s/g, '%20')})\n` : ''
  }
  const inner = [...node.childNodes].map(inline).join('')
  const style = node.getAttribute('style') ?? ''
  // Google Docs wraps a whole copy in a <b> of normal weight.
  if ((node.tagName === 'B' || node.tagName === 'STRONG') && !/font-weight:\s*(?:normal|400)/iu.test(style)) return marked(inner, '**')
  if (node.tagName === 'EM' || node.tagName === 'I') return marked(inner, '*')
  if (node.tagName === 'S' || node.tagName === 'DEL') return marked(inner, '~~')
  if (node.tagName === 'CODE') return marked(inner, '`')
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') ?? ''
    return /^https?:\/\//iu.test(href) && inner.trim() !== '' ? markdownLink(inner.trim(), href) : inner
  }
  return inner
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/gu, ' ').trim()
}

function walk(node: Element, lines: string[], depth: number): void {
  let text = ''
  const flush = (): void => {
    for (const line of text.split('\n')) if (line.trim() !== '') lines.push(line.trim())
    text = ''
  }
  for (const child of node.childNodes) {
    if (!(child instanceof Element) || !(BLOCK_TAGS.has(child.tagName) || child.querySelector('p,div,ul,ol,li,table,pre,h1,h2,h3') !== null)) {
      text += inline(child)
      continue
    }
    flush()
    const tag = child.tagName
    if (/^H[1-6]$/u.test(tag)) lines.push(`${'#'.repeat(Math.min(4, Number(tag[1])))} ${oneLine(inline(child))}`)
    else if (tag === 'UL' || tag === 'OL') list(child, lines, depth)
    else if (tag === 'PRE') lines.push('```', ...child.textContent.replace(/\n$/u, '').split('\n'), '```')
    else if (tag === 'HR') lines.push('---')
    else if (tag === 'BLOCKQUOTE') {
      const quoted: string[] = []
      walk(child, quoted, depth)
      lines.push(...quoted.map(line => `> ${line}`))
    } else if (tag === 'TABLE') {
      const rows = [...child.querySelectorAll('tr')].map(row => [...row.querySelectorAll('th,td')].map(cell => oneLine(inline(cell))))
      if (rows.length > 0) lines.push(serializeTable(rows))
    } else if (/MsoListParagraph/u.test(child.getAttribute('class') ?? '')) {
      // Word writes its bullets as characters in front of the text.
      const item = oneLine(inline(child))
      lines.push(/^\d+[.)]/u.test(item) ? `1. ${item.replace(/^\d+[.)]\s*/u, '')}` : `- ${item.replace(/^[·•o§▪‣-]\s*/u, '')}`)
    } else walk(child, lines, depth)
  }
  flush()
}

function list(node: Element, lines: string[], depth: number): void {
  for (const item of node.children) {
    if (item.tagName === 'UL' || item.tagName === 'OL') { list(item, lines, depth + 1); continue }
    const own = [...item.childNodes].filter(child => !(child instanceof Element && (child.tagName === 'UL' || child.tagName === 'OL')))
    const box = item.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]')
    const mark = box !== null ? `- [${box.hasAttribute('checked') ? 'x' : ' '}]` : node.tagName === 'OL' ? '1.' : '-'
    lines.push(`${'  '.repeat(depth)}${mark} ${oneLine(own.map(inline).join(''))}`)
    for (const nested of item.querySelectorAll(':scope > ul, :scope > ol')) list(nested, lines, depth + 1)
  }
}

/**
 * Markdown of the structure an HTML clipboard fragment holds.
 * @param html - `text/html` clipboard data.
 * @returns Markdown lines, or the empty string when the fragment carries no structure.
 */
export function htmlToMarkdown(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  if (body.querySelector(STRUCTURE) === null) return ''
  const lines: string[] = []
  walk(body, lines, 0)
  return lines.join('\n')
}

/**
 * The blocks a paste makes.
 * @param data - the clipboard.
 * @returns blocks with new ids, or null when a plain-text paste already says everything (a single address included,
 * so the editor can offer to show it as a link, card or embed).
 */
export function pastedBlocks(data: Pick<DataTransfer, 'getData'>): Block[] | null {
  const plain = data.getData('text/plain').replace(/\r\n?/gu, '\n')
  if (/^\s*https?:\/\/\S+\s*$/u.test(plain)) return null
  // Notion and Markdown editors put Markdown in the plain text; it keeps more than their HTML does.
  const html = MARKDOWN_LINE.test(plain) ? '' : data.getData('text/html')
  const markdown = (html === '' ? '' : htmlToMarkdown(html)) || plain
  const blocks = parseBlocks(markdown)
  const only = blocks.length === 1 ? blocks[0] : undefined
  if (blocks.length === 0 || (only?.type === 'p' && only.text === plain.trim())) return null
  return blocks.map(block => ({ ...block, id: newBlockId() }))
}
