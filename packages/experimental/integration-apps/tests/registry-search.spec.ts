/** The first page and subsequent queries share the connected-account HTTP client. */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { registrySearchApps } from '../src/apps/registry-search.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const watch = '095be615-a8ad-4c33-8e9c-c7612fbf6c9f'
const earlier = '7c9e6b8d-f2a1-4e5c-9d3b-8a7f6e4c2d1a'
const samples = [
  {
    id: 'mcp-registry', path: '/v0.1/servers', input: { query: 'cloud', cursor: 'after' },
    params: { search: 'cloud', cursor: 'after', limit: '1', version: 'latest' },
    json: { metadata: { nextCursor: 'next' }, servers: [
      { server: { name: 'org.example/cloud', version: 'v1', packages: [{ identifier: 'excluded' }] } },
    ] },
    first: { id: 'org.example/cloud', version: 'v1', nextCursor: 'next' },
  },
  {
    id: 'open-vsx', path: '/api/-/search', input: { query: 'a & b', offset: 5 }, params: { query: 'a & b', offset: '5', size: '1' },
    json: { totalSize: 8, extensions: [
      { namespace: 'abc', name: 'lang', version: '1.2.3', files: { download: 'excluded' } },
      { namespace: 'abc', name: 'another', version: '4' },
    ] },
    first: { id: 'abc.lang', title: 'lang', url: 'https://open-vsx.org/extension/abc/lang' },
  },
  {
    id: 'wikidata', path: '/w/api.php', input: { query: '水', language: 'zh', offset: 2 },
    params: { search: '水', continue: '2', language: 'zh', limit: '1', action: 'wbsearchentities' },
    json: { success: 1, search: [{ id: 'Q283', label: '水', description: '化合物' }], 'search-continue': 3 },
    first: { id: 'Q283', title: '水', nextOffset: 3 },
  },
  {
    id: 'internet-archive', path: '/advancedsearch.php', input: { query: 'title:water', page: 2 },
    params: { q: 'title:water', 'fl[]': 'identifier,title,mediatype', rows: '1', page: '2', output: 'json' },
    json: { response: { numFound: 5, start: 1, docs: [{ identifier: 'water', title: ['Water'], mediatype: 'texts' }] } },
    first: { id: 'water', title: 'Water', detail: 'texts' },
  },
  {
    id: 'data-gov', path: '/technology/datagov/v4/search', input: { query: 'water', cursor: 'prev=' },
    params: { q: 'water', after: 'prev=', per_page: '1' },
    json: { results: [{ title: 'Water', slug: 'water', dcat: { contactPoint: 'excluded' } }], after: 'next=' },
    first: { id: 'water', nextCursor: 'next=', url: 'https://catalog.data.gov/dataset/water' },
  },
  {
    id: 'changedetection', path: '/api/v1/watch', input: { query: 'siTe' }, params: {},
    json: {
      [earlier]: { title: 'Site A', last_changed: 1, paused: false },
      [watch]: { page_title: 'Site B', last_changed: 10, paused: true, url: 'https://example.com/?token=excluded' },
    },
    first: { id: watch, title: 'Site B', lastChanged: 10, paused: true },
  },
]

describe.each(samples)('$id', (sample) => {
  const app = registrySearchApps.find(entry => entry.id === sample.id)
  const read = app?.operations[0]
  const view = app?.presentation?.views[0]
  if (!app || !read || !view) throw new Error(sample.id)

  it('checks the account and reads only bounded metadata using GET', async () => {
    expect(app.operations.map(item => item.effect)).toEqual(['read'])
    expect(z.toJSONSchema(read.input, { io: 'input' }).type).toBe('object')
    expect(view.operation).toBe(read.id)
    expect(read.input.safeParse(view.input).success).toBe(true)
    const server = await appServer(() => ({ json: sample.json }))
    const context = appContext(app, { baseUrl: server.url, maxItems: 1, values: { token: 'sample-token' } })
    expect((await app.check(context)).account).toBe(new URL(server.url).host)
    const result = await run(app, read.id, sample.input, context)
    expect(result).toMatchObject({ more: true, data: [sample.first] })
    expect(result.data).toHaveLength(1)
    expect(JSON.stringify(result)).not.toContain('excluded')
    expect(server.received).toHaveLength(2)
    for (const request of server.received) {
      expect(request.method).toBe('GET')
      expect(request.path).toBe(sample.path)
      const keyed = sample.id === 'data-gov' || sample.id === 'changedetection'
      expect(request.headers['x-api-key']).toBe(keyed ? 'sample-token' : undefined)
      expect(request.query.toString()).not.toContain('sample-token')
    }
    expect(Object.fromEntries(server.received[1]!.query)).toMatchObject(sample.params)
  })

  it('rejects arbitrary destinations and malformed upstream results', async () => {
    const server = await appServer(() => ({ json: { error: 'missing permission' } }))
    const context = appContext(app, { baseUrl: server.url })
    await expect(run(app, read.id, { ...sample.input, url: 'https://example.org' }, context)).rejects.toThrow()
    await expect(run(app, read.id, { query: 'x'.repeat(201) }, context)).rejects.toThrow()
    expect(server.received).toHaveLength(0)
    await expect(app.check(context)).rejects.toThrow()
  })
})
