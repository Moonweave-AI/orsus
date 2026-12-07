import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { wave4D13Routes } from '../../src/platform-batches/wave4/d13.ts'

const canonical = 'https://www.glassdoor.com/blog/glassdoor-announces-best-places-to-work-2026/'
const heading = 'Best Places to Work 2026: Top 10 U.S. large companies'
const rank = wave4D13Routes.find(route => route.sourceName === 'Glassdoor' && route.flow === 'F4')
if (!rank?.parse) throw new Error('Missing Glassdoor employer ranking reader')
const read = rank.parse

function award() {
  const numbers = Array.from({ length: 10 }, (_, index) => index + 1)
  return `<link rel="canonical" href="${canonical}"><main><article><div><h2>${heading}</h2></div>
    <div><p>Ten large employers.</p></div><div><ol>${numbers.map(number => `<li>Company &amp; Co ${number}</li>`).join('')}</ol></div>
    ${numbers.map(number => `<div><p><strong>#${number}</strong> <a href="https://www.glassdoor.com/Overview/Working-at-Company-${number}-EI_IE${100 + number}.11,23.htm">Company &amp; Co ${number}</a></p></div>
      <div><p><strong>Industry:</strong> Services</p></div><p>Employee excerpt</p>`).join('')}
    </article></main>`
}

it('reads the exact 2026 US large employer ranking in the original order', () => {
  const rows = read(award())
  expect(rows.map(item => item.id)).toEqual(['101', '102', '103', '104', '105', '106', '107', '108', '109', '110'])
  expect(rows[0]).toEqual({ id: '101', title: '#1 Company & Co 1', url: 'https://www.glassdoor.com/Overview/Working-at-Company-1-EI_IE101.11,23.htm',
    publishedAt: '2026-01-21T05:00:00Z', summary: `${heading} · Services` })
})

it('rejects a different award or a list without matching native ranked employer links', () => {
  expect(() => read(award().replace(heading, '2026 Best CEOs'))).toThrow('Missing Glassdoor award ranking')
  expect(() => read(award().replace('/Working-at-Company-1-EI_IE101', '/Working-at-Company-1-EI_IE102'))).toThrow('Invalid Glassdoor award employer')
  expect(() => read(award().replace('#1</strong>', '#20</strong>'))).toThrow('Invalid Glassdoor award employer')
})

it('retains and searches posts from the selected public Glassdoor Bowl', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const url = 'https://www.glassdoor.com/Community/technology'
  const id = '55375ce690f5eebe1d2a0f88'
  const postUrl = `${url}/remote-work-discussion`
  const post = {
    _id: '6aa2bc4e05d31bb5a9cbecff', handleUrl: 'remote-work-discussion', canonicalURL: null,
    date: '2026-09-10T14:18:54.134Z', messageData: { text: 'Remote work discussion.\n\nMain post text.' },
  }
  const bowl = { _id: id, handleUrl: 'technology', isVisible: true, isLocked: false }
  const transport = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    expect(request.url).toBe('https://api.glassdoor.com/graph')
    expect(request.method).toBe('POST')
    const body: unknown = await request.json()
    if (!Array.isArray(body) || body.length !== 1) throw new Error('Expected one Glassdoor GraphQL operation')
    const operations: readonly unknown[] = body
    const operation = operations[0]
    if (!operation || typeof operation !== 'object' || !('query' in operation) || typeof operation.query !== 'string'
      || !('variables' in operation)) throw new Error('Expected a Glassdoor query and variables')
    if (operation.query.includes('query GetBowlDetailsCG(')) {
      expect(operation.query).toContain('... on Feed')
      const variables = operation.variables
      if (!variables || typeof variables !== 'object' || !('params' in variables)) throw new Error('Expected Glassdoor query variables')
      const params = variables.params
      if (!params || typeof params !== 'object' || !('idOrHandleUrl' in params)) throw new Error('Expected the selected Glassdoor bowl')
      const handle = params.idOrHandleUrl
      if (handle === 'private') return Response.json([{ data: { getBowlDetailsCG: { ...bowl, handleUrl: 'private', isLocked: true } } }])
      if (handle === 'blocked') return new Response('<title>Security | Glassdoor</title>', { status: 403 })
      expect(['technology', 'wrong-bowl']).toContain(handle)
      return Response.json([{ data: { getBowlDetailsCG: bowl } }])
    }
    expect(operation.query).toContain('query GetBowlPostsCG(')
    expect(operation.variables).toEqual({ params: { idOrHandleUrl: id }, query: { sort: 'byDate', count: 20 } })
    return Response.json([{ data: { getBowlPostsCG: { posts: [post, post] } } }])
  })
  vi.stubGlobal('fetch', transport)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === 'Glassdoor')!
    expect(source.inputFlows).toContain('F3')
    const snapshot = await feeds.readInput(source.id, 'F3', url)
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id: post._id, url: postUrl }] })
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F3', query: 'Remote work' })
    expect(search).toMatchObject({ status: 'ok', items: [{ item: { id: post._id, url: postUrl } }] })
    if (search.status !== 'ok' || !search.items[0]) throw new Error('Expected retained Glassdoor post')
    await expect(feeds.readItem(search.items[0].ref)).resolves.toMatchObject({
      status: 'ok', content: { kind: 'full', text: post.messageData.text },
    })
    for (const target of [
      'https://www.glassdoor.com.evil.example/Community/technology',
      `${url}/remote-work-discussion`,
      'https://www.glassdoor.com/Community/wrong-bowl',
      'https://www.glassdoor.com/Community/private',
      'https://www.glassdoor.com/Community/blocked',
    ]) {
      await expect(feeds.readInput(source.id, 'F3', target)).resolves.toEqual({ status: 'failed' })
    }
    expect(transport).toHaveBeenCalledTimes(5)
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('searches Glassdoor’s public job index and retains only matching native listing IDs', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const url = 'https://www.glassdoor.com/job-listing/designer-JV.htm?jl=1010259346403'
  const record = (listingId: number, link: string) => ({ jobview: {
    job: { listingId, jobTitleText: 'Designer' },
    header: { seoJobLink: link, employer: { name: 'Studio' }, locationName: 'Remote' },
  } })
  const transport = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    expect(request.url).toBe('https://api.glassdoor.com/job-search-next/bff/jobSearchResultsQuery')
    expect(request.method).toBe('POST')
    expect(request.headers.get('gd-csrf-token')).toBe('1')
    expect(await request.json()).toMatchObject({ keyword: 'design', locationType: 'COUNTRY', locationId: 1, pageNumber: 1 })
    return Response.json({ data: { jobListings: { totalJobsCount: 3, jobListings: [
      record(1010259346403, url + '&tracking=removed'), record(1010259346404, url),
      record(1010259346405, 'https://foreign.example/job-listing/elsewhere?jl=1010259346405'),
    ] } } })
  })
  vi.stubGlobal('fetch', transport)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === 'Glassdoor')
    if (!source) throw new Error('Missing Glassdoor source')
    const result = await feeds.search({ mode: 'native', source: source.id, flow: 'F1', query: 'design' })
    expect(result).toMatchObject({ status: 'ok', items: [
      { item: { id: '1010259346403', title: 'Designer', url, summary: 'Studio · Remote' } },
    ] })
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained Glassdoor job')
    const { ref } = result.items[0]
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', hit: { ref, item: { id: '1010259346403' } },
      content: { kind: 'summary', text: 'Studio · Remote' } })
    expect(transport).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
