/** Trending symbols through the publisher's authenticated MCP service. */
import { withMcpFeedClient } from './mcp-feed-client.mjs'

const ENDPOINT = 'https://mcp.stocktwits.com/mcp'
const TRENDING_TOOL = 'get_trending_symbols'
const LIST_PAGE_LIMIT = 3
const ITEM_LIMIT = 30

function failure(status = 502) {
  return new Response(null, { status })
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

function inputArguments(tool, validator) {
  const schema = tool.inputSchema
  if (schema.type !== 'object' || tool.annotations?.destructiveHint === true || tool.annotations?.readOnlyHint === false) throw failure()
  const validate = validator.getValidator(schema)
  if (validate({}).valid) return {}
  const properties = record(schema.properties)
  if (!Array.isArray(schema.required) || !properties) throw failure()
  const args = Object.fromEntries(schema.required.map(name => {
    const property = Object.hasOwn(properties, name) && record(properties[name])
    if (!property || !Object.hasOwn(property, 'default')) throw failure()
    return [name, property.default]
  }))
  if (!validate(args).valid) throw failure()
  return args
}

async function discover(client, validator, options) {
  let cursor
  const seen = new Set()
  for (let page = 0; page < LIST_PAGE_LIMIT; page++) {
    const result = await client.listTools(cursor ? { cursor } : undefined, options)
    const matches = result.tools.filter(tool => tool.name === TRENDING_TOOL)
    if (matches.length > 1) throw failure()
    if (matches[0]) return { name: matches[0].name, arguments: inputArguments(matches[0], validator) }
    cursor = result.nextCursor
    if (!cursor || cursor.length > 2048 || seen.has(cursor)) break
    seen.add(cursor)
  }
  throw failure(403)
}

function symbolRows(value) {
  if (Array.isArray(value)) return value
  const payload = record(value)
  if (!payload) return undefined
  const data = record(payload.data) ?? payload
  const lists = [data.symbols, data.trending_symbols, data.trendingSymbols, data.tickers].filter(Array.isArray)
  return lists.length === 1 ? lists[0] : undefined
}

function readRows(result) {
  if (result.isError) throw failure()
  if (result.structuredContent !== undefined) return symbolRows(result.structuredContent)
  const blocks = result.content.filter(block => block.type === 'text' && /^[\s]*[\[{]/.test(block.text))
  if (blocks.length !== 1) return undefined
  return symbolRows(JSON.parse(blocks[0].text))
}

function items(result) {
  const rows = readRows(result)
  if (!rows) throw failure()
  const collected = new Map()
  for (const value of rows) {
    if (collected.size >= ITEM_LIMIT) break
    const row = record(value)
    const symbol = row?.symbol ?? row?.ticker
    if (typeof symbol !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/.test(symbol)) throw failure()
    const id = symbol.toUpperCase()
    const label = row?.title ?? row?.name
    const title = typeof label === 'string' && label.trim() ? label.trim().slice(0, 512) : id
    if (!collected.has(id)) collected.set(id, { id, title, url: `https://stocktwits.com/symbol/${id}` })
  }
  return [...collected.values()]
}

async function withClient(token, fetcher, operation) {
  return withMcpFeedClient(ENDPOINT, token, fetcher, async (client, validator, options) =>
    operation(client, await discover(client, validator, options), options))
}

/**
 * Verify the signed-in Stocktwits connection advertises the supported trending tool.
 * @param {string} token - Stocktwits OAuth access token kept by the broker.
 * @param {typeof fetch} fetcher - Broker's outbound transport.
 * @returns {Promise<void>} After the authenticated tool listing is checked.
 */
export async function assertStocktwitsTools(token, fetcher) {
  await withClient(token, fetcher, async () => undefined)
}

/**
 * Read the platform's ranked trending symbols without exposing prices or account data.
 * @param {string} token - Stocktwits OAuth access token kept by the broker.
 * @param {typeof fetch} fetcher - Broker's outbound transport.
 * @returns {Promise<Array<{id: string, title: string, url: string}>>} Native ranked symbols in server order.
 */
export async function readStocktwitsTrending(token, fetcher) {
  return withClient(token, fetcher, async (client, tool, options) => items(await client.callTool(tool, undefined, options)))
}
