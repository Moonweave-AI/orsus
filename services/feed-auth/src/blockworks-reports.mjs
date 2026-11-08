/** Read the entitled Markdown for one Blockworks Intel report. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'

const ENDPOINT = 'https://mcp.blockworks.com/mcp'
const INTEL = 'https://app.blockworks.com'
const TOOL = 'tabular_data'
const MODEL = 'research-reports'
const REPORT_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const SLUG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/
const AUTHOR = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const BODY_LIMIT = 64 * 1024

function failure(status = 502) {
  return new Response(null, { status })
}

async function reportTool(client, validator, options) {
  let cursor
  const seen = new Set()
  for (let page = 0; page < 3; page++) {
    const listing = await client.listTools(cursor ? { cursor } : undefined, options)
    const matching = listing.tools.filter(tool => tool.name === TOOL)
    if (matching.length) {
      const tool = matching[0]
      if (matching.length !== 1 || tool.annotations?.destructiveHint === true || tool.annotations?.readOnlyHint === false) {
        throw failure()
      }
      return validator.getValidator(tool.inputSchema)
    }
    cursor = listing.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw failure(403)
}

function reportRow(result, id) {
  if (result.isError) throw failure()
  const [block] = result.content
  const payload = result.structuredContent ?? (result.content.length === 1 && block?.type === 'text' ? JSON.parse(block.text) : undefined)
  if (payload?.model !== MODEL || payload.page !== 1 || !Array.isArray(payload.rows)) throw failure()
  if (payload.totalRows === 0 && payload.rows.length === 0) throw failure(403)
  const [row] = payload.rows
  if (payload.totalRows !== 1 || payload.rows.length !== 1 || row?.reportID !== id
    || typeof row.slug !== 'string' || row.slug.length > 220 || !SLUG.test(row.slug)
    || typeof row.title !== 'string' || !row.title.trim()) throw failure()
  if (row.content === null || (typeof row.content === 'string' && !row.content.trim())) throw failure(403)
  if (typeof row.content !== 'string') throw failure()
  return row
}

async function confirmAuthor(row, author, fetcher) {
  const response = await fetcher(`${INTEL}/api/research/articles/${row.slug}`, { headers: { accept: 'application/json' } })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json')) {
    await response.body?.cancel()
    throw failure()
  }
  const reader = response.body?.getReader()
  if (!reader) throw failure()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 1024 * 1024) throw failure()
      body += decoder.decode(chunk.value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
  const report = JSON.parse(body + decoder.decode())
  if (report.id !== row.reportID || report.canonicalUrl !== `${INTEL}/report/${row.slug}`
    || !Array.isArray(report.authors) || !report.authors.some(value => value?.slug === author)) throw failure()
}

/** Return one report body when its identity, author and publisher grant all match. */
export async function readBlockworksReport(author, id, token, fetcher) {
  if (typeof author !== 'string' || author.length > 120 || !AUTHOR.test(author) || typeof id !== 'string' || !REPORT_ID.test(id)) {
    throw failure(400)
  }
  const row = await withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) => {
    const validate = await reportTool(client, validator, options)
    const args = {
      model: MODEL, selections: ['reportID', 'slug', 'title', 'content'],
      filters: [{ field: 'reportID', operator: 'Eq', values: [id] }], page: 1, pageSize: 1,
    }
    if (!validate(args).valid) throw failure()
    return reportRow(await client.callTool({ name: TOOL, arguments: args }, undefined, options), id)
  })
  await confirmAuthor(row, author, fetcher)
  const body = row.content.trim()
  return [{
    id, title: row.title.trim().slice(0, 512), url: `${INTEL}/report/${row.slug}`,
    content: { text: body.slice(0, BODY_LIMIT), format: 'text', ...(body.length > BODY_LIMIT && { truncated: true }) },
  }]
}
