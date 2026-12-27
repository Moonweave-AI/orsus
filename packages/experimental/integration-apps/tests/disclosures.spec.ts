/** Pinned notice pages, connection checks, bounded watches and public job search. */
import { describe, expect, it } from 'vitest'
import { disclosureApps } from '../src/apps/disclosures.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function app(id: string) {
  const source = disclosureApps.find(row => row.id === id)
  if (!source) throw new Error(id)
  return source
}

const hk = {
  newsId: 17, title: 'Annual report', webPath: '/listedco/listconews/sehk/2026/0101/17_c.pdf',
  stock: [{ sc: '00001', sn: 'Example' }], relTime: '01/01/2026 09:10',
}

const sources = [
  {
    id: 'hkexnews', path: '/ncms/json/eds/lcisehk7relsdc_1.json', body: JSON.stringify({ newsInfoLst: [hk] }),
    expected: { issuer: '00001 Example', published: '2026-01-01T09:10:00+08:00', url: 'https://www1.hkexnews.hk' + hk.webPath },
  },
  {
    id: 'cninfo', path: '/new/index',
    body: '<a href="/new/disclosure/detail?stockCode=000001&amp;orgId=cn1&announcementId=42&announcementTime=2026-01-01&ignored=1">A &amp; B</a>',
    expected: { issuer: '000001', id: '42', title: 'A & B', published: '2026-01-01' },
  },
  {
    id: 'cada', path: '/Trends/list_89_1.html',
    body: '<a href="/trends/info_89_123.html" target="_blank">会员通知</a>\n<div class="shijian">2026-02-12 00:00:00</div>',
    expected: { title: '会员通知', url: 'https://www.cada.cn/trends/info_89_123.html', published: '2026-02-12' },
  },
  {
    id: 'rail-12306', path: '/mormhweb/zxdt/index_zxdt.html',
    body: '<a href="../zxdt_news/202601/t20260119_234.html" title="Tickets">Tickets</a>',
    expected: { title: 'Tickets', url: 'https://www.12306.cn/mormhweb/zxdt_news/202601/t20260119_234.html', published: '2026-01-19' },
  },
]

describe.each(sources)('$id notices', ({ id, path, body, expected }) => {
  const source = app(id)
  it('checks the publisher path, retains the date as published and filters the same page', async () => {
    const server = await appServer(req => req.path === path ? { body } : undefined)
    const context = appContext(source, { baseUrl: server.url })
    await source.check(context)
    const result = await run(source, 'notices.list', {}, context)
    expect(result.data).toMatchObject([expected])
    expect(JSON.stringify(result)).not.toContain('ignored')
    expect((await run(source, 'notices.search', { keyword: 'no such issuer' }, context)).data).toEqual([])
    expect(server.received.map(req => req.path)).toEqual([path, path, path])
  })

  it('rejects access pages and never invents an empty list', async () => {
    const server = await appServer(() => ({ body: '<a href="https://example.org">Login</a>' }))
    await expect(source.check(appContext(source, { baseUrl: server.url }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })
})

it('treats the first page as a baseline and drains pending notices in order across item limits', async () => {
  let ids = [1]
  const server = await appServer(() => ({ json: { newsInfoLst: ids.map(newsId => ({ ...hk, newsId })) } }))
  const source = app('hkexnews')
  const context = appContext(source, { baseUrl: server.url, maxItems: 1 })
  const poll = source.events?.poll
  if (!poll) throw new Error('Missing notice watch')
  const baseline = await poll(context, undefined)
  expect(baseline.events).toEqual([])
  ids = [3, 2, 1]
  const second = await poll(context, baseline.cursor)
  expect(second.events.map(row => row.id)).toEqual(['2'])
  const third = await poll(context, second.cursor)
  expect(third.events.map(row => row.id)).toEqual(['3'])
  expect((await poll(context, third.cursor)).events).toEqual([])
  expect(await run(source, 'notices.search', { keyword: '00001' }, context)).toMatchObject({ more: true, data: [{ id: '3' }] })
})

it('rejects external filing targets', async () => {
  const server = await appServer(() => ({ json: { newsInfoLst: [{ ...hk, webPath: '//example.org/report' }] } }))
  const source = app('hkexnews')
  await expect(source.check(appContext(source, { baseUrl: server.url }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('sends a scoped query only to Brave and reports canonical Shixiseng job links as search evidence', async () => {
  const server = await appServer(() => ({ json: { type: 'search', web: { results: [
    { title: 'Unrelated', url: 'https://www.shixiseng.com.example.org/intern/inn_7' },
    { title: 'Campus', url: 'https://www.shixiseng.com/home' },
    { title: 'Job', url: 'https://www.shixiseng.com/intern/inn_123abc?pcm=tracking' },
  ] } } }))
  const source = app('shixiseng')
  const context = appContext(source, { baseUrl: server.url, values: { token: 'test' } })
  const result = await run(source, 'jobs.search', { keyword: '上海' }, context)
  expect(result.data).toEqual([{ title: 'Job', url: 'https://www.shixiseng.com/intern/inn_123abc', evidence: 'Brave Search' }])
  expect(server.received[0]?.path).toBe('/res/v1/web/search')
  expect(server.received[0]?.query.get('q')).toBe('site:www.shixiseng.com/intern/ 上海')
  expect(server.received[0]?.headers['x-subscription-token']).toBe('test')
  expect(source.cost).toBe('metered')
  expect(source.events).toBeUndefined()
})

if (process.env['ORSUS_DISCLOSURES_LIVE'] === '1') {
  it.each(sources)('reads public $id notices from the publisher', async ({ id }) => {
    const source = app(id)
    if (source.server.kind !== 'fixed' || source.auth[0]?.kind !== 'none') throw new Error(id)
    const context = appContext(source, { baseUrl: source.server.url, maxItems: 2, signal: AbortSignal.timeout(18_000) })
    const result = await run(source, 'notices.list', {}, context)
    expect(Array.isArray(result.data) && result.data.length > 0).toBe(true)
  }, 21_000)
}
