import { expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { nativeFeedDetailRoutes, nativeFeedSearchRoutes } from '../../src/public-api.ts'

const origin = 'https://www.linkedin.com'
const companyJobs = getInputAdapter('LinkedIn Jobs', 'F5')
const search = nativeFeedSearchRoutes.find(route => route.sourceName === 'LinkedIn Jobs' && route.flow === 'F5' && !route.instance)
const detail = nativeFeedDetailRoutes.find(route => route.sourceName === 'LinkedIn Jobs' && !route.instance)
if (!companyJobs?.readFixed || !search || search.instance || !detail || detail.instance) throw new Error('Missing LinkedIn job routes')
const read = companyJobs.readFixed

function card(id: number, { employer = 'example', link = id, day = '2026-11-05' } = {}): string {
  return `<li><div class="base-card job-search-card" data-entity-urn="urn:li:jobPosting:${id}">
    <a class="base-card__full-link" href="${origin}/jobs/view/native-position-${link}?trk=jobs"></a>
    <h3 class="base-search-card__title">Role ${id}</h3>
    <h4 class="base-search-card__subtitle"><a href="${origin}/company/${employer}">Employer</a></h4>
    <span class="job-search-card__location">Remote</span>
    <time class="job-search-card__listdate" datetime="${day}">Recently</time>
  </div></li>`
}

it('reads two recent pages with an exact publisher filter and a matching employer per result', async () => {
  const url = companyJobs.resolve('123/example', 'F5')
  if (!url) throw new Error('Expected a valid employer selector')
  const fetcher = vi.fn((value: RequestInfo | URL) => {
    const request = new URL(value instanceof Request ? value.url : value)
    expect(request.origin).toBe(origin)
    expect(request.searchParams.get('f_C')).toBe('123')
    expect(request.searchParams.get('f_TPR')).toBe('r604800')
    expect(request.hash).toBe('')
    const page = request.searchParams.get('start')
    expect(['0', '10']).toContain(page)
    return Promise.resolve(new Response(page === '0'
      ? Array.from({ length: 10 }, (_, index) => card(index + 1)).join('')
      : [card(11, { day: '2026-11-06' }), card(9), card(12, { employer: 'other' }), card(13, { link: 14 })].join('')))
  })
  const rows = await read(url, fetcher)
  expect(rows.map(row => row.id)).toEqual(['11', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  expect(rows[0]).toMatchObject({ url: `${origin}/jobs/view/11/`, summary: 'Employer · Remote', publishedAt: '2026-11-06T00:00:00.000Z' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(companyJobs.resolve('https://example.com/company/123', 'F5')).toBeUndefined()
})

it('rejects a response from another employer or a login page', async () => {
  const url = companyJobs.resolve('123/example', 'F5')
  if (!url) throw new Error('Expected a valid employer selector')
  await expect(read(url, async () => new Response(card(7, { employer: 'other' })))).rejects.toThrow('selected employer')
  await expect(read(url, async () => new Response('<!DOCTYPE html><html><form>Sign in</form></html>'))).rejects.toThrow('job search response')
  await expect(read(url, async () => new Response('<!DOCTYPE html>\n\n<!---->'))).resolves.toEqual([])
})

it('runs native keyword search and returns only the exact job description', () => {
  expect(search.resolve('product manager')?.searchParams.get('keywords')).toBe('product manager')
  const [item] = search.parse(card(7))
  if (!item) throw new Error('Missing search card')
  const body = `<section class="top-card-layout"><a href="${origin}/jobs/view/role-7">Role</a></section>
    <div class="show-more-less-html__markup"><p>Job description</p></div><code id="decoratedJobPostingId"><!--"7"--></code>`
  expect(detail.resolve(item, 'F5')?.href).toBe(`${origin}/jobs-guest/jobs/api/jobPosting/7`)
  expect(detail.parse(body, item)).toEqual({ text: '<p>Job description</p>', format: 'html' })
  expect(detail.parse(body.replace('<!--"7"-->', '<!--"8"-->'), item)).toBeUndefined()
})
