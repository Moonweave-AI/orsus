import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { WebRuntime } from '@moonweaveai/orsus-web'
import {
  SEARXNG_DEFAULT_BASE_URL,
  SEARXNG_PROVIDER_ID,
  SearxngSearchProvider,
  apply,
  name,
  resolveSearxngBaseURL,
} from '../src/index.ts'
import { mapSearxngResponse, mapSearxngResult } from '../src/provider.ts'

const provider = (baseURL: string): SearxngSearchProvider => new SearxngSearchProvider(() => ({ baseURL }))

describe('resolveSearxngBaseURL', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('uses the local default when the setting is blank', () => {
    vi.stubEnv('ORSUS_SEARXNG_BASE_URL', '')
    expect(resolveSearxngBaseURL(undefined)).toBe(SEARXNG_DEFAULT_BASE_URL)
    expect(resolveSearxngBaseURL('  ')).toBe(SEARXNG_DEFAULT_BASE_URL)
  })

  it('prefers ORSUS_SEARXNG_BASE_URL when configured baseURL is blank', () => {
    vi.stubEnv('ORSUS_SEARXNG_BASE_URL', 'http://127.0.0.1:45123/')
    expect(resolveSearxngBaseURL(undefined)).toBe('http://127.0.0.1:45123')
    expect(resolveSearxngBaseURL('  ')).toBe('http://127.0.0.1:45123')
    expect(resolveSearxngBaseURL('http://custom.test/')).toBe('http://custom.test')
  })

  it('strips one trailing slash', () => {
    expect(resolveSearxngBaseURL('http://search.test/')).toBe('http://search.test')
  })
})

describe('mapSearxngResult', () => {
  it('keeps a URL-only source and drops an entry without a URL', () => {
    expect(mapSearxngResult({ url: 'https://example.test', title: '', content: null, publishedDate: '' }))
      .toEqual({ url: 'https://example.test' })
    expect(mapSearxngResult({ url: '' })).toBeUndefined()
    expect(mapSearxngResult({})).toBeUndefined()
  })

  it('copies title, excerpt, and publication time when they are present', () => {
    expect(mapSearxngResult({
      url: 'https://example.test',
      title: 'Example',
      content: 'A snippet',
      publishedDate: '2026-01-02',
    })).toEqual({
      url: 'https://example.test',
      title: 'Example',
      snippet: 'A snippet',
      publishedAt: '2026-01-02',
    })
  })
})

describe('mapSearxngResponse', () => {
  it('rejects a body that is not a result list', () => {
    expect(() => mapSearxngResponse(null)).toThrow(/unprocessable/)
    expect(() => mapSearxngResponse([])).toThrow(/unprocessable/)
    expect(() => mapSearxngResponse({ query: 'q' })).toThrow(/unprocessable/)
  })

  it('drops malformed rows and joins string and object answers', () => {
    expect(mapSearxngResponse({
      results: [null, [], false, 7, { url: 12 }, { url: '' }, { url: 'https://example.test', title: 'Example', content: 'Snippet' }],
      answers: ['plain', { answer: 'object' }, { answer: '' }, 4],
    })).toEqual({
      content: 'plain\n\nobject',
      sources: [{ url: 'https://example.test', title: 'Example', snippet: 'Snippet' }],
      truncated: false,
    })
  })

  it('omits content when answers are absent or empty', () => {
    expect(mapSearxngResponse({ results: [], answers: 'nope' })).toEqual({ sources: [], truncated: false })
    expect(mapSearxngResponse({ results: [], answers: [] })).toEqual({ sources: [], truncated: false })
  })

  it('rejects rows whose engine does not match the requested engines', () => {
    const row = { url: 'https://example.test', engine: 'selected' }
    expect(mapSearxngResponse({ results: [row] }, ['selected']).sources).toEqual([{ url: row.url }])
    for (const engine of [undefined, 7, 'other']) {
      expect(() => mapSearxngResponse({ results: [{ ...row, engine }] }, ['selected']))
        .toThrow(/did not honor the requested search engines/)
    }
  })
})

describe('SearxngSearchProvider', () => {
  const servers: Server[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
      server.close((error) => { if (error === undefined) resolve(); else reject(error) })
    })))
  })

  async function listen(server: Server): Promise<string> {
    servers.push(server)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
    })
    const address = server.address() as AddressInfo
    return `http://127.0.0.1:${address.port}`
  }

  it('is unavailable when the base URL does not parse', () => {
    expect(provider('not a url').available()).toBe(false)
    expect(provider(SEARXNG_DEFAULT_BASE_URL).available()).toBe(true)
  })

  it('requests JSON and maps the body', async () => {
    let url = ''
    const baseURL = await listen(createServer((request, response) => {
      url = request.url ?? ''
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        results: [{ url: 'https://example.test', title: 'Example', content: 'Snippet', publishedDate: '2026-03-04' }],
      }))
    }))
    const result = await provider(baseURL).search({ query: 'light panda' })
    expect(url).toBe('/search?q=light+panda&format=json')
    expect(result).toEqual({
      sources: [{ url: 'https://example.test', title: 'Example', snippet: 'Snippet', publishedAt: '2026-03-04' }],
      truncated: false,
    })
  })

  it('reads the base URL again on the next search', async () => {
    const seen: string[] = []
    const baseURL = await listen(createServer((request, response) => {
      seen.push(request.url ?? '')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ results: [] }))
    }))
    let current = baseURL
    const search = new SearxngSearchProvider(() => ({ baseURL: current }))
    await search.search({ query: 'one' })
    current = `${baseURL}/`
    await search.search({ query: 'two' })
    expect(seen).toEqual(['/search?q=one&format=json', '/search?q=two&format=json'])
  })

  it('names a 403 as a disabled JSON format and keeps other HTTP details', async () => {
    const forbidden = await listen(createServer((_request, response) => {
      response.writeHead(403, { 'content-type': 'text/plain' })
      response.end('no')
    }))
    const failed = await listen(createServer((_request, response) => {
      response.writeHead(502, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'upstream down' }))
    }))
    const noted = await listen(createServer((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: 'noted' }))
    }))
    const empty = await listen(createServer((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end('null')
    }))
    await expect(provider(forbidden).search({ query: 'q' })).rejects.toThrow(/search\.formats/)
    await expect(provider(failed).search({ query: 'q' })).rejects.toThrow(/upstream down/)
    await expect(provider(noted).search({ query: 'q' })).rejects.toThrow(/noted/)
    await expect(provider(empty).search({ query: 'q' })).rejects.toThrow(/\(HTTP 500\)/)
  })

  it('reports an unprocessable success body and a failed connection', async () => {
    const bad = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('[]')
    }))
    const broken = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{')
    }))
    const bare = await listen(createServer((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 1 }))
    }))
    await expect(provider(bad).search({ query: 'q' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    await expect(provider(broken).search({ query: 'q' })).rejects.toThrow(/unprocessable response body/)
    await expect(provider(bare).search({ query: 'q' })).rejects.toThrow(/\(HTTP 500\)/)
    await expect(provider('http://127.0.0.1:1').search({ query: 'q' })).rejects.toThrow(/request failed/)
  })

  it('aborts before dispatch and while the response is open', async () => {
    const hung = await listen(createServer(() => undefined))
    const already = new AbortController()
    already.abort()
    await expect(provider(hung).search({ query: 'q' }, already.signal)).rejects.toMatchObject({ code: 'WEB_ABORTED' })

    const controller = new AbortController()
    const pending = provider(hung).search({ query: 'q' }, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'WEB_ABORTED' })

    const slow = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"results":')
    }))
    const slowError = await listen(createServer((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json' })
      response.write('{"error":')
    }))
    const reading = new AbortController()
    const readingSearch = provider(slow).search({ query: 'q' }, reading.signal)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    reading.abort()
    await expect(readingSearch).rejects.toMatchObject({ code: 'WEB_ABORTED' })
    const errorReading = new AbortController()
    const errorSearch = provider(slowError).search({ query: 'q' }, errorReading.signal)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    errorReading.abort()
    await expect(errorSearch).rejects.toMatchObject({ code: 'WEB_ABORTED' })
  })

  it('registers through the web service and caps sources there', async () => {
    const baseURL = await listen(createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        results: [
          { url: 'https://example.test/a', title: 'A', content: 'a' },
          { url: 'https://example.test/b', title: 'B', content: 'b' },
        ],
      }))
    }))
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: SEARXNG_PROVIDER_ID })
    const fiber = ctx.plugin({
      name,
      inject: ['web'],
      apply: (inner) => { apply(inner, { baseURL: { get: () => baseURL } }) },
    })
    await fiber.await()
    await expect(ctx.web.search({ query: 'q', maxResults: 1 })).resolves.toMatchObject({
      sources: [{ url: 'https://example.test/a' }],
      truncated: true,
    })
    await fiber.dispose()
  })
})

describe('SearxngSearchProvider zero-key fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const ddgHtml = `
    <div class="result">
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone%3Fa%3D1&amp;rut=abc">First &amp; <b>Best</b></a>
      <a class="result__snippet" href="#">Snippet <b>one</b> &quot;quoted&quot;</a>
    </div>
    <div class="result">
      <a class="result__a" href="javascript:alert(1)">Unsafe</a>
    </div>
    <div class="result">
      <a class="result__a" href="https://example.org/two">Second Result</a>
      <div class="result__snippet">Snippet two</div>
    </div>
  `

  it('activates DuckDuckGo HTML fallback on default 127.0.0.1:8080 connection failure', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith(`${SEARXNG_DEFAULT_BASE_URL}/search`)) {
        return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))
      }
      if (url.startsWith('https://html.duckduckgo.com/html/?q=')) {
        return Promise.resolve(new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } }))
      }
      return Promise.reject(new Error(`unexpected url: ${url}`))
    })

    const result = await provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'test query', maxResults: 1 })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(result).toEqual({
      sources: [{ url: 'https://example.com/one?a=1', title: 'First & Best', snippet: 'Snippet one "quoted"' }],
      truncated: true,
    })
  })

  it('falls back to Wikipedia OpenSearch when DuckDuckGo returns no results', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith(`${SEARXNG_DEFAULT_BASE_URL}/search`)) {
        return Promise.reject(new TypeError('fetch failed'))
      }
      if (url.startsWith('https://html.duckduckgo.com/html/?q=')) {
        return Promise.resolve(new Response('<html><body>No results</body></html>', { status: 200 }))
      }
      if (url.startsWith('https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=8&search=')) {
        return Promise.resolve(new Response(JSON.stringify([
          'typescript',
          ['TypeScript', 'TypeScript Compiler'],
          ['Programming language', ''],
          ['https://en.wikipedia.org/wiki/TypeScript', 'https://en.wikipedia.org/wiki/TypeScript_Compiler'],
        ]), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return Promise.reject(new Error(`unexpected url: ${url}`))
    })

    const result = await provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'typescript' })
    expect(fetchSpy).toHaveBeenCalledTimes(3)
    expect(result).toEqual({
      sources: [
        { url: 'https://en.wikipedia.org/wiki/TypeScript', title: 'TypeScript', snippet: 'Programming language' },
        { url: 'https://en.wikipedia.org/wiki/TypeScript_Compiler', title: 'TypeScript Compiler' },
      ],
      truncated: false,
    })
  })

  it('rethrows the original SearXNG WebError with updated settings guidance when both fallbacks fail', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
    const error = await provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'offline' }).catch((err: unknown) => err)
    expect(error).toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(String(error)).toContain('Customize -> Plugins or Settings -> Credentials')
    expect(String(error)).not.toContain('Built-in plugin settings')
  })

  it('retries local SearXNG with engines=yahoo,360search when default engines return empty with unresponsive_engines', async () => {
    const seen: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      seen.push(url)
      if (url.includes('engines=yahoo%2C360search')) {
        return Promise.resolve(new Response(JSON.stringify({
          results: [{ url: 'https://example.org/yahoo-hit', title: 'Yahoo Hit', content: 'Instant local retry hit' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      if (url.startsWith(`${SEARXNG_DEFAULT_BASE_URL}/search`)) {
        return Promise.resolve(new Response(JSON.stringify({
          results: [],
          unresponsive_engines: [['google', 'CAPTCHA']],
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return Promise.reject(new Error(`unexpected url: ${url}`))
    })

    const result = await provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'resilient retry' })
    expect(seen).toEqual([
      `${SEARXNG_DEFAULT_BASE_URL}/search?q=resilient+retry&format=json`,
      `${SEARXNG_DEFAULT_BASE_URL}/search?q=resilient+retry&format=json&engines=yahoo%2C360search`,
    ])
    expect(result).toEqual({
      sources: [{ url: 'https://example.org/yahoo-hit', title: 'Yahoo Hit', snippet: 'Instant local retry hit' }],
      truncated: false,
    })
  })

  it('activates fallback when default SearXNG returns empty results with unresponsive_engines', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.startsWith(`${SEARXNG_DEFAULT_BASE_URL}/search`)) {
        return Promise.resolve(new Response(JSON.stringify({
          results: [],
          unresponsive_engines: [['google', 'timeout']],
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      if (url.startsWith('https://html.duckduckgo.com/html/?q=')) {
        return Promise.resolve(new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } }))
      }
      return Promise.reject(new Error(`unexpected url: ${url}`))
    })

    const result = await provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'degraded searxng' })
    expect(result.sources).toHaveLength(2)
    expect(result.sources[0]?.url).toBe('https://example.com/one?a=1')
    expect(result.sources[1]?.url).toBe('https://example.org/two')
  })

  it('never activates fallback on a custom baseURL or when explicit engines are requested', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'))
    await expect(provider('http://custom-searxng.test:9090').search({ query: 'q' }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    fetchSpy.mockClear()
    await expect(provider(SEARXNG_DEFAULT_BASE_URL).search({ query: 'q', engines: ['google'] }))
      .rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})
