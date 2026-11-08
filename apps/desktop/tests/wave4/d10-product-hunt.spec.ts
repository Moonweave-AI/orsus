// @vitest-environment jsdom
/** Product Hunt browser following binds every page to the same verified account. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { productHuntBrowserFeeds } from '../../src/feed-sources/wave4/d10-product-hunt.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.producthunt.com'
const home = origin + '/'
const makerUrl = origin + '/@maker'
const following = origin + '/@owner/following'
const topics = origin + '/topics'
const recentTag = origin + '/topics/robotics?order=recent_launches'
const followed = `<main><h2>Following</h2><a data-test="user-image-link-73" href="/@maker" aria-label="A Maker"></a>
  <a data-test="user-image-link-1" href="/@owner" aria-label="Current account"></a></main>`
const tags = `<h1>Launch tags</h1><div><a href="/topics/robotics"><strong>Robotics</strong>Topic description</a>
  <button data-test="topic-follow-button">Following</button></div><div><a href="/topics/design"><strong>Design</strong></a>
  <button data-test="topic-follow-button">Follow</button></div>`
const launches = `<main><div id="maker"><h2>Maker History</h2><li data-test="maker-history-product">
  <a href="/products/robot?launch=robot-2">Robot 2</a></li></div><a href="/products/unrelated">Other</a></main>`

function fixture(account: string | null = '1', switchAt?: string, order = 'most_recent_launch', overrides: Record<string, string> = {}) {
  const pages: Record<string, string> = { [home]: '', [following]: followed, [topics]: tags, [makerUrl]: launches, ...overrides }
  const use = (url: string) => {
    const id = url === switchAt ? '2' : account
    const signIn = id ? '' : '<header><button data-test="header-nav-link-sign-in">Sign in</button></header>'
    vi.stubGlobal('document', new DOMParser().parseFromString(signIn + (pages[url] ?? ''), 'text/html'))
    vi.stubGlobal('location', new URL(url))
    const tag = url !== recentTag ? {} : {
      'topic({"slug":"robotics"})': { __ref: 'Topic:5' },
    }
    const connection = `products(${JSON.stringify({ first: 15, liveOnly: true, onlyHasFeaturedPosts: true, order })})`
    vi.stubGlobal('apolloClient', { cache: { extract: () => ({
      ROOT_QUERY: { viewer: { __ref: 'Viewer' }, ...tag },
      Viewer: { user: id ? { __ref: `User:${id}` } : null },
      [`User:${id}`]: { id, username: 'owner' },
      'Topic:5': { slug: 'robotics', name: 'Robotics', [connection]: { totalCount: 1, edges: [{ node: { __ref: 'Product:9' } }] } },
      'Product:9': { name: 'Robot Lab', slug: 'robot-lab', tagline: 'Robotics for teams', latestLaunch: { __ref: 'Post:55' } },
      'Post:55': { id: '55', scheduledAt: '2026-10-24T00:01:00-07:00' },
    }) } })
  }
  use(home)
  const goto = vi.fn(async (url: string) => { use(url) })
  return { page: feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) }), goto }
}

afterEach(() => vi.unstubAllGlobals())

function command() {
  const reader = productHuntBrowserFeeds.commands.F2
  if (reader?.driver !== 'local' || !reader.authPage) throw new Error('Missing Product Hunt following reader')
  return reader
}

it('reads visible launches only for the selected followed maker', async () => {
  const { page, goto } = fixture()
  const reader = command()
  await expect(reader.read({ page, args: { followed: makerUrl }, fetch: vi.fn() })).resolves.toEqual([
    { id: 'launch-robot-robot-2', title: 'Robot 2', url: origin + '/products/robot?launch=robot-2', summary: 'Product Hunt · launch by followed maker A Maker' },
  ])
  expect(goto.mock.calls).toEqual([[following], [makerUrl], [home]])
  expect(reader.input?.optional).toBeUndefined()
})

it('can select a fifth followed maker and keeps every launch on that maker’s visible page', async () => {
  const selected = origin + '/@maker5'
  const roster = '<main><h2>Following</h2>' + Array.from({ length: 5 }, (_, index) =>
    `<a data-test="user-image-link-${index + 70}" href="/@maker${index + 1}" aria-label="Maker ${index + 1}"></a>`).join('') + '</main>'
  const visible = '<main><div id="maker"><h2>Maker History</h2>' + Array.from({ length: 4 }, (_, index) =>
    `<div data-test="maker-history-product"><a href="/products/launch-${index + 1}">Launch ${index + 1}</a></div>`).join('') + '</div></main>'
  const { page, goto } = fixture('1', undefined, 'most_recent_launch', { [following]: roster, [selected]: visible })
  const result = await command().read({ page, args: { followed: selected }, fetch: vi.fn() })
  expect(result).toMatchObject([{ id: 'launch-launch-1' }, { id: 'launch-launch-2' }, { id: 'launch-launch-3' }, { id: 'launch-launch-4' }])
  expect(goto.mock.calls).toEqual([[following], [selected], [home]])
})

it('reads recent featured launches only for the selected followed tag', async () => {
  const { page, goto } = fixture()
  await expect(command().read({ page, args: { followed: origin + '/topics/robotics' }, fetch: vi.fn() })).resolves.toEqual([
    { id: 'featured-launch-55', title: 'Robot Lab', url: origin + '/products/robot-lab', publishedAt: '2026-10-24T07:01:00.000Z',
      summary: 'Product Hunt · featured launch in followed tag Robotics · Robotics for teams' },
  ])
  expect(goto.mock.calls).toEqual([[topics], [recentTag], [home]])
})

it('requires an explicit selection and rejects an unfollowed or unverified resource', async () => {
  const { page, goto } = fixture()
  await expect(command().read({ page, args: {}, fetch: vi.fn() })).rejects.toThrow('Select one followed Product Hunt maker or launch tag URL')
  expect(goto).not.toHaveBeenCalled()
  await expect(command().read({ page, args: { followed: origin + '/topics/design' }, fetch: vi.fn() }))
    .rejects.toThrow('Selected Product Hunt resource is not present in the visible followed list')
  expect(goto.mock.calls).toEqual([[topics]])
})

it('refuses the default ranked products connection as recent launch data', async () => {
  const { page } = fixture('1', undefined, 'highest_rated')
  await expect(command().read({ page, args: { followed: origin + '/topics/robotics' }, fetch: vi.fn() })).rejects.toThrow('Product Hunt recent launch tag data unavailable')
})

it('does not collect public profile rows for a guest or after the actor changes', async () => {
  const reader = command()
  const guest = fixture(null)
  await expect(reader.read({ page: guest.page, args: { followed: origin + '/topics/robotics' }, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest.goto).not.toHaveBeenCalled()
  const switched = fixture('1', topics)
  await expect(reader.read({ page: switched.page, args: { followed: origin + '/topics/robotics' }, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(switched.goto.mock.calls).toEqual([[topics]])
  const switchedOnTag = fixture('1', recentTag)
  await expect(reader.read({ page: switchedOnTag.page, args: { followed: origin + '/topics/robotics' }, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
