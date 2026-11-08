import { expect, it, vi } from 'vitest'
import {
  himalayasPopularRoles, indeedDemandInput, indeedDemandRank, linkedInRisingRoles, parseYcCompanyJobs, ycActiveJobs, ycJobDetail,
} from '../../src/platform-batches/wave4/d13-job-discovery.ts'

const yc = 'https://www.ycombinator.com'
const jobPath = '/companies/bolster/jobs/yUGXqHQ-back-end-developer'
const posting = { id: 47152, title: 'Back End Developer ', companyName: 'Bolster', companyUrl: '/companies/bolster', url: jobPath }

function page(component: string, url: string, props: object, canonical = yc + url): string {
  const value = JSON.stringify({ component, url, props }).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<link rel="canonical" href="${canonical}"><div data-page="${value}"></div>`
}

it('keeps the YC active cohort distinct from a generic board and checks exact job details', () => {
  const location = { slug: 'local', most_active_only: true }
  const row = ycActiveJobs.parse!(page('WaasJobListingsPage', '/jobs/role/all', { jobCategory: '', location, jobPostings: [posting] }))[0]!
  expect(row).toEqual({ id: '47152', title: 'Back End Developer', url: yc + jobPath, summary: 'Bolster · YC actively hiring employers' })
  const body = page('WaasShowJobPage', jobPath, { job: { ...posting, description: 'Full job description' } })
  expect(ycJobDetail.resolve(row, 'F4')?.href).toBe(row.url)
  expect(ycJobDetail.parse(body, row)).toEqual({ format: 'text', text: 'Full job description' })
  expect(ycJobDetail.parse(body, { ...row, id: '47153' })).toBeUndefined()
  expect(() => ycActiveJobs.parse!(page('WaasJobListingsPage', '/jobs/role/all',
    { jobCategory: '', location: { ...location, most_active_only: false }, jobPostings: [posting] }))).toThrow('cohort unavailable')
  expect(parseYcCompanyJobs(page('WaasShowJobsPage', '/companies/bolster/jobs', {
    companyUrl: `${yc}/companies/bolster`, jobPostings: [posting,
      { ...posting, id: 47154, companyUrl: '/companies/other', url: '/companies/other/jobs/ABcd012-other-job' }],
  }), 'bolster')).toEqual([{ ...row, summary: 'Bolster' }])
  expect(parseYcCompanyJobs(page('WaasShowJobsPage', '/companies/bolster/jobs', {
    companyUrl: `${yc}/companies/bolster`, jobPostings: [],
  }), 'bolster')).toEqual([])
  expect(() => parseYcCompanyJobs(page('WaasShowJobsPage', '/companies/bolster/jobs', {
    companyUrl: `${yc}/companies/bolster`, jobPostings: [{ ...posting, id: -1 }],
  }), 'bolster')).toThrow('posting identities unavailable')
})

it('keeps LinkedIn’s published growth ranks on their exact related open-job boards', () => {
  const body = (firstRank: number) => `<link rel="canonical" href="${linkedInRisingRoles.url}">
    <h1 class="pulse-title">LinkedIn Jobs on the Rise 2026: The 25 fastest-growing roles in the U.S.</h1>
    <div data-test-id="article-content-blocks">
      <a data-test-id="publishing-image-block"><img alt="${firstRank}. AI Engineers"></a>
      <div><a href="https://www.linkedin.com/jobs/ai-engineer-jobs/?trk=article">See related open jobs</a></div>
      ${Array.from({ length: 24 }, (_, index) => `<a data-test-id="publishing-image-block"><img alt="${index + 2}. Role ${index + 2}"></a>`).join('')}
    </div>`
  expect(linkedInRisingRoles.parse!(body(1))).toEqual([
    { id: 'jobs-on-the-rise-2026-us-1', title: '#1 AI Engineers', url: 'https://www.linkedin.com/jobs/ai-engineer-jobs/',
      summary: 'LinkedIn News · Jobs on the Rise 2026 · U.S. role growth' },
  ])
  expect(() => linkedInRisingRoles.parse!(body(2))).toThrow('ranking order')
})

it('reads actual openings in the published Indeed role order and rejects misidentified role groups', () => {
  const origin = 'https://www.indeed.com'
  const id = '22a6a697542a4cce'
  const page = (title: string, count = 'See 60 jobs') => `
    <link rel="canonical" href="${indeedDemandRank.url}">
    <h1>60 Software Engineering Jobs in Maryland That Don’t Require a Degree</h1>
    <div class="summary-content" role="rowgroup"><div class="summary-row" role="row">
      <h2 class="job-title">Software Engineer</h2><a data-page-type="no-degree-jobs" href="/jobs">${count}</a>
    </div></div>
    <ul class="details"><li class="details-card">
      <h2 class="details-title">${title}</h2>
      <div class="job-openings-slider"><a data-page-type="no-degree-jobs" href="${origin}/viewjob?jk=${id}&from=explorer-jobcards-US">
        <h4>Senior Software Engineer</h4><span class="employer-name">Example</span>
      </a><a data-page-type="no-degree-jobs" href="https://evil.example/viewjob?jk=aabbccddeeff0011"><h4>Foreign</h4></a></div>
    </li></ul>`
  const result = indeedDemandRank.parse!(page('Software Engineer'))
  expect(result).toHaveLength(1)
  expect(result[0]).toMatchObject({ id, title: 'Senior Software Engineer', url: `${origin}/viewjob?jk=${id}` })
  expect(result[0]?.summary).toContain('#1 Software Engineer · 60 openings')
  expect(indeedDemandRank.parse!(page('Software Engineer', 'See jobs'))[0]?.summary).not.toContain('#1')
  expect(() => indeedDemandRank.parse!(page('Different role'))).toThrow('Invalid Indeed demand order')
  expect(indeedDemandInput.resolve(indeedDemandRank.url, 'F4')?.href).toBe(indeedDemandRank.url)
  expect(indeedDemandInput.resolve('https://evil.example/explorer/role-jobs-city,-st-no-degree', 'F4')).toBeUndefined()
})

it('keeps the Himalayas publisher’s posted job-count order', async () => {
  const target = himalayasPopularRoles.resolve('popular-categories', 'F4')
  if (!target || !himalayasPopularRoles.readFixed) throw new Error('Missing category ranking')
  const response = (text: string) => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1,
    result: { content: [{ type: 'text', text }] } })}\n\n`)
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response(
    '## Top categories by jobs count\n\n1. **Software-Engineer** — 7,792 jobs\n2. **Sales** — 6,396 jobs'))
  await expect(himalayasPopularRoles.readFixed(target, fetch)).resolves.toMatchObject([
    { id: 'software-engineer', title: '#1 Software Engineer', summary: 'Himalayas · 7,792 postings · category count' },
    { id: 'sales', title: '#2 Sales', summary: 'Himalayas · 6,396 postings · category count' },
  ])
  const body = fetch.mock.calls[0]?.[1]?.body
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  const payload: unknown = JSON.parse(body)
  expect(payload).toHaveProperty('params', {
    name: 'get_remote_work_statistics', arguments: { record: 'jobs', type: 'categories' },
  })
  await expect(himalayasPopularRoles.readFixed(target, async () => response(
    '## Top categories by jobs count\n\n1. **Sales** — 20 jobs\n2. **Engineering** — 30 jobs'))).rejects.toThrow('category rank')
})
