/** Public research readers exercise the connection HTTP path with recorded response structures. */
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { describe, expect, it } from 'vitest'
import { researchNewsApps } from '../src/apps/research-news.ts'
import { appContext, run } from './support/app-server.ts'

function fixture(id: string, reply: unknown) {
  const app = researchNewsApps.find(item => item.id === id)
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
  return { seen, read: (op: string, input: object = {}) => run(app, op, input, { ...context, http }) }
}

describe('institutional publication pages', () => {
  it.each([
    ['stanford-hai', '<a href="/news/x">Read More</a><a href="/news/x">AI &amp; law</a>', 'AI & law'],
    ['shanghai-ai-lab', '<a href="/news/42"><span>新闻</span><h2>书生</h2><p>Other</p></a>', '书生'],
    ['deepseek-news', '<h2 id="date-2026-12-14">Date</h2><h3 id="version-4">Release<a href="#a"></a></h3>', 'Release'],
    ['zhipu-news', '**2026-12-02**\n\nGLM API 上线\n\n* Vision', 'GLM API 上线'],
    ['meta-ai', '<rss><channel><item><title>Vision</title><link>https://about.fb.com/news/a/</link>' +
      '<pubDate>Mon, 21 Dec 2026 20:20:58 +0000</pubDate></item></channel></rss>', 'Vision'],
  ])('reads %s and rejects changed or off-site indexes', async (id, body, title) => {
    const { read } = fixture(id, body)
    expect(await read('news.search', { query: title.toLowerCase() })).toMatchObject({ data: [{ title }] })
    await expect(fixture(id, '<a href="https://wrong.example/news/a">Other</a>').read('news.list'))
      .rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('lists only models published by the Qwen organization', async () => {
    const row = { id: 'Qwen/Qwen4', createdAt: '2026-12-03T02:46:44.000Z' }
    const { read, seen } = fixture('qwen-news', [row])
    expect(await read('news.list')).toMatchObject({ data: [{ title: 'Qwen4', url: 'https://huggingface.co/Qwen/Qwen4' }] })
    expect(seen[0]?.searchParams.get('author')).toBe('Qwen')
    await expect(fixture('qwen-news', [{ ...row, id: 'other/Qwen4' }]).read('news.list')).rejects.toMatchObject({ problem: 'bad-answer' })
  })
})

describe('conference proceedings', () => {
  it.each([
    ['corl', 'S4306506823'], ['icra', 'S4210217939'], ['emnlp', 'S4363608991'], ['robotics-rss', 'S4306420803'],
  ])('scopes %s searches to the proceedings and verifies the returned venue', async (id, source) => {
    const paper = {
      id: 'https://openalex.org/W1', title: 'Vision', doi: 'https://doi.org/10.48550/arxiv.123', publication_date: '2025-01-01',
      authorships: [{ author: { display_name: 'A. Doe' } }],
      primary_location: { source: { id: 'https://openalex.org/' + source }, landing_page_url: 'https://example.org/paper' },
    }
    const { read, seen } = fixture(id, { results: [paper], meta: { count: 3 } })
    expect(await read('papers.search', { query: 'R&D', year: 2025, page: 2 })).toMatchObject({
      data: [{ authors: 'A. Doe', url: 'https://example.org/paper', doi: paper.doi }], more: true,
    })
    expect(seen[0]?.searchParams.get('filter')).toBe('primary_location.source.id:' + source + ',publication_year:2025')
    expect(seen[0]?.searchParams.get('search')).toBe('R&D')
    expect(seen[0]?.searchParams.get('per_page')).toBe('1')
    paper.primary_location.source.id = 'https://openalex.org/S1'
    await expect(read('papers.list')).rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('excludes similarly titled books and workshops from ECCV', async () => {
    const chapter = { title: ['Test'], DOI: '10.1007/abc_1', author: [{ given: 'A', family: 'Li' }] }
    const items = ['ECCV 2026 Workshops', 'Computer Vision – ECCV 2026', 'Computer Vision – ECCV 2024']
      .map(title => ({ ...chapter, 'container-title': ['Lecture Notes in Computer Science', title] }))
    const { read } = fixture('eccv', { message: { items } })
    expect(await read('papers.search', { year: 2026 })).toMatchObject({
      data: [{ title: 'Test', year: 2026, authors: 'A Li', url: 'https://doi.org/10.1007/abc_1' }], more: false,
    })
  })
})

describe.skipIf(process.env['ORSUS_RESEARCH_NEWS_LIVE'] !== '1')('public read-only verification', () => {
  it.each(researchNewsApps.map(app => [app.id, app] as const))('reads %s', async (id, app) => {
    if (app.server.kind !== 'fixed') throw new Error(id)
    const context = appContext(app, { baseUrl: app.server.url, maxItems: 4 })
    const http = createAppHttp({
      baseUrl: app.server.url, method: app.auth[0]!, values: async () => ({}), signal: context.signal,
      timeoutMs: 30_000, maxBytes: 5_000_000, maxRetries: 0, maxWaitMs: 0, sleep: async () => {},
    })
    const result = await run(app, app.operations[0]!.id, {}, { ...context, http })
    expect(Array.isArray(result.data) && result.data.length > 0).toBe(true)
    if (Array.isArray(result.data)) console.log(id, result.data.length, JSON.stringify(result.data[0]).slice(0, 330))
  }, 65_000)
})
