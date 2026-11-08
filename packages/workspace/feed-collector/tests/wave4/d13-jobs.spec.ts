import { expect, it, vi } from 'vitest'
import { wave4D13DetailRoutes, wave4D13Inputs, wave4D13Routes, wave4D13SearchRoutes } from '../../src/platform-batches/wave4/d13.ts'

const eventId = '8884107937222'
const eventUrl = `https://www.huodongxing.com/event/${eventId}`
const jobUrl = 'https://himalayas.app/companies/crewfare/jobs/engineer'

function job(guid: string, companySlug = 'crewfare', expiryDate = 4102444800) {
  return { guid, title: 'Engineer', companySlug, expiryDate, pubDate: 1700000000, excerpt: 'Remote', description: '<p>Full description</p>' }
}

it('keeps the provider salary order and displays disclosed pay in its original currency and period', () => {
  const rank = wave4D13Routes.find(route => route.sourceName === 'Himalayas Jobs' && route.flow === 'F4')!
  const first = { ...job(jobUrl), minSalary: 50000, maxSalary: 75000, currency: 'EUR', salaryPeriod: 'monthly' }
  const second = { ...job(`${jobUrl}-two`), minSalary: 100000, maxSalary: null, currency: 'USD' }
  const excluded = [
    job(`${jobUrl}-no-salary`),
    { ...second, guid: `${jobUrl}-closed`, expiryDate: 1 },
    { ...first, guid: `${jobUrl}-bad-range`, minSalary: 90000 },
  ]
  expect(rank.url).toBe('https://himalayas.app/jobs/api/search?sort=salaryDesc&page=1')
  const items = rank.parse!(JSON.stringify({ jobs: [first, ...excluded, second, first] }))
  expect(items.map(({ id, summary }) => [id, summary])).toEqual([
    [first.guid, 'EUR 50,000–75,000 · monthly'], [second.guid, 'USD ≥ 100,000 · annual'],
  ])
})

it('uses Himalayas native job search and its exact detail API for open jobs', () => {
  const search = wave4D13SearchRoutes.find(route => route.sourceName === 'Himalayas Jobs')!
  const detail = wave4D13DetailRoutes.find(route => route.sourceName === 'Himalayas Jobs')!
  const url = search.resolve('TypeScript & Node')
  expect(url.href).toBe('https://himalayas.app/jobs/api/search?q=TypeScript+%26+Node&sort=relevant&page=1')
  const item = {
    id: jobUrl, title: 'Engineer', url: jobUrl,
    summary: 'Remote', publishedAt: '2023-11-14T22:13:20.000Z',
  }
  expect(search.parse(JSON.stringify({ jobs: [
    job(jobUrl), job(jobUrl), job('https://elsewhere.example/companies/crewfare/jobs/engineer'),
    job('https://himalayas.app/companies/crewfare/jobs/closed', 'crewfare', 1),
  ] }))).toEqual([item])
  expect(detail.resolve(item, 'F5')?.href).toBe('https://himalayas.app/jobs/api/companies/crewfare/jobs/engineer')
  expect(detail.resolve({ ...item, url: 'https://himalayas.app/companies/other/jobs/engineer' }, 'F5')).toBeUndefined()
  expect(detail.parse(JSON.stringify({ job: job(jobUrl) }), item)).toEqual({ text: '<p>Full description</p>', format: 'html' })
  expect(detail.parse(JSON.stringify({ job: job('https://himalayas.app/companies/crewfare/jobs/other') }), item)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ job: job(jobUrl, 'crewfare', 1) }), item)).toBeUndefined()
})

it('reads one selected employer’s open postings across bounded provider pages', async () => {
  const adapter = wave4D13Inputs.get('Himalayas Jobs')!
  expect(adapter.resolve('crewfare', 'F2')).toBeUndefined()
  expect(adapter.resolve('../crewfare', 'F5')).toBeUndefined()
  const url = adapter.resolve('crewfare', 'F5')!
  expect(adapter.resolve('https://himalayas.app/companies/crewfare', 'F5')?.href).toBe(url.href)
  expect(adapter.resolve('https://himalayas.app/companies/crewfare/jobs', 'F5')?.href).toBe(url.href)
  expect(adapter.resolve('https://example.org/companies/crewfare/jobs', 'F5')).toBeUndefined()
  expect(adapter.resolve('https://himalayas.app/companies/crewfare/jobs/engineer', 'F5')).toBeUndefined()
  const pageOne = Array.from({ length: 20 }, (_, index) => job(`${jobUrl}-${index}`))
  const fetcher = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ jobs: pageOne }))
    .mockResolvedValueOnce(Response.json({ jobs: [pageOne[0], job(jobUrl), job(`${jobUrl}-other`, 'different-company')] }))
  const rows = await adapter.readFixed!(url, fetcher)
  expect(rows.map(row => row.id)).toEqual([...pageOne.map(item => item.guid), jobUrl])
  expect(requestUrl(fetcher.mock.calls[1]?.[0])).toBe('https://himalayas.app/jobs/api/search?company=crewfare&sort=recent&page=2')
})

it('reads only event search cards and distinguishes the official empty result', () => {
  const search = wave4D13SearchRoutes.find(route => route.sourceName === '活动行')!
  const url = search.resolve('人工智能')
  expect(url.pathname).toBe('/events')
  expect(url.searchParams.get('qs')).toBe('人工智能')
  const card = `<div class="search-tab-content-item-mesh"><a class="item-title" href="/event/${eventId}?utm_source=search"> AI &amp; <strong>Tech</strong> </a></div>`
  expect(search.parse(`<ul id="orderby"></ul><a class="item-title" href="/event/8884107937223">Outside results</a>${card}${card}`)).toEqual([
    { id: eventId, title: 'AI & Tech', url: eventUrl },
  ])
  expect(search.parse('<ul id="orderby"></ul><div class="hd-empty-list"></div>')).toEqual([])
  expect(() => search.parse('<html>Sign in</html>')).toThrow('Invalid Huodongxing event search')
})

it('reads an event description only when its rendered state matches the requested public event', () => {
  const detail = wave4D13DetailRoutes.find(route => route.sourceName === '活动行')!
  const item = { id: eventId, url: eventUrl, title: 'Event' }
  expect(detail.resolve(item, 'F5')?.href).toBe(eventUrl)
  expect(detail.resolve({ ...item, url: 'https://example.org/event/8884107937222' }, 'F5')).toBeUndefined()
  const body = (id: number, isPrivate: boolean) => `<script>
var ativityJson = ${JSON.stringify({ Id: id, IsPrivate: isPrivate })}
</script><script type="x-template" id="tpContent"><p>Event description</p></script>`
  expect(detail.parse(body(Number(eventId), false), item)).toEqual({ text: '<p>Event description</p>', format: 'html' })
  expect(detail.parse(body(Number(eventId), true), item)).toBeUndefined()
  expect(detail.parse(body(8884107937223, false), item)).toBeUndefined()
})

it('reads the canonical Wellfound posting only when the structured description belongs to that listing', () => {
  const detail = wave4D13DetailRoutes.find(route => route.sourceName === 'Wellfound')!
  const url = 'https://wellfound.com/jobs/4797149-senior-engineer'
  const item = { id: '4797149', url, title: 'Senior Engineer' }
  const page = (canonical: string, id: string) => `
    <link rel="canonical" href="${canonical}">
    <script type="application/ld+json">{malformed</script>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', identifier: { value: id }, description: '<p>Publisher posting</p>',
    })}</script>
  `
  expect(detail.resolve(item, 'F4')?.href).toBe(url)
  expect(detail.resolve({ ...item, url: url.replace('wellfound.com', 'evil.example') }, 'F4')).toBeUndefined()
  expect(detail.resolve({ ...item, id: '4797150' }, 'F4')).toBeUndefined()
  expect(detail.parse(page(url, item.id), item)).toEqual({ text: '<p>Publisher posting</p>', format: 'html' })
  expect(detail.parse(page(url, '4797150'), item)).toBeUndefined()
  expect(detail.parse(page(url.replace('senior', 'junior'), item.id), item)).toBeUndefined()
  expect(detail.parse('<h1>Verify you are human</h1>', item)).toBeUndefined()
})

it('keeps the campus publisher’s application-popularity order without adjacent recruiting modules', () => {
  const rank = wave4D13Routes.find(route => route.sourceName === '拉勾招聘' && route.flow === 'F4')!
  const card = (id: string, title: string) => `<a class="list-item" href="https://www.lagou.com/wn/jobs/${id}.html?source=campus_jobs"><span class="list-item-content-name">${title}</span></a>`
  const section = (title: string, cards: string) => `<div class="hot-recommend-list"><strong class="list-title">${title}</strong><div>${cards}</div></div>`
  const withEmployer = card('555', '职位乙').replace('</a>', '<span class="salary">10k-11k</span><div class="experience">华讯网络 / IT技术服务</div></a>')
  expect(rank.parse!(section('大家都在投', card('777', '邻近卡片'))
    + section('投递热门榜', withEmployer + card('444', '职位甲') + card('555', '重复职位')))).toEqual([
    { id: '555', title: '职位乙', url: 'https://www.lagou.com/wn/jobs/555.html', summary: '拉勾校招 · 投递热门榜 · 华讯网络 / IT技术服务 · 10k-11k' },
    { id: '444', title: '职位甲', url: 'https://www.lagou.com/wn/jobs/444.html', summary: '拉勾校招 · 投递热门榜' },
  ])
  expect(() => rank.parse!(section('极速反馈榜', card('555', '邻近卡片')))).toThrow('campus job ranking unavailable')
  expect(() => rank.parse!(section('投递热门榜', card('555', '职位').replace('www.lagou.com', 'lookalike.example')))).toThrow('Invalid Lagou campus ranked job')
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
