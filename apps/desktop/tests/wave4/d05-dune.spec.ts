import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { duneCreatorFeeds } from '../../src/feed-sources/wave4/d05-dune.ts'

const origin = 'https://dune.com'
const discover = origin + '/discover/content/relevant?q=author%3Adune&resource-type='
const queryDate = '2026-11-06T08:19:06.568Z'
const dashboardDate = '2026-11-02T16:00:08.898Z'
const command = duneCreatorFeeds.commands.F5
if (command?.driver !== 'local') throw new Error('Expected the Dune creator reader')
const { read } = command
const follow = duneCreatorFeeds.commands.F2
if (follow?.driver !== 'local' || !follow.authPage) throw new Error('Expected the Dune follows reader')
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Dune request') }

function dataset(url: string, name: string, dateModified: string, author = 'dune') {
  return { '@type': 'Dataset', url, name, creator: { name: author, url: `${origin}/${author}` }, dateModified, isAccessibleForFree: true }
}

function catalog(rows: readonly object[]) {
  return `<script type="application/ld+json">${JSON.stringify({
    '@type': 'DataCatalog', name: 'Most Relevant Dune Analytics Content', url: `${origin}/discover`, dataset: rows,
  })}</script>`
}

function browser(queries: string, dashboards: string) {
  vi.stubGlobal('location', new URL('/discover', origin))
  const goto = vi.fn(async (url: string) => {
    const body = url.includes('resource-type=queries') ? queries : dashboards
    const dom = new JSDOM(body, { url })
    vi.stubGlobal('location', dom.window.location)
    vi.stubGlobal('document', dom.window.document)
  })
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected Dune document evaluator')
    return await fn(...args)
  }
  return { page: feedPageFixture({ goto, evaluate }), goto }
}

afterEach(() => vi.unstubAllGlobals())

describe('Dune public creator updates', () => {
  it('collects both selected creator content types by modification time and ignores unrelated authors', async () => {
    const queryUrl = `${origin}/queries/9068717`
    const dashboardUrl = `${origin}/dune/onchain-card-issuers-competitive-landscape`
    const query = dataset(queryUrl, 'Midterms 2026 results night', queryDate)
    const dashboard = dataset(dashboardUrl, 'Onchain Card Issuers: Competitive Landscape', dashboardDate)
    const unrelated = dataset(`${origin}/queries/999`, 'Different author', queryDate, 'other')
    const { page, goto } = browser(catalog([query, unrelated, query]), catalog([dashboard]))
    await expect(read({ page, args: { author: 'Dune' }, fetch: noFetch })).resolves.toEqual([
      { id: '9068717', title: query.name, url: queryUrl, publishedAt: queryDate },
      { id: 'dashboard:/dune/onchain-card-issuers-competitive-landscape', title: dashboard.name, url: dashboardUrl, publishedAt: dashboardDate },
    ])
    expect(goto.mock.calls.map(([url]) => url)).toEqual([
      `${discover}queries&sort-by=updated-at`, `${discover}dashboards&sort-by=updated-at`,
    ])
  })

  it('accepts the native empty result and rejects a challenge page', async () => {
    const empty = '<main><div><h2>Nothing to see here</h2><p>Try another selection.</p></div></main>'
    const args = { author: 'dune' }
    await expect(read({ ...browser(empty, empty), args, fetch: noFetch })).resolves.toEqual([])
    await expect(read({ ...browser(empty, '<title>Just a moment...</title>'), args, fetch: noFetch })).rejects.toThrow('dataset unavailable')
  })

  it('rejects invalid author input before navigation and refuses off-site items', async () => {
    const { page, goto } = browser(catalog([dataset('https://other.example/queries/1234', 'Unexpected URL', queryDate)]), '')
    await expect(read({ page, args: { author: 'dune resource-type:users' }, fetch: noFetch })).rejects.toThrow('Invalid Dune creator')
    expect(goto).not.toHaveBeenCalled()
    await expect(read({ page, args: { author: 'dune' }, fetch: noFetch })).rejects.toThrow('No verified results')
  })
})

describe('Dune followed creator updates', () => {
  const roster = (handles: readonly string[], cursor?: string, id = 1123) => Response.json({ data: {
    sessionUser: { id }, searchFavoriteCreators: {
      edges: handles.map(handle => ({ node: { __typename: 'User', handle } })),
      pageInfo: { hasNextPage: cursor !== undefined, endCursor: cursor ?? null },
    },
  } })

  it('projects public GraphQL updates only from favorite creators of the matching actor type', async () => {
    const { page, goto } = browser('', '')
    const owner = { __typename: 'Team', handle: 'dune' }
    const author = { __typename: 'User', handle: 'hildobby' }
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: 'session-fixture', accessToken: null }))
      .mockResolvedValueOnce(Response.json({ data: {
        sessionUser: { id: 1123 }, searchFavoriteCreators: {
          edges: [{ node: owner }, { node: author }, { node: owner }], pageInfo: { hasNextPage: false, endCursor: 'last' },
        },
      } }))
      .mockResolvedValueOnce(Response.json({ data: { queries: { edges: [
        { node: { __typename: 'QueryModel', id: 9068717, name: 'Creator query', updatedAt: queryDate, isPrivate: false, isArchived: false, team: owner } },
        { node: { __typename: 'QueryModel', id: 9999, name: 'Different actor type', updatedAt: queryDate, isPrivate: false, isArchived: false, user: owner } },
      ] }, dashboards: { edges: [] } } }))
      .mockResolvedValueOnce(Response.json({ data: { queries: { edges: [] }, dashboards: { edges: [
        { node: { __typename: 'Dashboard', id: 17, name: 'Public dashboard', slug: 'ethereum', updatedAt: dashboardDate, isPrivate: false, isArchived: false, user: author } },
        { node: { __typename: 'Dashboard', id: 18, name: 'Private dashboard', slug: 'private', updatedAt: queryDate, isPrivate: true, isArchived: false, user: author } },
      ] } } }))
      .mockResolvedValueOnce(Response.json({ token: 'session-fixture' }))
      .mockResolvedValueOnce(Response.json({ data: { sessionUser: { id: 1123 } } }))
    vi.stubGlobal('fetch', provider)
    await expect(follow.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: '9068717', title: 'Creator query', url: `${origin}/queries/9068717`, publishedAt: queryDate },
      { id: 'dashboard:/hildobby/ethereum', title: 'Public dashboard', url: `${origin}/hildobby/ethereum`, publishedAt: dashboardDate },
    ])
    expect(provider.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      expect.stringMatching(/^\/api\/auth\/session\?t=/), '/public/graphql?operationName=SearchFavoriteCreators',
      '/public/graphql?operationName=DiscoverContentRelevant', '/public/graphql?operationName=DiscoverContentRelevant',
      expect.stringMatching(/^\/api\/auth\/session\?t=/), '/public/graphql?operationName=SessionUser',
    ])
    expect(provider.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer session-fixture' } })
    expect(provider.mock.calls[2]?.[1]).toMatchObject({ method: 'POST', credentials: 'omit' })
    expect(provider.mock.calls[2]?.[1]?.headers).not.toHaveProperty('authorization')
    const body = provider.mock.calls[3]?.[1]?.body
    if (typeof body !== 'string') throw new Error('Expected Dune GraphQL request body')
    const request: unknown = JSON.parse(body)
    if (!request || typeof request !== 'object' || !('variables' in request)) throw new Error('Expected Dune GraphQL variables')
    expect(request.variables).toEqual({
      queries: { searchQuery: { query: 'author:hildobby' }, content: ['QUERY'], privacy: ['PUBLIC'] },
      dashboards: { searchQuery: { query: 'author:hildobby' }, content: ['DASHBOARD'], privacy: ['PUBLIC'] }, first: 20,
    })
    expect(goto).not.toHaveBeenCalled()
  })

  it('uses the complete cursor roster to select the most recent update', async () => {
    const { page } = browser('', '')
    const handles = Array.from({ length: 20 }, (_, index) => `creator${index}`)
    const provider = vi.fn<typeof fetch>(async (_url, init) => {
      if (typeof init?.body !== 'string') return Response.json({ token: 'session-fixture' })
      const request: unknown = JSON.parse(init.body)
      if (!request || typeof request !== 'object' || !('operationName' in request)) {
        throw new Error('Expected Dune GraphQL request')
      }
      if (request.operationName === 'SessionUser') return Response.json({ data: { sessionUser: { id: 1123 } } })
      if (!('variables' in request)) throw new Error('Expected Dune GraphQL variables')
      const { operationName, variables } = request
      if (!variables || typeof variables !== 'object') throw new Error('Expected Dune GraphQL variables')
      if (operationName === 'SearchFavoriteCreators') {
        if (!('pagination' in variables) || !variables.pagination || typeof variables.pagination !== 'object') {
          throw new Error('Expected Dune pagination')
        }
        const after = 'after' in variables.pagination ? variables.pagination.after : undefined
        return after === 'next' ? roster(['lastcreator']) : roster(handles, 'next')
      }
      if (!('queries' in variables) || !variables.queries || typeof variables.queries !== 'object'
        || !('searchQuery' in variables.queries) || !variables.queries.searchQuery || typeof variables.queries.searchQuery !== 'object'
        || !('query' in variables.queries.searchQuery)) throw new Error('Expected Dune author query')
      const rows = variables.queries.searchQuery.query === 'author:lastcreator' ? [{
        node: { __typename: 'QueryModel', id: 10, name: 'Latest update', updatedAt: queryDate,
          isPrivate: false, isArchived: false, user: { handle: 'lastcreator' } },
      }] : []
      return Response.json({ data: { queries: { edges: rows }, dashboards: { edges: [] } } })
    })
    vi.stubGlobal('fetch', provider)
    await expect(follow.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: '10', title: 'Latest update', url: origin + '/queries/10', publishedAt: queryDate },
    ])
    expect(provider.mock.calls.filter(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).includes('DiscoverContentRelevant'))).toHaveLength(21)
  })

  it('rejects repeating cursors and account changes within the roster', async () => {
    const { page } = browser('', '')
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: 'session-fixture' }))
      .mockResolvedValueOnce(roster(['first'], 'next'))
      .mockResolvedValueOnce(roster(['second'], 'next'))
      .mockResolvedValueOnce(Response.json({ token: 'session-fixture' }))
      .mockResolvedValueOnce(roster(['first'], 'next'))
      .mockResolvedValueOnce(roster(['second'], undefined, 2456))
    vi.stubGlobal('fetch', provider)
    const context = { page, args: {}, fetch: noFetch }
    await expect(follow.read(context)).rejects.toThrow('Invalid Dune favorite creator cursor')
    await expect(follow.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('rejects changed account identity, provider sign-out, and challenge responses', async () => {
    const { page, goto } = browser('', '')
    const provider = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ token: 'first-session' }))
      .mockResolvedValueOnce(roster([]))
      .mockResolvedValueOnce(Response.json({ token: 'new-session' }))
      .mockResolvedValueOnce(Response.json({ data: { sessionUser: { id: 2456 } } }))
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(new Response('<title>Just a moment</title>', { status: 403 }))
    vi.stubGlobal('fetch', provider)
    const context = { page, args: {}, fetch: noFetch }
    await expect(follow.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(follow.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(follow.read(context)).rejects.toThrow('session unavailable')
    expect(goto).not.toHaveBeenCalled()
  })
})
