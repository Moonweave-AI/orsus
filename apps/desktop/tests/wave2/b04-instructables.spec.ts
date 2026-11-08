import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave2/b04.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.instructables.com'
const command = feeds.find(feed => feed.sourceName === 'Instructables')?.commands.F2
if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing the Instructables account reader')

function browser(...responses: Response[]) {
  const dom = new JSDOM(`<script id="js-page-context" type="application/json">${JSON.stringify({
    remoteHost: origin, typesenseProxy: '/api_proxy/search', typesenseApiKey: 'cHVibGljLWZpeHR1cmU=',
  })}</script>`, { url: origin + '/' })
  const upstream = vi.fn<typeof fetch>(async () => {
    const response = responses.shift()
    if (!response) throw new Error('Unexpected Instructables request')
    return response
  })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('fetch', upstream)
  const page = feedPageFixture({ evaluate: async <Input, Output>(run: (value: Input) => Output, value: Input) => run(value) })
  const fetch: typeof globalThis.fetch = vi.fn(async () => { throw new Error('Unexpected non-browser request') })
  return { upstream, page, fetch, args: {} }
}

const viewer = () => Response.json({ id: 'A001234567' })
const projects = (...keys: string[]) => Response.json({ results: [{
  found: keys.length, page: 1, search_cutoff: false, hits: keys.map((key, index) => ({ document: {
    id: `E4A3QI0MQK1ZZK${index}`, title: `Project ${index + 1}`, urlString: `Project-${index + 1}`,
    followKeys: [key], publishDate: 1781939597000 - index * 1_000, status: 'PUBLISHED',
  } })),
}] })

const follows = () => Response.json({
  authors: ['theSTEMpedia', 'Technovation', 'A Maker'].map(screenName => ({ screenName })),
  categories: [{ name: 'circuits', channels: [{ name: 'robots' }] }],
})

afterEach(() => vi.unstubAllGlobals())

it('reads published project updates with every native author and category included in the query', async () => {
  const context = browser(viewer(), follows(), projects('member/theSTEMpedia', 'circuits/robots'), viewer())
  await expect(command.read(context)).resolves.toMatchObject([
    { id: 'E4A3QI0MQK1ZZK0', title: 'Project 1', url: origin + '/Project-1/', publishedAt: '2026-06-20T07:13:17.000Z' },
    { id: 'E4A3QI0MQK1ZZK1', title: 'Project 2', url: origin + '/Project-2/' },
  ])
  const request = context.upstream.mock.calls[2]
  expect(request?.[0]).toBe('/api_proxy/search/multi_search/')
  expect(request?.[1]).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
  const body = request?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  expect(JSON.parse(body)).toMatchObject({ searches: [{
    sort_by: 'publishDate:desc',
    filter_by: 'status:=PUBLISHED && followKeys:=[\x60member/theSTEMpedia\x60,\x60member/Technovation\x60,\x60member/A Maker\x60,\x60circuits/robots\x60] && indexTags:!=external',
  }] })
})

it('rejects unrelated projects and a change of account during the read', async () => {
  await expect(command.read(browser(viewer(), follows(), projects('member/other')))).rejects.toThrow('Invalid Instructables followed project')
  await expect(command.read(browser(viewer(), follows(), projects('member/theSTEMpedia'), Response.json({
    id: 'B001234567',
  })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('avoids an unfiltered lookup for an empty following list and rejects signed-out sessions', async () => {
  const context = browser(viewer(), Response.json({ authors: [], categories: [] }), viewer())
  await expect(command.read(context)).resolves.toEqual([])
  expect(context.upstream.mock.calls.map(([request]) => request)).toEqual(['/json-api/whoAmI', '/json-api/whatDoIFollow', '/json-api/whoAmI'])
  await expect(command.read(browser(Response.json({}, { status: 401 })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('keeps the requested head when the provider applies its own larger page size', async () => {
  const context = browser(viewer(), follows(), projects(...Array.from({ length: 60 }, () => 'member/theSTEMpedia')), viewer())
  const value = await command.read(context)
  if (!Array.isArray(value)) throw new Error('Expected Instructables feed rows')
  const rows: readonly unknown[] = value
  expect(rows).toHaveLength(20)
  expect(rows[0]).toMatchObject({ id: 'E4A3QI0MQK1ZZK0' })
  for (const row of rows.slice(1)) expect(row).toEqual(expect.any(Object))
})
