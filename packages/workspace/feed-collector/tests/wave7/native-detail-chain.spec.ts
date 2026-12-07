/** Retained AP articles bind canonical metadata to a distinct StoryPage UUID through bounded native detail reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { AP_MOST_READ_API } from '../../src/platform-batches/wave7/ap-native-ranking.ts'

const mode = vi.hoisted(() => ({ value: 'limit' as 'limit' | 'origin' }))
vi.mock('../../src/public-api.ts', async (original) => {
  const api = await original<typeof import('../../src/public-api.ts')>()
  return { ...api, nativeFeedDetailRoutes: api.nativeFeedDetailRoutes.map(route => route.sourceName !== 'Hacker News'
    || route.instance === true ? route : { ...route, read: { maxRequests: 2,
      async get(url: URL, fetcher: typeof fetch) {
        const first = await fetcher(url)
        if (mode.value === 'origin') { url.href = 'https://example.com/foreign-story'; await fetcher(url) }
        else { await fetcher(url); await fetcher(url) }
        return first.text()
      },
    } }) }
})

const ORIGIN = 'https://apnews.com'
const ITEM = '1'.repeat(32)
const ARTICLE = `${ORIGIN}/article/selected-story-${ITEM}`
const UUID = '8adbc135-0123-4567-89ab-0123456789ab'
const bindings = ['valid', 'canonical', 'uuid'] as const

function homepage() {
  return { data: { Screen: { canonicalLink: ORIGIN + '/', pageTypeName: 'Home', production: true,
    main: [{ __typename: 'ColumnContainer', columns: [{ __typename: 'PageListModule', title: 'Most Read',
      anchorId: 'most-read', listType: 'ParselyAnalyticsPageItemStream', mobileListModuleStyle: 'PageListRightRailA',
      items: [1, 2].map(rank => ({ __typename: 'PagePromo', type: 'brightspot.story.Story', title: `Ranked story ${rank}`,
        description: `Synopsis ${rank}`, url: `${ORIGIN}/article/selected-story-${String(rank).repeat(32)}`,
        graphqlPath: `/article/selected-story-${String(rank).repeat(32)}`, publishDateStamp: 1794015472000 })),
    }] }] } } }
}

function host() {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {} }
  return { feeds: new FeedController(ctx.extend({ invocation }), FeedController.Config({})),
    close: async () => { await peer.dispose(); await ctx.fiber.dispose() } }
}

afterEach(() => vi.unstubAllGlobals())

it.each(bindings)('reads only the same retained AP article through canonical/UUID binding: %s', async (selection) => {
  const requests: string[] = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request.url)
    expect(request.method).toBe('GET')
    expect(request.headers.get('authorization')).toBeNull()
    expect(request.headers.get('cookie')).toBeNull()
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    if (request.url === AP_MOST_READ_API) return Response.json(homepage())
    const url = new URL(request.url)
    expect(url.origin).toBe(ORIGIN)
    expect(url.pathname).toBe('/graphql/delivery/ap/v1')
    expect(JSON.parse(url.searchParams.get('variables')!)).toEqual({ path: new URL(ARTICLE).pathname })
    switch (url.searchParams.get('operationName')) {
      case 'ContentPageQuery':
        return Response.json({ data: { Screen: { canonicalLink: selection === 'canonical' ? ARTICLE + '-other' : ARTICLE,
          pageTypeName: 'Story', production: true, contentId: UUID } } })
      case 'StoryQuery':
        return Response.json({ data: { StoryPage: { __typename: 'StoryPage', production: true,
          id: selection === 'uuid' ? '9adbc135-0123-4567-89ab-0123456789ab' : UUID,
          headline: 'Ranked story 1', authorByline: 'AP Reporter',
          authors: [{ __typename: 'Author', name: 'AP Reporter', url: ORIGIN + '/author/ap-reporter' }],
          storyBody: [{ __typename: 'HtmlString', html: '<p>First native paragraph.</p><p>Second native paragraph.</p>' }],
        } } })
      default:
        throw new Error('Unexpected AP native operation')
    }
  })
  vi.stubGlobal('fetch', fetcher)
  const current = host()
  try {
    const source = current.feeds.catalog().find(value => value.name === 'Associated Press AP')!
    const result = await current.feeds.read(source.id, 'F4')
    if (result.status !== 'ok') throw new Error('Missing normal AP ranked reference')
    const first = result.items[0]
    const ref = first?.ref
    if (!first || !ref) throw new Error('Missing normal AP ranked reference')
    expect(first.id).toBe(ITEM)
    expect(UUID.replaceAll('-', '')).not.toBe(first.id)
    const read = await current.feeds.readItem(ref)
    expect(read).toMatchObject({ status: 'ok', hit: { ref, item: { id: ITEM, url: ARTICLE } } })
    if (selection === 'valid') {
      expect(read).toMatchObject({ content: { kind: 'full', origin: 'native', format: 'text',
        text: 'First native paragraph.\n\nSecond native paragraph.' } })
      const found = await current.feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Ranked story 1' })
      expect(found).toMatchObject({ status: 'ok', items: [{ ref, item: { id: ITEM } }] })
      expect({ source: source.name, flow: 'F4', id: ITEM, url: ARTICLE, content: read.status === 'ok' ? read.content : undefined })
        .toMatchSnapshot()
    } else expect(read).toMatchObject({ content: { kind: 'summary', text: 'AP Most Read · #1\nSynopsis 1' } })
    expect(requests).toHaveLength(selection === 'canonical' ? 2 : 3)
    expect(requests.every(value => new URL(value).origin === ORIGIN)).toBe(true)
  } finally { await current.close() }
})

it.each(['limit', 'origin'] as const)('contains a native detail chain that exceeds its declared %s', async (selection) => {
  mode.value = selection
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request.url)
    if (request.url.startsWith('https://hn.algolia.com/api/v1/search?')) {
      return Response.json({ hits: [{ objectID: '123', title: 'Retained story' }] })
    }
    expect(request.url).toBe('https://hacker-news.firebaseio.com/v0/item/123.json')
    return Response.json({ id: 123, text: '<p>Only a fully validated chain may expose this body.</p>' })
  }))
  const current = host()
  try {
    const source = current.feeds.catalog().find(value => value.name === 'Hacker News')!
    const found = await current.feeds.search({ mode: 'native', source: source.id, flow: 'F4', query: 'Retained' })
    if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing retained native search result')
    const { ref } = found.items[0]
    const result = await current.feeds.readItem(ref)
    expect(result).toMatchObject({ status: 'ok', hit: { ref, item: { id: '123' } } })
    if (result.status !== 'ok') throw new Error('Missing retained detail fallback')
    expect(result.content.kind).not.toBe('full')
    expect(requests).toHaveLength(selection === 'limit' ? 3 : 2)
    expect(requests.some(value => new URL(value).origin === 'https://example.com')).toBe(false)
  } finally { await current.close() }
})

it('keeps an existing single-request native detail reader on its ordinary fetch and parse path', async () => {
  const requests: string[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request.url)
    if (request.url.startsWith('https://api.modrinth.com/v2/search?')) {
      return Response.json({ hits: [{ project_id: 'AANobbMI', project_type: 'mod', slug: 'sodium', title: 'Sodium' }] })
    }
    expect(request.url).toBe('https://api.modrinth.com/v2/project/AANobbMI')
    return Response.json({ id: 'AANobbMI', project_type: 'mod', slug: 'sodium', title: 'Sodium',
      status: 'approved', body: 'Existing native detail body.' })
  }))
  const current = host()
  try {
    const source = current.feeds.catalog().find(value => value.name === 'Modrinth')!
    const found = await current.feeds.search({ mode: 'native', source: source.id, flow: 'F4', query: 'Sodium' })
    if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing retained existing native project')
    await expect(current.feeds.readItem(found.items[0].ref)).resolves.toMatchObject({ status: 'ok',
      content: { kind: 'full', origin: 'native', text: 'Existing native detail body.' } })
    expect(requests).toHaveLength(2)
  } finally { await current.close() }
})
