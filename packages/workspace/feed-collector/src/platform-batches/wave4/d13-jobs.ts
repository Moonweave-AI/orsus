/** Public keyword search and item detail for jobs and events. */
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const HIMALAYAS = 'https://himalayas.app'
const HUODONGXING = 'https://www.huodongxing.com'
const GLASSDOOR = 'https://www.glassdoor.com'
const LINKEDIN = 'https://www.linkedin.com'
const WELLFOUND = 'https://wellfound.com'
const WELLFOUND_JOB = /^\/jobs\/([1-9][0-9]{0,11})-[a-z0-9]+(?:-[a-z0-9]+)*$/
const LINKEDIN_SEARCH = '/jobs-guest/jobs/api/seeMoreJobPostings/search'
const LINKEDIN_COMPANY = /^([1-9][0-9]{0,19})\/([a-z0-9][a-z0-9-]{0,79})$/
const GLASSDOOR_AWARD_PATH = '/blog/glassdoor-announces-best-places-to-work-2026/'
const GLASSDOOR_AWARD_TITLE = 'Best Places to Work 2026: Top 10 U.S. large companies'
const JOB_PATH = /^\/companies\/([a-z0-9][a-z0-9-]{0,99})\/jobs\/[a-z0-9][a-z0-9-]{0,199}$/
const COMPANY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const COMPANY_PATH = /^\/companies\/([^/]+)(?:\/jobs)?\/?$/
const EVENT_PATH = /^\/event\/([1-9][0-9]{5,17})$/
const PAY_PERIODS = new Set(['hourly', 'weekly', 'fortnightly', 'monthly', 'annual'])

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function date(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000) return undefined
  return value * 1000
}

function jobUrl(value: unknown): URL | undefined {
  const candidate = text(value)
  const url = candidate && URL.parse(candidate)
  return url && url.origin === HIMALAYAS && !url.username && !url.password && !url.search && !url.hash
    && JOB_PATH.test(url.pathname) ? url : undefined
}

function activeJob(job: Record<string, unknown>, now: number): boolean {
  const expires = date(job.expiryDate)
  return expires !== undefined && expires > now
}

function salarySummary(job: Record<string, unknown>): string | undefined {
  const { minSalary, maxSalary, currency } = job
  const minimum = typeof minSalary === 'number' && Number.isFinite(minSalary) && minSalary > 0 ? minSalary : undefined
  const maximum = typeof maxSalary === 'number' && Number.isFinite(maxSalary) && maxSalary > 0 ? maxSalary : undefined
  const period = job.salaryPeriod ?? 'annual'
  if ((minimum === undefined && maximum === undefined) || (minimum !== undefined && maximum !== undefined && minimum > maximum)
    || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || typeof period !== 'string' || !PAY_PERIODS.has(period)) {
    return undefined
  }
  const lower = minimum?.toLocaleString('en-US')
  const upper = maximum?.toLocaleString('en-US')
  let range: string
  if (lower && upper) range = lower === upper ? lower : `${lower}–${upper}`
  else range = lower ? `≥ ${lower}` : `≤ ${upper}`
  return `${currency} ${range} · ${period}`
}

function jobs(body: string, { company, ranked }: { company?: string; ranked?: true } = {}): { items: ParsedFeedItem[]; count: number } {
  const rows = object(JSON.parse(body)).jobs
  if (!Array.isArray(rows)) throw new Error('Invalid Himalayas jobs')
  const now = Date.now()
  const items = rows.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = object(value)
    const url = jobUrl(job.guid)
    const title = text(job.title)
    if (!url || !title || !activeJob(job, now)) return []
    if (company && (JOB_PATH.exec(url.pathname)?.[1] !== company || job.companySlug !== company)) return []
    const summary = ranked ? salarySummary(job) : text(job.excerpt)
    if (ranked && !summary) return []
    const posted = date(job.pubDate)
    return [{ id: url.href, title, url: url.href, ...(summary && { summary }), ...(posted !== undefined
      && { publishedAt: new Date(posted).toISOString() }) }]
  })
  return { items, count: rows.length }
}

function himalayasSearch(filters: Record<string, string>): URL {
  const url = new URL('/jobs/api/search', HIMALAYAS)
  url.search = new URLSearchParams(filters).toString()
  return url
}

/** First page of open remote jobs ordered by the publisher's salary sort, with disclosed pay. */
export const himalayasSalaryRank: FeedRoute = {
  sourceName: 'Himalayas Jobs', flow: 'F4',
  url: himalayasSearch({ sort: 'salaryDesc', page: '1' }).href,
  parse(body) {
    const items = jobs(body, { ranked: true }).items
    return [...new Map(items.map(item => [item.id, item])).values()].slice(0, 20)
  },
}

function companySlug(input: string): string | undefined {
  const url = URL.parse(input)
  const slug = url
    ? url.origin === HIMALAYAS && !url.username && !url.password && !url.search && !url.hash
      ? COMPANY_PATH.exec(url.pathname)?.[1]
      : undefined
    : input
  return slug && slug.length <= 80 && COMPANY.test(slug) ? slug : undefined
}

/** Latest open jobs from one selected Himalayas employer. */
export const himalayasCompanyUpdates: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: HIMALAYAS, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F5') return undefined
    const company = companySlug(input)
    return company ? himalayasSearch({ company, sort: 'recent', page: '1' }) : undefined
  },
  async readFixed(url, fetcher) {
    const company = url.searchParams.get('company')
    if (url.origin !== HIMALAYAS || url.pathname !== '/jobs/api/search' || !company || !COMPANY.test(company) || company.length > 80) {
      throw new Error('Invalid Himalayas employer')
    }
    const unique = new Map<string, ParsedFeedItem>()
    for (const page of ['1', '2']) {
      const response = await fetcher(himalayasSearch({ company, sort: 'recent', page }))
      if (!response.ok) throw new Error(`Himalayas returned HTTP ${response.status}`)
      const result = jobs(await response.text(), { company })
      for (const item of result.items) if (!unique.has(item.id)) unique.set(item.id, item)
      if (result.count < 20 || unique.size >= 30) break
    }
    return [...unique.values()].slice(0, 30)
  },
}

function attr(element: Element, name: string): string | undefined {
  return element.attrs.find(attribute => attribute.name === name)?.value
}

function hasClass(element: Element, name: string): boolean {
  return attr(element, 'class')?.split(/\s+/).includes(name) === true
}

function* elements(node: Node, match: (element: Element) => boolean): Generator<Element, void> {
  if (defaultTreeAdapter.isElementNode(node) && match(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child, match)
}

function nodeText(node: Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(nodeText).join('') : ''
}

function wellfoundJobUrl(value: string | undefined, id: string): URL | undefined {
  const url = value && value.length <= 512 ? URL.parse(value) : null
  return url && url.origin === WELLFOUND && !url.username && !url.password && !url.search && !url.hash
    && WELLFOUND_JOB.exec(url.pathname)?.[1] === id ? url : undefined
}

/** Publisher application-popularity ranking for Lagou's campus job board. */
export const lagouCampusRank: FeedRoute = {
  sourceName: '拉勾招聘',
  flow: 'F4',
  url: 'https://campus.lagou.com/',
  parse(body) {
    const document = parse(body)
    const scope = [...elements(document, element => hasClass(element, 'hot-recommend-list'))].find((element) => {
      const heading = elements(element, child => hasClass(child, 'list-title')).next().value
      return heading && nodeText(heading).trim() === '投递热门榜'
    })
    if (!scope) throw new Error('Lagou campus job ranking unavailable')
    const items = new Map<string, ParsedFeedItem>()
    for (const anchor of elements(scope, element => element.tagName === 'a' && hasClass(element, 'list-item'))) {
      const url = URL.parse(attr(anchor, 'href') ?? '')
      const id = url?.origin === 'https://www.lagou.com' && !url.username && !url.password && !url.hash
        && url.search === '?source=campus_jobs' ? /^\/wn\/jobs\/([1-9][0-9]{0,15})\.html$/.exec(url.pathname)?.[1] : undefined
      const name = elements(anchor, element => hasClass(element, 'list-item-content-name')).next().value
      const title = name && text(nodeText(name))
      if (!url || !id || !title) throw new Error('Invalid Lagou campus ranked job')
      const salary = elements(anchor, element => hasClass(element, 'salary')).next().value
      const employer = elements(anchor, element => hasClass(element, 'experience')).next().value
      const summary = ['拉勾校招', '投递热门榜', employer && text(nodeText(employer)), salary && text(nodeText(salary))]
        .filter(Boolean).join(' · ')
      if (!items.has(id)) items.set(id, { id, title, url: url.origin + url.pathname, summary })
      if (items.size === 20) break
    }
    if (!items.size) throw new Error('Lagou campus job ranking unavailable')
    return [...items.values()]
  },
}

function linkedInSearch(filters: Record<string, string>): URL {
  const url = new URL(LINKEDIN_SEARCH, LINKEDIN)
  url.search = new URLSearchParams(filters).toString()
  return url
}

function linkedInPath(value: string | undefined): string | undefined {
  const url = value ? URL.parse(value, LINKEDIN) : null
  if (url?.protocol !== 'https:' || !/^(?:www|[a-z]{2})\.linkedin\.com$/.test(url.hostname)
    || url.username || url.password || url.port) return undefined
  return url.pathname
}

function linkedInJobId(value: string | undefined): string | undefined {
  return /^\/jobs\/view\/(?:[^/]+-)?([1-9][0-9]{0,19})\/?$/.exec(linkedInPath(value) ?? '')?.[1]
}

function linkedInCards(body: string, company?: string): { items: ParsedFeedItem[]; count: number } {
  const document = parse(body)
  const cards = [...elements(document, element => hasClass(element, 'job-search-card'))]
  if (!cards.length && body.trim() && !/^<!DOCTYPE html>\s*(?:<!---->)?$/i.test(body.trim())) {
    throw new Error('Invalid LinkedIn job search response')
  }
  const items: ParsedFeedItem[] = []
  for (const card of cards.slice(0, 25)) {
    const id = /^urn:li:jobPosting:([1-9][0-9]{0,19})$/.exec(attr(card, 'data-entity-urn') ?? '')?.[1]
    const link = elements(card, element => element.tagName === 'a' && hasClass(element, 'base-card__full-link')).next().value
    const title = elements(card, element => hasClass(element, 'base-search-card__title')).next().value
    const subtitle = elements(card, element => hasClass(element, 'base-search-card__subtitle')).next().value
    const employer = subtitle && elements(subtitle, element => element.tagName === 'a').next().value
    const companyPath = employer && linkedInPath(attr(employer, 'href'))
    if (company && companyPath?.replace(/\/$/, '') !== `/company/${company}`) continue
    if (!id || !link || linkedInJobId(attr(link, 'href')) !== id || !title || !nodeText(title).trim()) continue
    const location = elements(card, element => hasClass(element, 'job-search-card__location')).next().value
    const date = elements(card, element => element.tagName === 'time' && hasClass(element, 'job-search-card__listdate')).next().value
    const stamp = date && attr(date, 'datetime')
    const day = stamp && /^\d{4}-\d{2}-\d{2}$/.test(stamp) && Number.isFinite(Date.parse(stamp)) ? new Date(stamp).toISOString() : undefined
    if (company && (!day || day.slice(0, 10) !== stamp)) continue
    const summary = [subtitle, location].flatMap(value => value ? [nodeText(value).replace(/\s+/g, ' ').trim()] : []).filter(Boolean).join(' · ')
    items.push({ id, title: nodeText(title).replace(/\s+/g, ' ').trim(), url: `${LINKEDIN}/jobs/view/${id}/`,
      ...(summary && { summary }), ...(day && { publishedAt: day }) })
  }
  if (!items.length && cards.length) throw new Error('LinkedIn job cards did not identify the selected employer')
  return { items, count: cards.length }
}

/** First-party recent public postings from a selected LinkedIn company ID and slug. */
export const linkedInCompanyJobs: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: LINKEDIN, maxRequests: 2,
  resolve(input, flow) {
    const company = flow === 'F5' ? LINKEDIN_COMPANY.exec(input) : null
    if (!company?.[1] || !company[2]) return undefined
    const url = linkedInSearch({ f_C: company[1], f_TPR: 'r604800', start: '0' })
    // The slug is checked against the company link on every result card.
    url.hash = company[2]
    return url
  },
  async readFixed(url, fetcher) {
    const id = url.searchParams.get('f_C')
    const company = url.hash.slice(1)
    if (url.origin !== LINKEDIN || url.pathname !== LINKEDIN_SEARCH || !id || !LINKEDIN_COMPANY.test(`${id}/${company}`)) {
      throw new Error('Invalid LinkedIn company selection')
    }
    const results = new Map<string, ParsedFeedItem>()
    for (const start of ['0', '10']) {
      const response = await fetcher(linkedInSearch({ f_C: id, f_TPR: 'r604800', start }))
      if (!response.ok) throw new Error(`LinkedIn jobs returned HTTP ${response.status}`)
      const page = linkedInCards(await response.text(), company)
      for (const row of page.items) if (!results.has(row.id)) results.set(row.id, row)
      if (page.count < 10) break
    }
    return [...results.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, 20)
  },
}

function glassdoorAward(body: string): readonly ParsedFeedItem[] {
  const document = parse(body)
  const canonical = elements(document, node => node.tagName === 'link' && attr(node, 'rel') === 'canonical').next().value
  const article = elements(document, node => node.tagName === 'article').next().value
  if (!canonical || attr(canonical, 'href') !== GLASSDOOR + GLASSDOOR_AWARD_PATH || !article) throw new Error('Unexpected Glassdoor award page')
  const blocks = [...elements(article, node => ['h2', 'ol', 'p'].includes(node.tagName))]
  const heading = blocks.findIndex(node => node.tagName === 'h2' && nodeText(node).trim() === GLASSDOOR_AWARD_TITLE)
  const list = heading >= 0 ? blocks.slice(heading + 1).find(node => node.tagName === 'h2' || node.tagName === 'ol') : undefined
  if (list?.tagName !== 'ol') throw new Error('Missing Glassdoor award ranking')
  const names = list.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)).map(node => node.tagName === 'li' ? nodeText(node).trim() : '')
  if (names.length !== 10 || names.some(name => !name) || new Set(names).size !== names.length) throw new Error('Invalid Glassdoor award ranking')

  const ids = new Set<string>()
  return names.map((name, index) => {
    const rank = `#${index + 1}`
    const position = blocks.findIndex((node, offset) => offset > heading && node.tagName === 'p'
      && [...elements(node, child => child.tagName === 'strong')].some(child => nodeText(child).trim() === rank))
    const row = blocks[position]
    const anchor = row && elements(row, node => node.tagName === 'a' && nodeText(node).trim() === name).next().value
    const href = anchor && attr(anchor, 'href')
    const url = href && URL.parse(href)
    const id = url && /^\/Overview\/Working-at-[A-Za-z0-9-]+-EI_IE([1-9]\d*)\.\d+,\d+\.htm$/.exec(url.pathname)?.[1]
    if (!id || url.origin !== GLASSDOOR || url.username || url.password || url.search || url.hash || ids.has(id)) {
      throw new Error('Invalid Glassdoor award employer')
    }
    ids.add(id)
    const next = blocks[position + 1]
    const industry = next && /^Industry:\s*(.{1,150})$/.exec(nodeText(next).trim())?.[1]
    return { id, title: `${rank} ${name}`, url: url.href, publishedAt: '2026-01-21T05:00:00Z',
      summary: `${GLASSDOOR_AWARD_TITLE}${industry ? ` · ${industry}` : ''}` }
  })
}

/** The 2026 Glassdoor Employees’ Choice award ranking of large U.S. employers. */
export const glassdoorEmployerRank: FeedRoute = {
  sourceName: 'Glassdoor', flow: 'F4', url: `https://api.glassdoor.com${GLASSDOOR_AWARD_PATH}`, parse: glassdoorAward,
}

function eventId(value: string | undefined, allowQuery: boolean): string | undefined {
  const url = value && URL.parse(value, HUODONGXING)
  return url && url.origin === HUODONGXING && !url.username && !url.password && !url.hash && (allowQuery || !url.search)
    ? EVENT_PATH.exec(url.pathname)?.[1] : undefined
}

function eventSearch(body: string): readonly ParsedFeedItem[] {
  const document = parse(body)
  if (!elements(document, element => attr(element, 'id') === 'orderby').next().value) throw new Error('Invalid Huodongxing event search')
  const cards = elements(document, element => hasClass(element, 'search-tab-content-item-mesh'))
  const items = new Map<string, ParsedFeedItem>()
  for (const card of cards) {
    const anchor = elements(card, element => element.tagName === 'a' && hasClass(element, 'item-title')).next().value
    if (!anchor) continue
    const id = eventId(attr(anchor, 'href'), true)
    const title = nodeText(anchor).replace(/\s+/g, ' ').trim()
    if (!id || !title || items.has(id)) continue
    items.set(id, { id, title, url: `${HUODONGXING}/event/${id}` })
    if (items.size === 30) break
  }
  if (items.size === 0 && !elements(document, element => hasClass(element, 'hd-empty-list')).next().value) {
    throw new Error('Invalid Huodongxing event search')
  }
  return [...items.values()]
}

/** First-party keyword search for public jobs and events. */
export const d13JobSearchRoutes: readonly NativeFeedSearchRoute[] = [
  {
    sourceName: 'LinkedIn Jobs', flow: 'F5',
    resolve: query => linkedInSearch({ keywords: query, start: '0' }),
    parse: body => [...new Map(linkedInCards(body).items.map(item => [item.id, item])).values()],
  },
  {
    sourceName: 'Himalayas Jobs', flow: 'F5',
    resolve: query => himalayasSearch({ q: query, sort: 'relevant', page: '1' }),
    parse: body => [...new Map(jobs(body).items.map(item => [item.id, item])).values()].slice(0, 20),
  },
  {
    sourceName: '活动行', flow: 'F5',
    resolve(query) {
      const url = new URL('/events', HUODONGXING)
      url.search = new URLSearchParams({ orderby: 'o', d: 'ts', qs: query }).toString()
      return url
    },
    parse: eventSearch,
  },
]

/** Read the description of the exact public job or event the owner selected. */
export const d13JobDetailRoutes: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: 'LinkedIn Jobs',
    resolve(item) {
      if (!/^[1-9][0-9]{0,19}$/.test(item.id) || (item.url && linkedInJobId(item.url) !== item.id)) return undefined
      return new URL(`/jobs-guest/jobs/api/jobPosting/${item.id}`, LINKEDIN)
    },
    parse(body, item) {
      const document = parse(body)
      const identity = elements(document, node => node.tagName === 'code' && attr(node, 'id') === 'decoratedJobPostingId').next().value
      const top = elements(document, node => node.tagName === 'section' && hasClass(node, 'top-card-layout')).next().value
      const link = top && elements(top, node => node.tagName === 'a' && linkedInJobId(attr(node, 'href')) === item.id).next().value
      const description = elements(document, node => hasClass(node, 'show-more-less-html__markup')).next().value
      const id = identity?.childNodes.find(node => defaultTreeAdapter.isCommentNode(node))?.data.trim()
      if (id !== JSON.stringify(item.id) || !link || !description || !nodeText(description).trim()) return undefined
      return { text: serialize(description), format: 'html' }
    },
  },
  {
    sourceName: 'Himalayas Jobs',
    resolve(item) {
      const selected = jobUrl(item.id)
      if (!selected || (item.url !== undefined && selected.href !== item.url)) return undefined
      return new URL(`/jobs/api${selected.pathname}`, HIMALAYAS)
    },
    parse(body, item) {
      const expected = jobUrl(item.id)
      const job = object(object(JSON.parse(body)).job)
      const description = text(job.description)
      if (!expected || jobUrl(job.guid)?.href !== expected.href || !description || !activeJob(job, Date.now())) return undefined
      return { text: description, format: 'html' }
    },
  },
  {
    sourceName: '活动行',
    resolve(item) {
      if (!item.url || eventId(item.url, false) !== item.id) return undefined
      return new URL(`/event/${item.id}`, HUODONGXING)
    },
    parse(body, item) {
      const event = /^\s*var ativityJson\s*=\s*(\{[^\n]*\});?\s*$/m.exec(body)?.[1]
      if (!event) return undefined
      const details = object(JSON.parse(event))
      if (String(details.Id) !== item.id || details.IsPrivate !== false) return undefined
      const template = elements(parse(body), element => element.tagName === 'script'
        && attr(element, 'type') === 'x-template' && attr(element, 'id') === 'tpContent').next().value
      const description = template && text(nodeText(template))
      return description ? { text: description, format: 'html' } : undefined
    },
  },
  {
    sourceName: 'Wellfound',
    resolve: item => wellfoundJobUrl(item.url, item.id),
    parse(body, item) {
      const expected = wellfoundJobUrl(item.url, item.id)
      if (!expected) return undefined
      const document = parse(body)
      const canonical = elements(document, element => element.tagName === 'link' && attr(element, 'rel') === 'canonical').next().value
      if (!canonical || attr(canonical, 'href') !== expected.href) return undefined
      for (const script of elements(document, element => element.tagName === 'script' && attr(element, 'type') === 'application/ld+json')) {
        let json: unknown
        try {
          json = JSON.parse(nodeText(script))
        } catch (error) {
          if (error instanceof SyntaxError) continue
          throw error
        }
        const job = object(json)
        const description = text(job.description)
        if (job['@type'] === 'JobPosting' && object(job.identifier).value === item.id && description) {
          return { text: description, format: 'html' }
        }
      }
    },
  },
]
