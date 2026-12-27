/** Native AP delivery metadata, exact chart selection and normal Host retention. */
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/orsus-client-connection'
import { afterEach, expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import {
  AP_MOST_READ_API, apNativeArticleDetail, apNativeMostReadRoute, parseApNativeMostRead,
} from '../../src/platform-batches/wave7/ap-native-ranking.ts'

const origin = 'https://apnews.com'
const id = (rank: number) => String(rank).repeat(32)
function document() {
  const items = [1, 2].map(rank => ({ __typename: 'PagePromo', type: 'brightspot.story.Story',
    title: `Ranked headline ${rank}`, description: `Native synopsis ${rank}`,
    url: `${origin}/article/selected-story-${id(rank)}`, graphqlPath: `/article/selected-story-${id(rank)}`,
    publishDateStamp: 1794015472000,
  }))
  return { data: { Screen: { canonicalLink: origin + '/', pageTypeName: 'Home', production: true,
    main: [{ __typename: 'ColumnContainer', columns: [
      { __typename: 'PageListModule', title: 'Latest News', anchorId: 'latest', listType: 'Latest',
        mobileListModuleStyle: 'PageListRightRailA', items: [...items].reverse() },
      { __typename: 'PageListModule', title: 'Most Read', anchorId: 'most-read', listType: 'ParselyAnalyticsPageItemStream',
        mobileListModuleStyle: 'PageListRightRailA', items },
    ] }] } } }
}

afterEach(() => vi.unstubAllGlobals())

it('selects the unique native analytics list and preserves rank, identity and synopsis', () => {
  const result = parseApNativeMostRead(JSON.stringify(document()))
  expect(result).toEqual([1, 2].map(rank => ({ id: id(rank), title: `Ranked headline ${rank}`,
    url: `${origin}/article/selected-story-${id(rank)}`, summary: `AP Most Read · #${rank}\nNative synopsis ${rank}`,
    publishedAt: '2026-11-07T01:37:52.000Z' })))
  const withoutSynopsis = document()
  Reflect.set(withoutSynopsis.data.Screen.main[0]!.columns[1]!.items[0]!, 'description', null)
  expect(parseApNativeMostRead(JSON.stringify(withoutSynopsis))[0]?.summary).toBe('AP Most Read · #1')
  const url = new URL(AP_MOST_READ_API)
  expect(url.pathname).toBe('/graphql/delivery/ap/v1')
  expect(url.searchParams.get('operationName')).toBe('ContentPageQuery')
  expect(JSON.parse(url.searchParams.get('variables')!)).toEqual({ path: '/' })
})

it('rejects an unrelated, incomplete, duplicate or mismatched ranking', () => {
  for (const modify of [
    (value: ReturnType<typeof document>) => { value.data.Screen.canonicalLink = origin + '/health' },
    (value: ReturnType<typeof document>) => { value.data.Screen.production = false },
    (value: ReturnType<typeof document>) => { value.data.Screen.main[0]!.columns[1]!.listType = 'Latest' },
    (value: ReturnType<typeof document>) => { value.data.Screen.main[0]!.columns.push(value.data.Screen.main[0]!.columns[1]!) },
    (value: ReturnType<typeof document>) => { value.data.Screen.main[0]!.columns[1]!.items.length = 1 },
    (value: ReturnType<typeof document>) => {
      const items = value.data.Screen.main[0]!.columns[1]!.items
      items[1] = items[0]!
    },
    (value: ReturnType<typeof document>) => { value.data.Screen.main[0]!.columns[1]!.items[0]!.graphqlPath = '/article/another' },
    (value: ReturnType<typeof document>) => {
      value.data.Screen.main[0]!.columns[1]!.items[0]!.url = `https://example.com/article/${id(1)}`
    },
  ]) {
    const value = document()
    modify(value)
    expect(() => parseApNativeMostRead(JSON.stringify(value))).toThrow()
  }
  expect(() => parseApNativeMostRead(JSON.stringify({ ...document(), errors: [{ message: 'Query rejected' }] }))).toThrow('rejected')
  expect(() => parseApNativeMostRead('<title>Just a moment...</title>')).toThrow()
})

it('runs the registered Host route and retains the exact ranked item synopsis after article denial', async () => {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === AP_MOST_READ_API) return Response.json(document())
    if (url === `${origin}/article/selected-story-${id(1)}`
      || new URL(url).searchParams.get('variables') === JSON.stringify({ path: `/article/selected-story-${id(1)}` })) {
      return new Response('Provider challenge', { status: 403 })
    }
    throw new Error(`Unexpected AP request ${url}`)
  })
  vi.stubGlobal('fetch', fetcher)
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {} }
  const controller = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
  try {
    const source = controller.catalog().find(value => value.name === 'Associated Press AP')!
    const snapshot = await controller.read(source.id, 'F4')
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id: id(1) }, { id: id(2) }] })
    if (snapshot.status !== 'ok') throw new Error('Missing native AP snapshot')
    const first = snapshot.items[0]
    const ref = first?.ref
    if (!first || !ref) throw new Error('Missing native AP reference')
    const search = await controller.search({ mode: 'collected', source: source.id, flow: 'F4', query: first.title })
    expect(search).toMatchObject({ status: 'ok', items: [{ ref, item: { id: first.id } }] })
    const detail = await controller.readItem(ref)
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: first.id } },
      content: { kind: 'summary', text: 'AP Most Read · #1\nNative synopsis 1' } })
    const output = { items: snapshot.items.map(({ ref: _ref, ...item }) => item),
      content: detail.status === 'ok' ? detail.content : undefined }
    await expect(JSON.stringify(output, null, 2) + '\n')
      .toMatchFileSnapshot(fileURLToPath(new URL('../expected/ap-native-most-read.json', import.meta.url)))
    expect(fetcher.mock.calls.some(([url]) => url === apNativeMostReadRoute.url)).toBe(true)
    expect(fetcher.mock.calls.some(([url]) => url === origin + '/')).toBe(false)
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

const article = { id: id(1), title: 'Selected article', url: `${origin}/article/selected-story-${id(1)}` }
const nativeId = 'aaaaaaaa-bbbb-3ccc-8ddd-eeeeeeeeeeee'
function articleDocuments() {
  return {
    screen: { canonicalLink: article.url, pageTypeName: 'Story', production: true, contentId: nativeId },
    story: { __typename: 'StoryPage', production: true, id: nativeId, headline: 'Selected native headline', authorByline: 'AP REPORTER',
      authors: [{ __typename: 'Author', name: 'AP REPORTER', url: origin + '/author/ap-reporter' }],
      storyBody: [
        { __typename: 'HtmlString', html: '<p>Before ' },
        { __typename: 'LinkEnhancement', body: ['linked <text>'] },
        { __typename: 'HtmlString', html: ' after.</p>' },
        { __typename: 'AdRichTextElement', ad: [] },
        { __typename: 'RichTextHeading', htmlText: ['<h2>Native heading</h2>'] },
        { __typename: 'HtmlString',
          html: '<div id="optimizelyHubpeekId" class="optimizelyHubpeekClass"></div><p>Second complete paragraph.</p>' },
        { __typename: 'ImageEnhancement', item: [] },
        { __typename: 'VideoEnhancement', player: [] },
        { __typename: 'PageListEnhancement', item: [] },
        { __typename: 'HtmlModuleEnhancement', item: [] },
      ],
    },
  }
}

it('binds article UUID to its canonical URL before reading complete segmented native prose', async () => {
  const read = apNativeArticleDetail.read
  const url = apNativeArticleDetail.resolve(article, 'F4')
  if (!read || !url) throw new Error('Missing native AP article chain')
  const value = articleDocuments()
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const selected = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(selected.origin).toBe(origin)
    expect(JSON.parse(selected.searchParams.get('variables')!)).toEqual({ path: new URL(article.url).pathname })
    return selected.searchParams.get('operationName') === 'ContentPageQuery'
      ? Response.json({ data: { Screen: value.screen } }) : Response.json({ data: { StoryPage: value.story } })
  })
  const body = await read.get(url, fetcher, article)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(apNativeArticleDetail.parse(body, article)).toEqual({
    format: 'text', text: 'Before linked <text> after.\n\nNative heading\n\nSecond complete paragraph.',
  })
  expect(apNativeArticleDetail.resolve({ ...article, id: id(2) }, 'F4')).toBeUndefined()
  expect(apNativeArticleDetail.resolve({ ...article, url: 'https://example.com/article/' + id(1) }, 'F4')).toBeUndefined()
  const changed = articleDocuments()
  changed.screen.canonicalLink = `${origin}/article/another-story-${id(2)}`
  const refused = vi.fn<typeof fetch>(async () => Response.json({ data: { Screen: changed.screen } }))
  await expect(read.get(url, refused, article)).rejects.toThrow('identity')
  expect(refused).toHaveBeenCalledTimes(1)
})

it('refuses a changed UUID, unavailable byline, hidden prose or unknown prose segment', () => {
  for (const modify of [
    (value: ReturnType<typeof articleDocuments>) => { value.story.id = 'ffffffff-bbbb-3ccc-8ddd-eeeeeeeeeeee' },
    (value: ReturnType<typeof articleDocuments>) => { value.story.production = false },
    (value: ReturnType<typeof articleDocuments>) => { value.story.authors = [] },
    (value: ReturnType<typeof articleDocuments>) => { value.story.authors[0]!.url = 'https://example.com/author/ap-reporter' },
    (value: ReturnType<typeof articleDocuments>) => { value.story.storyBody[0]!.html = '<p hidden>Hidden prose</p>' },
    (value: ReturnType<typeof articleDocuments>) => { value.story.storyBody[0]!.html = '<p>Visible<script>Private marker</script></p>' },
    (value: ReturnType<typeof articleDocuments>) => { value.story.storyBody[0]!.__typename = 'UnknownProse' },
    (value: ReturnType<typeof articleDocuments>) => {
      value.story.storyBody[0]!.html = '<div id="optimizelyHubpeekId" class="optimizelyHubpeekClass">Unclassified prose</div>'
    },
  ]) {
    const value = articleDocuments()
    modify(value)
    expect(() => apNativeArticleDetail.parse(JSON.stringify(value), article)).toThrow()
  }
})
