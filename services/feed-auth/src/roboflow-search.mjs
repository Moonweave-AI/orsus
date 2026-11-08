/** Read-only search of public Roboflow Universe projects through its official MCP server. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'

const ENDPOINT = 'https://mcp.roboflow.com/mcp'
const TOOL = 'universe_search'
const LIMIT = 20

async function searchTool(client, validator, options) {
  let cursor
  const seen = new Set()
  for (let page = 0; page < 3; page++) {
    const listing = await client.listTools(cursor ? { cursor } : undefined, options)
    const tools = listing.tools.filter(tool => tool.name === TOOL)
    if (tools.length) {
      const tool = tools[0]
      if (tools.length !== 1 || tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true
        || tool.inputSchema?.properties?.query?.type !== 'string') throw new Response(null, { status: 403 })
      return validator.getValidator(tool.inputSchema)
    }
    cursor = listing.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw new Response(null, { status: 403 })
}

function searchRows(result) {
  if (result.isError) throw new Response(null, { status: 502 })
  let payload = result.structuredContent
  if (payload === undefined && result.content.length === 1 && result.content[0].type === 'text') {
    payload = JSON.parse(result.content[0].text)
  }
  const rows = Array.isArray(payload) ? payload : payload?.results
  if (!Array.isArray(rows)) throw new Response(null, { status: 502 })
  const items = new Map()
  for (const row of rows.slice(0, LIMIT)) {
    const link = typeof row?.url === 'string' && URL.parse(row.url)
    if (!link || link.origin !== 'https://universe.roboflow.com' || link.username || link.password
      || !/^\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+(?:\/(?:dataset|model)(?:\/[0-9]+)?)?\/?$/.test(link.pathname)
      || typeof row.name !== 'string' || !row.name.trim()) throw new Response(null, { status: 502 })
    const id = link.pathname.replace(/\/$/, '')
    const summary = typeof row.description === 'string' && row.description.trim() ? row.description.trim().slice(0, 8192) : undefined
    if (!items.has(id)) items.set(id, { id, title: row.name.trim().slice(0, 512), url: link.origin + id, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/**
 * Confirm the authorized token can discover the official read-only search.
 * @param {string} token - Roboflow access token.
 * @param {typeof fetch} fetcher - Guarded broker fetcher.
 * @returns {Promise<void>} After tool and query schema verification.
 */
export async function assertRoboflowSearch(token, fetcher) {
  await withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const validate = await searchTool(client, validator, options)
    if (!validate({ query: 'sample', limit: LIMIT }).valid) throw new Response(null, { status: 403 })
  })
}

/**
 * Search public Universe datasets and models in provider order.
 * @param {string} query - Bounded search query.
 * @param {string} token - Roboflow access token.
 * @param {typeof fetch} fetcher - Guarded broker fetcher.
 * @returns {Promise<object[]>} Public results with catalog descriptions.
 */
export function searchRoboflow(query, token, fetcher) {
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const validate = await searchTool(client, validator, options)
    const args = { query, limit: LIMIT }
    if (!validate(args).valid) throw new Response(null, { status: 400 })
    return searchRows(await client.callTool({ name: TOOL, arguments: args }, undefined, options))
  })
}
