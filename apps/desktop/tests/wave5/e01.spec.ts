import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type FeedCommand } from '../../src/feed-descriptor.ts'
import { wave5E01Feeds } from '../../src/feed-sources/wave5/e01.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

// Personalized 要闻 and selected-stock news:
// https://wzq.gtimg.com/hel/stock-information-page/20261104165835/js/app.e65d57ac.js
// 今日资讯热榜 is HotStock/getHotNews in
// https://wzq.gtimg.com/resources/shy/news/detail-v2/js/app.040744df.js
const cookie = 'wzq_qluin=fixture-openid; wzq_qlskey=fixture-fskey'
const actor = 'fixture-openid'
const newsId = 'SN20240101120000abcdef01'

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function local(flow: 'F1' | 'F6'): Extract<FeedCommand, { driver: 'local' }> {
  const source = wave5E01Feeds.find(item => item.sourceName === '腾讯自选股')
  const command = source?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing 腾讯自选股 ${flow}`)
  return command
}

function page(value: unknown = cookie, setting: 'confirm' | 'cancel' | null = null) {
  return feedPageFixture({ evaluate: vi.fn(async (callback: () => unknown) => callback.toString().includes('FEED_RECOM_SETTING_VAL') ? setting : value) })
}

function expectSignature(url: string): void {
  const params = new URL(url).searchParams
  const timestamp = params.get('x-timestamp') ?? ''
  const fields = [...params.entries()].filter(([key, value]) => value !== '' && !key.startsWith('x-'))
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  const signed = fields.map(([key, value]) => `${key}=${value}`).join('&')
  expect(params.get('x-sa-sign')).toBe(md5(`${timestamp}${signed}${md5('wzqGET').toUpperCase()}`))
  expect(params.get('openid')).toBe(actor)
  expect(params.get('app')).toBe('wzq')
  expect(params.get('check')).toBe('11')
}

describe('wave 5 desktop batch e01', () => {
  it('reads personalized 要闻 and declares saved native securities separately', async () => {
    const source = wave5E01Feeds.find(item => item.sourceName === '腾讯自选股')
    expect(source?.origin).toBe('https://gu.qq.com')
    expect(source?.loginUrl).toBe('https://gu.qq.com/i/')
    const recommendations = local('F1')
    const publishedAt = new Date(1_704_110_400 * 1000).toISOString()
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json({ code: 0, news_list: [
      { id: newsId, title: ' Recommended note ', publish_time: 1_704_110_400, type: 1 },
      { id: 'SN20240101120000abcdef02', title: 'Live card', type: 4 },
    ] }))
    expect(await recommendations.read({ page: page(), args: {}, fetch: vi.fn(), sessionFetch, actor })).toEqual([{
      id: newsId, title: 'Recommended note', publishedAt,
      url: `https://wzq.tenpay.com/mp/v2/index.html#/information/detail?id=${newsId}&zxtype=1&columnfrom=yaowen`,
    }])
    const requested = requestUrl(sessionFetch.mock.calls[0]?.[0])
    const init = sessionFetch.mock.calls[0]?.[1]
    expect(new URL(requested).pathname).toBe('/zxg/news/news_feed/query_column_yaowen_news_list')
    expect(new URL(requested).searchParams.get('feed_recom')).toBe('1')
    expect(requested).not.toContain('getHotNews')
    expect(init?.credentials).toBe('include')
    expectSignature(requested)
    expect(recommendations.authentication).toBe('required')
    expect(recommendations.browser).toBe(true)
    expect(recommendations.authPage?.url).toBe('https://wzq.tenpay.com/mp/v2/index.html#/information/index')
    await expect(recommendations.authPage?.verifyActor(page(), null)).resolves.toBe(actor)
    await expect(recommendations.authPage?.verifyActor(page(null), null)).resolves.toBeNull()
    await expect(recommendations.authPage?.verifyActor(page('qluin=fixture-openid; qlskey=fixture-fskey'), null)).resolves.toBe(actor)

    expect(local('F6').origin).toBe('https://gu.qq.com/i/')
    expect(local('F6').authPage?.url).toBe('https://gu.qq.com/i/')
    expect(local('F6').input).toMatchObject({ kind: 'channel', argument: 'group', optional: true })

  })

  it('uses the provider’s disabled personalization setting without enabling it', async () => {
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json({ code: 0, news_list: [{ id: newsId, title: '要闻', type: 1 }] }))
    await local('F1').read({ page: page(cookie, 'cancel'), args: {}, fetch: vi.fn(), sessionFetch, actor })
    expect(new URL(requestUrl(sessionFetch.mock.calls[0]?.[0])).searchParams.get('feed_recom')).toBe('0')
  })

  it('requires the information-page session and rejects a signed-out response', async () => {
    const recommendations = local('F1')
    const read = (sessionFetch: typeof fetch, current: string | null = cookie) => recommendations.read({
      page: page(current), args: {}, fetch: vi.fn(), sessionFetch, actor,
    })
    const absent = vi.fn<typeof fetch>()
    await expect(read(absent, null)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(absent).not.toHaveBeenCalled()
    await expect(read(vi.fn<typeof fetch>(), 'wzq_qluin=other-openid; wzq_qlskey=fixture-fskey')).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read(vi.fn<typeof fetch>(async () => new Response('no', { status: 401 })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read(vi.fn<typeof fetch>(async () => new Response('<html>login.fcgi', { status: 200, headers: { 'content-type': 'text/html' } }))))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const rejected = vi.fn<typeof fetch>(async () => Response.json({ code: 41 }))
    await expect(read(rejected)).rejects.toThrow('Tencent rejected the news request')
    expect(requestUrl(rejected.mock.calls[0]?.[0])).not.toContain('getHotNews')
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
