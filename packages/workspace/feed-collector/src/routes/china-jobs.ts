/** Public company job lists, keyword search and exact detail from Chinese recruitment sites. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { JSDOM } from 'jsdom'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

const zhaopin = 'https://www.zhaopin.com'
const liepin = 'https://www.liepin.com'
const boss = 'https://www.zhipin.com'
const maimai = 'https://maimai.cn'
const maimaiBrands = 'https://m.maimai.cn'
const accept = 'text/html, application/xhtml+xml'
const companyPattern = /^CZL?\d{6,18}$/
const liepinCompanyPattern = /^[1-9]\d{4,12}$/
const zhaopinJobPath = /^\/jobdetail\/(CC[A-Z0-9]{4,38})\.htm$/
const liepinJobPath = /^\/job\/([1-9]\d{6,13})\.shtml$/
const liepinPartTimePath = /^\/lptjob\/([1-9]\d{6,13})\/?$/
const liepinHeadhunterPath = /^\/a\/([1-9]\d{6,13})\.shtml$/
const bossJobPath = /^\/job_detail\/([A-Za-z0-9_-]{8,128}~{0,2})\.html$/
const maimaiBrandPath = /^\/(?:n\/online\/)?brand\/home\/([A-Za-z0-9]{6,24})\/?$/

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function readDocument<T>(body: string, parse: (document: Document) => T): T {
  const { window } = new JSDOM(body)
  try {
    return parse(window.document)
  } finally {
    window.close()
  }
}

function canonicalJob(value: unknown, origin: string, path: RegExp): { id: string; href: string } | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.origin !== origin || url.username || url.password) return undefined
  const id = path.exec(url.pathname)?.[1]
  return id ? { id, href: new URL(url.pathname, origin).href } : undefined
}

function liepinPosting(value: unknown): { id: string; href: string } | undefined {
  const fullTime = canonicalJob(value, liepin, liepinJobPath)
  if (fullTime) return fullTime
  const partTime = canonicalJob(value, liepin, liepinPartTimePath)
  if (partTime) return { ...partTime, id: `parttime:${partTime.id}` }
  const headhunter = canonicalJob(value, liepin, liepinHeadhunterPath)
  return headhunter && { ...headhunter, id: `headhunter:${headhunter.id}` }
}

function chinaTime(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return undefined
  const time = new Date(value.replace(' ', 'T') + '+08:00')
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString()
}

function zhaopinState(body: string): Record<string, unknown> | undefined {
  const json = /<script>\s*__INITIAL_STATE__=(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(body)?.[1]
  return json ? object(JSON.parse(json)) : undefined
}

function zhaopinJob(value: unknown): ParsedFeedItem {
  const row = object(value)
  const id = text(row?.number)
  const title = text(row?.name)
  const target = text(row?.positionURL ?? row?.positionUrl)
    ?.replace(/^http:\/\/jobs\.zhaopin\.com\//, `${zhaopin}/jobdetail/`)
  const job = canonicalJob(target, zhaopin, zhaopinJobPath)
  if (!id || !title || job?.id !== id) throw new Error('Invalid Zhaopin posting identity')
  const summary = [text(row?.companyName), text(row?.workCity), text(row?.salary60)].filter(Boolean).join(' · ')
  const publishedAt = chinaTime(row?.publishTime)
  return { id, title, url: job.href, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

function zhaopinCompany(input: string): string | undefined {
  if (companyPattern.test(input)) return input
  const url = URL.parse(input)
  if (url?.origin !== zhaopin || url.username || url.password) return undefined
  const code = /^\/companydetail\/(CZL?\d{6,18})\.htm$/.exec(url.pathname)?.[1]
    ?? /^\/companydetail\/jobs-(CZL?\d{6,18})\/?$/.exec(url.pathname)?.[1]
  return code
}

const zhaopinEmployer: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: zhaopin, maxRequests: 1,
  resolve(input) {
    const company = zhaopinCompany(input)
    return company ? new URL(`/companydetail/jobs-${company}/`, zhaopin) : undefined
  },
  async readFixed(url, fetcher) {
    const company = /^\/companydetail\/jobs-(CZL?\d{6,18})\/$/.exec(url.pathname)?.[1]
    if (!company) throw new Error('Missing Zhaopin employer')
    const response = await fetcher(url, { headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
    const state = zhaopinState(await response.text())
    const profile = object(object(state?.companyDetail)?.companyBase)
    if (state?.companyCode !== company || profile?.companyNumber !== company
      || state.activeTabIndex !== 1 || state.onlinePositionsPage !== 1
      || !Array.isArray(state.onlinePositions) || state.onlinePositions.length > 20) {
      throw new Error('Invalid Zhaopin employer job list')
    }
    return state.onlinePositions.map((row) => {
      if (object(row)?.companyNumber !== company) throw new Error('Zhaopin posting belongs to another employer')
      return zhaopinJob(row)
    })
  },
}

const zhaopinSearch: NativeFeedSearchRoute = {
  sourceName: '智联招聘', flow: 'F5', userAgent: DEFAULT_USER_AGENT, accept,
  resolve(query) {
    const url = new URL('/jobs/', zhaopin)
    url.searchParams.set('kw', query)
    return url
  },
  parse(body, query) {
    const state = zhaopinState(body)
    if (!query || state?.pageMode !== 'search' || object(state.queryParams)?.kw !== query
      || state.listLoadError !== false || !Array.isArray(state.positionList) || state.positionList.length > 20) {
      throw new Error('Invalid Zhaopin job search')
    }
    return state.positionList.map(zhaopinJob)
  },
}

const zhaopinDetail: NativeFeedDetailRoute = {
  sourceName: '智联招聘', userAgent: DEFAULT_USER_AGENT, accept, coverage: 'summary',
  resolve(item) {
    const job = canonicalJob(item.url, zhaopin, zhaopinJobPath)
    return job?.id === item.id ? new URL(job.href) : undefined
  },
  parse(body, item) {
    const state = zhaopinState(body)
    const detail = object(state?.jobDetail)
    const position = object(detail?.detailedPosition)
    if (state?.jobNumber !== item.id || position?.number !== item.id) return undefined
    return readDocument(body, (document) => {
      const description = document.querySelector('.describtion-card__detail-content')
      if (!description) return undefined
      // The public page clamps long descriptions and asks guests to sign in for the remainder.
      const gated = description.classList.contains('describtion-card__detail-content--guest-clamp')
        || document.querySelector('.job-detail-login-gate') !== null
      const visibleLines = object(detail?.guestJobDescClamp)?.visibleLines
      const lines = typeof visibleLines === 'number' && Number.isSafeInteger(visibleLines) && visibleLines > 0 ? Math.min(4, visibleLines) : 1
      const preview = gated
        ? [...description.childNodes].filter(node => node.nodeType === 3).slice(0, lines).map(node => node.textContent?.trim()).join('\n').trim().slice(0, 100)
        : description.textContent.trim()
      return preview ? { text: preview, format: 'text', ...(gated && { truncated: true }) } : undefined
    })
  },
}

function liepinCompany(input: string): string | undefined {
  if (liepinCompanyPattern.test(input)) return input
  const url = URL.parse(input)
  if (url?.origin !== liepin || url.username || url.password) return undefined
  return /^\/company(?:-jobs)?\/([1-9]\d{4,12})\/?$/.exec(url.pathname)?.[1]
}

function structuredData(document: Document): Record<string, unknown>[] {
  return [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((node) => {
    try {
      const data = object(JSON.parse(node.textContent))
      return data ? [data] : []
    } catch (error) {
      if (error instanceof SyntaxError) return []
      throw error
    }
  })
}

const liepinEmployer: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: liepin, maxRequests: 1,
  resolve(input) {
    const company = liepinCompany(input)
    return company ? new URL(`/company-jobs/${company}/`, liepin) : undefined
  },
  async readFixed(url, fetcher) {
    const company = liepinCompany(url.href)
    if (!company) throw new Error('Missing Liepin employer')
    const response = await fetcher(url, { headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
    return readDocument(await response.text(), (document) => {
      const active = document.querySelector('.company-header-content-tab a.active')
      const declared = structuredData(document).some(data => data['@type'] === 'Organization'
        && data.url === `${liepin}/company/${company}/`)
      const list = document.querySelector('.content-left-section .left-list-box > ul[data-info]')
      if (!declared || active?.getAttribute('href') !== url.href || !list) throw new Error('Invalid Liepin employer job list')
      const employer = text(document.querySelector('h1')?.textContent)
      const rows = [...list.querySelectorAll(':scope > li')].slice(0, 20)
      const jobs = new Map<string, ParsedFeedItem>()
      for (const row of rows) {
        const link = row.querySelector('a[data-nick="job-detail-job-info"]')
        const job = liepinPosting(link?.getAttribute('href'))
        const title = text(link?.querySelector('.job-title-box .ellipsis-1')?.textContent)
        if (!job || !title) throw new Error('Invalid Liepin employer posting')
        const summary = [employer, text(link?.querySelector('.job-dq-box')?.textContent),
          text(link?.querySelector('.job-salary')?.textContent)].filter(Boolean).join(' · ')
        if (!jobs.has(job.id)) jobs.set(job.id, { id: job.id, title, url: job.href, ...(summary && { summary }) })
      }
      return [...jobs.values()]
    })
  },
}

const liepinDetail: NativeFeedDetailRoute = {
  sourceName: '猎聘', userAgent: DEFAULT_USER_AGENT, accept,
  resolve(item) {
    const job = liepinPosting(item.url)
    return job?.id === item.id ? new URL(job.href) : undefined
  },
  parse(body, item) {
    const job = liepinPosting(item.url)
    if (job?.id !== item.id) return undefined
    return readDocument(body, (document) => {
      const declared = structuredData(document).some(data => data['@type'] === 'JobPosting' && data.url === job.href)
      const description = text(document.querySelector('dd[data-selector="job-intro-content"]')?.textContent)
      return declared && description ? { text: description, format: 'text' } : undefined
    })
  },
}

const maimaiEmployer: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: maimaiBrands, maxRequests: 1,
  resolve(input) {
    if (/^[A-Za-z0-9]{6,24}$/.test(input)) return new URL(`/n/online/brand/home/${input}`, maimaiBrands)
    const url = URL.parse(input)
    if (url?.origin !== maimaiBrands || url.username || url.password || !maimaiBrandPath.test(url.pathname)) return undefined
    return new URL(url.pathname.replace(/\/$/, ''), maimaiBrands)
  },
  async readFixed(url, fetcher) {
    const id = maimaiBrandPath.exec(url.pathname)?.[1]
    if (!id) throw new Error('Missing Maimai employer')
    const response = await fetcher(url, { headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
    return readDocument(await response.text(), (document) => {
      const source = document.querySelector('script#__NEXT_DATA__[type="application/json"]')?.textContent
      const state = source ? object(JSON.parse(source)) : undefined
      const data = object(object(state?.props)?.pageProps)
      const company = object(data?.company)
      const employer = text(company?.name)
      const companyId = company?.cid
      const jobs = data?.jobs
      if (state?.page !== '/brand/home/[cid]' || object(state.query)?.cid !== id || company?.webcid !== id || !employer
        || typeof companyId !== 'number' || !Number.isSafeInteger(companyId) || companyId < 1 || !Array.isArray(jobs)
        || !document.getElementById('jobs')) throw new Error('Invalid Maimai employer job list')
      return jobs.slice(0, 20).flatMap((row) => {
        const item = object(row)
        if (item?.cid !== companyId) throw new Error('Maimai posting belongs to another employer')
        if (item.status !== 1 || item.deleted !== 0 || item.is_public !== 1) return []
        const jobId = text(item.ejid)
        const title = text(item.position)
        const share = typeof item.share_url === 'string' ? URL.parse(item.share_url) : null
        if (!jobId || !/^[A-Za-z0-9_-]{8,128}$/.test(jobId) || !title || share?.origin !== maimai || share.pathname !== '/job'
          || share.username || share.password || share.searchParams.getAll('ejid').length !== 1 || share.searchParams.get('ejid') !== jobId) {
          throw new Error('Invalid Maimai employer posting')
        }
        const publishedAt = chinaTime(text(item.pub_time)?.replace('T', ' '))
        const summary = [employer, text(item.province), text(item.salary_info)].filter(Boolean).join(' · ')
        return [{ id: jobId, title, url: `${maimai}/n/job/geo/${jobId}`, summary, ...(publishedAt && { publishedAt }) }]
      })
    })
  },
}

function liepinHotJobs(body: string): readonly ParsedFeedItem[] {
  return readDocument(body, (document) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const section = document.querySelector('.job-section > .content-list-box')
    const list = section?.querySelector(':scope > .left-list-box > ul')
    if (canonical !== `${liepin}/it/` || text(section?.querySelector(':scope > .list-title')?.textContent) !== '热招职位' || !list) {
      throw new Error('Invalid Liepin IT hot job section')
    }
    const jobs = new Map<string, ParsedFeedItem>()
    for (const row of list.querySelectorAll(':scope > li')) {
      const link = row.querySelector('a[data-nick="job-detail-job-info"]')
      const job = liepinPosting(link?.getAttribute('href'))
      const title = text(link?.querySelector('.job-title-box .ellipsis-1')?.textContent)
      if (!job || !title) throw new Error('Invalid Liepin IT hot posting')
      const summary = ['IT · 热招职位', text(row.querySelector('.company-name')?.textContent),
        text(link?.querySelector('.job-dq-box .ellipsis-1')?.textContent), text(link?.querySelector('.job-salary')?.textContent)]
        .filter(Boolean).join(' · ')
      if (!jobs.has(job.id)) jobs.set(job.id, { id: job.id, title, url: job.href, summary })
    }
    if (!jobs.size || jobs.size > 30) throw new Error('Invalid Liepin IT hot job list')
    return [...jobs.values()]
  })
}

function bossHotJobs(body: string): readonly ParsedFeedItem[] {
  return readDocument(body, (document) => {
    const main = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const block = document.querySelector('.hot-job-box')
    const tabs = [...block?.querySelectorAll(':scope > h3 > span') ?? []]
    const lists = [...block?.querySelectorAll(':scope > ul') ?? []]
    const active = tabs.findIndex(tab => tab.classList.contains('cur'))
    if (main !== `${boss}/` || text(block?.querySelector(':scope > .box-title')?.textContent) !== '热招职位'
      || active < 0 || !lists[active]?.classList.contains('cur') || lists.length !== tabs.length || lists.length > 12) {
      throw new Error('Invalid BOSS hot job section')
    }
    const jobs = new Map<string, ParsedFeedItem>()
    for (const [index, list] of lists.entries()) {
      const tab = text(tabs[index]?.textContent)
      const rows = list.querySelectorAll(':scope > li')
      if (!tab || rows.length > 30 || (index === active && !rows.length)) throw new Error('Invalid BOSS hot job list')
      for (const row of rows) {
        const link = row.querySelector('a.job-info')
        const href = link?.getAttribute('href')
        const job = href ? canonicalJob(URL.parse(href, boss)?.href, boss, bossJobPath) : undefined
        const title = text(link?.querySelector('.sub-li-info .name')?.textContent)
        if (!job || !title) throw new Error('Invalid BOSS hot job posting')
        const summary = [tab, text(row.querySelector('.user-info .name')?.textContent),
          text(link?.querySelector('.job-text > span')?.textContent), text(link?.querySelector('.salary')?.textContent)]
          .filter(Boolean).join(' · ')
        if (!jobs.has(job.id)) jobs.set(job.id, { id: job.id, title, url: job.href, summary })
      }
    }
    return [...jobs.values()]
  })
}

/** Publisher-selected hot openings from the BOSS homepage and Liepin IT vertical. */
export const chineseJobRoutes: readonly FeedRoute[] = [
  { sourceName: 'BOSS直聘职位流', flow: 'F4', url: `${boss}/`, userAgent: DEFAULT_USER_AGENT, parse: bossHotJobs },
  { sourceName: '猎聘', flow: 'F4', url: `${liepin}/it/`, userAgent: DEFAULT_USER_AGENT, parse: liepinHotJobs },
]

/** Exact selected employer job lists. */
export const chineseJobInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['智联招聘', zhaopinEmployer], ['猎聘', liepinEmployer], ['脉脉招聘', maimaiEmployer],
]

/** Public keyword searches for jobs from the provider's first result page. */
export const chineseJobSearch: readonly NativeFeedSearchRoute[] = [zhaopinSearch]

/** Independent exact reads of retained public job postings. */
export const chineseJobDetail: readonly NativeFeedDetailRoute[] = [zhaopinDetail, liepinDetail]
