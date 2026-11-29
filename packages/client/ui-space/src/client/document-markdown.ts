/** Markdown export from authored document blocks; the ledger text projection is intended for search. */
import type { SpaceBlock } from './store.ts'
import { serializeMarkdownTable } from './markdown-table.ts'

function assertNever(block: never): never { throw new Error(`Unsupported document block: ${String(block)}`) }
function link(label: string, uri: string, image = false): string {
  return `${image ? '!' : ''}[${label.replace(/[\\[\]]/g, '\\$&')}](<${uri.replaceAll('>', '%3E')}>)`
}
function fence(text: string, language: string): string {
  const length = Math.max(3, ...[...text.matchAll(/`+/g)].map(match => match[0].length + 1))
  const marker = '`'.repeat(length)
  return `${marker}${language}\n${text}\n${marker}`
}
function blockMarkdown(block: SpaceBlock): string {
  switch (block.type) {
    case 'paragraph': return block.text
    case 'heading': return `${'#'.repeat(block.level)} ${block.text}`
    case 'list': return `${'    '.repeat(block.indent ?? 0)}${block.ordered ? '1.' : '-'} ${block.text}`
    case 'todo': return `${'    '.repeat(block.indent ?? 0)}- [${block.checked ? 'x' : ' '}] ${block.text}`
    case 'code': return fence(block.text, block.language ?? '')
    case 'equation': return `$$\n${block.text}\n$$`
    case 'table': return serializeMarkdownTable(block.rows)
    case 'divider': return '---'
    case 'quote': return block.text.split('\n').map(line => line === '' ? '>' : `> ${line}`).join('\n')
    case 'databaseView': return `[[${block.databasePageId}]]`
    case 'callout': return [block.text, documentMarkdown(block.children ?? [])].filter(Boolean)
      .join('\n\n').split('\n').map(line => line === '' ? '>' : `> ${line}`).join('\n')
    case 'toggle': return [block.text, documentMarkdown(block.children ?? [])].filter(Boolean).join('\n\n')
    case 'columns': return `${block.left}\n\n${block.right}`
    case 'image': return link(block.title, block.uri, true)
    case 'file':
    case 'bookmark': return link(block.title, block.uri)
    case 'linkedContent': return link(block.label, block.url)
    case 'video': return block.uri
    case 'reference': return `[[${block.pageId}]]`
    case 'synced': return `[[${block.sourcePageId}#${block.blockId}]]`
    case 'agentEmbed': return `[[${block.agentId}]]`
    case 'diagram': return fence(block.source, block.format)
    case 'button': return block.label
    default: return assertNever(block)
  }
}

/**
 * Serialize the stored block structure rather than its search-text projection.
 * @param blocks - Exact authorized revision or current local draft blocks; explicit empty blocks retain blank lines.
 * @returns Markdown with paragraph separators, nested list indentation, literal code and complete table/quote syntax.
 */
export function documentMarkdown(blocks: readonly SpaceBlock[]): string {
  return blocks.map((block, index) => {
    const previous = blocks[index - 1]
    const list = block.type === 'list' || block.type === 'todo'
    const adjacentList = list && (previous?.type === 'list' || previous?.type === 'todo')
    return `${index === 0 ? '' : adjacentList ? '\n' : '\n\n'}${blockMarkdown(block)}`
  }).join('')
}
