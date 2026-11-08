import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { WebRuntime } from '@moonweaveai/dsh-web'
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
  it('uses the local default when the setting is blank', () => {
    expect(resolveSearxngBaseURL(undefined)).toBe(SEARXNG_DEFAULT_BASE_URL)
    expect(resolveSearxngBaseURL('  ')).toBe(SEARXNG_DEFAULT_BASE_URL)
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
