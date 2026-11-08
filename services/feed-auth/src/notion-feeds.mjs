/** Authorized Notion page and database reads using the existing integration's Read Content capability. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const NOTION = 'https://api.notion.com/v1/'
const NOTION_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i
const MAX_CHILD_REQUESTS = 6
const BLOCK_LIMIT = 30
const MAX_TEXT = 8192

function textOf(parts) {
  return Array.isArray(parts) ? parts.map(part => typeof part?.plain_text === 'string' ? part.plain_text : '').join('') : ''
}

function pageItem(page) {
  if (!NOTION_ID.test(page?.id ?? '') || page.object !== 'page') throw invalidWorkspaceResponse()
  const properties = Object.values(page.properties ?? {})
  const title = textOf(properties.find(property => property?.type === 'title')?.title)
  return workspaceItem(page.id, title || '(Untitled page)', page.url, page.last_edited_time)
}

function requestedPage(itemId, actualId) {
  return typeof actualId === 'string' && itemId.replaceAll('-', '').toLowerCase() === actualId.replaceAll('-', '').toLowerCase()
}

async function notionDetail(request, id) {
  if (!NOTION_ID.test(id)) throw new Response(null, { status: 400 })
  const page = await request(new URL(NOTION + 'pages/' + id))
  if (!requestedPage(id, page.id)) throw invalidWorkspaceResponse()
  const item = { ...pageItem(page), id }
  if (page.in_trash || page.archived) throw new Response(null, { status: 404 })
  const lines = []
  let requests = 0
  let size = 0
  let truncated = false
  async function readChildren(blockId, depth) {
    let cursor
    const seen = new Set()
    do {
      if (++requests > MAX_CHILD_REQUESTS || size >= MAX_TEXT || depth > 3) {
        truncated = true
        return
      }
      const result = await request(workspaceUrl(NOTION + 'blocks/' + blockId + '/children', {
        page_size: String(BLOCK_LIMIT), ...(cursor && { start_cursor: cursor }),
      }))
      const blocks = workspaceRows(result.results, BLOCK_LIMIT)
      for (const block of blocks) {
        const data = block?.[block.type]
        if (!data || typeof data !== 'object') throw invalidWorkspaceResponse()
        const value = textOf(data.rich_text) || (block.type === 'table_row' && Array.isArray(data.cells)
          ? data.cells.map(textOf).join(' | ') : '')
        if (value) {
          lines.push(value)
          size += value.length + 1
          if (size >= MAX_TEXT) {
            truncated = true
            return
          }
        }
        if (block.type === 'child_page' || block.type === 'child_database' || block.type === 'link_to_page') {
          if (typeof data.title === 'string' && data.title.trim()) {
            lines.push(data.title)
            size += data.title.length + 1
          }
        } else if (block.has_children === true) {
          if (!NOTION_ID.test(block.id ?? '')) throw invalidWorkspaceResponse()
          await readChildren(block.id, depth + 1)
        } else if (!value && ['image', 'video', 'audio', 'file', 'pdf', 'embed', 'unsupported', 'equation'].includes(block.type)) {
          truncated = true
        }
      }
      if (result.has_more !== true) return
      cursor = result.next_cursor
      if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || seen.has(cursor)) throw invalidWorkspaceResponse()
      seen.add(cursor)
    } while (cursor)
  }
  await readChildren(page.id, 0)
  const body = lines.join('\n').trim()
  if (body) item.content = { text: body.slice(0, MAX_TEXT), format: 'text', ...(truncated && { truncated: true }) }
  return [item]
}

async function dataSourcePages(request, id) {
  if (!NOTION_ID.test(id)) throw new Response(null, { status: 400 })
  const options = { page_size: 30, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] }
  const query = source => request(new URL(NOTION + 'data_sources/' + source + '/query'), options)
  try {
    return workspaceRows((await query(id)).results).map(pageItem)
  } catch (error) {
    if (!(error instanceof Response) || error.status !== 404) throw error
  }
  // Older saved selectors refer to the parent database.
  const database = await request(new URL(NOTION + 'databases/' + id))
  const sources = workspaceRows(database.data_sources, 2)
  if (sources.length !== 1 || !NOTION_ID.test(sources[0]?.id ?? '')) throw new Response(null, { status: 409 })
  return workspaceRows((await query(sources[0].id)).results).map(pageItem)
}

/**
 * Read selected data-source rows, search shared page titles, or read one shared page.
 * @param {'read'|'search'|'detail'} operation - Requested operation.
 * @param {string} value - Data-source ID, query text, or page ID.
 * @param {string} token - Existing Notion integration grant.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Notion items.
 */
export async function readNotion(operation, value, token, fetcher) {
  const request = workspaceRequest(token, fetcher, { 'notion-version': '2025-09-03' })
  if (operation === 'read') return dataSourcePages(request, value)
  if (operation === 'detail') return notionDetail(request, value)
  const response = await request(new URL(NOTION + 'search'), {
    query: value, page_size: 30, filter: { property: 'object', value: 'page' },
    sort: { direction: 'descending', timestamp: 'last_edited_time' },
  })
  return workspaceRows(response.results).filter(page => page?.archived !== true && page?.in_trash !== true).map(pageItem)
}
