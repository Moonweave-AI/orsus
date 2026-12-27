/**
 * Conversion between the Host's Markdown body and the editor's blocks. Supports 4-level headings, lists, todos, quotes,
 * callouts with tone & selectable icon, lossless collapsible toggles with rich child body, fenced code with language,
 * Mermaid diagrams, third-party embeds, dividers, tables (with header row toggle), media blocks (image, video, audio,
 * file, bookmark), database blocks (inline_db, linked_db), advanced blocks (toc, math, button, breadcrumbs, tabs,
 * synced, toggle_h1..h3, columns, ai_block), canonical `orsus://` entity references, inline KaTeX math (`$...$`),
 * wikilinks, mentions, and inline links.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/markdown
 */

import { parseEntityUri } from '@moonweaveai/orsus-entity-ref/types'

/** Special Notion-style directive block kinds serialized as `:::<kind> <json>` lines. */
export const DIRECTIVE_BLOCK_TYPES = [
  'subpage', 'page_link', 'image', 'video', 'audio', 'file', 'bookmark', 'embed', 'mermaid',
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

/**
 * Marker that opens a callout or toggle in a quote line: `> [!note] text`, `> [!note@agent] text`,
 * `> [!info|💡] text`, `> [!toggle] text`.
 */
const CALLOUT = /^\[!([a-zA-Z]+)(?:@([\w-]+))?(?:\|([^\]]+))?\] ?(.*)$/

/** HTML details/summary single-line toggle representation. */
const DETAILS_TOGGLE = /^<details(?:\s+open)?><summary>(.*)<\/summary><\/details>$/

/** Line break inside a callout. A callout is one Markdown line, because a following `>` line is a quote block of its own. */
const CALLOUT_LINE_BREAK = '<br/>'

/** HTML details open tag for multi-line rich toggle blocks. */
const DETAILS_OPEN = /^<details(\s+open)?>$/

/** Single-line Notion directive block: `:::image {"url":"..."}` */
const DIRECTIVE_LINE = /^:::([a-z0-9_]+)(?: (.*))?$/

/** Standard Markdown image on its own line: `![alt](url)` */
const MD_IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/

/** Inline Markdown link `[label](target)` or Obsidian wikilink `[[Target]]` / `[[Target|Alias]]`. */
const LINK_OR_WIKI = /\[([^\]]*)\]\(([^)\s]+)\)|\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g

/** Bare canonical/legacy entity URI in plain text. */
const BARE_ENTITY_URI = /(?:orsus|cantilune|dsh):\/\/[^\s)\]}"'`,;]+/gu

/** Bare task key in plain text, such as `CAN-142`. */
const TASK_ID = /\b[A-Z]{2,8}-\d+\b/g

/** Inline KaTeX math delimited by single `$` without inner edge whitespace (ignoring `\$` and `$$`). */
const INLINE_MATH_RE = /(?<!\\|\$)\$(?!\$|\s)([^$\n]+?)(?<!\s)\$(?!\$)/g

/** Inline Markdown formatting pattern (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``). */
const INLINE_FORMAT = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|`[^`\n]+`)/

/** Table marker indicating the header row styling is disabled. */
export const TABLE_NO_HEADER_MARKER = '<!-- table-no-header -->'

/** Parsed components of a canonical `orsus://<kind>/<id>[?space=...][#<anchor>]` URI. */
export interface ParsedDocEntityUri {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string
  readonly anchor?: string
  readonly raw: string
}

/**
 * Parse an `orsus://` (or legacy `cantilune://` / `dsh://` / `workspace/<kind>/<id>`) URI into its entity kind, id,
 * optional spaceId, and anchor by delegating to `@moonweaveai/orsus-entity-ref/types`.
 * @param raw - candidate URI string.
 * @returns parsed entity URI fields, or undefined if not a valid entity URI.
 */
export function parseDocEntityUri(raw: string): ParsedDocEntityUri | undefined {
  const parsed = parseEntityUri(raw)
  if (parsed === undefined) return undefined
  return {
    kind: parsed.kind,
    id: parsed.id,
    ...(parsed.spaceId === undefined ? {} : { spaceId: parsed.spaceId }),
    ...(parsed.anchor === undefined ? {} : { anchor: parsed.anchor }),
    raw: raw.trim(),
  }
}

/** Reference a paragraph can hold, in reading order; `text` segments carry the characters between references. */
export type Inline =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'math'; readonly tex: string }
  | {
    readonly kind: 'entity'
    readonly entityKind: string
    readonly entityId: string
    readonly spaceId?: string
    readonly anchor?: string
    readonly label: string
    readonly target: string
  }
  | { readonly kind: 'file' | 'doc' | 'wikilink' | 'mention' | 'task' | 'date' | 'link'; readonly label: string; readonly target: string }

function trimTrailingUriPunctuation(raw: string): string {
  const schemeEnd = raw.indexOf('://')
  const minLen = schemeEnd >= 0 ? schemeEnd + 3 : 0
  let end = raw.length
  while (end > minLen) {
    const ch = raw[end - 1]
    if (ch === '.' || ch === '!' || ch === '?' || ch === ':') { end -= 1; continue }
    break
  }
  return raw.slice(0, end)
}

/** Split plain text into text, bare `orsus://` entity URIs, inline KaTeX `$...$`, and bare task keys. */
function pushPlainTokens(parts: Inline[], chunk: string): void {
  interface Hit { readonly start: number; readonly end: number; readonly node: Inline }
  const hits: Hit[] = []

  for (const match of chunk.matchAll(BARE_ENTITY_URI)) {
    const trimmed = trimTrailingUriPunctuation(match[0])
    const parsed = parseDocEntityUri(trimmed)
    if (parsed !== undefined) {
      hits.push({
        start: match.index,
        end: match.index + trimmed.length,
        node: {
          kind: 'entity',
          entityKind: parsed.kind,
          entityId: parsed.id,
          ...(parsed.spaceId === undefined ? {} : { spaceId: parsed.spaceId }),
          ...(parsed.anchor === undefined ? {} : { anchor: parsed.anchor }),
          label: `${parsed.kind}:${parsed.id}`,
          target: parsed.raw,
        },
      })
    }
  }

  for (const match of chunk.matchAll(INLINE_MATH_RE)) {
    const tex = (match[1] ?? '').trim()
    if (tex !== '') {
      hits.push({
        start: match.index,
        end: match.index + match[0].length,
        node: { kind: 'math', tex },
      })
    }
  }

  for (const match of chunk.matchAll(TASK_ID)) {
    hits.push({
      start: match.index,
      end: match.index + match[0].length,
      node: { kind: 'task', label: match[0], target: match[0] },
    })
  }

  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  let cursor = 0
  for (const hit of hits) {
    if (hit.start < cursor) continue
    if (hit.start > cursor) parts.push({ kind: 'text', text: chunk.slice(cursor, hit.start) })
    parts.push(hit.node)
    cursor = hit.end
  }
  if (cursor < chunk.length) parts.push({ kind: 'text', text: chunk.slice(cursor) })
}

/**
 * Split a paragraph into text, canonical `orsus://` entity references, inline KaTeX math (`$...$`),
 * and legacy references (`dsh-file:`, `page:`, `[[Title]]`, `mention:`, `task:`, `date:`, bare task keys, external links).
 * @param text - paragraph Markdown.
 * @returns segments in reading order; adjacent text is not merged across references.
 */
export function parseInline(text: string): Inline[] {
  const parts: Inline[] = []
  let last = 0
  for (const match of text.matchAll(LINK_OR_WIKI)) {
    if (match.index > last) pushPlainTokens(parts, text.slice(last, match.index))
    if (match[3] !== undefined) {
      const target = match[3].trim()
      const label = (match[4] ?? target).trim()
      parts.push({ kind: 'wikilink', label, target })
    } else {
      const target = match[2] as string
      const label = match[1] as string
      const parsedEntity = parseDocEntityUri(target)
      if (parsedEntity !== undefined) {
        parts.push({
          kind: 'entity',
          entityKind: parsedEntity.kind,
          entityId: parsedEntity.id,
          ...(parsedEntity.spaceId === undefined ? {} : { spaceId: parsedEntity.spaceId }),
          ...(parsedEntity.anchor === undefined ? {} : { anchor: parsedEntity.anchor }),
          label: label || `${parsedEntity.kind}:${parsedEntity.id}`,
          target: parsedEntity.raw,
        })
      } else {
        const kind = target.startsWith('dsh-file:') ? 'file'
          : target.startsWith('page:') ? 'doc'
            : target.startsWith('mention:') ? 'mention'
              : target.startsWith('task:') ? 'task'
                : target.startsWith('date:') ? 'date'
                  : 'link'
        parts.push({ kind, label, target: kind === 'link' ? target : target.slice(target.indexOf(':') + 1) })
      }
    }
    last = match.index + match[0].length
  }
  if (last < text.length) pushPlainTokens(parts, text.slice(last))
  return parts
}

/**
 * Whether a block's text contains inline chips, links, wikilinks, inline math, or inline Markdown formatting.
 * @param text - block text.
 * @returns true when rich inline rendering should be shown while unfocused.
 */
export function hasRichInline(text: string): boolean {
  return parseInline(text).some(part => part.kind !== 'text') || INLINE_FORMAT.test(text)
}

/**
 * Whether a Markdown table block has its header row enabled (default `true`).
 * @param text - raw Markdown table string.
 * @returns false only when the table starts with {@link TABLE_NO_HEADER_MARKER}.
 */
export function tableHasHeader(text: string): boolean {
  const firstLine = text.split('\n')[0]?.trim()
  return firstLine !== TABLE_NO_HEADER_MARKER
}

/**
 * Split a table block's Markdown into cells.
 * @param text - the block's pipe-delimited lines.
 * @returns the header row followed by the body rows; the `---` separator row and optional header marker are dropped.
 */
export function parseTable(text: string): string[][] {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')
    .filter(line => line.trim() !== TABLE_NO_HEADER_MARKER && !/^[\s:|-]*-[\s:|-]*$/.test(line))
    .map(line => line.replace(/^\s*\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/)
      .map(cell => cell.trim().replaceAll('\\|', '|')))
}

/**
 * Serialize a 2D array of table cells back into pipe-delimited Markdown with a separator row.
 * @param rows - header row followed by body rows.
 * @param hasHeader - whether the first row is styled as a header row (default `true`).
 * @returns pipe-delimited Markdown table.
 */
export function serializeTable(rows: readonly (readonly string[])[], hasHeader = true): string {
  if (rows.length === 0) return ''
  const colCount = Math.max(1, ...rows.map(row => row.length))
  const padRow = (row: readonly string[]): string =>
    `| ${Array.from({ length: colCount }, (_, idx) => (row[idx] ?? '').replaceAll('|', '\\|')).join(' | ')} |`
  const head = padRow(rows[0] ?? [])
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  const body = rows.slice(1).map(padRow)
  const lines = hasHeader ? [head, sep, ...body] : [TABLE_NO_HEADER_MARKER, head, sep, ...body]
  return lines.join('\n')
}

/** One editor block. */
export interface Block {
  readonly id: string
  readonly type: BlockType
  readonly text: string
  readonly checked?: boolean | undefined
  readonly lang?: string | undefined
  readonly tone?: string | undefined
  /** Optional custom icon (emoji or Lucide icon key) for callout blocks. */
  readonly icon?: string | undefined
  /** Optional collapsible child Markdown body for `toggle` blocks. */
  readonly body?: string | undefined
  /** Optional initial open state for `toggle` blocks. */
  readonly open?: boolean | undefined
  /** Optional list nesting depth (0..6). */
  readonly indent?: number | undefined
  /** Id of the agent that wrote a callout; the editor marks its row. */
  readonly agent?: string | undefined
}

const PREFIX: Readonly<Record<'h1' | 'h2' | 'h3' | 'h4' | 'bullet' | 'quote', string>> = {
  h1: '# ',
  h2: '## ',
  h3: '### ',
  h4: '#### ',
  bullet: '- ',
  quote: '> ',
}

const LIST_TYPES: ReadonlySet<string> = new Set(['bullet', 'num', 'todo'])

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
 * Find the text a comment quotes. Blocks are numbered by position when a page loads, so an anchor made before a block was
 * added above names the wrong block; its quote is then looked up in the blocks around it.
 * @param blocks - the page's blocks in order.
 * @param anchor - stored block id, offsets, and quoted text.
 * @returns the anchor in the present blocks, or null when the quote is nowhere on the page.
 */
export function placeAnchor<T extends { readonly block: string; readonly from: number; readonly to: number; readonly quote: string }>(
  blocks: readonly { readonly id: string; readonly text: string }[], anchor: T,
): T | null {
  const home = blocks.findIndex(block => block.id === anchor.block)
  if (blocks[home]?.text.slice(anchor.from, anchor.to) === anchor.quote) return anchor
  if (anchor.quote === '') return null
  const near = [...blocks.entries()].sort(([a], [b]) => Math.abs(a - home) - Math.abs(b - home))
  for (const [, block] of near) {
    const starts = [...block.text.matchAll(new RegExp(anchor.quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].map(match => match.index)
    const from = starts.sort((a, b) => Math.abs(a - anchor.from) - Math.abs(b - anchor.from))[0]
    if (from !== undefined) return { ...anchor, block: block.id, from, to: from + anchor.quote.length }
  }
  return null
}

/**
 * Parse Markdown into blocks. Preserves 4-level headings, code fence language, callout tone/icon,
 * rich collapsible toggle blocks, math fences, standalone images, tables (including no-header tables),
 * and `:::<kind> <json>` directive blocks losslessly.
 * @param markdown - body text.
 * @returns the blocks, with ids `b0`, `b1`, ... so the same text yields the same ids.
 */
export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  const lines = markdown.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')
  const push = (
    type: BlockType,
    text: string,
    extra?: {
      checked?: boolean
      lang?: string
      tone?: string
      icon?: string
      agent?: string
      body?: string
      open?: boolean
      indent?: number
    },
  ): void => {
    blocks.push({
      id: `b${blocks.length}`,
      type,
      text,
      ...(extra?.checked === undefined ? {} : { checked: extra.checked }),
      ...(extra?.lang === undefined || extra.lang === '' ? {} : { lang: extra.lang }),
      ...(extra?.tone === undefined || extra.tone === '' ? {} : { tone: extra.tone }),
      ...(extra?.icon === undefined || extra.icon === '' ? {} : { icon: extra.icon }),
      ...(extra?.agent === undefined ? {} : { agent: extra.agent }),
      ...(extra?.body === undefined ? {} : { body: extra.body }),
      ...(extra?.open === undefined ? {} : { open: extra.open }),
      ...(extra?.indent === undefined || extra.indent === 0 ? {} : { indent: extra.indent }),
    })
  }
  /** Depth of a list line: two spaces or a tab per level, never more than one below the item above. */
  const depthOf = (space: string): number => {
    const above = blocks.at(-1)
    const deepest = above !== undefined && LIST_TYPES.has(above.type) ? (above.indent ?? 0) + 1 : 0
    return Math.min(6, deepest, Math.floor(space.replaceAll('\t', '  ').length / 2))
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
    const detailsSingle = DETAILS_TOGGLE.exec(line.trim())
    if (detailsSingle !== null) {
      push('toggle', detailsSingle[1] as string)
      continue
    }
    const detailsOpen = DETAILS_OPEN.exec(line.trim())
    if (detailsOpen !== null) {
      const isOpen = detailsOpen[1] !== undefined
      let summary = ''
      const bodyLines: string[] = []
      // A toggle inside this one closes itself first; a `</details>` inside a code fence is only text.
      let nested = 0
      let fenced = false
      for (index += 1; index < lines.length; index += 1) {
        const nextLine = lines[index] as string
        if (nextLine.startsWith('```')) fenced = !fenced
        if (!fenced && nextLine.trim() === '</details>') {
          if (nested === 0) break
          nested -= 1
        } else if (!fenced && DETAILS_OPEN.test(nextLine.trim())) nested += 1
        const sumMatch = /^<summary>(.*)<\/summary>$/.exec(nextLine.trim())
        if (sumMatch !== null && summary === '' && bodyLines.length === 0) {
          summary = sumMatch[1] ?? ''
        } else {
          bodyLines.push(nextLine)
        }
      }
      const body = bodyLines.join('\n')
      push('toggle', summary, { ...(body !== '' ? { body } : {}), ...(isOpen ? { open: true } : { open: false }) })
      continue
    }
    if (line.trim() === TABLE_NO_HEADER_MARKER && index + 1 < lines.length && (lines[index + 1] as string).startsWith('|')) {
      const rows = [TABLE_NO_HEADER_MARKER]
      while (index + 1 < lines.length && (lines[index + 1] as string).startsWith('|')) { index += 1; rows.push(lines[index] as string) }
      push('table', rows.join('\n'))
      continue
    }
    const space = /^[ \t]*/.exec(line)?.[0] ?? ''
    const item = line.slice(space.length)
    const todo = /^[-*] \[([ xX])\] ?(.*)$/.exec(item)
    const heading = /^(#{1,4}) (.*)$/.exec(line)
    const bullet = /^[-*] (.*)$/.exec(item)
    const numbered = /^\d+\. (.*)$/.exec(item)
    const quote = /^> ?(.*)$/.exec(line)
    if (line.startsWith('|')) {
      const rows = [line]
      while (index + 1 < lines.length && (lines[index + 1] as string).startsWith('|')) { index += 1; rows.push(lines[index] as string) }
      push('table', rows.join('\n'))
      continue
    }
    if (todo !== null) push('todo', todo[2] as string, { checked: todo[1] !== ' ', indent: depthOf(space) })
    else if (/^(?:---|\*\*\*)$/.test(line.trim())) push('divider', '')
    else if (heading !== null) push(`h${(heading[1] as string).length}` as BlockType, heading[2] as string)
    else if (bullet !== null) push('bullet', bullet[1] as string, { indent: depthOf(space) })
    else if (numbered !== null) push('num', numbered[1] as string, { indent: depthOf(space) })
    else if (quote !== null) {
      const callout = CALLOUT.exec(quote[1] as string)
      if (callout === null) push('quote', quote[1] as string)
      else {
        const tone = (callout[1] as string).toLowerCase()
        const agent = callout[2]
        const icon = callout[3]?.trim() || undefined
        const bodyText = (callout[4] as string).replaceAll(CALLOUT_LINE_BREAK, '\n')
        if (tone === 'toggle') push('toggle', bodyText)
        else {
          push('callout', bodyText, {
            ...(tone === 'note' ? {} : { tone }),
            ...(agent === undefined ? {} : { agent }),
            ...(icon === undefined ? {} : { icon }),
          })
        }
      }
    } else push('p', line)
  }
  return blocks
}

/**
 * Write blocks as Markdown, preserving 4-level headings, callout tone & icon, rich collapsible toggle blocks,
 * code fence languages, and `:::<kind> <json>` directive blocks losslessly.
 * @param blocks - editor blocks.
 * @returns body text ending in one newline, or the empty string for no blocks.
 */
export function serializeBlocks(blocks: readonly Block[]): string {
  const numbers: number[] = []
  const lines = blocks.map((block) => {
    const depth = LIST_TYPES.has(block.type) ? block.indent ?? 0 : -1
    numbers.length = Math.min(numbers.length, depth + 1)
    const number = block.type === 'num' ? (numbers[depth] ?? 0) + 1 : 0
    if (depth >= 0) numbers[depth] = number
    const pad = '  '.repeat(Math.max(0, depth))
    if (DIRECTIVE_SET.has(block.type)) {
      const payload = block.text.trim() === '' ? '{}' : block.text.replaceAll('\n', ' ')
      return `:::${block.type} ${payload}`
    }
    switch (block.type) {
      case 'todo': return `${pad}- [${block.checked === true ? 'x' : ' '}] ${block.text}`
      case 'num': return `${pad}${number}. ${block.text}`
      case 'bullet': return `${pad}- ${block.text}`
      case 'code': return `\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``
      case 'divider': return '---'
      case 'callout': {
        const kind = `${block.tone ?? 'note'}${block.agent === undefined ? '' : `@${block.agent}`}`
        const tag = block.icon !== undefined && block.icon !== ''
          ? `${kind}|${block.icon}`
          : kind
        return `> [!${tag}] ${block.text.replaceAll('\n', CALLOUT_LINE_BREAK)}`
      }
      case 'toggle': {
        if (block.body !== undefined && block.body !== '') {
          const openAttr = block.open === false ? '' : ' open'
          return `<details${openAttr}>\n<summary>${block.text}</summary>\n${block.body}\n</details>`
        }
        return `> [!toggle] ${block.text}`
      }
      case 'p': return block.text === '' ? '\u200B' : block.text
      case 'rich': case 'table': return block.text
      default: return `${PREFIX[block.type as keyof typeof PREFIX]}${block.text}`
    }
  })
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`
}
