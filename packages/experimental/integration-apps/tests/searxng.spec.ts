import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { searxng } from '../src/apps/searxng.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const AUTH_HEADER = `Basic ${Buffer.from('search:secret').toString('base64')}`

const searchResult = (index: number, category = 'general'): object => ({
  url: `https://example.org/item-${index}`,
  title: `Result ${index}`,
  content: `Snippet for result ${index}`,
  engine: 'duckduckgo',
  engines: ['duckduckgo'],
  category,
  publishedDate: '2026-12-24T08:00:00Z',
  score: 1,
  img_src: `https://example.org/img-${index}.png`,
  thumbnail_src: `https://example.org/thumb-${index}.png`,
  resolution: '800x600',
})

function protectedRoutes(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === AUTH_HEADER
    ? routes(request)
    : { status: 401, body: 'Unauthorized' }
}

describe('SearXNG', () => {
  it('checks /config without auth and handles Basic auth accepted and refused (401)', async () => {
    const openServer = await appServer(({ path }) => path === '/config'
      ? {
        json: {
          instance_name: 'Private Search',
          version: '2026.12.23+83df62b08',
          categories: ['general', 'news', 'images'],
          engines: [{ name: 'duckduckgo', enabled: true, categories: ['general'] }, { name: 'bing', enabled: false }],
        },
      }
      : undefined)
    await expect(searxng.check(appContext(searxng, { baseUrl: openServer.url }))).resolves.toEqual({
      account: 'Private Search',
      version: '2026.12.23+83df62b08',
      detail: { en: '1 engines', zh: '1 个搜索引擎' },
    })

    const privateServer = await appServer(protectedRoutes(({ path }) => path === '/config'
      ? {
        json: {
          instance_name: 'Team SearXNG',
          version: '2026.12.23+83df62b08',
          categories: ['general'],
          engines: [{ name: 'duckduckgo', enabled: true }],
        },
      }
      : undefined))
    await expect(searxng.check(appContext(searxng, {
      baseUrl: privateServer.url,
      method: 'password',
      values: { user: 'search', password: 'secret' },
    }))).resolves.toEqual({
      account: 'Team SearXNG',
      version: '2026.12.23+83df62b08',
      detail: { en: '1 engines', zh: '1 个搜索引擎' },
    })
    await expect(searxng.check(appContext(searxng, {
      baseUrl: privateServer.url,
      method: 'password',
      values: { user: 'search', password: 'wrong' },
    }))).rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('paginates web.search across two pages via pageno and reports more', async () => {
    const server = await appServer(({ path, query }) => {
      if (path !== '/search' || query.get('format') !== 'json') return undefined
      const page = Number(query.get('pageno') ?? '1')
      const start = (page - 1) * 10 + 1
      return {
        json: {
          query: query.get('q') ?? '',
          results: Array.from({ length: 10 }, (_, idx) => searchResult(start + idx)),
          answers: page === 1
            ? [{ url: null, engine: 'plugin: hash_plugin', parsed_url: null, template: 'answer/legacy.html', answer: '42' }]
            : [],
          corrections: [],
          infoboxes: page === 1 ? [{ infobox: 'SearXNG', content: 'Metasearch engine', urls: [{ url: 'https://docs.searxng.org' }] }] : [],
          suggestions: page === 1 ? ['searxng api'] : [],
          unresponsive_engines: [],
        },
      }
    })
    const context = appContext(searxng, { baseUrl: server.url, maxItems: 15 })
    const result = await run(searxng, 'web.search', {
      query: 'searxng',
      categories: ['it', 'general'],
      engines: ['duckduckgo'],
      language: 'en',
      timeRange: 'month',
      safeSearch: 1,
    }, context)
    expect(result.more).toBe(true)
    expect(result.data).toMatchObject({
      query: 'searxng',
      answers: ['42'],
      infoboxes: [{ title: 'SearXNG', content: 'Metasearch engine', url: 'https://docs.searxng.org' }],
      suggestions: ['searxng api'],
    })
    expect(result.data).toHaveProperty('results.length', 15)
    expect(server.received.map(req => [
      req.query.get('pageno'), req.query.get('format'), req.query.get('categories'),
      req.query.get('engines'), req.query.get('time_range'), req.query.get('safesearch'),
    ])).toEqual([
      ['1', 'json', 'it,general', 'duckduckgo', 'month', '1'],
      ['2', 'json', 'it,general', 'duckduckgo', 'month', '1'],
    ])
  })

  it('runs every read operation and reports 404 when an endpoint is absent', async () => {
    const server = await appServer(({ path, query }) => {
      if (path === '/search' && query.get('format') === 'json') {
        const page = Number(query.get('pageno') ?? '1')
        const category = query.get('categories') ?? 'general'
        return {
          json: {
            query: query.get('q') ?? '',
            results: page === 1 ? [searchResult(1, category)] : [],
            answers: [],
            corrections: [],
            infoboxes: [],
            suggestions: [],
            unresponsive_engines: [],
          },
        }
      }
      if (path === '/autocompleter') {
        return {
          headers: { 'content-type': 'application/x-suggestions+json' },
          body: JSON.stringify(['searx', ['searxng', 'searxng docker'], [], [], { 'google:suggestrelevance': [600, 550] }]),
        }
      }
      if (path === '/config') {
        return {
          json: {
            instance_name: 'Local SearXNG',
            version: '2026.12.23+83df62b08',
            categories: ['general', 'news', 'images'],
            autocomplete: 'duckduckgo',
            safe_search: 1,
            engines: [
              { name: 'duckduckgo', shortcut: 'ddg', enabled: true, categories: ['general'] },
              { name: 'yahoo', shortcut: 'yh', enabled: false, categories: ['general'] },
            ],
          },
        }
      }
      if (path === '/healthz') return { headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'OK' }
      return undefined
    })
    const context = appContext(searxng, { baseUrl: server.url })

    await expect(run(searxng, 'news.search', { query: 'postgres', timeRange: 'week' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ title: 'Result 1', url: 'https://example.org/item-1', publishedDate: '2026-12-24T08:00:00Z' }],
    })
    await expect(run(searxng, 'images.search', { query: 'diagram' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ title: 'Result 1', imageUrl: 'https://example.org/img-1.png', resolution: '800x600' }],
    })
    await expect(run(searxng, 'suggestions.list', { query: 'searx' }, context)).resolves.toMatchObject({
      more: false,
      data: { query: 'searx', suggestions: ['searxng', 'searxng docker'] },
    })
    await expect(run(searxng, 'instance.config', { enabledOnly: true }, context)).resolves.toMatchObject({
      more: false,
      data: {
        instanceName: 'Local SearXNG',
        version: '2026.12.23+83df62b08',
        engines: [{ name: 'duckduckgo', shortcut: 'ddg', enabled: true }],
      },
    })
    await expect(run(searxng, 'instance.health', {}, context)).resolves.toMatchObject({
      data: { healthy: true, status: 200, message: 'OK' },
    })

    const missingServer = await appServer(() => undefined)
    await expect(run(searxng, 'suggestions.list', { query: 'test' }, appContext(searxng, { baseUrl: missingServer.url }))).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('rejects answers in an unknown format with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(() => ({ json: { unexpected: true } }))
    const context = appContext(searxng, { baseUrl: server.url })
    await expect(run(searxng, 'web.search', { query: 'test' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
    await expect(run(searxng, 'suggestions.list', { query: 'test' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
  })

  it('matches presentation views and result fields against real SearXNG answers', async () => {
    const server = await appServer(({ path, query }) => {
      if (path === '/search' && query.get('format') === 'json') {
        const page = Number(query.get('pageno') ?? '1')
        const category = query.get('categories') ?? 'general'
        return {
          json: {
            query: query.get('q') ?? '',
            results: page === 1 ? [searchResult(1, category)] : [],
            answers: [],
            corrections: [],
            infoboxes: [],
            suggestions: [],
            unresponsive_engines: [],
          },
        }
      }
      if (path === '/autocompleter') {
        return {
          headers: { 'content-type': 'application/x-suggestions+json' },
          body: JSON.stringify(['searx', ['searxng', 'searxng docker'], [], [], { 'google:suggestrelevance': [600, 550] }]),
        }
      }
      if (path === '/config') {
        return {
          json: {
            instance_name: 'Local SearXNG',
            version: '2026.12.23+83df62b08',
            categories: ['general', 'news', 'images'],
            autocomplete: 'duckduckgo',
            safe_search: 1,
            engines: [{ name: 'duckduckgo', shortcut: 'ddg', enabled: true, categories: ['general'] }],
          },
        }
      }
      if (path === '/healthz') return { headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'OK' }
      return undefined
    })
    const context = appContext(searxng, { baseUrl: server.url })
    const presentation = searxng.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#3050ff')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        case 'table':
          return (view.columns ?? []).map(col => col.field)
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(searxng, view.operation, view.input, context)
      expect(out.data).toBeDefined()
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'web.search': { query: 'postgres' },
      'news.search': { query: 'postgres' },
      'images.search': { query: 'diagram' },
      'suggestions.list': { query: 'searx' },
      'instance.config': { enabledOnly: true },
      'instance.health': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(searxng, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }
  })
})
