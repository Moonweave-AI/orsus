/** Nextdoor account and follow scope checks through the browser's same-origin GraphQL transport. */
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { nextdoorAccountFeed } from '../../src/feed-sources/wave4/d08-nextdoor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const HOME = 'https://nextdoor.com/news_feed/'
const HOOD = 'https://nextdoor.com/neighborhood/lorelei--menlo-park--ca/'
const COOKIE = 'example-csrf-token-kept-in-page'
const recommended = nextdoorAccountFeed.commands.F1
const following = nextdoorAccountFeed.commands.F2
if (recommended?.driver !== 'local' || following?.driver !== 'local') throw new Error('Missing Nextdoor browser reads')
const noFetch: typeof fetch = () => { throw new Error('Nextdoor account requests require the browser document') }
const post = { __typename: 'FeedItemPost', hidden: false, post: {
  id: 'post_45', shareId: 'share123456', subject: 'Community update', body: 'Native body.',
  createdAt: { epochMillis: '1762344700300' },
} }

afterEach(() => vi.unstubAllGlobals())

function evaluate<T>(fn: string): Promise<T>
function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
  if (typeof fn !== 'function') throw new Error('Expected an in-page operation')
  return await fn(...args)
}

function browser(url = HOME) {
  const dom = new JSDOM('', { url })
  const context = { userContext: { userId: 42, userNeighborhoodId: 21, isNeighborhoodUser: true, userIsLimitedAccess: false } }
  dom.window.document.cookie = `csrftoken=${COOKIE}`
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('context', context)
  const network = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', network)
  return { dom, context, network, page: feedPageFixture({ evaluate, goto: async (target: string) => { expect(target).toBe(HOME) } }) }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a request object')
  return value as Record<string, unknown>
}

function gql(fields: object = {}, actor = 'user_42') {
  return Response.json({ data: { me: { user: { id: actor, isHoodUser: true } }, ...fields } })
}

function selectedFeed(sortOrder = 'FOR_YOU') {
  return Response.json({ data: { me: { user: { id: 'user_42', isHoodUser: true },
    personalizedFeed: { sortOrder, feedItems: [post, { __typename: 'FeedItemPromo' }, { ...post, hidden: true }] } } } })
}

it('verifies the current neighbor and reads only posts in the returned For You scope', async () => {
  const { page, network } = browser()
  network.mockImplementation(async (url, init) => {
    expect(new Request(url).url).toBe('https://nextdoor.com/api/gql/PersonalizedFeed')
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error' })
    expect(new Headers(init?.headers).get('X-CSRFTOKEN')).toBe(COOKIE)
    const body = object(await new Request(url, init).json())
    const variables = object(body.variables)
    expect(body.operationName).toBe('PersonalizedFeed')
    if (!variables.mainFeedArgs) return gql()
    expect(variables.mainFeedArgs).toEqual({ sortOrder: 'FOR_YOU', pageSize: 20, nextPage: null })
    return selectedFeed()
  })
  await expect(recommended.authPage?.verifyActor(page)).resolves.toBe('user_42/21')
  await expect(recommended.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([{
    id: 'post_45', title: 'Community update', url: 'https://nextdoor.com/p/share123456/', content: 'Native body.',
    publishedAt: new Date(1762344700300).toISOString(),
  }])
})

it('rejects authentication expiry, actor replacement, and a different recommendation sort', async () => {
  const { page, context, network } = browser()
  network.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(gql({}, 'user_43'))
    .mockResolvedValueOnce(selectedFeed('RECENT_POSTS'))
    .mockImplementationOnce(async () => {
      context.userContext.userId = 43
      return selectedFeed()
    })
  const read = () => recommended.read({ page, args: {}, fetch: noFetch })
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read()).rejects.toThrow('recommendation scope')
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  context.userContext.userIsLimitedAccess = true
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(network).toHaveBeenCalledTimes(4)
})

it('checks the selected native neighborhood follow before requesting its posts', async () => {
  const { page, network } = browser()
  const neighborhood = { id: 'neighborhood_61', slug: 'lorelei', city: 'Menlo Park', state: 'CA', isFollowedByMe: true }
  network.mockImplementation(async (url, init) => {
    const body = object(await new Request(url, init).json())
    const variables = object(body.variables)
    expect(variables.slug).toBe('lorelei')
    if (new Request(url).url.endsWith('/NeighborhoodProfile')) return gql({ neighborhood })
    expect(new Request(url).url).toBe('https://nextdoor.com/api/gql/ContentFromHoodFeed')
    expect(object(variables.input).pageSize).toBe(20)
    return gql({ neighborhood: { ...neighborhood, contentFromHoodFeed: { feedItems: [post] } } })
  })
  await expect(following.read({ page, args: { neighborhood: HOOD }, fetch: noFetch })).resolves.toMatchObject([{ id: 'post_45' }])
  expect(network).toHaveBeenCalledTimes(2)
  network.mockResolvedValueOnce(gql({ neighborhood: { ...neighborhood, isFollowedByMe: false } }))
  await expect(following.read({ page, args: { neighborhood: HOOD }, fetch: noFetch })).rejects.toThrow('not followed')
  expect(network).toHaveBeenCalledTimes(3)
  network.mockResolvedValueOnce(gql({ neighborhood: { ...neighborhood, slug: 'another-neighborhood' } }))
  await expect(following.read({ page, args: { neighborhood: HOOD }, fetch: noFetch })).rejects.toThrow('not followed')
  network.mockResolvedValueOnce(gql({ neighborhood }))
    .mockResolvedValueOnce(gql({ neighborhood: { ...neighborhood, id: 'neighborhood_999', contentFromHoodFeed: { feedItems: [post] } } }))
  await expect(following.read({ page, args: { neighborhood: HOOD }, fetch: noFetch })).rejects.toThrow('neighborhood changed')
  network.mockResolvedValueOnce(gql({ neighborhood }))
    .mockResolvedValueOnce(gql({ neighborhood: { ...neighborhood, isFollowedByMe: false, contentFromHoodFeed: { feedItems: [post] } } }))
  await expect(following.read({ page, args: { neighborhood: HOOD }, fetch: noFetch })).rejects.toThrow('not followed')
})

it('searches only native posts and opens the selected full post under the same account', async () => {
  const { page, network } = browser()
  const registered = openCliFeedDescriptors.find(source => source.sourceName === 'Nextdoor')
  const search = registered?.search
  const detail = registered?.detail
  if (!registered || !search?.command.authPage || !detail) throw new Error('Missing Nextdoor native operations')
  expect(search.flow).toBe('F3')
  let detailId = 'post_45'
  let returnedQuery = 'community event'
  const fullBody = 'Native body.\n'.repeat(800).trimEnd()
  const node = { contentType: 'POST', contentNextdoorId: 'post_45', title: { text: 'An event' },
    body: { text: 'Search snippet' }, url: '/p/share123456/' }
  network.mockImplementation(async (url, init) => {
    const body = object(await new Request(url, init).json())
    const variables = object(body.variables)
    if (new Request(url).url.endsWith('/PersonalizedFeed')) return gql()
    if (new Request(url).url.endsWith('/searchPost')) {
      expect(variables.postSearchArgs).toMatchObject({ query: 'community event', enableSpellCorrection: false, filters: [] })
      return gql({ searchPostFeed: { query: returnedQuery, searchResultView: [
        { __typename: 'SearchResultSection', type: 'BUSINESS', searchResultItems: { edges: [{ node }] } },
        { __typename: 'SearchResultSection', type: 'POST', searchResultItems: { edges: [{ node },
          { node: { ...node, contentNextdoorId: 'post_46', adFormat: 'PROMOTED' } }] } },
      ] } })
    }
    expect(new Request(url).url).toBe('https://nextdoor.com/api/gql/FeedItem')
    expect(body.variables).toEqual({ feedItemId: '45' })
    return gql({ feedItem: { ...post, post: { ...post.post, id: detailId, body: fullBody } } })
  })
  const accountKey = await feedPageActorKey(registered.id, search.command.authPage, page)
  if (!accountKey) throw new Error('Missing fixture actor key')
  const runtime = { signal: new AbortController().signal, timeoutMs: 1000, accountKey }
  const hits = await runFeedCommand(registered, search.command, page, 20, 65_536, 'community event', runtime)
  expect(hits).toMatchObject([{ id: 'post_45', summary: 'Search snippet', url: 'https://nextdoor.com/p/share123456/' }])
  await expect(runFeedCommand(registered, detail.command, page, 20, 65_536, hits[0]?.id, runtime))
    .resolves.toMatchObject([{ id: 'post_45', content: { text: fullBody } }])
  detailId = 'post_46'
  await expect(runFeedCommand(registered, detail.command, page, 20, 65_536, hits[0]?.id, runtime)).resolves.toEqual([])
  returnedQuery = 'different query'
  await expect(runFeedCommand(registered, search.command, page, 20, 65_536, 'community event', runtime))
    .rejects.toThrow('Invalid Nextdoor post search')
})

it('leaves credentials untouched outside the exact Nextdoor account page', async () => {
  const { page, network } = browser('https://other.test/news_feed/')
  await expect(recommended.read({ page, args: {}, fetch: noFetch })).rejects.toThrow('unavailable')
  await expect(following.read({ page, args: { neighborhood: HOOD.replace('nextdoor.com', 'other.test') }, fetch: noFetch }))
    .rejects.toThrow('neighborhood URL')
  expect(network).not.toHaveBeenCalled()
})

it('reads the selected native profile’s posts across pages and fences the author and viewer', async () => {
  const { page, network } = browser()
  const registered = openCliFeedDescriptors.find(source => source.sourceName === 'Nextdoor')
  const command = registered?.commands.F5
  if (!registered || !command?.authPage) throw new Error('Missing registered Nextdoor profile command')
  let reportedAuthor = 'user_47'
  let viewer = 'user_42'
  network.mockImplementation(async (url, init) => {
    if (new Request(url).url.endsWith('/PersonalizedFeed')) return gql()
    expect(new Request(url).url).toBe('https://nextdoor.com/api/gql/feedActivity')
    const body = object(await new Request(url, init).json())
    const variables = object(body.variables)
    expect(variables.input).toBe('secureUser_profile47')
    const second = object(variables.feedArgs).nextPage === 'page-two'
    return gql({ user: { id: reportedAuthor, secureUserId: 'secureUser_profile47', userProfileActivities: {
      activityFeed: { nextPage: second ? null : 'page-two', feedItems: [
        { ...post, post: { ...post.post, author: { user: { id: second ? 'user_47' : 'user_48' } } } },
      ] },
    } } }, viewer)
  })
  const accountKey = await feedPageActorKey(registered.id, command.authPage, page)
  if (!accountKey) throw new Error('Missing fixture actor key')
  const read = () => runFeedCommand(registered, command, page, 20, 65_536, 'https://nextdoor.com/profile/profile47/', {
    signal: new AbortController().signal, timeoutMs: 1000, accountKey,
  })
  await expect(read()).resolves.toMatchObject([{ id: 'post_45', content: { text: 'Native body.' } }])
  reportedAuthor = 'unrelated_47'
  await expect(read()).rejects.toThrow('profile identity did not match')
  viewer = 'user_43'
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('discards otherwise valid recommendations when the runtime actor check fails after the read', async () => {
  const { page, network } = browser()
  const registered = openCliFeedDescriptors.find(source => source.sourceName === 'Nextdoor')
  const command = registered?.commands.F1
  if (!registered || !command?.authPage) throw new Error('Missing registered Nextdoor recommendation')
  network.mockResolvedValueOnce(gql()).mockResolvedValueOnce(gql()).mockResolvedValueOnce(selectedFeed())
    .mockResolvedValueOnce(gql({}, 'user_43'))
  const key = await feedPageActorKey(registered.id, command.authPage, page)
  if (!key) throw new Error('Missing fixture actor key')
  await expect(runFeedCommand(registered, command, page, 20, 65_536, undefined, {
    signal: new AbortController().signal, timeoutMs: 1000, accountKey: key,
  })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(network).toHaveBeenCalledTimes(4)
})
