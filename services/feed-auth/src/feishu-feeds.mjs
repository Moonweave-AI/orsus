/** Selected Feishu documents and comments through its official read-only MCP endpoint. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'
import { invalidWorkspaceResponse, workspaceItem, workspaceRows } from './workspace-request.mjs'

const ENDPOINT = 'https://mcp.feishu.cn/mcp'
const COMMENTS = 'get-comments'
const DOCUMENT = 'fetch-doc'
const MAX_DOCUMENT = 8192
const AUTHOR = /^ou_[A-Za-z0-9_-]{8,96}$/

/**
 * Validate an exact Feishu document and optional comment author.
 * @param {string} flow - Requested feed flow.
 * @param {unknown} resource - Document link and author selection.
 * @returns {{document: URL, author?: string}} Exact selection.
 */
export function feishuSelector(flow, resource) {
  const [link, author, extra] = typeof resource === 'string' ? resource.split('|') : []
  const document = link && URL.parse(link)
  if (!(flow === 'F2' && author === undefined || flow === 'F5' && AUTHOR.test(author ?? '')) || !document || extra !== undefined
    || document.protocol !== 'https:' || !document.hostname.endsWith('.feishu.cn')
    || document.port || document.username || document.password || document.search || document.hash
    || !(flow === 'F2' ? /^\/docx\/[A-Za-z0-9]{8,96}\/?$/ : /^\/(?:docx|doc|wiki)\/[A-Za-z0-9]{8,96}\/?$/).test(document.pathname)) {
    throw new Response(null, { status: 400 })
  }
  if (flow === 'F2') document.pathname = document.pathname.replace(/\/$/, '')
  return { document, author }
}

async function toolOf(client, options, name, key) {
  const seen = new Set()
  let cursor
  for (let page = 0; page < 3; page++) {
    const result = await client.listTools(cursor ? { cursor } : undefined, options)
    const tools = result.tools.filter(tool => tool.name === name)
    if (tools.length) {
      const tool = tools[0]
      if (tools.length !== 1 || tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true
        || tool.inputSchema?.properties?.[key]?.type !== 'string') throw new Response(null, { status: 403 })
      return tool
    }
    cursor = result.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw new Response(null, { status: 403 })
}

function responseComments(result) {
  if (result.isError) throw invalidWorkspaceResponse()
  let payload = result.structuredContent
  if (payload === undefined && result.content.length === 1 && result.content[0].type === 'text') {
    payload = JSON.parse(result.content[0].text)
  }
  const data = payload?.data ?? payload
  return workspaceRows(Array.isArray(data) ? data : data?.items ?? data?.comments)
}

function commentText(comment) {
  if (typeof comment.text === 'string') return comment.text
  if (!Array.isArray(comment.content?.elements)) return undefined
  return comment.content.elements.map(element => element?.text_run?.text ?? '').join('')
}

/**
 * Check that the connected Feishu grant can discover the official comment reader.
 * @param {string} token - Broker-held bearer token.
 * @param {typeof fetch} fetcher - Guarded broker fetch.
 * @returns {Promise<void>} After discovery.
 */
export async function assertFeishuTools(token, fetcher) {
  await withMcpFeedClient(ENDPOINT, token, fetcher, async (client, _, options) => { await toolOf(client, options, COMMENTS, 'docID') })
}

/** Read a bounded latest text snapshot of one exact Feishu Docx document.
 * @param {URL} document - Selected direct Feishu Docx link.
 * @param {string} token - Broker-held bearer token.
 * @param {typeof fetch} fetcher - Guarded broker fetch.
 * @returns {Promise<object[]>} Snapshot with stable identity for unchanged text.
 */
export function readFeishuDocument(document, token, fetcher) {
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const tool = await toolOf(client, options, DOCUMENT, 'doc_id')
    const args = { doc_id: document.href, limit: MAX_DOCUMENT }
    if (!validator.getValidator(tool.inputSchema)(args).valid) throw new Response(null, { status: 403 })
    const result = await client.callTool({ name: DOCUMENT, arguments: args }, undefined, options)
    if (result.isError) throw invalidWorkspaceResponse()
    const tokenId = document.pathname.split('/')[2]
    let payload = result.structuredContent
    if (payload === undefined && result.content.length === 1 && result.content[0].type === 'text') {
      const text = result.content[0].text
      payload = text.trimStart().startsWith('{') ? JSON.parse(text) : { title: tokenId, markdown: text }
    }
    const { title, markdown, doc_id: id, has_more: more } = payload ?? {}
    if (typeof title !== 'string' || !title.trim() || typeof markdown !== 'string' || (id !== undefined && id !== tokenId)) {
      throw invalidWorkspaceResponse()
    }
    const encoder = new TextEncoder()
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([document.href, title, markdown])))
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    const bytes = encoder.encode(markdown)
    const body = bytes.length <= MAX_DOCUMENT ? markdown : new TextDecoder().decode(bytes.subarray(0, MAX_DOCUMENT), { stream: true })
    const item = workspaceItem(`feishu-doc:${hash}`, title, document.href, undefined, body)
    if (item.content && (more === true || bytes.length > MAX_DOCUMENT || markdown.length >= MAX_DOCUMENT)) item.content.truncated = true
    return [item]
  })
}

/**
 * Read exact-author comments from a selected authorized document.
 * @param {{document: URL, author: string}} selection - Exact owner selection.
 * @param {string} token - Broker-held bearer token.
 * @param {typeof fetch} fetcher - Guarded broker fetch.
 * @returns {Promise<object[]>} Bounded comment items.
 */
export function readFeishuComments({ document, author }, token, fetcher) {
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const tool = await toolOf(client, options, COMMENTS, 'docID')
    const args = { docID: document.href }
    if (!validator.getValidator(tool.inputSchema)(args).valid) throw new Response(null, { status: 403 })
    const rows = responseComments(await client.callTool({ name: COMMENTS, arguments: args }, undefined, options))
    const items = []
    for (const row of rows) {
      const replies = row?.reply_list?.replies ?? []
      for (const comment of [row, ...workspaceRows(replies)]) {
        if ((comment?.user_id ?? comment?.author?.open_id) !== author) continue
        const text = commentText(comment)
        const id = comment.reply_id ?? comment.comment_id
        if (typeof text !== 'string' || !text.trim() || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(id)) continue
        const created = Number(comment.create_time)
        const publishedAt = Number.isSafeInteger(created) && created > 0 && created < 8.64e12
          ? new Date(created < 100_000_000_000 ? created * 1000 : created).toISOString() : undefined
        items.push(workspaceItem(id, text, document.href, publishedAt, text))
      }
    }
    return [...new Map(items.map(item => [item.id, item])).values()]
      .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)).slice(0, 30)
  })
}
