/** Public research readers exercise the connection HTTP path with recorded response structures. */
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { describe, expect, it } from 'vitest'
import { researchIndexApps } from '../src/apps/research-index.ts'
import { appContext, run } from './support/app-server.ts'

function fixture(id: string, reply: unknown) {
  const app = researchIndexApps.find(item => item.id === id)
  const method = app?.auth[0]
  if (!app || app.server.kind !== 'fixed' || !method) throw new Error(id)
  const baseUrl = app.server.url
  const seen: URL[] = []
  const context = appContext(app, { baseUrl, maxItems: 1 })
  const http = createAppHttp({
    baseUrl, method, values: async () => ({}), signal: context.signal, timeoutMs: 5000, maxBytes: 50000, maxRetries: 0,
    maxWaitMs: 0, sleep: async () => {}, resolveHost: () => ['192.0.2.1'],
    fetch: async (url, init) => {
      const request = new Request(url, init)
      expect(request.method).toBe('GET')
      expect(request.headers.has('authorization')).toBe(false)
      seen.push(new URL(request.url))
      return typeof reply === 'string' ? new Response(reply) : Response.json(reply)
    },
  })
  const poll = (cursor?: string) => app.events!.poll!({ ...context, http }, cursor)
  return { seen, poll, read: (op: string, input: object = {}) => run(app, op, input, { ...context, http }) }
}

describe('Wikipedia', () => {
  const timestamp = '2026-01-02T00:00:00Z'

  it('maps article results to page IDs and paginates revisions by cursor', async () => {
    const row = { pageid: 3, title: 'A', timestamp, wordcount: 4 }
    const search = fixture('wikipedia', { query: { search: [row] }, continue: { sroffset: 1 } })
    expect(await search.read('pages.search', { query: 'R&D' })).toMatchObject({ data: [{ pageId: 3, nextOffset: 1 }], more: true })
    expect(search.seen[0]?.searchParams.get('srsearch')).toBe('R&D')
    const pages = [{ ...row, ns: 0, revisions: [{ timestamp, revid: 123, parentid: 122 }] }]
    const history = fixture('wikipedia', { query: { pages }, continue: { rvcontinue: 'next' } })
    expect(await history.read('pages.history', { pageId: 3, cursor: 'abc|def' })).toMatchObject({
      data: [{ revision: 123, url: 'https://en.wikipedia.org/wiki/Special:Diff/123', nextCursor: 'next' }],
    })
    expect(history.seen[0]?.searchParams.get('rvcontinue')).toBe('abc|def')
    await expect(history.read('pages.history', { pageId: 4 })).rejects.toMatchObject({ problem: 'bad-answer' })
    pages[0]!.ns = 2
    expect(await history.read('pages.history', { pageId: 3 })).toEqual({ data: [] })
  })

  it('watches for new revision IDs without replaying previous edits', async () => {
    const edit = { title: 'A', pageid: 2, revid: 5, old_revid: 4, oldlen: 10, newlen: 12, timestamp }
    const { read, poll } = fixture('wikipedia', { query: { recentchanges: [edit] } })
    expect(await read('changes.recent')).toMatchObject({ data: [{ byteChange: 2 }] })
    const seed = await poll()
    expect(seed.events).toEqual([])
    edit.revid++
    const change = await poll(seed.cursor)
    expect(change.events).toMatchObject([{ id: '6', trigger: 'entry.published' }])
    expect((await poll(change.cursor)).events).toEqual([])
  })
})

describe('NVIDIA Research', () => {
  it('keeps the publication path and title, with offsets within a results page', async () => {
    const entry = '<div class="views-row"><a href="/publication/2026-10_test">A &amp; B</a>' +
      '<div class="views-field views-field-field-authors"><a>A</a>, B</div></div>'
    const { read, seen } = fixture('nvidia-research', entry + entry.replace('_test', '_next'))
    expect(await read('papers.search', { query: 'OptiX', page: 2 })).toMatchObject({
      data: [{ title: 'A & B', authors: 'A, B', year: '2026', nextOffset: 1 }], more: true,
    })
    expect(seen[0]?.searchParams.get('page')).toBe('1')
    expect(seen[0]?.searchParams.get('search')).toBe('OptiX')
    expect(await read('papers.search', { query: 'OptiX', offset: 1 })).toMatchObject({
      data: [{ id: '/publication/2026-10_next', nextOffset: null }], more: false,
    })
  })

  it('distinguishes empty searches from unrecognized publication pages', async () => {
    expect(await fixture('nvidia-research', 'No results found.').read('papers.search', { query: 'x' })).toEqual({ data: [], more: false })
    await expect(fixture('nvidia-research', '<div class="views-row"><a href="//example.org">x</a>').read('papers.list'))
      .rejects.toMatchObject({ problem: 'bad-answer' })
  })
})

it('projects only bibliographic fields and checks both Europe PMC identifiers', async () => {
  const row = { source: 'MED', id: '123', title: 'Publishing', abstractText: 'omit' }
  const { read, seen } = fixture('europe-pmc', { resultList: { result: [row] }, nextCursorMark: 'abc+' })
  const result = await read('papers.search', { query: 'Publishing', cursor: 'def+' })
  expect(result).toMatchObject({ data: [{ title: row.title, nextCursor: 'abc+' }], more: true })
  expect(JSON.stringify(result)).not.toContain('omit')
  expect(seen[0]?.searchParams.get('cursorMark')).toBe('def+')
  expect(seen[0]?.searchParams.get('resultType')).toBe('lite')
  expect(await read('papers.read', { source: 'MED', id: '123' })).toMatchObject({ data: [{ id: '123' }] })
  expect(seen[1]?.searchParams.get('query')).toBe('EXT_ID:123 AND SRC:MED')
  expect(await read('papers.read', { source: 'MED', id: '124' })).toEqual({ data: [] })
  await expect(read('papers.read', { source: 'MED', id: '123 OR 456' })).rejects.toThrow()
  expect(seen).toHaveLength(3)
})

describe.skipIf(process.env['ORSUS_RESEARCH_INDEX_LIVE'] !== '1')('public read-only verification', () => {
  it.each(researchIndexApps.map(app => [app.id, app] as const))('reads %s', async (id, app) => {
    if (app.server.kind !== 'fixed') throw new Error(id)
    const context = appContext(app, { baseUrl: app.server.url, maxItems: 4 })
    const http = createAppHttp({
      baseUrl: app.server.url, method: app.auth[0]!, values: async () => ({}), signal: context.signal,
      timeoutMs: 30_000, maxBytes: 5_000_000, maxRetries: 0, maxWaitMs: 0, sleep: async () => {},
    })
    const examples: Record<string, object> = {
      'pages.search': { query: 'computer vision' }, 'pages.history': { pageId: 6596 },
      'papers.search': { query: id === 'europe-pmc' ? 'TITLE:"scientific publishing"' : 'OptiX' },
      'papers.read': { source: 'MED', id: '43193327' },
    }
    for (const operation of app.operations) {
      const result = await run(app, operation.id, examples[operation.id] ?? {}, { ...context, http })
      expect(Array.isArray(result.data) && result.data.length > 0).toBe(true)
      if (Array.isArray(result.data)) console.log(id, operation.id, result.data.length)
    }
  }, 95_000)
})
