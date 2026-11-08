import assert from 'node:assert/strict'
import test from 'node:test'
import { assertStocktwitsTools, readStocktwitsTrending } from '../src/stocktwits-reader.mjs'

const TRENDING = {
  name: 'get_trending_symbols',
  inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 30 } } },
  annotations: { readOnlyHint: true },
}

function mcp({ tool = TRENDING, result, secondPage = false, unauthorized = false, stateful = false } = {}) {
  const calls = []
  async function fetcher(request, init) {
    assert.equal(request.url, 'https://mcp.stocktwits.com/mcp')
    assert.equal(init.redirect, 'manual')
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-token')
    if (stateful && ['GET', 'DELETE'].includes(request.method)) {
      assert.equal(request.headers.get('mcp-session-id'), 'fixture-mcp-session')
      calls.push([request.method])
      return new Response(null, { status: request.method === 'GET' ? 405 : 204 })
    }
    assert.equal(request.method, 'POST')
    if (unauthorized) return new Response(null, { status: 401 })
    const { method, id, params } = await request.json()
    calls.push([method, params])
    const reply = (value, headers) => Response.json({ jsonrpc: '2.0', id, result: value }, { headers })
    switch (method) {
      case 'initialize':
        return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Stocktwits fixture', version: '1' } },
          stateful ? { 'mcp-session-id': 'fixture-mcp-session' } : undefined)
      case 'notifications/initialized': return new Response(null, { status: 202 })
      case 'tools/list':
        if (secondPage && !params?.cursor) return reply({ tools: [], nextCursor: 'second-page' })
        return reply({ tools: tool ? [tool] : [] })
      case 'tools/call': return reply(result)
      default: throw new Error('Unexpected fixture operation')
    }
  }
  return { calls, fetcher }
}

test('discovers the exact read-only trending tool through MCP and returns only ticker metadata in native order', async () => {
  const result = { content: [{ type: 'text', text: 'Publisher display card' }], structuredContent: {
    symbols: [{ symbol: 'SMH', title: 'VanEck Semiconductor ETF', price: 124, access_token: 'hidden' },
      { symbol: 'NVDA', title: 'NVIDIA' }, { symbol: 'nvda', title: 'Duplicate' }],
  } }
  const { fetcher, calls } = mcp({ result, secondPage: true })
  assert.deepEqual(await readStocktwitsTrending('fixture-token', fetcher), [
    { id: 'SMH', title: 'VanEck Semiconductor ETF', url: 'https://stocktwits.com/symbol/SMH' },
    { id: 'NVDA', title: 'NVIDIA', url: 'https://stocktwits.com/symbol/NVDA' },
  ])
  assert.equal(calls.at(-2)[1].cursor, 'second-page')
  assert.deepEqual(calls.at(-1), ['tools/call', { name: 'get_trending_symbols', arguments: {} }])
})

test('validates declared required defaults rather than inventing arguments', async () => {
  const tool = { ...TRENDING, inputSchema: {
    type: 'object', properties: { market: { type: 'string', enum: ['US'], default: 'US' } },
    required: ['market'], additionalProperties: false,
  } }
  const { fetcher, calls } = mcp({ tool, result: { content: [{ type: 'text', text: '{"symbols":[{"symbol":"SPY"}]}' }] } })
  assert.deepEqual(await readStocktwitsTrending('fixture-token', fetcher), [
    { id: 'SPY', title: 'SPY', url: 'https://stocktwits.com/symbol/SPY' },
  ])
  assert.deepEqual(calls.at(-1)[1].arguments, { market: 'US' })
  const incompatible = mcp({ tool: { ...tool, inputSchema: { ...tool.inputSchema, properties: { market: { type: 'string' } } } } })
  await assert.rejects(assertStocktwitsTools('fixture-token', incompatible.fetcher), error => error.status === 502)
  assert.ok(incompatible.calls.every(([method]) => method !== 'tools/call'))
})

test('rejects an absent trending tool, expired credentials, or unrecognized tool output', async () => {
  const noTool = mcp({ tool: null })
  await assert.rejects(assertStocktwitsTools('fixture-token', noTool.fetcher), error => error.status === 403)
  const unauthorized = mcp({ unauthorized: true })
  await assert.rejects(assertStocktwitsTools('fixture-token', unauthorized.fetcher), error => error.status === 401)
  const malformed = mcp({ result: { content: [{ type: 'text', text: 'Unknown format' }] } })
  await assert.rejects(readStocktwitsTrending('fixture-token', malformed.fetcher), error => error.status === 502)
})

test('rejects tool listings that mark the trending operation destructive', async () => {
  const destructive = mcp({ tool: { ...TRENDING, annotations: { destructiveHint: true } } })
  await assert.rejects(assertStocktwitsTools('fixture-token', destructive.fetcher), error => error.status === 502)
  assert.ok(destructive.calls.every(([method]) => method !== 'tools/call'))
})

test('preserves the provider cooldown and rejects an oversized tool response', async () => {
  const limited = () => new Response('upstream metadata', { status: 429, headers: { 'retry-after': '60' } })
  await assert.rejects(assertStocktwitsTools('fixture-token', limited), error =>
    error.status === 429 && error.headers.get('retry-after') === '60' && error.body === null)
  const result = { content: [{ type: 'text', text: 'x'.repeat(1024 * 1024) }] }
  const oversized = mcp({ result })
  await assert.rejects(readStocktwitsTrending('fixture-token', oversized.fetcher), error => error.status === 502)
})

test('refuses an upstream redirect before any new request can receive the token', async () => {
  let requests = 0
  const redirected = (_request, init) => {
    requests++
    assert.equal(init.redirect, 'manual')
    return Response.redirect('https://elsewhere.test/mcp')
  }
  await assert.rejects(assertStocktwitsTools('fixture-token', redirected), error => error.status === 502)
  assert.equal(requests, 1)
})

test('terminates a provider-assigned MCP session after discovery', async () => {
  const { calls, fetcher } = mcp({ stateful: true })
  await assertStocktwitsTools('fixture-token', fetcher)
  assert.deepEqual(calls.at(-1), ['DELETE'])
  assert.ok(calls.every(([method]) => method !== 'tools/call'))
})
