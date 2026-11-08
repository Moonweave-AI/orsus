/** Public openings from Indeed Explorer and Y Combinator’s active-employer cohort. */
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import { PUBLIC_MCP_ACCEPT, publicMcpRequest, publicMcpText } from '../../routes/public-mcp.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text } from './d11-html.ts'

const INDEED = 'https://www.indeed.com'
const EXPLORER = '/explorer/'
const CITY_PATH = /^[a-z0-9]+(?:[,-][a-z0-9]*)+-no-degree$/
const DEFAULT_CITY = 'software-engineering-jobs-annapolis-junction,-md-no-degree'
const YC = 'https://www.ycombinator.com'
const YC_ACTIVE = '/jobs/role/all'
const YC_JOB = /^\/companies\/([a-z0-9][a-z0-9-]{0,99})\/jobs\/[A-Za-z0-9]{4,20}-[a-z0-9][a-z0-9-]{0,200}$/
const HIMALAYAS_MCP = 'https://mcp.himalayas.app/mcp'
const LINKEDIN = 'https://www.linkedin.com'
const LINKEDIN_RISE = '/pulse/linkedin-jobs-rise-2026-25-fastest-growing-roles-us-linkedin-news-dlb1c'

function canonical(body: DefaultTreeAdapterTypes.Document, origin: string, expected: string) {
  return element(body, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical' && attribute(node, 'href') === origin + expected)
}

function indeedInDemand(body: string, path: string): readonly ParsedFeedItem[] {
  const root = parse(body)
  if (!canonical(root, INDEED, path)) throw new Error('Unexpected Indeed Explorer page')
  const heading = element(root, node => node.tagName === 'h1')
  const scope = heading && text(heading)
  if (!scope || !/^\d[\d,]* .+ Jobs in .+ That Don.t Require a Degree$/i.test(scope)) throw new Error('Indeed in-demand job scope unavailable')
  const summary = element(root, node => hasClass(node, 'summary-content') && attribute(node, 'role') === 'rowgroup')
  const details = element(root, node => node.tagName === 'ul' && hasClass(node, 'details'))
  if (!summary || !details) throw new Error('Indeed in-demand role list unavailable')
  const roles = [...elements(summary)].filter(node => hasClass(node, 'summary-row'))
  const cards = [...elements(details)].filter(node => node.tagName === 'li' && hasClass(node, 'details-card'))
  if (!roles.length || roles.length !== cards.length) throw new Error('Unexpected Indeed in-demand role list')
  let previous = Number.POSITIVE_INFINITY
  const items = new Map<string, ParsedFeedItem>()
  for (const [index, role] of roles.slice(0, 15).entries()) {
    const title = classText(role, 'job-title')
    const card = cards[index]
    const opening = element(role, node => node.tagName === 'a' && attribute(node, 'data-page-type') === 'no-degree-jobs')
    const label = opening && /^See(?: ([0-9,]+))? jobs?$/i.exec(text(opening))
    if (!card || !title || classText(card, 'details-title') !== title || !label) {
      throw new Error('Invalid Indeed demand order')
    }
    if (label[1]) {
      const openings = Number(label[1].replaceAll(',', ''))
      if (!Number.isSafeInteger(openings) || openings < 1 || openings > previous) throw new Error('Invalid Indeed opening count')
      previous = openings
    }
    const slider = element(card, node => hasClass(node, 'job-openings-slider'))
    if (!slider) continue
    let retained = 0
    for (const link of elements(slider)) {
      if (link.tagName !== 'a' || attribute(link, 'data-page-type') !== 'no-degree-jobs') continue
      const target = URL.parse(attribute(link, 'href') ?? '', INDEED)
      const ids = target?.searchParams.getAll('jk')
      const id = ids?.length === 1 ? ids[0] : undefined
      const jobHeading = element(link, node => node.tagName === 'h4')
      const jobTitle = jobHeading && text(jobHeading)
      if (target?.origin !== INDEED || target.username || target.password || target.pathname !== '/viewjob'
        || !id || !/^[a-f0-9]{16}$/.test(id) || !jobTitle || items.has(id)) continue
      const employer = classText(link, 'employer-name')
      const demand = label[1] ? `#${index + 1} ${title} · ${label[1]} openings` : title
      const context = [employer, `Indeed Explorer · ${demand}`, scope].filter(Boolean).join(' · ')
      items.set(id, { id, title: jobTitle, url: `${INDEED}/viewjob?jk=${id}`, summary: context })
      if (++retained === 2) break
    }
  }
  if (!items.size) throw new Error('Indeed in-demand postings unavailable')
  return [...items.values()]
}

/** Open postings grouped by hiring demand on the selected default Indeed Explorer page. */
export const indeedDemandRank: FeedRoute = {
  sourceName: 'Indeed', flow: 'F4', url: INDEED + EXPLORER + DEFAULT_CITY,
  parse: body => indeedInDemand(body, EXPLORER + DEFAULT_CITY),
}

/** Select an exact Indeed US Explorer no-degree city and occupation page. */
export const indeedDemandInput: FeedInputAdapter = {
  input: 'url', flows: ['F4'], format: 'xml', fixedOrigin: INDEED,
  resolve(input, flow) {
    const target = URL.parse(input)
    if (flow !== 'F4' || !target || target.origin !== INDEED || target.username || target.password || target.search || target.hash) return undefined
    const path = decodeURIComponent(target.pathname)
    return path.startsWith(EXPLORER) && path.length <= 210 && CITY_PATH.test(path.slice(EXPLORER.length)) ? new URL(path,
      INDEED) : undefined
  },
  async readFixed(target, fetcher) {
    const response = await fetcher(target)
    return indeedInDemand(await response.text(), target.pathname)
  },
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function ycProps(body: DefaultTreeAdapterTypes.Document, component: string, path: string) {
  const data = element(body, node => !!attribute(node, 'data-page'))
  const state = data && attribute(data, 'data-page')
  const root = state && record(JSON.parse(state))
  if (!root || root.component !== component || root.url !== path) throw new Error('Unexpected Y Combinator jobs page')
  return record(root.props)
}

function ycJob(value: unknown): ParsedFeedItem | undefined {
  const job = record(value)
  const id = Number.isSafeInteger(job.id) ? String(job.id) : ''
  const title = typeof job.title === 'string' ? job.title.trim() : ''
  const company = typeof job.companyName === 'string' ? job.companyName.trim() : ''
  const url = typeof job.url === 'string' ? URL.parse(job.url, YC) : null
  const slug = url && YC_JOB.exec(url.pathname)?.[1]
  if (!/^[1-9][0-9]*$/.test(id) || !title || !company || url?.origin !== YC || url.username || url.password || url.hash || url.search
    || !slug || job.companyUrl !== `/companies/${slug}`) return undefined
  return { id, title, url: url.href, summary: company }
}

/** Published openings from the YC cohort selected for active hiring. */
export const ycActiveJobs: FeedRoute = {
  sourceName: 'Y Combinator Jobs', flow: 'F4', url: YC + YC_ACTIVE,
  parse(body) {
    const props = ycProps(parse(body), 'WaasJobListingsPage', YC_ACTIVE)
    const selection = record(props.location)
    if (selection.slug !== 'local' || selection.most_active_only !== true || props.jobCategory !== ''
      || !Array.isArray(props.jobPostings) || !props.jobPostings.length || props.jobPostings.length > 100) {
      throw new Error('Y Combinator active employer cohort unavailable')
    }
    const jobs = new Map<string, ParsedFeedItem>()
    for (const value of props.jobPostings) {
      const row = ycJob(value)
      if (!row || jobs.has(row.id)) continue
      jobs.set(row.id, { ...row, summary: `${row.summary} · YC actively hiring employers` })
      if (jobs.size === 30) break
    }
    if (!jobs.size) throw new Error('Y Combinator active employer postings unavailable')
    return [...jobs.values()]
  },
}

/** Exact published Y Combinator job description, verified by canonical URL and numeric posting ID. */
export const ycJobDetail: NativeFeedDetailRoute = {
  sourceName: 'Y Combinator Jobs',
  resolve(item) {
    const url = item.url && URL.parse(item.url)
    return url && url.origin === YC && !url.username && !url.password && !url.hash && !url.search
      && YC_JOB.test(url.pathname) && /^[1-9][0-9]{0,19}$/.test(item.id) ? url : undefined
  },
  parse(body, item) {
    const target = item.url && URL.parse(item.url)
    if (!target) return undefined
    const root = parse(body)
    if (!canonical(root, YC, target.pathname)) return undefined
    const job = record(ycProps(root, 'WaasShowJobPage', target.pathname).job)
    const value = typeof job.description === 'string' ? job.description.trim() : ''
    const row = ycJob(job)
    return row?.id === item.id && row.url === item.url && value ? { format: 'text', text: value } : undefined
  },
}

/** Read published jobs from the exact Y Combinator company directory.
 * @param body - The company Jobs page’s HTML.
 * @param company - Exact YC company slug.
 * @returns Canonical postings belonging to the selected company.
 */
export function parseYcCompanyJobs(body: string, company: string): readonly ParsedFeedItem[] {
  const path = `/companies/${company}/jobs`
  const props = ycProps(parse(body), 'WaasShowJobsPage', path)
  if (props.companyUrl !== `${YC}/companies/${company}` || !Array.isArray(props.jobPostings) || props.jobPostings.length > 100) {
    throw new Error('Y Combinator company postings unavailable')
  }
  const rows = props.jobPostings.flatMap((value: unknown) => {
    const row = ycJob(value)
    return row?.url?.startsWith(YC + path + '/') ? [row] : []
  })
  if (props.jobPostings.length && !rows.length) throw new Error('Y Combinator company posting identities unavailable')
  return rows
}

/** Role ranks with related open-job boards from LinkedIn News’s U.S. 2026 Jobs on the Rise report. */
export const linkedInRisingRoles: FeedRoute = {
  sourceName: 'LinkedIn Jobs', flow: 'F4', url: LINKEDIN + LINKEDIN_RISE,
  parse(body) {
    const root = parse(body)
    const heading = element(root, node => node.tagName === 'h1' && hasClass(node, 'pulse-title'))
    const article = element(root, node => attribute(node, 'data-test-id') === 'article-content-blocks')
    if (!canonical(root, LINKEDIN, LINKEDIN_RISE) || !heading || !article
      || text(heading) !== 'LinkedIn Jobs on the Rise 2026: The 25 fastest-growing roles in the U.S.') {
      throw new Error('Unexpected LinkedIn Jobs on the Rise report')
    }
    const seen = new Set<string>()
    const items: ParsedFeedItem[] = []
    let rank = 0
    let title = ''
    for (const node of article.childNodes) {
      if (!('tagName' in node)) continue
      if (attribute(node, 'data-test-id') === 'publishing-image-block') {
        const image = element(node, child => child.tagName === 'img')
        const match = image && /^(\d+)\. (.{1,160})$/.exec(attribute(image, 'alt') ?? '')
        if (!match) continue
        if (Number(match[1]) !== ++rank) throw new Error('Unexpected LinkedIn Jobs on the Rise ranking order')
        title = match[2] ?? ''
      }
      if (!title) continue
      const link = element(node, child => child.tagName === 'a' && text(child) === 'See related open jobs')
      const url = link && URL.parse(attribute(link, 'href') ?? '')
      if (url?.origin !== LINKEDIN || url.username || url.password
        || !/^\/jobs\/[A-Za-z0-9%_-]{2,170}-jobs\/?$/.test(url.pathname)) continue
      if (seen.has(url.pathname)) throw new Error('Duplicate LinkedIn Jobs on the Rise role board')
      seen.add(url.pathname)
      items.push({ id: `jobs-on-the-rise-2026-us-${rank}`, title: `#${rank} ${title}`, url: url.origin + url.pathname,
        summary: 'LinkedIn News · Jobs on the Rise 2026 · U.S. role growth' })
      title = ''
    }
    if (rank !== 25 || !items.length) throw new Error('LinkedIn Jobs on the Rise roles unavailable')
    return items
  },
}

/** Himalayas’ role categories in the publisher’s posted job-count order. */
export const himalayasPopularRoles: FeedInputAdapter = {
  input: 'query', flows: ['F4'], format: 'json', fixedOrigin: new URL(HIMALAYAS_MCP).origin, maxRequests: 1,
  resolve(input, flow) {
    return flow === 'F4' && input === 'popular-categories' ? new URL(HIMALAYAS_MCP) : undefined
  },
  async readFixed(target, fetcher) {
    if (target.href !== HIMALAYAS_MCP) throw new Error('Invalid Himalayas statistics resource')
    const response = await fetcher(target, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: PUBLIC_MCP_ACCEPT },
      body: publicMcpRequest('get_remote_work_statistics', { record: 'jobs', type: 'categories' }),
    })
    const result = publicMcpText(await response.text())
    if (!result.startsWith('## Top categories by jobs count\n')) throw new Error('Unexpected Himalayas job statistics')
    const rows = [...result.matchAll(/^(\d+)\. \*\*([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\*\* — ([\d,]+) jobs?$/gm)]
    if (!rows.length || rows.length > 30) throw new Error('Himalayas job categories unavailable')
    let previous = Number.POSITIVE_INFINITY
    const seen = new Set<string>()
    return rows.map((row, index) => {
      const [, rank, role, formatted] = row
      const count = formatted && Number(formatted.replaceAll(',', ''))
      const id = role?.toLowerCase()
      if (!id || Number(rank) !== index + 1 || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1
        || count > previous || seen.has(id)) throw new Error('Invalid Himalayas job category rank')
      previous = count
      seen.add(id)
      return { id, title: `#${rank} ${role?.replaceAll('-', ' ')}`, url: `https://himalayas.app/jobs/${id}`,
        summary: `Himalayas · ${formatted} postings · category count` }
    })
  },
}
