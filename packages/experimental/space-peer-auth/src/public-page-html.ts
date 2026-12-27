/**
 * The body of a published page as inert HTML. The Docs editor stores one block per line (`client-ui-docs`
 * `src/client/markdown.ts` writes that format); this reader keeps the names and text of those blocks and drops every id
 * of a page, person, task, database, or file, because the visitor has no account.
 */

/** Words the renderer adds to a page. */
export interface PublicPageWords {
  /** Stands for a bare reference to something inside the Space. */
  readonly reference: string
  /** Stands for an embedded database, which a public link does not open. */
  readonly database: string
}

/** Blocks nested deeper than this are written as plain lines, so a crafted page cannot exhaust the call stack. */
const MAX_DEPTH = 6

// A part never contains its own opening mark, and a target has a length limit: matching stays linear in the page size.
const INLINE = new RegExp([
  '`([^`\\n]+)`',
  '\\[\\[([^[\\]|]+)(?:\\|([^[\\]]*))?\\]\\]',
  '\\[([^[\\]]*)\\]\\(([^)\\s]{1,2048})\\)',
  '((?:orsus|cantilune|dsh):\\/\\/[^\\s)\\]}"\'`,;]+)',
  '\\*\\*([^*\\n]+)\\*\\*',
  '~~([^~\\n]+)~~',
  '\\*([^*\\n]+)\\*',
].join('|'), 'gu')

/**
 * Escape text for HTML content and double-quoted attributes.
 * @param text - untrusted text.
 * @returns the escaped text.
 */
export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** A link to the web, or only its label when the target is an address inside Orsus or another scheme. */
function linkHtml(labelHtml: string, target: string): string {
  const url = URL.parse(target)
  if (url === null || !['http:', 'https:', 'mailto:'].includes(url.protocol)) return labelHtml
  return `<a href="${escapeHtml(url.href)}" rel="nofollow noopener noreferrer">${labelHtml || escapeHtml(url.href)}</a>`
}

function inlineHtml(text: string, words: PublicPageWords): string {
  let html = ''
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const [whole, code, wiki, alias, label, target, reference, strong, strike, emphasis] = match
    html += escapeHtml(text.slice(last, match.index))
    if (code !== undefined) html += `<code>${escapeHtml(code)}</code>`
    else if (wiki !== undefined) html += escapeHtml((alias ?? wiki).trim())
    else if (target !== undefined) html += linkHtml(inlineHtml(String(label), words), target)
    else if (reference !== undefined) html += escapeHtml(words.reference)
    else if (strong !== undefined) html += `<strong>${inlineHtml(strong, words)}</strong>`
    else if (strike !== undefined) html += `<s>${inlineHtml(strike, words)}</s>`
    else html += `<em>${inlineHtml(String(emphasis), words)}</em>`
    last = match.index + whole.length
  }
  return html + escapeHtml(text.slice(last))
}

function payloadOf(json: string): Readonly<Record<string, unknown>> {
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch (_damaged: unknown) { return {} }
  return typeof parsed === 'object' && parsed !== null ? { ...parsed } : {}
}

const textOf = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

function detailsHtml(summaryHtml: string, body: string, open: boolean, words: PublicPageWords, depth: number): string {
  if (body.trim() === '') return `<p>${summaryHtml}</p>`
  return `<details${open ? ' open' : ''}><summary>${summaryHtml}</summary>${blocksHtml(body, words, depth + 1)}</details>`
}

/** One `:::kind {json}` line. `undefined` leaves an unknown kind to be written as the text it is, as the editor does. */
function directiveHtml(kind: string, json: string, words: PublicPageWords, depth: number): string | undefined {
  const payload = payloadOf(json)
  const field = (name: string): string => textOf(payload[name])
  switch (kind) {
    case 'subpage': case 'page_link':
      return `<p>${escapeHtml(field('title'))}</p>`
    case 'image': case 'video': case 'audio': case 'embed': case 'file': case 'bookmark': {
      const label = escapeHtml(field('caption') || field('title') || field('name'))
      const description = field('description')
      return `<p>${linkHtml(label, field('url'))}${description === '' ? '' : `<br>${escapeHtml(description)}`}</p>`
    }
    case 'math': return `<pre>${escapeHtml(field('tex'))}</pre>`
    case 'mermaid': return `<pre>${escapeHtml(field('code'))}</pre>`
    case 'inline_db': case 'linked_db': return `<p><em>${escapeHtml(words.database)}</em></p>`
    case 'synced': return blocksHtml(field('text'), words, depth + 1)
    case 'columns': return Array.isArray(payload['cols'])
      ? payload['cols'].map((column: unknown) => blocksHtml(textOf(column), words, depth + 1)).join('') : ''
    case 'tabs': return Array.isArray(payload['tabs'])
      ? payload['tabs'].map((tab: unknown) => {
        const { title, body } = { title: undefined, body: undefined, ...typeof tab === 'object' ? tab : {} }
        return `<p><strong>${escapeHtml(textOf(title))}</strong></p>${blocksHtml(textOf(body), words, depth + 1)}`
      }).join('') : ''
    case 'toggle_h1': case 'toggle_h2': case 'toggle_h3':
      return detailsHtml(`<strong>${inlineHtml(field('title'), words)}</strong>`, field('body'), payload['open'] !== false, words, depth)
    // Controls and an unsaved draft of an agent: nothing of the document's own text.
    case 'toc': case 'breadcrumbs': case 'button': case 'ai_block': return ''
    default: return undefined
  }
}

function tableHtml(rows: readonly string[], header: boolean, words: PublicPageWords): string {
  const written = rows.filter(row => !(/^[\s:|-]+$/.test(row) && row.includes('-'))).map((row, index) => {
    const tag = header && index === 0 ? 'th' : 'td'
    return `<tr>${row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/)
      .map(cell => `<${tag}>${inlineHtml(cell.trim().replaceAll('\\|', '|'), words)}</${tag}>`).join('')}</tr>`
  })
  return `<table>${written.join('')}</table>`
}

/**
 * Write a page body as HTML that holds no script, no style, no image request, and no internal id.
 * @param text - stored text of the published revision.
 * @param words - words in the visitor's language.
 * @param depth - how many blocks enclose this text.
 * @returns HTML for the inside of `<main>`; every character of `text` in it is escaped.
 */
export function blocksHtml(text: string, words: PublicPageWords, depth = 0): string {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  if (depth > MAX_DEPTH) return `<p>${lines.map(line => inlineHtml(line, words)).join('<br>')}</p>`
  const inline = (value: string): string => value.split('<br/>').map(line => inlineHtml(line, words)).join('<br>')
  const html: string[] = []
  const lists: ('ul' | 'ol')[] = []
  /** Close lists deeper than `depth`, then open or change the list at it; no tag closes all. */
  const inList = (next: 'ul' | 'ol' | undefined, at = 0): void => {
    const keep = next === undefined ? 0 : at + 1
    while (lists.length > keep || (lists.length === keep && lists[at] !== next && keep > 0)) {
      html.push(`</${String(lists.pop())}>${lists.length > 0 ? '</li>' : ''}`)
    }
    if (next === undefined || lists.length === keep) return
    // A deeper list goes inside the item above it.
    if (lists.length > 0) html.push(String(html.pop()).replace(/<\/li>$/, ''))
    html.push(`<${next}>`)
    lists.push(next)
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = String(lines[index]).trimEnd()
    const trimmed = line.trim()
    const takeWhile = (inside: (next: string) => boolean): string[] => {
      const start = index + 1
      while (index + 1 < lines.length && inside(String(lines[index + 1]))) index += 1
      return lines.slice(start, index + 1)
    }
    if (trimmed === '' || trimmed === '\u200B') continue
    const item = /^([ \t]*)(?:([-*])|(\d+)\.) (?:\[([ xX])\] ?)?(.*)$/.exec(line)
    if (item !== null) {
      // Two spaces or a tab per level, at most one level below the item above.
      const level = Math.min(lists.length, 6, Math.floor(String(item[1]).replaceAll('\t', '  ').length / 2))
      inList(item[2] === undefined ? 'ol' : 'ul', level)
      const box = item[4] === undefined ? '' : item[4] === ' ' ? '☐ ' : '☑ '
      html.push(`<li${item[3] === undefined ? '' : ` value="${item[3]}"`}>${box}${inline(String(item[5]))}</li>`)
      continue
    }
    inList(undefined)
    if (line.startsWith('```') || trimmed === '$$') {
      const fence = line.startsWith('```') ? '```' : '$$'
      html.push(`<pre>${escapeHtml(takeWhile(next => !next.trimEnd().startsWith(fence)).join('\n'))}</pre>`)
      index += 1
      continue
    }
    const directive = /^:::([a-z0-9_]+)(?: (.*))?$/.exec(trimmed)
    const written = directive === null ? undefined : directiveHtml(String(directive[1]), directive[2] ?? '{}', words, depth)
    if (written !== undefined) { html.push(written); continue }
    if (/^<details(?:\s+open)?>$/.test(trimmed)) {
      // A toggle inside this one closes itself first.
      let nested = 0
      const body = takeWhile((next) => {
        if (/^<details(?:\s+open)?>$/.test(next.trim())) nested += 1
        else if (next.trim() === '</details>') {
          if (nested === 0) return false
          nested -= 1
        }
        return true
      })
      index += 1
      const summary = /^<summary>(.*)<\/summary>$/.exec((body[0] ?? '').trim())
      html.push(detailsHtml(inline(summary?.[1] ?? ''), body.slice(summary === null ? 0 : 1).join('\n'), trimmed.includes('open'), words, depth))
      continue
    }
    const noHeader = trimmed === '<!-- table-no-header -->'
    if (noHeader || line.startsWith('|')) {
      const rows = takeWhile(next => next.startsWith('|'))
      html.push(tableHtml(noHeader ? rows : [line, ...rows], !noHeader, words))
      continue
    }
    const heading = /^(#{1,4}) (.*)$/.exec(line)
    const quote = /^> ?(?:\[!(\w+)(?:@[\w-]+)?(?:\|([^\]]+))?\] ?)?(.*)$/.exec(line)
    const toggle = /^<details(?:\s+open)?><summary>(.*)<\/summary><\/details>$/.exec(trimmed)
    const image = /^!(\[[^\]]*\]\([^)\s]+\))$/.exec(trimmed)
    if (/^(?:---|\*\*\*)$/.test(trimmed)) html.push('<hr>')
    // The page title is the only first-level heading.
    else if (heading !== null) {
      const level = String(heading[1]).length + 1
      html.push(`<h${level}>${inline(String(heading[2]))}</h${level}>`)
    }
    else if (quote !== null && quote[1]?.toLowerCase() !== 'toggle') {
      // A callout icon is an emoji or the name of an editor glyph; only the emoji means something here.
      const icon = quote[2] !== undefined && !/^[\w\s-]+$/.test(quote[2]) ? `${escapeHtml(quote[2].trim())} ` : ''
      html.push(`<blockquote>${icon}${inline(String(quote[3]))}</blockquote>`)
    } else html.push(`<p>${inline(quote?.[3] ?? toggle?.[1] ?? image?.[1] ?? line)}</p>`)
  }
  inList(undefined)
  return html.join('\n').replaceAll('<p></p>', '')
}
