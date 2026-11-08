/** Current-user watches and exact page version authors from Atlassian Rovo MCP. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'
import { invalidWorkspaceResponse, workspaceItem, workspaceRows } from './workspace-request.mjs'

const ENDPOINT = 'https://mcp.atlassian.com/v2/mcp?tools=all'
const WATCHES = 'searchConfluence'
const VERSIONS = 'listConfluenceContentVersions'
const CLOUD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const PAGE = /^[1-9][0-9]{0,19}$/
const ACCOUNT = /^[A-Za-z0-9:_-]{8,128}$/

/** Validate a site or site/page/author selection before token use.
 * @param {string} flow - Feed flow.
 * @param {unknown} resource - Caller selection.
 * @returns {{cloudId: string, pageId?: string, author?: string}} Exact selection.
 */
export function confluenceSelector(flow, resource) {
  const [cloudId, pageId, author, extra] = typeof resource === 'string' && resource.length <= 188 ? resource.split('/') : []
  if (CLOUD.test(cloudId ?? '') && extra === undefined) {
    if (flow === 'F2' && pageId === undefined) return { cloudId }
    if (flow === 'F5' && PAGE.test(pageId ?? '') && ACCOUNT.test(author ?? '')) return { cloudId, pageId, author }
  }
  throw new Response(null, { status: 400 })
}

async function toolsOf(client, options, needed, minimum = needed.length) {
  const found = new Map()
  const seen = new Set()
  let cursor
  for (let page = 0; page < 6; page++) {
    const result = await client.listTools(cursor ? { cursor } : undefined, options)
    for (const tool of result.tools) {
      if (!needed.includes(tool.name)) continue
      if (found.has(tool.name) || tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) {
        throw new Response(null, { status: 403 })
      }
      found.set(tool.name, tool)
    }
    if (found.size >= minimum) return found
    cursor = result.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw new Response(null, { status: 403 })
}

function assign(args, schema, keys, value) {
  const field = keys.find(key => Object.hasOwn(schema, key))
  if (!field) throw new Response(null, { status: 403 })
  const property = schema[field]
  if (property?.type === 'integer' || property?.type === 'number') {
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 1) throw new Response(null, { status: 400 })
    args[field] = number
  } else {
    args[field] = value
  }
}

function resultOf(result) {
  if (result.isError) throw invalidWorkspaceResponse()
  let value = result.structuredContent
  if (value === undefined && result.content.length === 1 && result.content[0].type === 'text') {
    value = JSON.parse(result.content[0].text)
  }
  const body = value?.data ?? value
  if (!body || typeof body !== 'object') throw invalidWorkspaceResponse()
  return body
}

function confluenceLink(value, base) {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value, typeof base === 'string' ? base : undefined)
  if (url?.protocol === 'https:' && url.hostname.endsWith('.atlassian.net') && !url.username && !url.password && !url.port) return url.href
}

function watchedItems(body) {
  const base = body._links?.base
  return workspaceRows(body.results).map(row => {
    const page = row.content
    if (!PAGE.test(page?.id ?? '') || page.type !== 'page') throw invalidWorkspaceResponse()
    const item = workspaceItem(String(page.id), page.title, confluenceLink(row.url ?? page._links?.webui, base), row.lastModified)
    if (typeof row.excerpt === 'string' && row.excerpt.trim()) item.summary = row.excerpt.replace(/<[^>]*>/g, '').trim().slice(0, 8192)
    return item
  })
}

function authoredVersions(body, pageId, author) {
  if (body.pageId !== undefined && String(body.pageId) !== pageId) throw invalidWorkspaceResponse()
  return workspaceRows(body.results ?? body.versions).filter(row => (row?.authorId ?? row?.by?.accountId) === author).map(row => {
    if (!Number.isSafeInteger(row.number) || row.number < 1) throw invalidWorkspaceResponse()
    const message = typeof row.message === 'string' ? row.message.trim() : ''
    return workspaceItem(pageId + ':' + row.number, message || `Confluence page ${pageId} · version ${row.number}`,
      confluenceLink(row._links?.webui, body._links?.base), row.createdAt ?? row.when, message)
  })
}

/**
 * Verify the connected Atlassian user can discover at least one allowed read tool.
 * @param {string} token - OAuth grant.
 * @param {typeof fetch} fetcher - Guarded broker fetch.
 * @returns {Promise<void>} After tool discovery.
 */
export async function assertConfluenceTools(token, fetcher) {
  await withMcpFeedClient(ENDPOINT, token, fetcher, async (client, _, options) => {
    await toolsOf(client, options, [WATCHES, VERSIONS], 1)
  })
}

/**
 * Search pages or read watches or selected versions in the authorized cloud.
 * @param {string} flow - Feed flow.
 * @param {{cloudId: string, pageId?: string, author?: string}} selection - Exact site/resource selection.
 * @param {string} token - Existing read-only OAuth token.
 * @param {typeof fetch} fetcher - Guarded broker fetch.
 * @param {string} [query] - A bounded page query for the exact cloud, or omitted for collection.
 * @returns {Promise<object[]>} Authorized Confluence activity.
 */
export function readConfluence(flow, { cloudId, pageId, author }, token, fetcher, query) {
  const name = flow === 'F2' ? WATCHES : VERSIONS
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const tool = (await toolsOf(client, options, [name])).get(name)
    const schema = tool.inputSchema.properties ?? {}
    const args = {}
    assign(args, schema, ['cloudId', 'cloud_id'], cloudId)
    if (flow === 'F2') {
      const cql = query === undefined ? 'type = page AND watcher = currentUser() ORDER BY lastmodified DESC'
        : `type = page AND text ~ ${JSON.stringify(query)}`
      assign(args, schema, ['cql'], cql)
    } else {
      assign(args, schema, ['contentId', 'pageId'], pageId)
      if (Object.hasOwn(schema, 'contentType')) args.contentType = 'page'
    }
    if (Object.hasOwn(schema, 'limit')) args.limit = 25
    if (!validator.getValidator(tool.inputSchema)(args).valid) throw new Response(null, { status: 403 })
    const body = resultOf(await client.callTool({ name, arguments: args }, undefined, options))
    if (query !== undefined && body.cloudId !== undefined && body.cloudId !== cloudId) throw invalidWorkspaceResponse()
    return flow === 'F2' ? watchedItems(body) : authoredVersions(body, pageId, author)
  })
}
