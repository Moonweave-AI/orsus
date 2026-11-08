import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { binanceSquareFeeds } from '../../src/feed-sources/wave4/d11-finance.ts'

const origin = 'https://www.binance.com'
const square = `${origin}/en/square`
const discoverPath = '/bapi/composite/v9/friendly/pgc/feed/feed-recommend/list'
const followingPath = '/bapi/composite/v4/friendly/pgc/feed/follow-feed-recommend/list'
const post = {
  id: '385278772730874', cardType: 'BUZZ_SHORT', content: 'Public post\nSecond line', contentStatus: 2, date: 1793953400,
  webLink: `${square}/post/385278772730874`, isFollowed: true,
}
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct feed request') }

function browser(actorSequence: readonly (string | null)[], capture: object) {
  let url = square
  let actorIndex = 0
  const goto = vi.fn(async (target: string) => { url = target })
  const startNetworkCapture = vi.fn(async () => true)
  const readNetworkCapture = vi.fn(async () => [capture])
  const wait = vi.fn(async () => {})
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>),
    ...args: Args): Promise<Awaited<T> | string> {
    if (fn === 'location.href') return url
    if (typeof fn === 'string') throw new Error('Unexpected browser expression')
    const actor = actorSequence[actorIndex++]
    const dom = new JSDOM(`<html class="${actor ? 'has-session' : ''}"><body>
      <script id="__APP_DATA" type="application/json">${JSON.stringify({ pageData: { redux: { userCenter: { ssrLoginStatus: Boolean(actor) } } } })}</script>
      <a id="feed-nav-profile" href="${actor ? `/en/square/profile/${actor}` : '/en'}">Profile</a></body></html>`, { url })
    vi.stubGlobal('document', dom.window.document)
    vi.stubGlobal('location', dom.window.location)
    return await fn(...args)
  }
  const page = feedPageFixture({ goto, startNetworkCapture, readNetworkCapture, evaluate, wait })
  return { page, goto, startNetworkCapture, readNetworkCapture }
}

function capture(following: boolean, rows: readonly object[]) {
  return { url: origin + (following ? followingPath : discoverPath), captureComplete: true, responseStatus: 200,
    requestBodyPreview: JSON.stringify(following ? { feedDataPageIndex: 1, scene: 'web-homepage' } : { pageIndex: 1, scene: 'web-homepage' }),
    responsePreview: JSON.stringify({ success: true, code: '000000', data: following ? { feedData: rows } : { vos: rows } }) }
}

function read(flow: 'F1' | 'F2') {
  const command = binanceSquareFeeds.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing Binance Square flow')
  return command.read
}

afterEach(() => vi.unstubAllGlobals())

describe('Binance Square native account feeds', () => {
  it('opens the native recommendation tab and reads its original ranked post response', async () => {
    const { page, goto, startNetworkCapture } = browser(['owner-id', 'owner-id'], capture(false, [post]))
    await expect(read('F1')({ page, args: {}, fetch: noFetch })).resolves.toEqual([{
      id: post.id, title: 'Public post', url: post.webLink, time: new Date(post.date * 1000).toISOString(),
    }])
    expect(goto).toHaveBeenCalledWith(square + '?tab=Recommended')
    expect(startNetworkCapture).toHaveBeenCalledWith(discoverPath)
  })

  it('retains only followed posts and requires the same signed-in actor after the read', async () => {
    const rows = [{ ...post, isFollowed: false }, post, { ...post, contentStatus: 0 }]
    const current = browser(['owner-id', 'owner-id'], capture(true, rows))
    const switched = browser(['owner-id', 'new-owner-id'], capture(true, rows))
    await expect(read('F2')({ page: current.page, args: {}, fetch: noFetch })).resolves.toHaveLength(1)
    expect(current.goto).toHaveBeenCalledWith(square + '?tab=Following')
    expect(current.startNetworkCapture).toHaveBeenCalledWith(followingPath)
    await expect(read('F2')({ page: switched.page, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('refuses an anonymous recommendation response even if the provider serves public posts', async () => {
    const { page, readNetworkCapture } = browser([null], capture(false, [post]))
    await expect(read('F1')({ page, args: {}, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(readNetworkCapture).not.toHaveBeenCalled()
  })
})
