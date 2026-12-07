/**
 * Conversion between the Host's Markdown body and the editor's blocks. Supports 4-level headings, lists, todos, quotes,
 * callouts with tone & selectable icon, lossless collapsible toggles with rich child body, fenced code with language,
 * Mermaid diagrams, third-party embeds, dividers, tables (with header row toggle), media blocks (image, video, audio,
 * file, bookmark), database blocks (inline_db, linked_db), advanced blocks (toc, math, button, breadcrumbs, tabs,
 * synced, toggle_h1..h3, columns, ai_block), canonical `orsus://` entity references, inline KaTeX math (`$...$`),
 * wikilinks, mentions, and inline links.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/markdown
 */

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

/** Marker that opens a callout or toggle in a quote line: `> [!note] text`, `> [!info|💡] text`, `> [!toggle] text`. */
const CALLOUT = /^\[!([a-zA-Z]+)(?:\|([^\]]+))?\] ?(.*)$/

/** HTML details/summary single-line toggle representation. */
const DETAILS_TOGGLE = /^<details(?:\s+open)?><summary>(.*)<\/summary><\/details>$/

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

const ENTITY_URI_SCHEMES = ['orsus://', 'cantilune://', 'dsh://'] as const
const ENTITY_KIND_RE = /^[a-z][a-z0-9_-]*$/u

/** Parsed components of a canonical `orsus://<kind>/<id>[?space=...][#<anchor>]` URI. */
export interface ParsedDocEntityUri {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string
  readonly anchor?: string
  readonly raw: string
}

function safeDecodeComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch (err) {
    void err
    return value
  }
}

/**
 * Parse an `orsus://` (or legacy `cantilune://` / `dsh://`) URI into its entity kind, id, optional spaceId, and anchor.
 * @param raw - candidate URI string.
 * @returns parsed entity URI fields, or undefined if not a valid entity URI.
 */
export function parseDocEntityUri(raw: string): ParsedDocEntityUri | undefined {
  const trimmed = raw.trim()
  const scheme = ENTITY_URI_SCHEMES.find(prefix => trimmed.startsWith(prefix))
  if (scheme === undefined) return undefined
  let main = trimmed.slice(scheme.length)
  if (main === '') return undefined

  let anchor: string | undefined
  const hashIdx = main.indexOf('#')
  if (hashIdx >= 0) {
    const rawAnchor = main.slice(hashIdx + 1).trim()
    if (rawAnchor !== '') anchor = safeDecodeComponent(rawAnchor)
    main = main.slice(0, hashIdx)
  }

  let spaceId: string | undefined
  const queryIdx = main.indexOf('?')
  if (queryIdx >= 0) {
    const qs = new URLSearchParams(main.slice(queryIdx + 1))
    const sp = qs.get('space')?.trim()
    if (sp !== undefined && sp !== '') spaceId = sp
    main = main.slice(0, queryIdx)
  }

  const slashIdx = main.indexOf('/')
  if (slashIdx <= 0) return undefined
  const kind = main.slice(0, slashIdx).toLowerCase()
  const rawId = main.slice(slashIdx + 1).trim()
  if (!ENTITY_KIND_RE.test(kind) || rawId === '') return undefined
  const id = safeDecodeComponent(rawId)
  return {
    kind,
    id,
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(anchor === undefined ? {} : { anchor }),
    raw: trimmed,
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
  return text.split('\n')
    .filter(line => line.trim() !== TABLE_NO_HEADER_MARKER && !/^[\s:|-]*-[\s:|-]*$/.test(line))
    .map(line => line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => cell.trim()))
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
 * Parse Markdown into blocks. Preserves 4-level headings, code fence language, callout tone/icon,
 * rich collapsible toggle blocks, math fences, standalone images, tables (including no-header tables),
 * and `:::<kind> <json>` directive blocks losslessly.
 * @param markdown - body text.
 * @returns the blocks, with ids `b0`, `b1`, ... so the same text yields the same ids.
 */
export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = []
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const push = (
    type: BlockType,
    text: string,
    extra?: { checked?: boolean; lang?: string; tone?: string; icon?: string; body?: string; open?: boolean },
  ): void => {
    blocks.push({
      id: `b${blocks.length}`,
      type,
      text,
      ...(extra?.checked === undefined ? {} : { checked: extra.checked }),
      ...(extra?.lang === undefined || extra.lang === '' ? {} : { lang: extra.lang }),
      ...(extra?.tone === undefined || extra.tone === '' ? {} : { tone: extra.tone }),
      ...(extra?.icon === undefined || extra.icon === '' ? {} : { icon: extra.icon }),
      ...(extra?.body === undefined ? {} : { body: extra.body }),
      ...(extra?.open === undefined ? {} : { open: extra.open }),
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
      for (index += 1; index < lines.length; index += 1) {
        const nextLine = lines[index] as string
        if (nextLine.trim() === '</details>') break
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
        const icon = callout[2]?.trim() || undefined
        const bodyText = callout[3] as string
        if (tone === 'toggle') push('toggle', bodyText)
        else {
          push('callout', bodyText, {
            ...(tone === 'note' ? {} : { tone }),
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
      case 'callout': {
        const tag = block.icon !== undefined && block.icon !== ''
          ? `${block.tone ?? 'note'}|${block.icon}`
          : (block.tone ?? 'note')
        return `> [!${tag}] ${block.text}`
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
