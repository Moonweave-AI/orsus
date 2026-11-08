/** Read dataset versions for an explicitly selected Roboflow project. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'

const ENDPOINT = 'https://mcp.roboflow.com/mcp'
const UNIVERSE = 'https://universe.roboflow.com'
const APP = 'https://app.roboflow.com'
const TOOL = 'projects_get'
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const LIMIT = 30

/**
 * Resolve a workspace and project slug from an explicit selection.
 * @param {unknown} resource - Bare workspace/project or an exact Universe project URL.
 * @returns {string|undefined} The workspace/project identifier.
 */
export function roboflowProjectSelector(resource) {
  if (typeof resource !== 'string') return undefined
  const value = resource.trim()
  if (PROJECT.test(value)) return value
  const url = URL.parse(value)
  if (!url || url.origin !== UNIVERSE || url.username || url.password || url.search || url.hash) return undefined
  const id = url.pathname.slice(1).replace(/\/$/, '')
  return PROJECT.test(id) && (value === `${UNIVERSE}/${id}` || value === `${UNIVERSE}/${id}/`) ? id : undefined
}

function failure(status) {
  return new Response(null, { status })
}

async function projectTool(client, validator, options) {
  let cursor
  const seen = new Set()
  for (let page = 0; page < 3; page++) {
    const listing = await client.listTools(cursor ? { cursor } : undefined, options)
    const tools = listing.tools.filter(tool => tool.name === TOOL)
    if (tools.length) {
      const tool = tools[0]
      if (tools.length !== 1 || tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true
        || tool.inputSchema?.properties?.project_id?.type !== 'string'
        || !tool.inputSchema?.required?.includes('project_id')) throw failure(403)
      return validator.getValidator(tool.inputSchema)
    }
    cursor = listing.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw failure(403)
}

function versionRows(result, projectId) {
  if (result.isError) throw failure(502)
  let payload = result.structuredContent
  if (payload === undefined && result.content.length === 1 && result.content[0].type === 'text') {
    payload = JSON.parse(result.content[0].text)
  }
  const project = payload?.project
  if (project?.id !== projectId || typeof project.name !== 'string' || !project.name.trim() || !Array.isArray(payload.versions)) {
    throw failure(502)
  }
  const prefix = projectId + '/'
  const items = new Map()
  for (const row of payload.versions) {
    const id = row?.id
    const version = typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : ''
    if (!/^[1-9]\d{0,8}$/.test(version) || items.has(id)) throw failure(502)
    const publishedAt = typeof row.created === 'number' && Number.isSafeInteger(row.created) && row.created > 0 && row.created <= 8.64e12
      ? new Date(row.created * 1000).toISOString() : undefined
    const title = `${project.name.trim().slice(0, 448)} · Version ${version}`
    const url = project.public === true ? `${UNIVERSE}/${projectId}/dataset/${version}` : `${APP}/${projectId}/${version}`
    items.set(id, {
      version: Number(version),
      item: { id, title, url, summary: 'Roboflow · selected project dataset version', ...(publishedAt && { publishedAt }) },
    })
  }
  return [...items.values()].sort((a, b) => b.version - a.version).slice(0, LIMIT).map(entry => entry.item)
}

/**
 * Read dataset versions through the provider's exact read-only project operation.
 * @param {string} projectId - Validated workspace/project identifier.
 * @param {string} token - Broker-held Roboflow read token.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<object[]>} Dataset version rows for the selected project.
 */
export function readRoboflowProjectVersions(projectId, token, fetcher) {
  if (typeof projectId !== 'string' || !PROJECT.test(projectId)) throw failure(400)
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const validate = await projectTool(client, validator, options)
    const args = { project_id: projectId }
    if (!validate(args).valid) throw failure(403)
    return versionRows(await client.callTool({ name: TOOL, arguments: args }, undefined, options), projectId)
  })
}
