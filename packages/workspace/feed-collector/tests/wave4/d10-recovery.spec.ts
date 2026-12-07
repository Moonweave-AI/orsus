/** Fixed route recovery and request policy through the Host collection API. */
import { Context } from '@moonweaveai/cordis'
import * as webFetch from '@moonweaveai/cantilune-web-fetch-http'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { routes } from '../../src/routes.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

it('retains only ordered public ModelScope download ranks and GitLab star ranks', () => {
  const modelRank = routes.find(route => route.sourceName === '魔搭ModelScope' && route.flow === 'F4')?.parse
  const projectRank = routes.find(route => route.sourceName === 'GitLab' && route.flow === 'F4')?.parse
  if (!modelRank || !projectRank) throw new Error('Missing developer ranking')
  const models = [
    { id: 'team/audio', downloads: 300, private: false, gated: false },
    { id: 'team/text', downloads: 200, private: false, gated: false },
  ]
  const projects = [
    { id: 1, path_with_namespace: 'team/audio', web_url: 'https://gitlab.com/team/audio', visibility: 'public', star_count: 55 },
    { id: 2, path_with_namespace: 'team/text', web_url: 'https://gitlab.com/team/text', visibility: 'public', star_count: 30 },
  ]
  const modelsBody = (rows: typeof models) => JSON.stringify({ success: true, data: { models: rows } })
  expect(modelRank(modelsBody(models)).map(item => item.summary)).toEqual(['#1 · 300 downloads', '#2 · 200 downloads'])
  expect(projectRank(JSON.stringify(projects)).map(item => item.summary)).toEqual([
    '#1 · 55 stars · public GitLab.com projects', '#2 · 30 stars · public GitLab.com projects',
  ])
  expect(() => modelRank(modelsBody([...models].reverse()))).toThrow('Invalid ModelScope download ranking')
  expect(() => projectRank(JSON.stringify([...projects].reverse()))).toThrow('Invalid GitLab public project star ranking')
  expect(() => projectRank(JSON.stringify([{ ...projects[0], visibility: 'private' }]))).toThrow('Invalid GitLab public project star ranking')
})

it('preserves ClickPy monthly download counts and rejects mixed months and unsorted results', () => {
  const rank = routes.find(route => route.sourceName === 'PyPI' && route.flow === 'F4')
  if (!rank?.parse) throw new Error('Missing PyPI download ranking')
  expect(new URL(rank.url).searchParams.get('query')).toContain('ORDER BY download_count DESC')
  const data = [
    { project: 'TensorFlow', download_count: '300', month_start: '2026-10-01' },
    { project: 'typing_extensions', download_count: '200', month_start: '2026-10-01' },
  ]
  expect(rank.parse(JSON.stringify({ data }))).toMatchObject([
    { id: 'tensorflow', url: 'https://pypi.org/project/tensorflow/', summary: '#1 · 300 downloads · 2026-10 · ClickPy' },
    { id: 'typing-extensions', url: 'https://pypi.org/project/typing-extensions/', summary: '#2 · 200 downloads · 2026-10 · ClickPy' },
  ])
  expect(() => rank.parse!(JSON.stringify({ data: [...data].reverse() }))).toThrow('Invalid PyPI monthly download ranking')
  expect(() => rank.parse!(JSON.stringify({ data: [data[0], { ...data[1], month_start: '2026-09-01' }] })))
    .toThrow('Invalid PyPI monthly download ranking')
})

it('labels npm popularity as CDN traffic and rejects other package types and unordered counts', () => {
  const rank = routes.find(route => route.sourceName === 'npm' && route.flow === 'F4')
  const parse = rank?.parse
  if (!parse) throw new Error('Missing npm CDN ranking')
  expect(new URL(rank.url).searchParams.get('type')).toBe('npm')
  const rows = [
    { type: 'npm', name: 'swiper', hits: 50_000 },
    { type: 'npm', name: '@types/node', hits: 10_000 },
  ]
  expect(parse(JSON.stringify(rows))).toMatchObject([
    { id: 'swiper', url: 'https://www.npmjs.com/package/swiper', summary: '#1 · 50000 monthly jsDelivr CDN requests' },
    { id: '@types/node', url: 'https://www.npmjs.com/package/%40types/node', summary: '#2 · 10000 monthly jsDelivr CDN requests' },
  ])
  expect(() => parse(JSON.stringify([...rows].reverse()))).toThrow('Invalid jsDelivr npm package ranking')
  expect(() => parse(JSON.stringify([{ ...rows[0], type: 'gh' }]))).toThrow('Invalid jsDelivr npm package ranking')
})

function collector(ctx: Context, timeoutMs = 1000) {
  return new FeedController(ctx, {
    timeoutMs, maxBytes: 4096, maxItems: 10, maxItemBodyBytes: 1024,
    refreshIntervalMs: 60_000, maxInputReads: 4, maxInputRedirects: 3,
    mastodonAuthorizationTimeoutMs: 300_000, authorizationBroker: 'https://auth.moonweaveai.org',
  })
}

it('loads the Figshare views ranking and preserves rank around a deleted article', async () => {
  const ctx = new Context()
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(requestUrl(input))
    if (url.origin === 'https://stats.figshare.com') return Response.json({ top: { '33': 13, '11': 11, '22': 12 } })
    const id = Number(url.pathname.split('/').at(-1))
    if (id === 22) return Response.json({}, { status: 404 })
    return Response.json({ id, title: `Paper ${id}`, url_public_html: `https://figshare.com/articles/dataset/paper/${id}` })
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'Figshare')!.id
    const result = await feeds.read(id, 'F4')
    expect(result).toMatchObject({ status: 'ok', items: [
      { id: '33', title: 'Paper 33', summary: '#1 · 13 total views · unaffiliated Figshare articles' },
      { id: '11', title: 'Paper 11', summary: '#3 · 11 total views · unaffiliated Figshare articles' },
    ] })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://stats.figshare.com/top/views/article?count=10',
      'https://api.figshare.com/v2/articles/33', 'https://api.figshare.com/v2/articles/22', 'https://api.figshare.com/v2/articles/11',
    ])
    expect(fetcher.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('enforces the fixed reader origin and request budget before starting an extra request', async () => {
  const ctx = new Context()
  const secondContext = new Context()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({}))
  const route = routes.find(route => route.sourceName === 'Figshare' && route.flow === 'F4')!
  const reader = route.read!
  const run = vi.spyOn(reader, 'collect')
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'Figshare')!.id
    run.mockImplementationOnce(async (fetch) => {
      await fetch('https://untrusted.example/resource')
      return []
    })
    await expect(feeds.read(id, 'F4')).resolves.toEqual({ status: 'failed' })
    expect(fetcher).not.toHaveBeenCalled()

    const second = collector(secondContext)
    run.mockImplementationOnce(async (fetch) => {
      for (let index = 0; index <= reader.maxRequests; index++) await fetch(route.url)
      return []
    })
    await expect(second.read(id, 'F4')).resolves.toEqual({ status: 'failed' })
    expect(fetcher).toHaveBeenCalledTimes(reader.maxRequests)
  } finally {
    run.mockRestore()
    await secondContext.fiber.dispose()
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('reads canonical Chinese publication metadata from the official repository after an origin reset', async () => {
  const ctx = new Context()
  const alternate = vi.spyOn(webFetch, 'requestAlternatePublicGet').mockResolvedValueOnce(undefined)
  const fetcher = vi.fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))
    .mockResolvedValueOnce(new Response('- local: genuine-post\n  date: Nov 3, 2025\n- local: ../invalid\n  date: Nov 4, 2025\n'))
    .mockResolvedValueOnce(new Response('---\ntitle: 新文章\n---\n\n正文'))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'HuggingFace中文社区')!.id
    await expect(feeds.read(id, 'F5')).resolves.toMatchObject({ status: 'ok', items: [{
      id: 'genuine-post', title: '新文章', publishedAt: '2025-11-03T00:00:00.000Z',
      url: 'https://github.com/huggingface/blog/blob/main/zh/genuine-post.md',
      summary: 'Hugging Face official blog · GitHub source',
    }] })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://huggingface.co/api/blog/zh',
      'https://api.github.com/repos/huggingface/blog/contents/zh/_blog.yml',
      'https://api.github.com/repos/huggingface/blog/contents/zh/genuine-post.md',
    ])
  } finally {
    alternate.mockRestore()
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('verifies Docker pull ordering and checks the other ordering sign if needed', async () => {
  const ctx = new Context()
  const small = { name: 'small', namespace: 'library', pull_count: 1, last_updated: '2026-09-21T00:00:00Z' }
  const large = { ...small, name: 'large', pull_count: 100 }
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ results: [small, large] }))
    .mockResolvedValueOnce(Response.json({ results: [large, small] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'Docker Hub')!.id
    await expect(feeds.read(id, 'F4')).resolves.toMatchObject({ status: 'ok', items: [
      { title: 'large', summary: '#1 · 100 pulls · Docker Official Images' },
      { title: 'small', summary: '#2 · 1 pulls · Docker Official Images' },
    ] })
    expect(fetcher.mock.calls.map(([url]) => new URL(requestUrl(url)).searchParams.get('ordering'))).toEqual(['pull_count', '-pull_count'])
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('honors Retry-After for other fixed requests to the same API origin', async () => {
  const ctx = new Context()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  const paperId = 'a'.repeat(40)
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { 'retry-after': '90' } }))
    .mockResolvedValueOnce(Response.json({ data: [{ paperId, title: 'Paper', citationCount: 2 }] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx, 100)
    const id = feeds.catalog().find(source => source.name === 'Semantic Scholar')!.id
    await expect(feeds.read(id, 'F4')).resolves.toEqual({ status: 'failed' })
    await expect(feeds.readInput(id, 'F5', '12345')).resolves.toEqual({ status: 'failed' })
    expect(fetcher).toHaveBeenCalledOnce()
    clock.mockReturnValue(90_000)
    await expect(feeds.readInput(id, 'F5', '12345')).resolves.toMatchObject({ status: 'ok', items: [{ id: paperId }] })
    expect(fetcher).toHaveBeenCalledTimes(2)
  } finally {
    clock.mockRestore()
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('retains the verified Figshare ranks and stops hydration when article metadata is refused', async () => {
  const ctx = new Context()
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ top: { '11': 4, '12': 3, '13': 2, '14': 1 } }))
    .mockImplementation(async () => Response.json({}, { status: 403 }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'Figshare')!.id
    const result = await feeds.read(id, 'F4')
    if (result.status !== 'ok') throw new Error('Expected the published ranking')
    expect(result.items.map(item => item.id)).toEqual(['11', '12', '13', '14'])
    expect(result.items.every(item => !item.url && item.summary?.includes('article metadata unavailable'))).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(4)
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})


it.each([403, 429])('does not retry a Docker HTTP %s on another address', async (status) => {
  const ctx = new Context()
  const alternate = vi.spyOn(webFetch, 'requestAlternatePublicGet')
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({}, { status }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const id = feeds.catalog().find(source => source.name === 'Docker Hub')!.id
    await expect(feeds.read(id, 'F4')).resolves.toEqual({ status: 'failed' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(alternate).not.toHaveBeenCalled()
  } finally {
    alternate.mockRestore()
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('uses public Figshare records and their publication dates within the unaffiliated repository', async () => {
  const ctx = new Context()
  const fetcher = vi.fn<typeof fetch>(async () => new Response(`<?xml version="1.0"?>
    <OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/"><ListRecords>
      <record><header><identifier>oai:figshare.com:article/21</identifier><datestamp>2026-11-05T18:00:00Z</datestamp><setSpec>portal_0</setSpec></header>
        <metadata><oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>&lt;b&gt;Earlier&lt;/b&gt; &amp; updated</dc:title><dc:date>2025-01-01T00:00:00Z</dc:date>
        <dc:relation>https://figshare.com/articles/dataset/earlier/21</dc:relation></oai_dc:dc></metadata>
      </record>
      <record><header><identifier>oai:figshare.com:article/22</identifier><datestamp>2026-11-05T17:00:00Z</datestamp><setSpec>portal_0</setSpec></header>
        <metadata><oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>Newer</dc:title><dc:date>2026-11-05T17:00:00Z</dc:date>
        <dc:relation>https://figshare.com/articles/dataset/newer/22</dc:relation></oai_dc:dc></metadata>
      </record>
      <record><header><identifier>oai:figshare.com:article/23</identifier><datestamp>2026-11-05T16:00:00Z</datestamp><setSpec>portal_33</setSpec></header>
        <metadata><oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>Institution record</dc:title><dc:date>2026-11-05T16:00:00Z</dc:date>
        <dc:relation>https://figshare.com/articles/dataset/institution/23</dc:relation></oai_dc:dc></metadata>
      </record>
    </ListRecords></OAI-PMH>`))
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx)
    const source = feeds.catalog().find(row => row.name === 'Figshare')!
    await expect(feeds.read(source.id, 'F5')).resolves.toMatchObject({ status: 'ok', items: [
      { id: '22', title: 'Newer', publishedAt: '2026-11-05T17:00:00Z' },
      { id: '21', title: 'Earlier & updated', publishedAt: '2025-01-01T00:00:00Z' },
    ] })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'https://api.figshare.com/v3/oai?verb=ListRecords&metadataPrefix=oai_dc&set=portal_0',
    ])
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})

it('preserves published Figshare ranks when optional metadata takes too long', async () => {
  const ctx = new Context()
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    if (new URL(requestUrl(input)).origin === 'https://stats.figshare.com') return Response.json({ top: { '77': 12 } })
    const signal = init?.signal
    return new Promise((_, reject) => {
      signal?.addEventListener('abort', () => {
        const reason: unknown = signal.reason
        reject(reason instanceof Error ? reason : new Error('Feed read aborted', { cause: reason }))
      }, { once: true })
    })
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const feeds = collector(ctx, 2500)
    const source = feeds.catalog().find(row => row.name === 'Figshare')!
    await expect(feeds.read(source.id, 'F4')).resolves.toMatchObject({ status: 'ok', items: [
      { id: '77', summary: '#1 · 12 total views · unaffiliated Figshare articles · article metadata unavailable' },
    ] })
  } finally {
    await ctx.fiber.dispose()
    vi.unstubAllGlobals()
  }
})
