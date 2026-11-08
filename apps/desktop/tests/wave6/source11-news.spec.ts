/** Selected Reuters authors retain publisher article identities and reject challenges and malformed lists. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { loadOpenCliCommand, openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { reutersArticleDetail, reutersAuthorUpdates } from '../../src/feed-sources/wave6/source11-news.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

const account = 'https://www.reuters.com/account/sign-in/'
const row = { canonical_url: '/technology/author-story-2026-11-07/', title: 'Author story',
  description: 'Publisher synopsis', published_time: '2026-11-07T01:02:03Z', website: 'reuters',
  authors: [{ name: 'Stephen Nellis', topic_url: '/authors/stephen-nellis/' }] }
const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })

it('loads the registered author resource with the existing public verification and detail operations', async () => {
  const source = openCliFeedDescriptors.find(candidate => candidate.sourceName === 'Reuters')
  if (!source || source.commands.F5 !== reutersAuthorUpdates) throw new Error('Missing Reuters author flow')
  expect(source.publicVerificationUrl).toBe(account)
  await expect(loadOpenCliCommand(reutersAuthorUpdates)).resolves.toMatchObject({
    access: 'read', browser: true, args: [{ name: 'author', required: true }],
  })
  for (const input of [undefined, 'stephen-nellis\n', '../world', 'a'.repeat(101)]) {
    await expect(runFeedCommand(source, reutersAuthorUpdates, null, 20, 50000, input)).rejects.toThrow('Invalid feed resource')
  }
  const detail = source.detail
  if (!detail || !detail.command.input) throw new Error('Missing Reuters detail command')
  expect(detail).toBe(reutersArticleDetail)
  await expect(loadOpenCliCommand(detail.command)).resolves.toMatchObject({ access: 'read', browser: true })
  expect(detail.input).toBe('url')
  expect(new RegExp(`^(?:${detail.command.input.pattern})$`).test('https://www.reuters.com' + row.canonical_url)).toBe(true)
})

it('reads the exact retained article body and marks omitted graphics as truncated', async () => {
  vi.stubGlobal('location', new URL(account))
  const url = 'https://www.reuters.com' + row.canonical_url
  const sessionFetch = vi.fn<typeof fetch>(async (input) => {
    if (!(input instanceof URL)) throw new Error('Expected publisher URL')
    expect(input.pathname).toBe('/pf/api/v3/content/fetch/article-by-id-or-url-v1')
    expect(JSON.parse(input.searchParams.get('query') ?? '')).toEqual({ website: 'reuters', website_url: row.canonical_url })
    return Response.json({ result: { ...row, content_elements: [
      { type: 'paragraph', content: 'First <a href="https://www.reuters.com/">paragraph</a>.' },
      { type: 'header', content: 'Section' }, { type: 'graphic' }, { type: 'paragraph', content: 'Second paragraph.' },
    ] } })
  })
  if (reutersArticleDetail.command.driver !== 'local') throw new Error('Expected local detail')
  await expect(reutersArticleDetail.command.read({ page, args: { url }, fetch: vi.fn(), sessionFetch })).resolves.toEqual([
    { id: url, url, title: row.title, publishedAt: row.published_time, content: {
      text: '<p>First <a href="https://www.reuters.com/">paragraph</a>.</p>\n<h2>Section</h2>\n<p>Second paragraph.</p>',
      format: 'html', truncated: true,
    } },
  ])
  const alias = 'https://reuters.com' + row.canonical_url.slice(0, -1)
  const aliasRows = await reutersArticleDetail.command.read({ page, args: { url: alias }, fetch: vi.fn(), sessionFetch })
  expect(aliasRows).toMatchObject([{ id: alias, url }])
})

it('refuses another article identity or a metadata-only detail response', async () => {
  vi.stubGlobal('location', new URL(account))
  const url = 'https://www.reuters.com' + row.canonical_url
  if (reutersArticleDetail.command.driver !== 'local') throw new Error('Expected local detail')
  const read = (result: object) => reutersArticleDetail.command.driver === 'local'
    ? reutersArticleDetail.command.read({ page, args: { url }, fetch: vi.fn(), sessionFetch: async () => Response.json({ result }) })
    : Promise.reject(new Error('Expected local detail'))
  await expect(read({ ...row, canonical_url: '/world/different-story-2026-11-07/', content_elements: [] })).rejects.toThrow('identity')
  await expect(read({ ...row, content_elements: [] })).rejects.toThrow('text is unavailable')
  await expect(read({ ...row, content_elements: [{ type: 'graphic' }] })).rejects.toThrow('text is unavailable')
  await expect(read({ ...row, content_elements: [{ type: 'paragraph', content: 123 }] })).rejects.toThrow('text')
})

it('requests only the selected author topic and retains canonical URLs for existing detail reads', async () => {
  vi.stubGlobal('location', new URL(account))
  const sessionFetch = vi.fn<typeof fetch>(async (input) => {
    if (!(input instanceof URL)) throw new Error('Expected the declared publisher URL')
    const target = input
    expect(target.origin).toBe('https://www.reuters.com')
    expect(target.pathname).toBe('/pf/api/v3/content/fetch/articles-by-topic-v1')
    expect(JSON.parse(target.searchParams.get('query') ?? '')).toEqual({
      offset: 0, size: 20, topic_url: '/authors/stephen-nellis/', website: 'reuters',
    })
    return Response.json({ result: { articles: [row] } })
  })
  await expect(reutersAuthorUpdates.read({ page, args: { author: 'stephen-nellis' }, fetch: vi.fn(), sessionFetch }))
    .resolves.toEqual([{ id: 'https://www.reuters.com' + row.canonical_url,
      url: 'https://www.reuters.com' + row.canonical_url, title: row.title, summary: row.description, publishedAt: row.published_time }])
  expect(sessionFetch).toHaveBeenCalledTimes(1)
})

it('refuses invalid selectors and an unrelated browser page before making a request', async () => {
  vi.stubGlobal('location', new URL(account))
  const sessionFetch = vi.fn<typeof fetch>()
  for (const author of ['../world', 'https://other.example', '', 'a'.repeat(101)]) {
    await expect(reutersAuthorUpdates.read({ page, args: { author }, fetch: vi.fn(), sessionFetch })).rejects.toThrow('selector')
  }
  vi.stubGlobal('location', new URL('https://other.example/account/sign-in/'))
  await expect(reutersAuthorUpdates.read({ page, args: { author: 'stephen-nellis' }, fetch: vi.fn(), sessionFetch }))
    .rejects.toThrow('different page')
  expect(sessionFetch).not.toHaveBeenCalled()
})

it('reports provider verification and refuses empty, unrelated, duplicate, or cross-origin article lists', async () => {
  vi.stubGlobal('location', new URL(account))
  const read = (response: Response) => reutersAuthorUpdates.read({ page, args: { author: 'stephen-nellis' }, fetch: vi.fn(),
    sessionFetch: async () => response })
  await expect(read(new Response('Verification', { status: 401, headers: { 'x-datadome': 'protected' } })))
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  await expect(read(new Response('Denied', { status: 403 }))).rejects.toThrow('unavailable')
  for (const payload of [{ result: { articles: [] } }, { result: { latest: [row] } }]) {
    await expect(read(Response.json(payload))).rejects.toThrow('article list')
  }
  for (const articles of [[row, row], [{ ...row, canonical_url: '//other.example/world/story-2026-11-07/' }],
    [{ ...row, published_time: 'not-a-date' }], [{ ...row, title: '' }],
    [{ ...row, authors: [{ name: 'Another writer', topic_url: '/authors/another-writer/' }] }],
    [{ ...row, website: 'another-site' }]]) {
    await expect(read(Response.json({ result: { articles } }))).rejects.toThrow('author article')
  }
})
