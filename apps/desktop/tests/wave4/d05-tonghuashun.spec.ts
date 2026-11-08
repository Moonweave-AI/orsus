import { describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { tonghuashunArticleFavorites } from '../../src/feed-sources/wave4/d05-tonghuashun.ts'

const list = 'https://comment.10jqka.com.cn/collect/index.php'
const comments = 'https://comment.10jqka.com.cn'
const collectionOrigin = `${comments}/favicon.ico`
const login = 'https://upass.10jqka.com.cn/login'
const command = tonghuashunArticleFavorites.commands.F6
if (command?.driver !== 'local') throw new Error('Expected the Tonghuashun favorites reader')
const { read } = command
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Tonghuashun request') }

function browser(responses: readonly Response[], href = collectionOrigin) {
  let index = 0
  const sessionFetch = vi.fn<typeof fetch>(async () => {
    const response = responses[index++]
    if (!response) throw new Error('Unexpected Tonghuashun page request')
    return response
  })
  const page = feedPageFixture({ evaluate: async (_fn: unknown, expected: string) => href === expected })
  return { page, sessionFetch }
}

function nativeList(pageSum: number | string, data: readonly object[]) {
  return new Response(`callback(${JSON.stringify({ pageSum, data })});`)
}

describe('Tonghuashun native saved articles', () => {
  it('reads native article favorites over HTTPS with provider pagination', async () => {
    const first = { id: 9083, title: '盘面资讯', url: 'http://stock.10jqka.com.cn/20261106/c9083.shtml', ctime: '2026-11-06 08:30:00' }
    const second = { id: 9082, title: '行业观察', url: 'https://news.10jqka.com.cn/20261106/c9082.shtml' }
    const { page, sessionFetch } = browser([nativeList('2', [first]), nativeList(2, [first, second])])
    expect(command.authCookies).toEqual({ url: list, names: ['user', 'userid'] })
    expect(command.origin).toBe(collectionOrigin)
    expect(command.networkOrigins).toEqual([comments])
    expect(command.maxRequests).toBe(2)
    expect(tonghuashunArticleFavorites.loginUrl).toBe(`${login}?redir=https%3A%2F%2Fstock.10jqka.com.cn%2Fmy%2Fcollection.shtml`)
    await expect(read({ page, sessionFetch, args: {}, fetch: noFetch })).resolves.toEqual([
      { id: '9083', title: '盘面资讯', url: 'https://stock.10jqka.com.cn/20261106/c9083.shtml' },
      { id: '9082', title: '行业观察', url: 'https://news.10jqka.com.cn/20261106/c9082.shtml' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      `${list}?act=list&page=1&limit=9&jsoncallback=callback`,
      `${list}?act=list&page=2&limit=9&jsoncallback=callback`,
    ])
  })

  it('separates the sign-in response and publisher blocks from an empty list', async () => {
    const args = { args: {}, fetch: noFetch }
    const signInResponse = '<script>window.location.href="//upass.10jqka.com.cn/login?redir=http:\\/\\/comment.10jqka.com.cn/collect/index.php?act=list";</script>'
    await expect(read({ ...args, ...browser([new Response('', { status: 401 })]) })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read({ ...args, ...browser([new Response(signInResponse, { status: 403 })]) })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    await expect(read({ ...args, ...browser([new Response('<h1>Nginx forbidden.</h1>', { status: 403 })]) })).rejects.toThrow('favorites unavailable')
    await expect(read({ ...args, ...browser([new Response('callback({})')]) })).rejects.toThrow('Invalid Tonghuashun article favorites')
    await expect(read({ ...args, ...browser([nativeList(0, [])]) })).resolves.toEqual([])
  })

  it('makes no account request if the collection document changed', async () => {
    const context = browser([], login)
    await expect(read({ ...context, args: {}, fetch: noFetch })).rejects.toThrow('favorites unavailable')
    expect(context.sessionFetch).not.toHaveBeenCalled()
  })
})
