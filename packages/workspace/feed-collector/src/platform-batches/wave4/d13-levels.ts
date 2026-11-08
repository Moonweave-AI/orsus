/** Levels.fyi public MCP compensation ranking, job feeds, search, and details. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import { PUBLIC_MCP_ACCEPT, publicMcpRequest, publicMcpStructured } from '../../routes/public-mcp.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const SOURCE = 'Levels.fyi'
const ENDPOINT = 'https://mcp.levels.fyi/'
const ORIGIN = 'https://www.levels.fyi'
const JOB_ID = /^[a-z0-9]{8,32}$/
const COMPANY_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const RANK = { jobFamilySlug: 'software-engineer', countrySlug: 'united-states' } as const

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function salaryRank(body: string): readonly ParsedFeedItem[] {
  const result = publicMcpStructured(body)
  if (result.jobFamilySlug !== RANK.jobFamilySlug || result.countrySlug !== RANK.countrySlug
    || result.percentile !== 50 || result.currency !== 'USD' || !Array.isArray(result.companies) || result.companies.length > 10) {
    throw new Error('Invalid Levels.fyi compensation ranking')
  }
  const seen = new Set<string>()
  let previous = Number.POSITIVE_INFINITY
  return result.companies.map((entry: unknown, index) => {
    const row = record(entry)
    const name = text(row.name)
    const slug = text(row.slug)
    const compensation = row.totalCompensation
    if (!name || !slug || slug.length > 100 || !COMPANY_SLUG.test(slug) || seen.has(slug)
      || typeof compensation !== 'number' || !Number.isFinite(compensation) || compensation <= 0 || compensation > previous) {
      throw new Error('Invalid Levels.fyi compensation row')
    }
    previous = compensation
    seen.add(slug)
    return {
      id: slug,
      title: `#${index + 1} ${name}`,
      url: `${ORIGIN}/companies/${slug}`,
      summary: `Levels.fyi · US software engineers · Median annual total compensation: USD ${compensation.toLocaleString('en-US')}`,
    }
  })
}

/** US software engineering companies ranked by median annual total compensation in USD. */
export const levelsSalaryRank: FeedRoute = {
  sourceName: SOURCE, flow: 'F4', url: ENDPOINT,
  read: {
    origins: [new URL(ENDPOINT).origin], maxRequests: 1,
    async collect(fetcher) {
      const response = await fetcher(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: PUBLIC_MCP_ACCEPT },
        body: publicMcpRequest('search-top-companies', RANK),
      })
      return salaryRank(await response.text())
    },
  },
}

function jobUrl(value: unknown, id: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.hash || url.pathname !== '/jobs') return undefined
  const values = url.searchParams.getAll('jobId')
  return values.length === 1 && values[0] === id ? url : undefined
}

function canonicalJob(id: string): string {
  return `${ORIGIN}/jobs?jobId=${id}`
}

function jobs(result: Record<string, unknown>, company?: string): readonly ParsedFeedItem[] {
  if (!Array.isArray(result.jobs) || result.jobs.length > 20) throw new Error('Invalid Levels.fyi job results')
  const items = new Map<string, ParsedFeedItem>()
  let previous = Number.POSITIVE_INFINITY
  for (const entry of result.jobs) {
    const row = record(entry)
    const id = text(row.jobId)
    const title = text(row.title)
    if (!id || !JOB_ID.test(id) || !title || !jobUrl(row.url, id)) throw new Error('Invalid Levels.fyi job result')
    const summary = text(row.company)
    const publishedAt = typeof row.postedAt === 'string' && Number.isFinite(Date.parse(row.postedAt)) ? row.postedAt : undefined
    if (company) {
      const timestamp = publishedAt && Date.parse(publishedAt)
      if (row.companySlug !== company || typeof timestamp !== 'number' || timestamp > previous) throw new Error('Invalid Levels.fyi company job order or identity')
      previous = timestamp
    }
    if (!items.has(id)) items.set(id, { id, title, url: canonicalJob(id), ...(summary && { summary }), ...(publishedAt
      && { publishedAt }) })
  }
  return [...items.values()]
}

function companyQuery(company: string, query: string): boolean {
  return company.length <= 100 && COMPANY_SLUG.test(company) && query.length >= 1 && query.length <= 120 && !/\p{C}/u.test(query)
}

/** Newest jobs for a selected company slug and explicit role or keyword. */
export const levelsCompanyJobs: FeedInputAdapter = {
  input: 'query', flows: ['F5'], format: 'json', fixedOrigin: new URL(ENDPOINT).origin, maxRequests: 2,
  resolve(input, flow) {
    const separator = input.indexOf('/')
    if (flow !== 'F5' || separator < 1) return undefined
    const company = input.slice(0, separator)
    const query = input.slice(separator + 1).trim()
    if (!companyQuery(company, query)) return undefined
    const resource = new URL(ENDPOINT)
    resource.searchParams.set('company', company)
    resource.searchParams.set('keyword', query)
    return resource
  },
  async readFixed(resource, fetcher) {
    const company = resource.searchParams.get('company')
    const query = resource.searchParams.get('keyword')
    if (resource.origin !== new URL(ENDPOINT).origin || resource.pathname !== '/' || resource.username || resource.password || resource.hash || resource.searchParams.size !== 2
      || !company || !query || !companyQuery(company, query)) throw new Error('Invalid Levels.fyi company keyword selector')
    const items = new Map<string, ParsedFeedItem>()
    const limit = 10
    let offset = 0
    let last = Number.POSITIVE_INFINITY
    for (let page = 0; page < 2; page++) {
      const response = await fetcher(ENDPOINT, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: PUBLIC_MCP_ACCEPT },
        body: publicMcpRequest('search-jobs', { query, companySlugs: [company], sortBy: 'date_published', limit, ...(offset && { offset }) }),
      })
      const result = publicMcpStructured(await response.text())
      const rows = jobs(result, company)
      if (rows.length > limit) throw new Error('Invalid Levels.fyi company page size')
      for (const item of rows) {
        if (items.has(item.id)) continue
        const date = Date.parse(item.publishedAt ?? '')
        if (date > last) throw new Error('Unexpected Levels.fyi company page order')
        last = date
        items.set(item.id, item)
      }
      if (result.nextOffset === null || result.nextOffset === undefined) break
      if (result.nextOffset !== offset + limit) throw new Error('Invalid Levels.fyi company cursor')
      offset = result.nextOffset
    }
    return [...items.values()]
  },
}

/** Search the Levels.fyi job board through its native keyword tool. */
export const levelsJobSearch: NativeFeedSearchRoute = {
  sourceName: SOURCE, flow: 'F5', accept: PUBLIC_MCP_ACCEPT,
  resolve: () => new URL(ENDPOINT),
  postJson: query => publicMcpRequest('search-jobs', { query, limit: 10 }),
  parse(body) {
    return jobs(publicMcpStructured(body))
  },
}

/** Read the exact retained Levels.fyi job's full description. */
export const levelsJobDetail: NativeFeedDetailRoute = {
  sourceName: SOURCE, accept: PUBLIC_MCP_ACCEPT,
  resolve(item, flow) {
    return flow === 'F5' && JOB_ID.test(item.id) && jobUrl(item.url, item.id) ? new URL(ENDPOINT) : undefined
  },
  postJson: item => publicMcpRequest('get-job', { jobId: item.id }),
  parse(body, item) {
    const row = publicMcpStructured(body)
    const description = text(row.description)
    return row.jobId === item.id && jobUrl(row.url, item.id) && description ? { format: 'text', text: description } : undefined
  },
}
