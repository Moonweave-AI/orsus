import assert from 'node:assert/strict'
import test from 'node:test'
import { assertConfluenceTools, confluenceSelector, readConfluence } from '../src/confluence-feeds.mjs'

const cloud = 'aaaaaaaa-1234-5678-9876-aaaaaaaaaaaa'
const pageId = '12345'
const author = 'author-id1234'
const endpoint = 'https://mcp.atlassian.com/v2/mcp?tools=all'
const tools = [
  { name: 'searchConfluence', inputSchema: { type: 'object', required: ['cloudId', 'cql'], properties: { cloudId: { type: 'string' }, cql: { type: 'string' } } } },
  { name: 'listConfluenceContentVersions', inputSchema: { type: 'object', required: ['cloudId', 'contentId'], properties: { cloudId: { type: 'string' }, contentId: { type: 'string' } } } },
]

test('reads actual watched pages and selected versions with exact author matching', async () => {
  const calls = []
  let enabled = tools
  let nativeQuery
  let returnedCloud = cloud
  const fetcher = async input => {
    assert.equal(input.url, endpoint)
    assert.equal(input.headers.get('authorization'), 'Bearer confluence-grant')
    const { id, method, params } = await input.json()
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'rovo', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: enabled })
    assert.equal(method, 'tools/call')
    calls.push(params.name)
    assert.equal(params.arguments.cloudId, cloud)
    if (params.name === 'searchConfluence') {
      assert.equal(params.arguments.cql, nativeQuery === undefined
        ? 'type = page AND watcher = currentUser() ORDER BY lastmodified DESC'
        : `type = page AND text ~ ${JSON.stringify(nativeQuery)}`)
      return reply({ content: [], structuredContent: { cloudId: returnedCloud, _links: { base: 'https://team.atlassian.net' }, results: [
        { content: { id: pageId, type: 'page', title: 'Watched Page' }, url: '/wiki/spaces/A/pages/12345',
          excerpt: 'Watched page excerpt', lastModified: '2026-11-01T00:00:00Z' },
      ] } })
    }
    assert.equal(params.name, 'listConfluenceContentVersions')
    assert.equal(params.arguments.contentId, pageId)
    return reply({ content: [], structuredContent: { pageId, results: [
      { number: 3, authorId: 'other-user', message: 'Different version' },
      { number: 2, authorId: author, message: 'Author update' },
    ] } })
  }
  await assertConfluenceTools('confluence-grant', fetcher)
  assert.deepEqual(calls, [])
  const watches = await readConfluence('F2', confluenceSelector('F2', cloud), 'confluence-grant', fetcher)
  const versions = await readConfluence('F5', confluenceSelector('F5', cloud + '/' + pageId + '/' + author), 'confluence-grant', fetcher)
  assert.equal(watches[0].url, 'https://team.atlassian.net/wiki/spaces/A/pages/12345')
  assert.equal(watches[0].summary, 'Watched page excerpt')
  assert.deepEqual(versions, [{ id: '12345:2', title: 'Author update', content: { text: 'Author update', format: 'text' } }])
  assert.deepEqual(calls, ['searchConfluence', 'listConfluenceContentVersions'])
  assert.throws(() => confluenceSelector('F5', cloud + '/' + pageId), error => error.status === 400)
  enabled = tools.slice(0, 1)
  await assertConfluenceTools('confluence-grant', fetcher)
  await assert.rejects(readConfluence('F5', confluenceSelector('F5', cloud + '/' + pageId + '/' + author), 'confluence-grant', fetcher), error => error.status === 403)
  assert.deepEqual(calls, ['searchConfluence', 'listConfluenceContentVersions'])
  nativeQuery = 'release " OR type = attachment'
  const matches = await readConfluence('F2', confluenceSelector('F2', cloud), 'confluence-grant', fetcher, nativeQuery)
  assert.deepEqual(matches, watches)
  returnedCloud = 'bbbbbbbb-1234-5678-9876-bbbbbbbbbbbb'
  await assert.rejects(readConfluence('F2', confluenceSelector('F2', cloud), 'confluence-grant', fetcher, nativeQuery),
    error => error.status === 502)
})
