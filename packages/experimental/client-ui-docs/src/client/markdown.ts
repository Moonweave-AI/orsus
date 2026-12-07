/**
 * Conversion between the Host's Markdown body and the editor's blocks. Supports 4-level headings, lists, todos, quotes,
 * callouts with tone, lossless toggles, fenced code with language, dividers, tables, media blocks (image, video, audio,
 * file, bookmark), database blocks (inline_db, linked_db), advanced blocks (toc, math, button, breadcrumbs, tabs,
 * synced, toggle_h1..h3, columns, ai_block), wikilinks, mentions, and inline links.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/markdown
 */

/** Special Notion-style directive block kinds serialized as `:::<kind> <json>` lines. */
export const DIRECTIVE_BLOCK_TYPES = [
  'subpage', 'page_link', 'image', 'video', 'audio', 'file', 'bookmark',
  'inline_db', 'linked_db', 'toc', 'math', 'button', 'breadcrumbs',
  'tabs', 'synced', 'toggle_h1', 'toggle_h2', 'toggle_h3', 'columns', 'ai_block',
] as const

/** Union of directive block kinds. */
export type DirectiveBlockType = (typeof DIRECTIVE_BLOCK_TYPES)[number]

/** Block types of a page. */
export type BlockType =
  | 'p' | 'h1' | 'h2' | 'h3' | 'h4'
  | 'bullet' | 'num' | 'todo' | 'quote' | 'callout' | 'toggle' | 'code'
  | 'divider' | 'rich' | 'table'
  | DirectiveBlockType

const DIRECTIVE_SET: ReadonlySet<string> = new Set(DIRECTIVE_BLOCK_TYPES)

/** Marker that opens a callout or toggle in a quote line: `> [!note] text`, `> [!warning] text`, `> [!toggle] text`. */
const CALLOUT = /^\[!([a-zA-Z]+)\] ?(.*)$/

/** HTML details/summary single-line toggle representation. */
const DETAILS_TOGGLE = /^<details><summary>(.*)<\/summary><\/details>$/

/** Single-line Notion directive block: `:::image {"url":"..."}` */
const DIRECTIVE_LINE = /^:::([a-z0-9_]+)(?: (.*))?$/

/** Standard Markdown image on its own line: `![alt](url)` */
const MD_IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/

/** Inline Markdown link `[label](target)` or Obsidian wikilink `[[Target]]` / `[[Target|Alias]]`. */
const LINK_OR_WIKI = /\[([^\]]*)\]\(([^)\s]+)\)|\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g

/** Bare task key in plain text, such as `CAN-142`. */
const TASK_ID = /\b[A-Z]{2,8}-\d+\b/g

/** Inline Markdown formatting pattern (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``). */
const INLINE_FORMAT = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|`[^`\n]+`)/

/** Reference a paragraph can hold, in reading order; `text` segments carry the characters between references. */
export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'file' | 'doc' | 'wikilink' | 'mention' | 'task' | 'date' | 'link'; readonly label: string; readonly target: string }

/** Split a plain text run into text and bare task key segments. */
function pushTextWithTasks(parts: Inline[], chunk: string): void {
  let last = 0
  for (const match of chunk.matchAll(TASK_ID)) {
    if (match.index > last) parts.push({ kind: 'text', text: chunk.slice(last, match.index) })
    parts.push({ kind: 'task', label: match[0], target: match[0] })
    last = match.index + match[0].length
  }
  if (last < chunk.length) parts.push({ kind: 'text', text: chunk.slice(last) })
}

/**
 * Split a paragraph into text and references. `dsh-file:<id>` targets are files, `page:<id>` targets are docs,
 * `[[Title]]` are wikilinks, `mention:<principal id>` targets name a member or agent, `task:<id>` targets and bare
 * task keys name tasks, and any other target is an external link.
 * @param text - paragraph Markdown.
 * @returns segments in reading order; adjacent text is not merged across references.
 */
export function parseInline(text: string): Inline[] {
  const parts: Inline[] = []
  let last = 0
  for (const match of text.matchAll(LINK_OR_WIKI)) {
    if (match.index > last) pushTextWithTasks(parts, text.slice(last, match.index))
    if (match[3] !== undefined) {
      const target = match[3].trim()
      const label = (match[4] ?? target).trim()
      parts.push({ kind: 'wikilink', label, target })
    } else {
      const target = match[2] as string
      const kind = target.startsWith('dsh-file:') ? 'file'
        : target.startsWith('page:') ? 'doc'
          : target.startsWith('mention:') ? 'mention'
            : target.startsWith('task:') ? 'task'
              : target.startsWith('date:') ? 'date'
                : 'link'
      parts.push({ kind, label: match[1] as string, target: kind === 'link' ? target : target.slice(target.indexOf(':') + 1) })
    }
    last = match.index + match[0].length
  }
  if (last < text.length) pushTextWithTasks(parts, text.slice(last))
  return parts
}

/**
 * Whether a block's text contains inline chips, links, wikilinks, or inline Markdown formatting.
 * @param text - block text.
 * @returns true when rich inline rendering should be shown while unfocused.
 */
export function hasRichInline(text: string): boolean {
  return parseInline(text).some(part => part.kind !== 'text') || INLINE_FORMAT.test(text)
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

/**
 * Serialize a 2D array of table cells back into pipe-delimited Markdown with a separator row.
 * @param rows - header row followed by body rows.
 * @returns pipe-delimited Markdown table.
 */
export function serializeTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return ''
  const colCount = Math.max(1, ...rows.map(row => row.length))
  const padRow = (row: readonly string[]): string =>
    `| ${Array.from({ length: colCount }, (_, idx) => (row[idx] ?? '').replaceAll('|', '\\|')).join(' | ')} |`
  const head = padRow(rows[0] ?? [])
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  const body = rows.slice(1).map(padRow)
  return [head, sep, ...body].join('\n')
}

/** One editor block. */
export interface Block {
  readonly id: string
  readonly type: BlockType
  readonly text: string
  readonly checked?: boolean | undefined
  readonly lang?: string | undefined
  readonly tone?: string | undefined
}

const PREFIX: Readonly<Record<'h1' | 'h2' | 'h3' | 'h4' | 'bullet' | 'quote', string>> = {
  h1: '# ',
  h2: '## ',
  h3: '### ',
  h4: '#### ',
  bullet: '- ',
  quote: '> ',
}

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
 * Parse a directive block's JSON text safely, returning the fallback object on invalid or empty input.
 * @param text - JSON string stored in `block.text`.
 * @param fallback - default payload when parsing fails.
 * @returns parsed payload merged over `fallback`.
 */
export function parseBlockPayload<T extends Record<string, unknown>>(text: string, fallback: T): T {
  const trimmed = text.trim()
  if (trimmed === '') return fallback
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { ...fallback, ...(parsed as Partial<T>) }
    }
  } catch (err) {
    void err
  }
  return fallback
}

/**
 * Parse Markdown into blocks. Preserves 4-level headings, code fence language, callout tone, toggle blocks,
 * math fences, standalone images, and `:::<kind> <json>` directive blocks losslessly.
 * @param markdown - body text.
 * @returns the blocks, with ids `b0`, `b1`, ... so the same text yields the same ids.
 */
export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const push = (type: BlockType, text: string, extra?: { checked?: boolean; lang?: string; tone?: string }): void => {
    blocks.push({
      id: `b${blocks.length}`,
      type,
      text,
      ...(extra?.checked === undefined ? {} : { checked: extra.checked }),
      ...(extra?.lang === undefined || extra.lang === '' ? {} : { lang: extra.lang }),
      ...(extra?.tone === undefined || extra.tone === '' ? {} : { tone: extra.tone }),
    })
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim()
      const body: string[] = []
      for (index += 1; index < lines.length && !(lines[index] as string).startsWith('```'); index += 1) body.push(lines[index] as string)
      push('code', body.join('\n'), lang === '' ? undefined : { lang })
      continue
    }
    if (line.trim() === '$$') {
      const body: string[] = []
      for (index += 1; index < lines.length && (lines[index] as string).trim() !== '$$'; index += 1) body.push(lines[index] as string)
      push('math', JSON.stringify({ tex: body.join('\n') }))
      continue
    }
    if (line === '\u200B') {
      push('p', '')
      continue
    }
    if (line.trim() === '') continue
    const directive = DIRECTIVE_LINE.exec(line.trim())
    const dirKind = directive?.[1]
    if (directive !== null && dirKind !== undefined && DIRECTIVE_SET.has(dirKind)) {
      push(dirKind as DirectiveBlockType, (directive[2] ?? '{}').trim())
      continue
    }
    const mdImg = MD_IMAGE_LINE.exec(line.trim())
    if (mdImg !== null) {
      push('image', JSON.stringify({ url: mdImg[2] ?? '', caption: mdImg[1] ?? '' }))
      continue
    }
    const details = DETAILS_TOGGLE.exec(line.trim())
    if (details !== null) {
      push('toggle', details[1] as string)
      continue
    }
    const todo = /^[-*] \[([ xX])\] ?(.*)$/.exec(line)
    const heading = /^(#{1,4}) (.*)$/.exec(line)
    const bullet = /^[-*] (.*)$/.exec(line)
    const numbered = /^\d+\. (.*)$/.exec(line)
    const quote = /^> ?(.*)$/.exec(line)
    if (line.startsWith('|')) {
      const rows = [line]
      while (index + 1 < lines.length && (lines[index + 1] as string).startsWith('|')) { index += 1; rows.push(lines[index] as string) }
      push('table', rows.join('\n'))
      continue
    }
    if (todo !== null) push('todo', todo[2] as string, { checked: todo[1] !== ' ' })
    else if (/^(?:---|\*\*\*)$/.test(line.trim())) push('divider', '')
    else if (heading !== null) push(`h${(heading[1] as string).length}` as BlockType, heading[2] as string)
    else if (bullet !== null) push('bullet', bullet[1] as string)
    else if (numbered !== null) push('num', numbered[1] as string)
    else if (quote !== null) {
      const callout = CALLOUT.exec(quote[1] as string)
      if (callout === null) push('quote', quote[1] as string)
      else {
        const tone = (callout[1] as string).toLowerCase()
        if (tone === 'toggle') push('toggle', callout[2] as string)
        else push('callout', callout[2] as string, tone === 'note' ? undefined : { tone })
      }
    } else push('p', line)
  }
  return blocks
}

/**
 * Write blocks as Markdown, preserving 4-level headings, callout tone, toggle blocks, code fence languages,
 * and `:::<kind> <json>` directive blocks losslessly.
 * @param blocks - editor blocks.
 * @returns body text ending in one newline, or the empty string for no blocks.
 */
export function serializeBlocks(blocks: readonly Block[]): string {
  let number = 0
  const lines = blocks.map((block) => {
    number = block.type === 'num' ? number + 1 : 0
    if (DIRECTIVE_SET.has(block.type)) {
      const payload = block.text.trim() === '' ? '{}' : block.text.replaceAll('\n', ' ')
      return `:::${block.type} ${payload}`
    }
    switch (block.type) {
      case 'todo': return `- [${block.checked === true ? 'x' : ' '}] ${block.text}`
      case 'num': return `${number}. ${block.text}`
      case 'code': return `\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``
      case 'divider': return '---'
      case 'callout': return `> [!${block.tone ?? 'note'}] ${block.text}`
      case 'toggle': return `> [!toggle] ${block.text}`
      case 'p': return block.text === '' ? '\u200B' : block.text
      case 'rich': case 'table': return block.text
      default: return `${PREFIX[block.type as keyof typeof PREFIX]}${block.text}`
    }
  })
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
