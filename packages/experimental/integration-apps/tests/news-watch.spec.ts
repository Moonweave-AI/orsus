/** Offline HTTP responses for geographic coverage and per-watch comparisons. */
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { afterEach, expect, it, vi } from 'vitest'
import { publicDataApps } from '../src/apps/public-data.ts'
import { registrySearchApps } from '../src/apps/registry-search.ts'
import { appContext, run } from './support/app-server.ts'

const watchId = 'a59a7bcc-3c83-4ad2-adef-f93be88ea1fc'
let clock = 100000
afterEach(() => { vi.restoreAllMocks() })

function fixture(id: string, ...answers: Response[]) {
  const app = [...publicDataApps, ...registrySearchApps].find(item => item.id === id)!
  const baseUrl = app.server.kind === 'fixed' ? app.server.url : 'https://monitor.invalid'
  const values = { token: 'fixture-only' }
  const context = appContext(app, { baseUrl, values, maxItems: 2 })
  const seen: Request[] = []
  const sleep = vi.fn(async () => {})
  vi.spyOn(performance, 'now').mockImplementation(() => clock += 5100)
  const http = createAppHttp({
    baseUrl, method: app.auth[0]!, values: async () => values, signal: context.signal, timeoutMs: 5000, maxBytes: 50000,
    maxRetries: 2, maxWaitMs: 60000, sleep, resolveHost: () => ['192.0.2.1'],
    fetch: async (url, init) => {
      seen.push(new Request(url, init))
      return answers.shift()!
    },
  })
  return { seen, sleep, read: (op: string, input: object) => run(app, op, input, { ...context, http }) }
}

it.each([['language', 'TimelineLang', 'French', 'Spanish'], ['country', 'TimelineSourceCountry', 'France', 'Spain']])(
  'preserves %s labels across the latest bins', async (groupBy, mode, first, second) => {
    const { read, seen } = fixture('gdelt', Response.json({ timeline: [
      { series: first, data: [{ date: '20261203T000000Z', value: 2 }] },
      { series: second, data: [{ date: '20261201T000000Z', value: 3 }, { date: '20261202T000000Z', value: 1 }] },
    ] }))
    expect(await read('coverage.timeline', { query: 'climate', groupBy, sourceCountry: 'Mexico', sourceLanguage: 'Spanish' }))
      .toMatchObject({ data: [{ [groupBy]: second, percent: 1 }, { [groupBy]: first, percent: 2 }], more: true })
    expect(Object.fromEntries(new URL(seen[0]!.url).searchParams)).toEqual({
      query: 'climate sourcelang:Spanish sourcecountry:Mexico', timespan: '24h', mode, format: 'json',
    })
    expect(seen[0]!.headers.get('user-agent')).toContain('Orsus/')
  },
)

it('applies source filters to links and rejects missing group labels', async () => {
  const { read, seen } = fixture('gdelt', Response.json({ articles: [] }), Response.json({ timeline: [{ data: [] }] }))
  await expect(read('articles.search', { query: 'climate', sourceCountry: 'MX OR USA' })).rejects.toThrow()
  await read('articles.search', { query: 'climate', sourceCountry: 'MX' })
  expect(new URL(seen[0]!.url).searchParams.get('query')).toBe('climate sourcecountry:MX')
  await expect(read('coverage.timeline', { query: 'climate', groupBy: 'language' })).rejects.toMatchObject({ problem: 'bad-answer' })
})

it.each([['empty', {}, null], ['baseline', { 101: '/private/path' }, 101]] as const)(
  'reports %s without reading a difference', async (state, history, to) => {
    const { read, seen } = fixture('changedetection', Response.json(history))
    const result = await read('watches.list', { watchId })
    expect(result).toMatchObject({ data: [{ id: watchId, state, from: null, to }] })
    expect(JSON.stringify(result)).not.toContain('/private')
    expect(seen.map(item => new URL(item.url).pathname)).toEqual([`/api/v1/watch/${watchId}/history`])
  },
)

it.each([['changed', 'a'.repeat(500), true], ['unchanged', '', false]] as const)(
  'compares pinned timestamps and reports %s', async (state, text, more) => {
    const { read, seen } = fixture('changedetection', Response.json({ 99: 'a', 100: 'b', 101: 'c' }), new Response(text))
    const result = await read('watches.list', { watchId })
    expect(result).toMatchObject({ data: [{ state, from: 100, to: 101, difference: more ? 'a'.repeat(319) + '…' : '' }], more })
    expect(seen[1]!.url).toBe(`https://monitor.invalid/api/v1/watch/${watchId}/difference/100/101?format=text&changesOnly=true`)
    expect(seen.every(r => r.method === 'GET' && r.headers.get('x-api-key') === 'fixture-only')).toBe(true)
  },
)

it('rejects ambiguous input, malformed timestamps and HTML responses', async () => {
  const { read, seen } = fixture('changedetection', Response.json({ old: 'a' }), Response.json({ 99: 'a', 100: 'b' }),
    new Response('login', { headers: { 'content-type': 'text/html' } }))
  await expect(read('watches.list', { watchId, query: 'title' })).rejects.toThrow()
  await expect(read('watches.list', { watchId: '../' })).rejects.toThrow()
  expect(seen).toHaveLength(0)
  await expect(read('watches.list', { watchId })).rejects.toMatchObject({ problem: 'bad-answer' })
  await expect(read('watches.list', { watchId })).rejects.toMatchObject({ problem: 'bad-answer' })
})

it.each([['gdelt', 'coverage.timeline', { query: 'climate' }], ['changedetection', 'watches.list', { watchId }]] as const)(
  'stops %s on the first 429 and keeps Retry-After', async (id, op, input) => {
    const { read, seen, sleep } = fixture(id, new Response('private', { status: 429, headers: { 'retry-after': '8' } }))
    await expect(read(op, input)).rejects.toMatchObject({ status: 429, problem: 'rate-limited', retryAfterMs: 8000 })
    expect(seen).toHaveLength(1)
    expect(sleep).not.toHaveBeenCalled()
  },
)
