/** Bounded ClickUp task activity through the official read-only MCP tools. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'
import { invalidWorkspaceResponse, workspaceItem, workspaceRows } from './workspace-request.mjs'

const ENDPOINT = 'https://mcp.clickup.com/mcp'
const TOOLS = new Set(['clickup_filter_tasks', 'clickup_get_task', 'clickup_get_task_comments', 'clickup_get_user'])
const ID = /^[A-Za-z0-9_-]{1,64}$/
const NUMBER = /^[1-9][0-9]{0,19}$/

function fail(status) {
  return new Response(null, { status })
}

function identifier(value) {
  return typeof value === 'string' && ID.test(value) ? value
    : Number.isSafeInteger(value) && value > 0 ? String(value) : undefined
}

/** Validate the selected workspace and List, or workspace, task and author.
 * @param {string} flow - Requested feed flow.
 * @param {unknown} resource - Caller-selected resource.
 * @returns {{workspace: string, object: string, author?: string}} Validated selector.
 */
export function clickupSelector(flow, resource) {
  if (typeof resource !== 'string' || resource.length > 110) throw fail(400)
  const [workspace, object, author, extra] = resource.split('/')
  if (!NUMBER.test(workspace) || extra !== undefined) throw fail(400)
  if ((flow === 'F2' || flow === 'F3') && NUMBER.test(object ?? '') && author === undefined) return { workspace, object }
  if (flow === 'F5' && ID.test(object ?? '') && NUMBER.test(author ?? '')) return { workspace, object, author }
  throw fail(400)
}

async function discoverTools(client, options, needed) {
  const tools = new Map()
  const seen = new Set()
  let cursor
  for (let page = 0; page < 4; page++) {
    const listing = await client.listTools(cursor ? { cursor } : undefined, options)
    for (const tool of listing.tools) {
      if (!needed.has(tool.name)) continue
      if (tools.has(tool.name) || tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) throw fail(403)
      tools.set(tool.name, tool)
    }
    if (tools.size === needed.size) return tools
    cursor = listing.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw fail(403)
}

function scalar(schema, id) {
  if (schema?.type === 'integer' || schema?.type === 'number') {
    const number = Number(id)
    if (!Number.isSafeInteger(number) || number < 1) throw fail(400)
    return number
  }
  return id
}

function payload(result) {
  let data = result.structuredContent
  if (data === undefined && result.content.length === 1 && result.content[0].type === 'text') {
    data = JSON.parse(result.content[0].text)
  }
  if (data?.errorCode === 'RATE_LIMIT_EXCEEDED') {
    const retry = Number.isSafeInteger(data.retryAfter) && data.retryAfter > 0 ? String(data.retryAfter) : '60'
    throw new Response(null, { status: 429, headers: { 'retry-after': retry } })
  }
  if (result.isError || !data || typeof data !== 'object') throw invalidWorkspaceResponse()
  return data.data ?? data
}

function timestamp(value) {
  const ms = typeof value === 'string' && /^\d{10,14}$/.test(value) ? Number(value) : value
  if (typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15) return new Date(ms).toISOString()
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined
}

function taskItem(task) {
  const id = identifier(task?.id)
  if (!id) throw invalidWorkspaceResponse()
  return workspaceItem('task:' + id, task.name, 'https://app.clickup.com/t/' + id,
    timestamp(task.date_updated ?? task.date_created), task.description ?? task.text_content)
}

async function taskComments(call, id, author) {
  const body = await call('clickup_get_task_comments', { task_id: id })
  return workspaceRows(Array.isArray(body) ? body : body.comments)
    .filter(comment => !author || identifier(comment?.user?.id ?? comment?.author?.id) === author).flatMap(comment => {
      const commentId = identifier(comment?.id)
      const text = comment?.comment_text ?? comment?.text
      if (!commentId) throw invalidWorkspaceResponse()
      if (typeof text !== 'string' || !text.trim()) return []
      return [workspaceItem('comment:' + id + ':' + commentId, text, 'https://app.clickup.com/t/' + id,
        timestamp(comment.date ?? comment.created_at), text)]
    })
}

/** Confirm all required read tools before saving the user's ClickUp grant.
 * @param {string} token - ClickUp OAuth token.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<void>} After the tool list is verified.
 */
export async function assertClickupTools(token, fetcher) {
  await withMcpFeedClient(ENDPOINT, token, fetcher, async (client, _, options) => { await discoverTools(client, options, TOOLS) })
}

/** Read selected List activity or one author's selected task comments.
 * @param {string} flow - ClickUp flow.
 * @param {{workspace: string, object: string, author?: string}} selector - Authorized resource selection.
 * @param {string} token - Read-only ClickUp token.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<object[]>} Bounded recent activity.
 */
export function readClickup(flow, { workspace, object, author }, token, fetcher) {
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const tools = await discoverTools(client, options, TOOLS)
    const call = async (name, fields) => {
      const tool = tools.get(name)
      const schema = tool.inputSchema
      const props = schema.properties
      if (!props?.workspace_id) throw fail(403)
      const args = { workspace_id: scalar(props.workspace_id, workspace), ...fields }
      if (!validator.getValidator(schema)(args).valid) throw fail(403)
      return payload(await client.callTool({ name, arguments: args }, undefined, options))
    }
    if (flow === 'F5') return taskComments(call, object, author)
    const props = tools.get('clickup_filter_tasks').inputSchema.properties ?? {}
    const listKey = ['list_ids', 'lists'].find(key => props[key]?.type === 'array')
    if (!listKey) throw fail(403)
    const body = await call('clickup_filter_tasks', { [listKey]: [scalar(props[listKey].items, object)] })
    let tasks = workspaceRows(Array.isArray(body) ? body : body.tasks, 30)
    if (tasks.some(task => task?.list?.id !== undefined && identifier(task.list.id) !== object)) throw invalidWorkspaceResponse()
    if (flow === 'F2' && tasks.length) {
      const user = await call('clickup_get_user', {})
      const self = identifier((user.user ?? user).id)
      if (!self) throw invalidWorkspaceResponse()
      const confirmed = await Promise.all(tasks.slice(0, 8).map(async task => {
        const id = identifier(task?.id)
        if (!id) throw invalidWorkspaceResponse()
        const body = Array.isArray(task.watchers) ? task : await call('clickup_get_task', { task_id: id })
        const current = body.task ?? body
        if (identifier(current.id) !== id || !Array.isArray(current.watchers)) throw fail(403)
        return current.watchers.some(watcher => identifier(watcher?.id ?? watcher) === self) ? current : undefined
      }))
      tasks = confirmed.filter(Boolean)
    }
    const items = tasks.map(taskItem)
    const comments = await Promise.all(tasks.slice(0, 6).map(task => taskComments(call, identifier(task.id))))
    return [...items, ...comments.flat()].sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)).slice(0, 30)
  })
}
