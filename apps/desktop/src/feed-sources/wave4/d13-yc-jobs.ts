/** Work at a Startup keyword search with verified public Y Combinator job links. */
import { parseYcCompanyJobs } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const DIRECTORY = 'https://www.ycombinator.com'
const WAAS = 'https://www.workatastartup.com'
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

const search: FeedCommand = {
  driver: 'local', browser: false, authentication: 'anonymous', networkOrigins: [WAAS, DIRECTORY], maxRequests: 5,
  args: { limit: 15 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,160}' },
  async read({ args, fetch }) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw new Error('Missing Work at a Startup search term')
    const url = new URL('/jobs/search', WAAS)
    url.searchParams.set('q', query)
    const result = await fetch(url, { headers: { accept: 'application/json' } })
    if (!result.ok) throw new Error('Work at a Startup job search unavailable')
    const jobs = record(await result.json()).jobs
    if (!Array.isArray(jobs) || jobs.length > 30) throw new Error('Invalid Work at a Startup search results')
    const candidates: { id: string; company: string }[] = []
    for (const value of jobs) {
      const job = record(value)
      const company = job.companySlug
      if (typeof job.id !== 'number' || !Number.isSafeInteger(job.id) || job.id < 1 || typeof company !== 'string'
        || company.length > 100 || !SLUG.test(company)) continue
      candidates.push({ id: String(job.id), company })
    }
    if (jobs.length && !candidates.length) throw new Error('Work at a Startup search identities unavailable')
    const companies = [...new Set(candidates.map(row => row.company))].slice(0, 4)
    const groups = await Promise.all(companies.map(async (company) => {
      const page = await fetch(`${DIRECTORY}/companies/${company}/jobs`, { headers: { accept: 'text/html' } })
      if (page.status === 404) return []
      if (!page.ok) throw new Error('Y Combinator company listings unavailable')
      return parseYcCompanyJobs(await page.text(), company).map(row => [`${company}/${row.id}`, row] as const)
    }))
    const matched = new Map(groups.flat())
    const items = new Map<string, ReturnType<typeof parseYcCompanyJobs>[number]>()
    for (const job of candidates) {
      const exact = matched.get(`${job.company}/${job.id}`)
      if (exact && !items.has(exact.id)) items.set(exact.id, exact)
    }
    return [...items.values()].slice(0, typeof args.limit === 'number' ? args.limit : 15)
  },
}

/** Publish YC’s first-party job search without retaining sign-in or application links. */
export const ycNativeJobSearch: OpenCliFeedDescriptor = defineFeedSource('Y Combinator Jobs', DIRECTORY, {}, {
  search: { flow: 'F4', command: search },
})
