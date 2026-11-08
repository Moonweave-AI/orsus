/** Publisher-marked popular events, campus recommendations, and Upwork's annual demand ranking. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { lagouCampusRank } from '../wave4/d13-jobs.ts'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
const MEETUP = 'https://www.meetup.com'
const UPWORK = 'https://www.upwork.com/press/releases/upworks-in-demand-skills-2026-demand-for-top-ai-skills-more-than-doubles-as-ai-is-embedded-into-everyday-work'
const CATEGORIES = new Set(['Coding & Web Development', 'Customer Service & Admin Support', 'Data Science & Analytics', 'Design & Creative', 'Sales & Marketing'])

function* elements(node: Node): Generator<Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}
function attr(element: Element, name: string): string {
  return element.attrs.find(value => value.name === name)?.value ?? ''
}
function text(node: Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}
function plain(node: Node): string { return text(node).replace(/\s+/g, ' ').trim() }
function slug(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }
function eventUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  return url && url.origin === MEETUP && !url.username && !url.password
    && /^\/[a-z0-9]+(?:-[a-z0-9]+)*\/events\/[1-9][0-9]{5,15}\/?$/.test(url.pathname) ? url : undefined
}
function popularEvents(body: string): readonly ParsedFeedItem[] {
  const root = parse(body)
  const items = new Map<string, ParsedFeedItem>()
  for (const card of elements(root)) {
    if (!/^ml-popular-events-nearby(?:-|$)/.test(attr(card, 'data-recommendationsource'))) continue
    const id = attr(card, 'data-eventref')
    const anchor = [...elements(card)].find(element => element.tagName === 'a' && eventUrl(attr(element, 'href')))
    const url = anchor && eventUrl(attr(anchor, 'href'))
    const heading = [...elements(card)].find(element => /^h[1-6]$/.test(element.tagName))
    const title = heading && plain(heading)
    if (!url || !title || url.pathname.split('/').filter(Boolean).at(-1) !== id) throw new Error('Invalid Meetup popular event identity')
    const summary = plain(card)
    url.search = ''; url.hash = ''
    if (!items.has(id)) items.set(id, { id, title, url: url.href, summary })
  }
  if (!items.size) throw new Error('Meetup did not publish popular event cards')
  return [...items.values()]
}
function annualSkills(body: string): readonly ParsedFeedItem[] {
  const root = parse(body)
  const nodes = [...elements(root)]
  const canonical = nodes.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  if (!canonical || attr(canonical, 'href').replace(/\/$/, '') !== UPWORK) throw new Error('Unexpected Upwork annual skills report')
  let inRanking = false
  let category = ''
  const seenCategories = new Set<string>()
  const items = new Map<string, ParsedFeedItem>()
  for (const node of nodes) {
    const label = /^(?:h[1-6]|p|strong|b)$/.test(node.tagName) ? plain(node) : ''
    if (label === 'Top 10 Most In-Demand Skills by Category for 2026:') { inRanking = true; continue }
    if (!inRanking) continue
    if (label === 'Methodology') break
    if (CATEGORIES.has(label)) category = label
    if (node.tagName !== 'ol' || !category) continue
    if (seenCategories.has(category)) throw new Error('Duplicate Upwork demand category')
    seenCategories.add(category)
    const rows = node.childNodes.filter(child => defaultTreeAdapter.isElementNode(child)).filter(child => child.tagName === 'li')
    if (rows.length !== 10 || attr(node, 'start') && attr(node, 'start') !== '1') throw new Error('Unexpected Upwork demand ranking length')
    for (const [index, row] of rows.entries()) {
      const skill = plain(row)
      if (!skill || skill.length > 180) throw new Error('Invalid Upwork ranked skill')
      const id = `2026:${slug(category)}:${slug(skill)}`
      if (items.has(id)) throw new Error('Duplicate Upwork ranked skill')
      items.set(id, { id, title: `#${index + 1} ${skill}`, url: UPWORK,
        summary: `${category} · Upwork 2026 most in-demand skills · US marketplace, January–December 2025` })
    }
    category = ''
  }
  if (seenCategories.size !== CATEGORIES.size || items.size !== CATEGORIES.size * 10) throw new Error('Upwork annual demand ranking unavailable')
  return [...items.values()]
}

/** Finite publisher selections; their scope is retained in each item's summary. */
export const jobsRemainingRoutes: readonly FeedRoute[] = [
  { sourceName: 'Meetup', flow: 'F4', url: `${MEETUP}/find/`, parse: popularEvents },
  { sourceName: 'Upwork', flow: 'F4', url: UPWORK, parse: annualSkills },
  { ...lagouCampusRank, flow: 'F1', parse(body) {
    const section = [...elements(parse(body))].find(node => attr(node, 'id') === 'always-list')
    if (!section || !plain(section).startsWith('热门推荐')) throw new Error('Lagou campus recommendations unavailable')
    if (!lagouCampusRank.parse) throw new Error('Lagou campus job reader unavailable')
    return lagouCampusRank.parse(body)
  } },
]

/** The event's publisher-provided description, accepted only for the exact retained event ID and URL. */
export const jobsRemainingDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'Meetup', coverage: 'summary', accept: 'text/html',
  resolve(item) {
    const url = item.url && eventUrl(item.url)
    if (!url || url.pathname.split('/').filter(Boolean).at(-1) !== item.id) return undefined
    url.search = ''; url.hash = ''
    return url
  },
  parse(body, item) {
    for (const node of elements(parse(body))) {
      if (node.tagName !== 'script' || attr(node, 'type') !== 'application/ld+json') continue
      const value: unknown = JSON.parse(text(node))
      const entries: readonly unknown[] = Array.isArray(value) ? value : [value]
      for (const row of entries) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) continue
        const event = Object.fromEntries(Object.entries(row))
        const url = typeof event.url === 'string' && eventUrl(event.url)
        if (event['@type'] !== 'Event' || !url || url.pathname.split('/').filter(Boolean).at(-1) !== item.id
          || url.href.replace(/\/$/, '') !== item.url?.replace(/\/$/, '') || typeof event.description !== 'string' || !event.description.trim()) continue
        return { text: event.description.trim(), format: 'text' }
      }
    }
    return undefined
  },
}]

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}
function companyId(input: string): string | undefined {
  const url = URL.parse(input)
  const id = url ? url.origin === 'https://www.lagou.com' && !url.username && !url.password && !url.search && !url.hash
    ? /^\/gongsi\/(?:j)?([1-9][0-9]{0,11})\.html$/.exec(url.pathname)?.[1] : undefined : input
  return id && /^[1-9][0-9]{0,11}$/.test(id) ? id : undefined
}
function companyJobs(body: string, company: string): readonly ParsedFeedItem[] {
  const root = record(JSON.parse(body))
  const page = record(record(record(root.content).data).page)
  if (root.state !== 1 || page.pageNo !== 1 || page.pageSize !== 10 || !Array.isArray(page.result)
    || page.result.length > 10 || !page.result.length) throw new Error('Lagou company postings unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of page.result) {
    const job = record(value)
    const id = typeof job.positionId === 'number' && Number.isSafeInteger(job.positionId) ? String(job.positionId) : ''
    const title = typeof job.positionName === 'string' ? job.positionName.trim() : ''
    if (String(job.companyId) !== company || !/^[1-9][0-9]{0,15}$/.test(id) || !title) throw new Error('Lagou returned a different company posting')
    const summary = [job.companyName, job.city, job.salary, job.positionAdvantage]
      .flatMap(value => typeof value === 'string' && value.trim() ? [value.trim()] : []).join(' · ')
    if (!items.has(id)) items.set(id, { id, title, url: `https://www.lagou.com/wn/jobs/${id}.html`, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/** Subscribe to one selected employer's current first page of openings; this does not enumerate account follows. */
export const lagouCompanyPostings: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://www.lagou.com', maxRequests: 1,
  resolve(input, flow) {
    const company = companyId(input)
    if (!company || flow !== 'F5') return undefined
    const url = new URL('https://www.lagou.com/gongsi/searchPosition.json')
    url.searchParams.set('companyId', company)
    return url
  },
  async readFixed(url, fetcher) {
    const company = url.searchParams.get('companyId')
    if (url.origin !== 'https://www.lagou.com' || url.pathname !== '/gongsi/searchPosition.json'
      || !company || companyId(company) !== company || url.searchParams.size !== 1) throw new Error('Invalid Lagou company selection')
    const response = await fetcher(new URL(url.pathname, url.origin), {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', referer: `${url.origin}/gongsi/j${company}.html` },
      body: new URLSearchParams({ companyId: company, positionFirstType: '全部', city: '', salary: '', workYear: '', schoolJob: 'false', pageNo: '1', pageSize: '10' }).toString(),
    })
    if (!response.ok) throw new Error(`Lagou company postings returned HTTP ${response.status}`)
    return companyJobs(await response.text(), company)
  },
}
