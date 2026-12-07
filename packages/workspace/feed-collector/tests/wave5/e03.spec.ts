import { brandString } from '@moonweaveai/cantilune-brand'
import { describe, expect, it } from 'vitest'
import { feedCatalog } from '../../src/catalog.ts'
import { FeedCollection } from '../../src/collection.ts'
import type { FeedSourceId } from '../../src/types.ts'
import {
  wave5E03DetailRoutes,
  wave5E03Inputs,
  wave5E03Routes,
  wave5E03SearchRoutes,
} from '../../src/platform-batches/wave5/e03.ts'

const SNAP_USER = 'publicstory'
const SNAP_STORY_ID = '-6033042965087125347'
const SNAP_MEDIA_ID = 'eg0AeJY3ReWsmeRApWClRwAAgaXJnbmt4cmtpAaGsObfAAaGsOctkAAAAAA'
const SNAP_MEDIA_URL = 'https://cf-st.sc-cdn.net/d/story.1034.IRZXSOY?uc=75&mo=public'
const RUMBLE_PATH = '/v7hxmgw-news-hangout.html'
const RUMBLE_URL = `https://rumble.com${RUMBLE_PATH}`

function snapchatPage(stories: readonly unknown[], state: Record<string, unknown>): string {
  const payload = {
    props: {
      pageProps: {
        initialApollo: {
          state: {
            ROOT_QUERY: {
              __typename: 'Query',
              'discoverFeed({"country":"US","first":10,"locale":"en-US","storyTapIdsToFilter":[]})': {
                __typename: 'StoryFeed',
                stories,
              },
            },
            ...state,
            [`Snap:${SNAP_MEDIA_ID}`]: {
              __typename: 'Snap', id: SNAP_MEDIA_ID, snapMediaType: 'VIDEO',
              snapUrls: { __typename: 'SnapMedia', mediaUrl: SNAP_MEDIA_URL },
            },
          },
        },
      },
    },
  }
  return `<!doctype html><html><head><link rel="canonical" href="https://www.snapchat.com/discover"><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></head><body></body></html>`
}

function profile(id: string, title: string | null, username: string | null): Record<string, unknown> {
  return {
    __typename: 'SnapProStory',
    id,
    tapId: SNAP_STORY_ID,
    snaps: [{ __ref: `Snap:${SNAP_MEDIA_ID}` }],
    type: 'PUBLIC_USER_STORY',
    title,
    publishedTimeInSec: 1793970174,
    creator: { __typename: 'PublicProfileUser', username, title: title ?? 'Display name' },
  }
}

function rumbleSearch(query: string, cards: string): string {
  return `<!doctype html><html><head><link rel="canonical" href="https://rumble.com/search/video?q=${encodeURIComponent(query)}"></head><body><ol>${cards}</ol></body></html>`
}

function rumbleCard(href: string, title: string): string {
  return `<li class="video-listing-entry"><article class="video-item"><a class="video-item--a" href="${href}"><h3>${title}</h3></a></article></li>`
}

describe('wave 5 batch e03', () => {
  it('keeps only the public reads that expose a title and a link', () => {
    expect(wave5E03Routes.map(route => [route.sourceName, route.flow, route.url])).toEqual([
      ['Snapchat', 'F1', 'https://www.snapchat.com/discover'],
    ])
    expect(wave5E03SearchRoutes.map(route => [route.sourceName, route.flow])).toEqual([['Rumble', 'F1']])
    expect(wave5E03DetailRoutes.map(route => route.sourceName)).toEqual(['Rumble'])
    expect([...wave5E03Inputs]).toEqual([])
    const keys = [
      ...wave5E03Routes.map(route => `${route.sourceName}/${route.flow}`),
      ...wave5E03SearchRoutes.map(route => `${route.sourceName}/${route.flow}`),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('retains Snapchat Discover media under the native story identity', async () => {
    const route = wave5E03Routes[0]
    if (!route?.read) throw new Error('Missing Snapchat Discover reader')
    const html = snapchatPage([
      { __ref: `SnapProStory:${SNAP_USER}` },
      { __ref: 'PremiumPublisherStory:63142878973952' },
      { __ref: 'SnapProStory:mismatch' },
      { __ref: 'SnapProStory:notitle' },
    ], {
      [`SnapProStory:${SNAP_USER}`]: profile(SNAP_USER, null, SNAP_USER),
      'PremiumPublisherStory:63142878973952': {
        __typename: 'PremiumPublisherStory',
        id: '63142878973952',
        title: 'Publisher story',
        creator: { __typename: 'Publisher', username: null, title: 'Publisher' },
      },
      'SnapProStory:mismatch': profile('mismatch', 'Mismatch', 'othername'),
      'SnapProStory:notitle': {
        __typename: 'SnapProStory',
        id: 'notitle',
        type: 'PUBLIC_USER_STORY',
        title: null,
        creator: { __typename: 'PublicProfileUser', username: 'notitle', title: '   ' },
      },
    })
    const fetcher: typeof fetch = async () => new Response(html, { status: 200 })
    await expect(route.read.collect(fetcher)).resolves.toEqual([{
      id: SNAP_STORY_ID,
      title: 'Display name',
      url: `https://www.snapchat.com/@${SNAP_USER}`,
      publishedAt: new Date(1793970174 * 1000).toISOString(),
      content: { text: `<video src="https://cf-st.sc-cdn.net/d/story.1034.IRZXSOY?uc=75&amp;mo=public" data-snap-id="${SNAP_MEDIA_ID}" controls=""></video>`, format: 'html' },
    }])
    const denied: typeof fetch = async () => new Response('denied', { status: 401 })
    await expect(route.read.collect(denied)).rejects.toThrow('HTTP 401')
    const wrongPage = html.replace('https://www.snapchat.com/discover', 'https://www.snapchat.com/spotlight')
    await expect(route.read.collect(async () => new Response(wrongPage, { status: 200 }))).rejects.toThrow('Invalid Snapchat Discover page')
  })

  it('rejects missing, mismatched or foreign media instead of retaining a creator roster', async () => {
    const route = wave5E03Routes[0]
    if (!route?.read) throw new Error('Missing Snapchat Discover reader')
    const raw = profile(SNAP_USER, 'Story', SNAP_USER)
    const read = (story: Record<string, unknown>, change?: (html: string) => string) => {
      const html = snapchatPage([{ __ref: `SnapProStory:${SNAP_USER}` }], { [`SnapProStory:${SNAP_USER}`]: story })
      return route.read!.collect(async () => new Response(change ? change(html) : html))
    }
    for (const story of [
      { ...raw, tapId: undefined },
      { ...raw, snaps: [] },
      { ...raw, snaps: [{ __ref: `Other:${SNAP_MEDIA_ID}` }] },
    ]) await expect(read(story)).rejects.toThrow('readable public stories')
    await expect(read(raw, html => html.replace(SNAP_MEDIA_URL, 'https://example.com/d/story.mp4'))).rejects.toThrow('readable public stories')
    await expect(read(raw, html => html.replace(SNAP_MEDIA_URL, 'https://cf-st.sc-cdn.net.evil.test/d/story.mp4'))).rejects.toThrow('readable public stories')
    await expect(read(raw, html => html.replace('"snapMediaType":"VIDEO"', '"snapMediaType":"UNKNOWN"'))).rejects.toThrow('readable public stories')
    await expect(route.read.collect(async () => new Response(snapchatPage([], {})))).rejects.toThrow('did not include stories')
  })

  it('searches and reads a changed native story while its creator share link stays the same', async () => {
    const route = wave5E03Routes[0]
    const source = feedCatalog.find(source => source.name === 'Snapchat')
    if (!route?.read || !source) throw new Error('Missing Snapchat Discover reader')
    const sourceId = brandString<FeedSourceId>(source.id)
    const readStory = (title: string, tapId: string) => route.read!.collect(async () => new Response(snapchatPage([
      { __ref: `SnapProStory:${SNAP_USER}` },
    ], { [`SnapProStory:${SNAP_USER}`]: { ...profile(SNAP_USER, title, SNAP_USER), tapId } })))
    const collection = new FeedCollection(1024 * 1024)
    const first = collection.retain(sourceId, 'F1', undefined, {
      status: 'ok', fetchedAt: '2026-11-07T12:00:00.000Z', items: [...await readStory('First story', SNAP_STORY_ID)],
    })
    const second = collection.retain(sourceId, 'F1', undefined, {
      status: 'ok', fetchedAt: '2026-11-07T13:00:00.000Z', items: [...await readStory('Second story', '5071007503546187933')],
    })
    expect(first.items[0]?.id).toBe(SNAP_STORY_ID)
    expect(second.items[0]?.id).toBe('5071007503546187933')
    expect(first.items[0]?.url).toBe(second.items[0]?.url)
    expect(first.items[0]?.ref).not.toBe(second.items[0]?.ref)
    const search = collection.search({ mode: 'collected', source: sourceId, query: 'Second story' })
    if (search.status !== 'ok' || !search.items[0]) throw new Error('Missing retained second story')
    const read = collection.readItem(search.items[0].ref)
    expect(read).toMatchObject({ status: 'ok', hit: { item: { id: '5071007503546187933' } }, content: { kind: 'full', format: 'html' } })
    if (read.status !== 'ok' || read.content.kind === 'unavailable') throw new Error('Missing retained media')
    expect(read.content.text).toContain(`data-snap-id="${SNAP_MEDIA_ID}"`)
    expect(read.content.text).toContain('cf-st.sc-cdn.net/d/story.1034.IRZXSOY')
  })

  it('reads Rumble search results and the retained video description', () => {
    const search = wave5E03SearchRoutes[0]
    const detail = wave5E03DetailRoutes[0]
    if (!search || search.instance === true || search.sourceName !== 'Rumble'
      || !detail || detail.instance === true || detail.sourceName !== 'Rumble') {
      throw new Error('Missing Rumble search or detail')
    }
    expect(search.resolve('  space ').href).toBe('https://rumble.com/search/video?q=space')
    expect(() => search.resolve('\n')).toThrow('Invalid Rumble search query')
    const html = rumbleSearch('space', [
      rumbleCard(`${RUMBLE_PATH}?e9s=track&amp;sci=fixture`, 'News Hangout'),
      rumbleCard('https://example.com/v7hz59c-other.html', 'Foreign'),
      rumbleCard('/v7hz59c-second-story.html', 'Second Story'),
    ].join(''))
    expect(search.parse(html, 'space')).toEqual([
      { id: 'v7hxmgw', title: 'News Hangout', url: RUMBLE_URL },
      { id: 'v7hz59c', title: 'Second Story', url: 'https://rumble.com/v7hz59c-second-story.html' },
    ])
    expect(() => search.parse(html, 'other')).toThrow('Invalid Rumble search page')
    const item = { id: 'v7hxmgw', title: 'News Hangout', url: RUMBLE_URL }
    const description = '<!doctype html><meta property="og:url" content="https://rumble.com/v7hxmgw-news-hangout.html"><meta property="og:description" content="Public episode notes.">'
    expect(detail.resolve(item, 'F1')?.href).toBe(RUMBLE_URL)
    expect(detail.parse(description, item)).toEqual({ text: 'Public episode notes.', format: 'text' })
    expect(detail.parse(description, { ...item, id: 'v7hz59c' })).toBeUndefined()
    expect(detail.resolve({ ...item, url: 'https://example.com/v7hxmgw-news-hangout.html' }, 'F1')).toBeUndefined()
  })
})
