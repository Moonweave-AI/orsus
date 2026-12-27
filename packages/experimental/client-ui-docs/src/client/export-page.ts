/**
 * A page as a file other programs read: plain Markdown, or a standalone HTML document. The editor's own
 * `:::kind {json}` lines never reach the file.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/export-page
 */
import { parseBlockPayload, parseBlocks, parseInline, parseTable, tableHasHeader, type Block } from './markdown.ts'

/** Addresses that mean something outside Orsus: the web, and a file packed beside the page. */
const FOLLOWABLE = /^(?:https?:\/\/|assets\/)/iu

/** A link to another block's address, or its label alone when there is none to follow. */
function link(label: string, url: string): string {
  return FOLLOWABLE.test(url) ? `[${label.replace(/[[\]]/gu, ' ') || url}](${url.replace(/\)/g, '%29')})` : label
}

/** Inline references into Orsus read as their label; a bare page address reads as the page's title. */
function unlink(text: string, titleOf: (id: string) => string | undefined): string {
  return text
    .replace(/!?\[([^\]]*)\]\((?:(?:orsus|cantilune|dsh):\/\/|(?:mention|page|task|date|dsh-file):)[^)]*\)/gu, '$1')
    .replace(/(?:orsus|cantilune|dsh):\/\/[a-z_]+\/([^\s)\]"'<>?#]+)[^\s)\]"'<>]*/gu, (_all, id: string) => titleOf(id) ?? '')
}

const ASSET = /(?:orsus|cantilune|dsh):\/\/doc_asset\/([^\s)\]"'\\?#<>]+)/gu

/**
 * Ids of the uploaded files a page shows or links.
 * @param body - stored page text.
 * @returns the distinct ids.
 */
export function assetIds(body: string): readonly string[] {
  return [...new Set([...body.matchAll(ASSET)].map(match => match[1] as string))]
}

/**
 * A file name every system accepts, Windows included. Spaces and brackets also go, so a Markdown link can hold it.
 * @param name - wanted name.
 * @returns the safe name.
 */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*()[\]#%\u0000-\u001f]+/gu, '-')
    .replace(/\s+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^[. -]+|[. -]+$/gu, '')
    .slice(0, 120)
    .replace(/^[. -]+|[. -]+$/gu, '')
  return /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(cleaned) ? `_${cleaned}` : cleaned || 'file'
}

/** One uploaded file of an exported page. */
export interface ExportAsset {
  readonly id: string
  readonly name: string
  readonly dataUrl: string
}

/**
 * Point every uploaded file of a page at a path inside an `assets` folder.
 * @param body - stored page text.
 * @param assets - the files that could be read; a file not among them is left out of the export.
 * @returns the rewritten text and each file under its path.
 */
export function packAssets(body: string, assets: readonly ExportAsset[]): {
  readonly body: string
  readonly files: ReadonlyMap<string, ExportAsset>
} {
  const files = new Map<string, ExportAsset>()
  const paths = new Map<string, string>()
  const taken = new Set<string>()
  for (const asset of assets) {
    const name = safeFileName(asset.name)
    const dot = name.lastIndexOf('.')
    const [stem, end] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    let candidate = name
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${stem}-${n}${end}`
    taken.add(candidate.toLowerCase())
    paths.set(asset.id, `assets/${candidate}`)
    files.set(`assets/${candidate}`, asset)
  }
  return { body: body.replace(ASSET, (_all, id: string) => paths.get(id) ?? ''), files }
}

/**
 * The Markdown of a page without editor directives.
 * @param body - stored page text.
 * @param titleOf - title of a page or database by id.
 * @returns Markdown with blank lines between blocks and list items kept together.
 */
export function portableMarkdown(body: string, titleOf: (id: string) => string | undefined): string {
  const inner = (text: string): string => portableMarkdown(text, titleOf).trimEnd()
  const plainText = (text: string): string => unlink(text, titleOf)
  const numbers: number[] = []
  const parts = parseBlocks(body).map((block): { readonly list: boolean; readonly text: string } => {
    const data = <T extends Record<string, unknown>>(fallback: T): T => parseBlockPayload<T>(block.text, fallback)
    const depth = block.type === 'num' || block.type === 'bullet' || block.type === 'todo' ? block.indent ?? 0 : -1
    numbers.length = Math.min(numbers.length, depth + 1)
    if (depth >= 0) {
      numbers[depth] = block.type === 'num' ? (numbers[depth] ?? 0) + 1 : 0
      const mark = block.type === 'num' ? `${numbers[depth] ?? 1}.` : block.type === 'todo' ? `- [${block.checked === true ? 'x' : ' '}]` : '-'
      return { list: true, text: `${'    '.repeat(depth)}${mark} ${plainText(block.text)}` }
    }
    const plain = (text: string): { readonly list: boolean; readonly text: string } => ({ list: false, text })
    switch (block.type) {
      case 'h1': case 'h2': case 'h3': case 'h4': return plain(`${'#'.repeat(Number(block.type.slice(1)))} ${plainText(block.text)}`)
      case 'quote': return plain(`> ${plainText(block.text)}`)
      case 'callout': return plain(`> ${block.icon === undefined ? '' : `${block.icon} `}${inner(block.text).replaceAll('\n', '\n> ')}`)
      case 'divider': return plain('---')
      case 'code': return plain(`\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``)
      case 'toggle': return plain(`<details>\n<summary>${plainText(block.text)}</summary>\n\n${inner(block.body ?? '')}\n\n</details>`)
      case 'toggle_h1': case 'toggle_h2': case 'toggle_h3': {
        const held = data({ title: '', body: '' })
        return plain(`${'#'.repeat(Number(block.type.slice(-1)))} ${plainText(held.title)}\n\n${inner(held.body)}`.trimEnd())
      }
      case 'columns': return plain(data<{ cols: string[] }>({ cols: [] }).cols.map(inner).filter(Boolean).join('\n\n'))
      case 'tabs': return plain(data<{ tabs: { title: string; body: string }[] }>({ tabs: [] }).tabs
        .map(tab => `### ${plainText(tab.title)}\n\n${inner(tab.body)}`.trimEnd()).join('\n\n'))
      case 'synced': return plain(inner(data({ text: '' }).text))
      case 'math': return plain(`$$\n${data({ tex: '' }).tex}\n$$`)
      case 'mermaid': return plain(`\`\`\`mermaid\n${data({ code: '' }).code}\n\`\`\``)
      case 'ai_block': return plain(inner(data({ output: '' }).output))
      case 'image': {
        const held = data({ url: '', caption: '' })
        return plain(held.url === '' ? '' : `![${held.caption}](${held.url})`)
      }
      case 'video': case 'audio': case 'file': case 'bookmark': case 'embed': {
        const held = data({ url: '', title: '', name: '', caption: '' })
        return plain(link(held.title || held.name || held.caption || held.url, held.url))
      }
      case 'subpage': case 'page_link': {
        const held = data({ pageId: '', title: '' })
        return plain(titleOf(held.pageId) ?? held.title)
      }
      case 'inline_db': case 'linked_db': return plain(titleOf(data({ dbId: '' }).dbId) ?? '')
      case 'toc': case 'breadcrumbs': case 'button': return plain('')
      default: return plain(plainText(block.text))
    }
  }).filter(part => part.text !== '')
  const joined = parts.map((part, index) => `${index === 0 ? '' : part.list && parts[index - 1]?.list === true ? '\n' : '\n\n'}${part.text}`).join('')
  return joined === '' ? '' : `${joined}\n`
}

const escapeHtml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function inlineHtml(text: string): string {
  return parseInline(text).map((part) => {
    if (part.kind === 'math') return escapeHtml(`$${part.tex}$`)
    if (part.kind === 'text') {
      return escapeHtml(part.text)
        .replace(/\*\*([^*]+)\*\*/gu, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/gu, '<em>$1</em>')
        .replace(/~~([^~]+)~~/gu, '<del>$1</del>')
        .replace(/`([^`]+)`/gu, '<code>$1</code>')
    }
    return FOLLOWABLE.test(part.target) ? `<a href="${escapeHtml(part.target)}">${escapeHtml(part.label)}</a>` : escapeHtml(part.label)
  }).join('')
}

function listHtml(items: readonly Block[]): string {
  let html = ''
  const open: string[] = []
  for (const item of items) {
    const depth = item.indent ?? 0
    const tag = item.type === 'num' ? 'ol' : 'ul'
    while (open.length > depth + 1 || (open.length === depth + 1 && open[depth] !== tag)) html += `</li></${open.pop() ?? tag}>`
    if (open.length === depth + 1) html += '</li>'
    while (open.length <= depth) { open.push(tag); html += `<${tag}>` }
    const box = item.type === 'todo' ? `<input type="checkbox" disabled${item.checked === true ? ' checked' : ''}> ` : ''
    html += `<li>${box}${inlineHtml(item.text)}`
  }
  while (open.length > 0) html += `</li></${open.pop() ?? 'ul'}>`
  return html
}

function blocksHtml(markdown: string): string {
  const out: string[] = []
  let list: Block[] = []
  const flush = (): void => {
    if (list.length > 0) out.push(listHtml(list))
    list = []
  }
  for (const block of parseBlocks(markdown)) {
    if (block.type === 'bullet' || block.type === 'num' || block.type === 'todo') { list.push(block); continue }
    flush()
    switch (block.type) {
      case 'h1': case 'h2': case 'h3': case 'h4': out.push(`<${block.type}>${inlineHtml(block.text)}</${block.type}>`); break
      case 'quote': case 'callout': out.push(`<blockquote>${block.text.split('\n').map(inlineHtml).join('<br>')}</blockquote>`); break
      case 'divider': out.push('<hr>'); break
      case 'code': out.push(`<pre><code>${escapeHtml(block.text)}</code></pre>`); break
      case 'math': out.push(`<pre>${escapeHtml(parseBlockPayload<{ tex: string }>(block.text, { tex: '' }).tex)}</pre>`); break
      case 'toggle': out.push(`<details><summary>${inlineHtml(block.text)}</summary>${blocksHtml(block.body ?? '')}</details>`); break
      case 'table': {
        const rows = parseTable(block.text).map((row, index) => {
          const cell = index === 0 && tableHasHeader(block.text) ? 'th' : 'td'
          return `<tr>${row.map(value => `<${cell}>${inlineHtml(value)}</${cell}>`).join('')}</tr>`
        })
        out.push(`<table border="1">${rows.join('')}</table>`)
        break
      }
      case 'image': {
        const { url, caption } = parseBlockPayload<{ url: string; caption: string }>(block.text, { url: '', caption: '' })
        if (url !== '') out.push(`<figure><img src="${escapeHtml(url)}" alt="${escapeHtml(caption)}" style="max-width:100%"><figcaption>${escapeHtml(caption)}</figcaption></figure>`)
        break
      }
      default: out.push(`<p>${inlineHtml(block.text)}</p>`)
    }
  }
  flush()
  return out.join('\n')
}

/**
 * Put packed files into the HTML itself, so the document stands alone.
 * @param html - document whose links name `assets/` paths.
 * @param files - each file under its path.
 * @returns the document with data URLs.
 */
export function embedAssets(html: string, files: ReadonlyMap<string, ExportAsset>): string {
  let out = html
  for (const [path, asset] of files) {
    const at = escapeHtml(path)
    out = out.replaceAll(`src="${at}"`, () => `src="${asset.dataUrl}"`)
      .replaceAll(`href="${at}"`, () => `href="${asset.dataUrl}" download="${escapeHtml(path.slice('assets/'.length))}"`)
  }
  return out
}

/**
 * A standalone HTML document of a page.
 * @param title - page title.
 * @param body - stored page text.
 * @param titleOf - title of a page or database by id.
 * @returns the document.
 */
export function pageHtml(title: string, body: string, titleOf: (id: string) => string | undefined): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>\n${blocksHtml(portableMarkdown(body, titleOf))}\n</body></html>\n`
}
