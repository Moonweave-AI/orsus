/** Selected-resource and publisher-scope checks for the remaining job feeds. */
import { describe, expect, it, vi } from 'vitest'
import { jobsRemainingDetailRoutes, jobsRemainingRoutes, lagouCompanyPostings } from '../../src/platform-batches/wave6/jobs_remaining.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a text request body')
  return value
}

function route(name: string) {
  const parse = jobsRemainingRoutes.find(route => route.sourceName === name)?.parse
  if (!parse) throw new Error(`Missing ${name} parser`)
  return parse
}
const event = 'https://www.meetup.com/example-group/events/317210843/'
const card = (source: string, id = '317210843') => `<div data-recommendationsource="${source}" data-eventref="${id}"><a href="${event}?recId=abc"><h2>Build together</h2><span>38 attendees</span></a></div>`
const report = jobsRemainingRoutes.find(route => route.sourceName === 'Upwork')!.url
const categories = ['Coding &amp; Web Development', 'Customer Service &amp; Admin Support', 'Data Science &amp; Analytics', 'Design &amp; Creative', 'Sales &amp; Marketing']
function ranking() {
  return `<link rel="canonical" href="${report}"><h2>Top 10 Most In-Demand Skills by Category for 2026:</h2>${categories.map(category => `<p><strong>${category}</strong></p><ol>${Array.from({ length: 10 }, (_, index) => `<li>Skill ${index + 1}</li>`).join('')}</ol>`).join('')}<h2>Methodology</h2>`
}
function postings(companyId = 62) {
  return { state: 1, content: { data: { page: { pageNo: 1, pageSize: 10, result: [
    { companyId, positionId: 12609002, positionName: 'Engineering lead', companyName: 'Example', city: '上海', salary: '15k-30k' },
  ] } } } }
}

describe('publisher-selected job resources', () => {
  it('keeps only Meetup cards explicitly marked popular and retains their order and identities', () => {
    const items = route('Meetup')(card('ml-popular-events-nearby') + card('ml-recommended-events', '999999999') + card('ml-popular-events-nearby-new-chapter-injected'))
    expect(items).toEqual([{ id: '317210843', title: 'Build together', url: event, summary: 'Build together38 attendees' }])
    expect(() => route('Meetup')(card('ml-popular-events-nearby', '123456789'))).toThrow('identity')
    expect(() => route('Meetup')(card('ml-recommended-events'))).toThrow('did not publish popular')
  })

  it('requires Lagou campus recommendation scope before accepting its ranked posting cards', () => {
    const body = '<section id="always-list"><strong>热门推荐</strong><div class="hot-recommend-list"><strong class="list-title">投递热门榜</strong><a class="list-item" href="https://www.lagou.com/wn/jobs/11141236.html?source=campus_jobs"><span class="list-item-content-name">客户经理</span></a></div></section>'
    expect(route('拉勾招聘')(body)).toMatchObject([{ id: '11141236', title: '客户经理' }])
    expect(() => route('拉勾招聘')(body.replace('热门推荐', '广告'))).toThrow('recommendations unavailable')
    expect(() => route('拉勾招聘')(body.replace('list-item-content-name', 'other-name'))).toThrow('Invalid Lagou')
  })

  it('reads all five Upwork annual rankings without treating prose or fastest-growth lists as ranked demand', () => {
    const items = route('Upwork')(ranking())
    expect(items).toHaveLength(50)
    expect(items[0]).toMatchObject({ id: '2026:coding-web-development:skill-1', title: '#1 Skill 1' })
    expect(items[10]?.summary).toContain('Customer Service & Admin Support')
    expect(() => route('Upwork')(ranking().replace('Top 10 Most In-Demand Skills', 'Top 3 Fastest-Growing Skills'))).toThrow('unavailable')
    expect(() => route('Upwork')(ranking().replace('<li>Skill 10</li>', ''))).toThrow('length')
    expect(() => route('Upwork')(ranking().replace(report, 'https://example.com/report'))).toThrow('Unexpected')
  })

  it('reads actual postings for the exact selected Lagou employer through its native read-only POST', async () => {
    const url = lagouCompanyPostings.resolve('https://www.lagou.com/gongsi/62.html', 'F5')!
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(postings()))
    const rows = await lagouCompanyPostings.readFixed!(url, fetcher)
    expect(rows).toEqual([{ id: '12609002', title: 'Engineering lead', url: 'https://www.lagou.com/wn/jobs/12609002.html', summary: 'Example · 上海 · 15k-30k' }])
    const [input, init] = fetcher.mock.calls[0]!
    expect(requestUrl(input)).toBe('https://www.lagou.com/gongsi/searchPosition.json')
    expect(init?.method).toBe('POST')
    expect(new URLSearchParams(requestBody(init?.body)).get('companyId')).toBe('62')
    expect(lagouCompanyPostings.resolve('https://evil.example/gongsi/62.html', 'F5')).toBeUndefined()
    fetcher.mockResolvedValue(Response.json(postings(63)))
    await expect(lagouCompanyPostings.readFixed!(url, fetcher)).rejects.toThrow('different company')
    fetcher.mockResolvedValue(Response.json({ state: 304 }))
    await expect(lagouCompanyPostings.readFixed!(url, fetcher)).rejects.toThrow('unavailable')
    const empty = postings(); empty.content.data.page.result = []
    fetcher.mockResolvedValue(Response.json(empty))
    await expect(lagouCompanyPostings.readFixed!(url, fetcher)).rejects.toThrow('unavailable')
    fetcher.mockResolvedValue(new Response(null, { status: 403 }))
    await expect(lagouCompanyPostings.readFixed!(url, fetcher)).rejects.toThrow('HTTP 403')
  })

  it('requires both event URL and ID before retaining a publisher description', () => {
    const detail = jobsRemainingDetailRoutes[0]!
    const item = { id: '317210843', title: 'Build together', url: event }
    const body = (url: string) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Event', url, description: 'A community build session.' })}</script>`
    expect(detail.resolve(item, 'F4')?.href).toBe(event)
    expect(detail.parse(body(event), item)).toEqual({ text: 'A community build session.', format: 'text' })
    expect(detail.parse(body(event.replace('example-group', 'different-group')), item)).toBeUndefined()
    expect(detail.resolve({ ...item, id: '123456789' }, 'F4')).toBeUndefined()
  })
})
