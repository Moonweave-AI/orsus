import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://remoteok.com'
const stats = origin + '/remote-work-statistics'
const job = origin + '/remote-jobs/remote-senior-engineer-1137687'
const tag = origin + '/remote-engineer-jobs'

function remoteFixture(pages: Record<string, string>) {
  let target = origin
  return feedPageFixture({
    goto(address: string) { target = address },
    evaluate(program: (...args: never[]) => unknown, ...args: unknown[]) {
      const dom = new JSDOM(pages[target], { url: target })
      try {
        const result: unknown = runInNewContext(`(${program.toString()})(...args)`, {
          args, location: dom.window.location, document: dom.window.document, URL, __name: (value: unknown) => value,
        })
        return result
      } finally {
        dom.window.close()
      }
    },
  })
}

it('reads the actual Remote OK role-demand table, exact tag and matching job body', async () => {
  const source = openCliFeedDescriptors.find(row => row.sourceName === 'Remote OK')!
  const card = '<tr class="job" data-id="1137687" data-company="Example" data-href="/remote-jobs/remote-senior-engineer-1137687"><td><h2 itemprop="title">Senior Engineer</h2><a href="/remote-dev+engineer-jobs">Engineer</a></td></tr>'
  const rank = (count = '2,884 jobs') => `<table class="stats"><thead><tr><td><h2>🏆 Most hired for remote jobs in 2026</h2></td></tr></thead><tbody>
    <tr><td>1</td><td><a href="/remote-customer-support-jobs">Customer Support</a></td><td>${count}</td><td>$113K</td></tr>
    <tr><td>n=12,649</td></tr></tbody></table>`
  const pages = {
    [stats]: rank(),
    [tag]: `<link rel="canonical" href="${tag}"><table>${card}</table>`,
    [job]: `<link rel="canonical" href="${job}"><table>${card}<tr class="expand" data-id="1137687"><td>
      <div class="description"><div class="markdown"><p>Full job description</p></div></div></td></tr></table>`,
  }
  const page = remoteFixture(pages)
  await expect(runFeedCommand(source, source.commands.F4!, page, 20, 10_000)).resolves.toMatchObject([
    { id: 'customer-support', title: '#1 Customer Support', summary: 'Remote OK · Most hired for remote jobs in 2026 · 2,884 postings · Median $113K' },
  ])
  await expect(runFeedCommand(source, source.search!.command, page, 20, 10_000, 'engineer')).resolves.toMatchObject([{ id: '1137687', url: job }])
  await expect(runFeedCommand(source, source.detail!.command, page, 1, 10_000, job)).resolves.toMatchObject([
    { id: '1137687', content: { format: 'html', text: '<p>Full job description</p>' } },
  ])
  await expect(runFeedCommand(source, source.commands.F4!, remoteFixture({ ...pages, [stats]: rank('Latest') }), 20, 10_000))
    .rejects.toThrow('most hired for ranking')
})

it('joins YC’s keyword result to its canonical posting instead of retaining application URLs', async () => {
  const source = openCliFeedDescriptors.find(row => row.sourceName === 'Y Combinator Jobs')!
  const company = 'bolster'
  const id = 47152
  const path = '/companies/bolster/jobs'
  const jobUrl = path + '/yUGXqHQ-back-end-developer'
  const payload = JSON.stringify({ component: 'WaasShowJobsPage', url: path, props: {
    companyUrl: 'https://www.ycombinator.com/companies/bolster',
    jobPostings: [{ id, companyName: 'Bolster', title: 'Back End Developer', companyUrl: '/companies/bolster', url: jobUrl }],
  } }).replaceAll('"', '&quot;')
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ jobs: [
    { id, companySlug: company, applyUrl: 'https://example.test/private-application' }, { id: 52, companySlug: company },
  ] })).mockResolvedValueOnce(new Response(`<div data-page="${payload}"></div>`))
  vi.stubGlobal('fetch', fetch)
  try {
    await expect(runFeedCommand(source, source.search!.command, null, 20, 10_000, 'backend')).resolves.toEqual([
      { id: String(id), title: 'Back End Developer', url: 'https://www.ycombinator.com' + jobUrl, summary: 'Bolster' },
    ])
    const input = fetch.mock.calls[0]?.[0]
    if (input === undefined) throw new Error('Missing provider request')
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      .toBe('https://www.workatastartup.com/jobs/search?q=backend')
    expect(fetch.mock.calls[1]?.[0]).toBe('https://www.ycombinator.com' + path)
  } finally {
    vi.unstubAllGlobals()
  }
})
