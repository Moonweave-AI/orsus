/** Reuters' public Trending Stories request and ranked article identity. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

const site = 'https://www.reuters.com'
const account = `${site}/account/sign-in/`
const rows = [
  { canonical_url: '/world/first-article-2026-11-04/', title: 'First article', description: 'First publisher summary',
    website: 'reuters', source: { name: 'Reuters' } },
  { canonical_url: '/business/second-article-2026-11-06/', title: 'Second article', description: 'Second publisher summary',
    website: 'reuters', source: { name: 'Reuters' } },
]

it('collects Reuters Trending Stories in source order through its public registration page', async () => {
  const source = openCliFeedDescriptors.find(candidate => candidate.sourceName === 'Reuters')
  const command = source?.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing Reuters Trending Stories')
  expect(source?.publicVerificationUrl).toBe(account)
  expect(command).toMatchObject({ authentication: 'anonymous', origin: account, maxRequests: 1 })
  const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  const sessionFetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(requestUrl(input))
    expect(url.origin).toBe(site)
    expect(url.pathname).toBe('/pf/api/v3/content/fetch/articles-by-trends-v1')
    expect(url.searchParams.get('query')).toBe('{"website":"reuters","size":4}')
    expect(url.searchParams.get('_website')).toBe('reuters')
    expect(init).toBeUndefined()
    return Response.json({ result: { articles: rows } })
  })
  vi.stubGlobal('location', new URL(account))
  await expect(command.read({ page, args: {}, fetch: vi.fn(), sessionFetch })).resolves.toEqual(rows.map(row => ({
    id: site + row.canonical_url, url: site + row.canonical_url, title: row.title, summary: row.description,
  })))
  expect(sessionFetch).toHaveBeenCalledTimes(1)
  vi.stubGlobal('location', new URL(`${site}/my-news/`))
  await expect(command.read({ page, args: {}, fetch: vi.fn(), sessionFetch })).rejects.toThrow('different page')
  expect(sessionFetch).toHaveBeenCalledTimes(1)
})

it('reports the Reuters verification response and rejects an unrelated or duplicate list', async () => {
  const command = openCliFeedDescriptors.find(candidate => candidate.sourceName === 'Reuters')?.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing Reuters Trending Stories')
  vi.stubGlobal('location', new URL(account))
  const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  const read = (response: Response) => command.read({ page, args: {}, fetch: vi.fn(), sessionFetch: async () => response })
  await expect(read(new Response('Verification', { status: 401, headers: { 'x-datadome': 'protected' } })))
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  await expect(read(Response.json({ result: { latest: rows } }))).rejects.toThrow('Invalid Reuters Trending Stories list')
  await expect(read(Response.json({ result: { articles: [rows[0], rows[0]] } }))).rejects.toThrow('Invalid Reuters Trending Stories article')
  await expect(read(Response.json({ result: { articles: [{ ...rows[0], canonical_url: '//other.example/article-2026-11-06/' }] } })))
    .rejects.toThrow('Invalid Reuters Trending Stories article')
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
