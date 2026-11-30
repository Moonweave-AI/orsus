/**
 * Conversion between the Host's Markdown body and the editor's blocks. Only the block types the editor edits are
 * recognized; any other line is a paragraph, so a body round trips without losing text.
 * @module @moonweaveai/dsh-experimental-client-ui-docs/markdown
 */

/**
 * Block types of a page. The editor edits every type except `rich` (a paragraph holding links, file references or
 * mentions) and `table`; the page renders those two read-only and keeps their Markdown text unchanged.
 */
export type BlockType = 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'num' | 'todo' | 'quote' | 'callout' | 'toggle' | 'code' | 'divider' | 'rich' | 'table'

/** Marker that opens a callout in a quote line: `> [!note] text`. */
const CALLOUT = /^\[!note\] ?(.*)$/

/** Inline link whose target the page renders as a chip or link: `[label](target)`. */
const LINK = /\[([^\]]*)\]\(([^)\s]+)\)/g

/** Reference a paragraph can hold, in reading order; `text` segments carry the characters between references. */
export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'file' | 'doc' | 'mention' | 'link'; readonly label: string; readonly target: string }

/**
 * Split a paragraph into text and references. `dsh-file:<id>` targets are files, `page:<id>` targets are docs,
 * `mention:<principal id>` targets name a member or agent, and any other target is an external link.
 * @param text - paragraph Markdown.
 * @returns segments in reading order; adjacent text is not merged across references.
 */
export function parseInline(text: string): Inline[] {
  const parts: Inline[] = []
  let last = 0
  for (const match of text.matchAll(LINK)) {
    if (match.index > last) parts.push({ kind: 'text', text: text.slice(last, match.index) })
    const target = match[2] as string
    const kind = target.startsWith('dsh-file:') ? 'file' : target.startsWith('page:') ? 'doc' : target.startsWith('mention:') ? 'mention' : 'link'
    parts.push({ kind, label: match[1] as string, target: kind === 'link' ? target : target.slice(target.indexOf(':') + 1) })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) })
  return parts
}

/**
 * Split a table block's Markdown into cells.
 * @param text - the block's pipe-delimited lines.
 * @returns the header row followed by the body rows; the `---` separator row is dropped.
 */
export function parseTable(text: string): string[][] {
  return text.split('\n').filter(line => !/^[\s:|-]*-[\s:|-]*$/.test(line))
    .map(line => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => cell.trim()))
}

/** One editor block. */
export interface Block {
  readonly id: string
  readonly type: BlockType
  readonly text: string
  readonly checked?: boolean | undefined
}

const PREFIX: Readonly<Record<'h1' | 'h2' | 'h3' | 'bullet' | 'quote', string>> = { h1: '# ', h2: '## ', h3: '### ', bullet: '- ', quote: '> ' }

let sequence = 0

/**
 * Create a block id that is unique in this page session.
 * @returns a new id.
 */
export function newBlockId(): string {
  sequence += 1
  return `b${Date.now().toString(36)}${sequence.toString(36)}`
}

/**
 * Parse Markdown into blocks. Fenced code is one block; a line starting with `#`, `-`, `* `, `1.`, `- [ ]`, `- [x]`,
 * `> [!note]`, `>`, `---` or a `|` table row becomes the matching block; a paragraph with a link becomes a `rich` block;
 * everything else is a paragraph. Blank lines separate nothing and are dropped.
 * @param markdown - body text.
 * @returns the blocks, with ids `b0`, `b1`, ... so the same text yields the same ids.
 */
export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const push = (type: BlockType, text: string, checked?: boolean): void => {
    blocks.push({ id: `b${blocks.length}`, type, text, ...checked === undefined ? {} : { checked } })
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    if (line.startsWith('```')) {
      const body: string[] = []
      for (index += 1; index < lines.length && !(lines[index] as string).startsWith('```'); index += 1) body.push(lines[index] as string)
      push('code', body.join('\n'))
      continue
    }
    const todo = /^[-*] \[([ xX])\] ?(.*)$/.exec(line)
    const heading = /^(#{1,3}) (.*)$/.exec(line)
    const bullet = /^[-*] (.*)$/.exec(line)
    const numbered = /^\d+\. (.*)$/.exec(line)
    const quote = /^> ?(.*)$/.exec(line)
    if (line.trim() === '') continue
    if (line.startsWith('|')) {
      const rows = [line]
      while (index + 1 < lines.length && (lines[index + 1] as string).startsWith('|')) { index += 1; rows.push(lines[index] as string) }
      push('table', rows.join('\n'))
      continue
    }
    if (todo !== null) push('todo', todo[2] as string, todo[1] !== ' ')
    else if (/^(?:---|\*\*\*)$/.test(line.trim())) push('divider', '')
    else if (heading !== null) push(`h${(heading[1] as string).length}` as BlockType, heading[2] as string)
    else if (bullet !== null) push('bullet', bullet[1] as string)
    else if (numbered !== null) push('num', numbered[1] as string)
    else if (quote !== null) {
      const callout = CALLOUT.exec(quote[1] as string)
      if (callout === null) push('quote', quote[1] as string)
      else push('callout', callout[1] as string)
    } else push(line.includes('](') && parseInline(line).some(part => part.kind !== 'text') ? 'rich' : 'p', line)
  }
  return blocks
}

/**
 * Write blocks as Markdown. Callouts are written as `> [!note]` quotes and toggles, which Markdown has no syntax for, as paragraphs.
 * @param blocks - editor blocks.
 * @returns body text ending in one newline, or the empty string for no blocks.
 */
export function serializeBlocks(blocks: readonly Block[]): string {
  let number = 0
  const lines = blocks.map((block) => {
    number = block.type === 'num' ? number + 1 : 0
    switch (block.type) {
      case 'todo': return `- [${block.checked === true ? 'x' : ' '}] ${block.text}`
      case 'num': return `${number}. ${block.text}`
      case 'code': return `\`\`\`\n${block.text}\n\`\`\``
      case 'divider': return '---'
      case 'callout': return `> [!note] ${block.text}`
      case 'p': case 'toggle': case 'rich': case 'table': return block.text
      default: return `${PREFIX[block.type]}${block.text}`
    }
  })
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
