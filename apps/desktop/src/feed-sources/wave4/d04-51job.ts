/** Account recommendations and subscription results from 51job's own signed page requests. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capture, decimal, record, text } from './d01-transport.ts'

const origin = 'https://we.51job.com'
const api = 'https://cupid.51job.com'
const publicHome = 'https://www.51job.com/'
const myJob = `${origin}/pc/my/myjob`
const subscribe = `${origin}/m/subscribe`
const jobId = /^[1-9]\d{5,11}$/
const loginOrigin = 'https://login.51job.com'
const employerOrigin = 'https://mq.51job.com'
const employerPattern = 'https://mq\\.51job\\.com/i[1-9][0-9]{0,11}/co[1-9][0-9]{0,11}/zhaopin/?'
const employerPath = /^\/i[1-9]\d{0,11}\/co([1-9]\d{0,11})\/zhaopin\/?$/
const publicDetailPattern = 'https://(?:jobs\\.51job\\.com/|msearch\\.51job\\.com/jobs/)[a-z0-9-]+/[1-9][0-9]{5,11}\\.html'

/** Official 51job sign-in and return to the seeker's account view. */
export const jobs51Login = `${loginOrigin}/login.php?url=${encodeURIComponent(myJob)}`

function viewer(page: IPage): Promise<{ actor: string; personalized: boolean } | null> {
  return page.evaluate((origin) => {
    if (location.origin !== origin) return null
    const actor = localStorage.getItem('accountId')
    if (!actor || !/^[1-9]\d{0,19}$/.test(actor) || !localStorage.getItem('token')) return null
    const saved = localStorage.getItem('userInfo')
    const value: unknown = saved ? JSON.parse(saved) : null
    const account: Record<string, unknown> | undefined = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    return { actor, personalized: account?.personalization === 1 || account?.personalization === '1' }
  }, origin)
}

function jobs(value: unknown): ParsedFeedItem[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error('Invalid 51job result list')
  const items = new Map<string, ParsedFeedItem>()
  for (const valueRow of value) {
    const row = record(valueRow)
    const id = decimal(row.jobId)
    const title = text(row.jobName)
    const link = URL.parse(text(row.jobHref))
    const urlPath = link?.origin === 'https://msearch.51job.com' ? /^\/jobs\/[a-z0-9-]+\/([1-9]\d{5,11})\.html$/
      : link?.origin === 'https://jobs.51job.com' ? /^\/[a-z0-9-]+\/([1-9]\d{5,11})\.html$/ : undefined
    if (!jobId.test(id) || !title || !link || link.username || link.password || urlPath?.exec(link.pathname)?.[1] !== id) continue
    const summary = [row.companyName, row.jobAreaString, row.provideSalaryString].map(text).filter(Boolean).join(' · ')
    const issueDate = text(row.issueDate)
    const date = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(issueDate) ? Date.parse(issueDate.replace(' ', 'T') + '+08:00') : NaN
    const publishedAt = Number.isFinite(date) ? new Date(date).toISOString() : undefined
    if (!items.has(id)) items.set(id, {
      id, title, url: link.origin + link.pathname, ...(summary && { summary }), ...(publishedAt && { publishedAt }),
    })
    if (items.size === 20) break
  }
  if (value.length && !items.size) throw new Error('No valid 51job opening identities')
  return [...items.values()]
}

function readAccount(mode: 'recommend' | 'subscribe'): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Missing 51job account browser')
    const current = await viewer(page)
    if (!current) throw new FeedAuthRequiredError()
    if (mode === 'recommend' && !current.personalized) throw new Error('51job personalized recommendations are disabled')
    const route = mode === 'recommend' ? {
      origin: api, path: '/open/noauth/recommend/web', method: 'GET' as const,
      matches: (url: URL) => url.searchParams.get('type') === 'recommend' && url.searchParams.get('scene') === 'main_rec'
        && url.searchParams.get('pageNum') === '1',
    } : {
      origin: api, path: '/open/subscribe/search/get-subscribe-job', method: 'POST' as const,
      matchesRequest: (body: Record<string, unknown>) => body.pageNum === 1 && body.pageSize === 50,
    }
    const payload = await capture(page, route, target => target.goto(mode === 'recommend' ? myJob : subscribe),
      async target => await viewer(target) === null)
    const active = await viewer(page)
    if (!active || active.actor !== current.actor) throw new FeedAuthRequiredError()
    if (mode === 'recommend' && !active.personalized) throw new Error('51job personalized recommendations are disabled')
    if (String(payload.status) !== '1') throw new Error('51job rejected the selected account feed')
    const result = record(payload.resultbody)
    if (mode === 'recommend') return jobs(record(result.jobList).items)
    const effect = String(result.effect)
    if (!decimal(result.subscribeId) || (effect !== '0' && effect !== '1')) throw new Error('Invalid 51job subscription')
    return effect === '1' ? jobs(record(result.baseJobListVO).items) : []
  }
}

const privateBrowser = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${origin}/`,
  authStorage: { origin, names: ['accountId', 'token'] }, networkOrigins: [api], maxRequests: 1,
} as const

/** The signed-in seeker's personalized recommendations in My 51Job. */
export const jobs51Recommendations: FeedCommand = { ...privateBrowser, read: readAccount('recommend') }

/** The active native subscription's first page of matching job openings. */
export const jobs51Subscriptions: FeedCommand = { ...privateBrowser, read: readAccount('subscribe') }

const readPublicRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing 51job public browser')
  await page.goto(publicHome)
  await page.wait({ selector: '.zone-wrapper .zone .specialItem .specialCard' })
  const result = await page.evaluate((expected) => {
    if (location.href !== expected) return null
    const zone = document.querySelector('.zone-wrapper')
    if (zone?.querySelector(':scope > .head .title')?.textContent.trim() !== '专场推荐') return null
    return Array.from(zone.querySelectorAll(':scope > .zone > .specialItem')).flatMap((group) => {
      const category = group.querySelector('.header .title')?.textContent.trim()
      return Array.from(group.querySelectorAll('.specialCard[sensorsname="JobShortExposure"]')).map(card => ({
        category,
        href: card.querySelector(':scope > a[href]')?.getAttribute('href'),
        title: card.querySelector('.jobName')?.textContent.trim(),
        employer: card.querySelector('.bottom a.left span')?.textContent.trim(),
        metadata: card.getAttribute('sensorsdata'),
      }))
    }).slice(0, 20)
  }, publicHome)
  if (!result?.length) throw new Error('Missing 51job recommended openings')
  return jobs(result.map(({ category, href, title, employer, metadata }) => {
    const raw: unknown = JSON.parse(metadata ?? 'null')
    const row = record(raw)
    const id = decimal(row.jobId)
    const url = href && URL.parse(href)
    if (!category || row.policyType !== '推荐' || row.pageCode !== 'pchome|jobgroup|joblist'
      || row.jobSource !== '51job' || !jobId.test(id) || !title || title !== text(row.jobTitle)
      || !url || url.origin !== 'https://jobs.51job.com' || url.username || url.password
      || /^\/[a-z0-9-]+\/([1-9]\d{5,11})\.html$/.exec(url.pathname)?.[1] !== id
      || url.searchParams.getAll('s').length !== 1 || url.searchParams.get('s') !== 'pchome_jobgroup_joblist') {
      throw new Error('Invalid 51job recommended opening')
    }
    return { jobId: id, jobName: title, jobHref: url.origin + url.pathname,
      companyName: [category, employer].filter(Boolean).join(' · '),
      jobAreaString: row.jobArea, provideSalaryString: row.jobSalary, issueDate: row.jobTime }
  }))
}

const publicDetail: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, maxRequests: 1,
  networkOrigins: ['https://msearch.51job.com'],
  input: { kind: 'query', argument: 'url', pattern: publicDetailPattern }, parameters: [{ name: 'url', required: true }],
  async read({ page, args }) {
    const target = text(args.url)
    if (!page || !new RegExp(`^${publicDetailPattern}$`).test(target)) throw new Error('Invalid 51job opening URL')
    const url = new URL(target)
    const id = url.pathname.split('/').at(-1)?.replace(/\.html$/, '')
    if (!id) throw new Error('Missing 51job opening identity')
    const pathname = url.pathname.replace(/^\/jobs\//, '/')
    const canonical = 'https://jobs.51job.com' + pathname
    const mobile = 'https://msearch.51job.com/jobs' + pathname
    await page.goto(mobile)
    await page.wait({ selector: 'article.jobinfoDesModule' })
    const item = await page.evaluate(({ canonical, mobile, target, id }) => {
      if (location.href !== mobile || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== canonical) return null
      const title = document.querySelector('h1.jname')?.textContent.trim()
      const body = document.querySelector<HTMLElement>('article.jobinfoDesModule')?.innerText.trim()
      if (!title || !body) return null
      const limit = 24_000
      return { id, title, url: target,
        content: { text: body.slice(0, limit), format: 'text' as const, ...(body.length > limit && { truncated: true as const }) } }
    }, { canonical, mobile, target, id })
    if (!item) throw new Error('51job did not return the requested opening')
    return [item]
  },
}

/** Public themed recommendations on the 51job desktop homepage. */
export const jobs51PublicRecommendationsFeed = defineFeedSource('招聘职位变动', publicHome, {
  F1: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [new URL(publicHome).origin], maxRequests: 1,
    read: readPublicRecommendations,
  },
}, { detail: { input: 'url', command: publicDetail } })

const readEmployer: LocalFeedReader = async ({ page, args }) => {
  const url = URL.parse(text(args.employer))
  const company = url?.origin === employerOrigin && !url.username && !url.password && !url.search && !url.hash
    && employerPath.exec(url.pathname)?.[1]
  if (!page || !url || !company) throw new Error('Invalid 51job employer page')
  url.pathname = url.pathname.replace(/\/?$/, '/')
  await page.goto(url.href)
  await page.wait({ selector: '.banner-content .total-recruit' })
  const result = await page.evaluate((expected) => {
    if (location.href !== expected || document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href !== expected) return null
    const companyName = document.querySelector('.banner-content .mq-title-text')?.textContent.trim()
    const count = document.querySelector('.banner-content .total-recruit')?.textContent.trim()
    const heading = document.querySelector('.banner-content .total-recruit-desc')?.textContent.trim()
    if (!companyName || !count || heading !== '在招职位') return null
    const rows = Array.from(document.querySelectorAll('.job-list-wrapper .job-item')).slice(0, 20).map(card => ({
      jobHref: card.querySelector<HTMLAnchorElement>('a.left-c')?.href,
      companyHref: card.querySelector<HTMLAnchorElement>('a.right-c')?.href,
      jobName: card.querySelector('a.left-c .jname')?.textContent.trim(),
      provideSalaryString: card.querySelector('a.left-c .sal')?.textContent.trim(),
      jobAreaString: card.querySelector('a.left-c .info .d > span')?.textContent.trim(),
      companyName,
    }))
    return { count, rows }
  }, url.href)
  if (!result || !/^\d{1,8}$/.test(result.count) || Number(result.count) < result.rows.length
    || (Number(result.count) > 0 && !result.rows.length)) throw new Error('Invalid 51job employer openings')
  return jobs(result.rows.map((row) => {
    const listing = row.jobHref && URL.parse(row.jobHref)
    const employer = row.companyHref && URL.parse(row.companyHref)
    const id = listing && listing.origin === 'https://jobs.51job.com' && !listing.username && !listing.password
      && listing.searchParams.getAll('s').length === 1 && listing.searchParams.get('s') === 'mq|cojobs|joblist'
      && /^\/[a-z0-9-]+\/([1-9]\d{5,11})\.html$/.exec(listing.pathname)?.[1]
    if (!id || !employer || employer.origin !== 'https://jobs.51job.com' || employer.username || employer.password
      || employer.pathname !== `/all/co${company}.html`) throw new Error('Mismatched 51job employer opening')
    return { ...row, jobId: id }
  }))
}

/** Public openings from one employer's official 51job hiring page. */
export const jobs51Employer: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [employerOrigin], maxRequests: 1,
  input: { kind: 'account', argument: 'employer', pattern: employerPattern }, parameters: [{ name: 'employer', required: true }],
  read: readEmployer,
}
