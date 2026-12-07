/** Native BOSS recommendations and selected company openings. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, type FeedCommand, type FeedSourceOptions } from '../../feed-descriptor.ts'
import { capture, record, text } from './d01-transport.ts'

const origin = 'https://www.zhipin.com'
const recommendPage = `${origin}/web/geek/job-recommend`
const recommendPath = '/wapi/zpgeek/pc/recommend/job/list.json'
const jobId = /^[A-Za-z0-9_-]{8,128}~{0,2}$/
const employerId = '[A-Za-z0-9_-]{8,128}~{0,2}'
const employerUrl = `https://www\\.zhipin\\.com/companys/${employerId}\\.html`
const employerInput = `(?:${employerId}|${employerUrl})`
const employerPattern = new RegExp(`^${employerInput}$`)
const sessionCookies = ['wt2', 't']

function isLoginFailure(payload: Record<string, unknown>): boolean {
  if (payload.code === 37 && /环境(?:存在)?异常|abnormal environment/i.test(String(payload.message))) {
    throw new Error('BOSS rejected the browser environment')
  }
  return payload.code === 7 || payload.code === 37 || payload.code === 401
}

function parseRecommendations(payload: Record<string, unknown>): { items: readonly ParsedFeedItem[]; hasMore: boolean } {
  if (isLoginFailure(payload)) throw new FeedAuthRequiredError()
  const data = record(payload.zpData)
  if (payload.code !== 0 || !Array.isArray(data.jobList) || typeof data.hasMore !== 'boolean') {
    throw new Error('Invalid BOSS job recommendations')
  }
  const items = data.jobList.map((value): ParsedFeedItem => {
    const job = record(value)
    const id = text(job.encryptJobId)
    const title = text(job.jobName)
    if (!id || !jobId.test(id) || !title) throw new Error('Invalid BOSS recommended job')
    const summary = [text(job.brandName), text(job.cityName), text(job.salaryDesc)].filter(Boolean).join(' · ')
    return { id, title, url: `${origin}/job_detail/${id}.html`, ...(summary && { summary }) }
  })
  return { items, hasMore: data.hasMore }
}

function recommendationPage(page: IPage, number: number, action: (page: IPage) => Promise<void>) {
  return capture(page, {
    origin, method: 'GET', path: recommendPath,
    matches: url => url.searchParams.getAll('page').length === 1 && url.searchParams.get('page') === String(number),
  }, action, async browser => await browser.evaluate(() =>
    location.hostname === 'login.zhipin.com' || location.pathname.startsWith('/web/user/')))
}

async function readBossRecommendations(page: IPage | null): Promise<readonly ParsedFeedItem[]> {
  if (!page) throw new Error('BOSS recommendations require an isolated browser')
  const cookies = await page.getCookies({ url: recommendPage })
  if (!cookies.some(cookie => sessionCookies.includes(cookie.name))) throw new FeedAuthRequiredError()
  const first = parseRecommendations(await recommendationPage(page, 1, async (browser) => {
    await browser.goto(recommendPage)
  }))
  const items = new Map(first.items.map(item => [item.id, item]))
  if (first.hasMore && items.size > 0) {
    const second = parseRecommendations(await recommendationPage(page, 2, async (browser) => {
      const scrolled = await browser.evaluate(() => {
        if (location.origin !== 'https://www.zhipin.com' || location.pathname !== '/web/geek/jobs'
          || !document.querySelector('.job-recommend-result .rec-job-list')) return false
        window.scrollTo(0, document.documentElement.scrollHeight)
        return true
      })
      if (!scrolled) throw new Error('BOSS recommendation pagination is unavailable')
    }))
    for (const item of second.items) if (!items.has(item.id)) items.set(item.id, item)
  }
  return [...items.values()]
}

/** Capture recommendations from the seeker page in the source's authenticated partition. */
export const bossRecommendations: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {},
  authCookies: { url: origin, names: [sessionCookies] },
  networkOrigins: [origin], maxRequests: 2,
  read: ({ page }) => readBossRecommendations(page),
}

/** Read the exact retained BOSS job in the same signed-in platform session. */
export const bossJobDetail: NonNullable<FeedSourceOptions['detail']> = { input: 'id', command: {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${origin}/web/geek/jobs`,
  authCookies: { url: origin, names: [sessionCookies] },
  networkOrigins: [origin],
  input: { kind: 'account', argument: 'id', pattern: jobId.source.slice(1, -1) },
  parameters: [{ name: 'id', required: true }],
  async read({ page, args }) {
    const id = args.id
    if (!page || typeof id !== 'string' || !jobId.test(id)) throw new Error('Invalid BOSS job selection')
    const path = `/job_detail/${id}.html`
    const url = origin + path
    await page.goto(url)
    const bodySelector = '.job-detail .job-sec-text:not(.fold-text), .job-sec-text:not(.fold-text)'
    await page.wait({ selector: bodySelector })
    const result = await page.evaluate(({ path, origin, bodySelector }) => {
      if (location.origin !== origin || location.pathname !== path) return null
      const title = document.querySelector('.job-primary .name h1, .job-primary h1, h1[title]')?.textContent.trim()
      const content = document.querySelector<HTMLElement>(bodySelector)?.innerText.trim()
      return title && content ? { title, content } : null
    }, { path, origin, bodySelector })
    if (!result) throw new Error('BOSS job detail identity did not match')
    return [{ id, url, title: result.title, content: result.content }]
  },
} }

function employerPage(input: unknown): URL | undefined {
  if (typeof input !== 'string' || employerPattern.exec(input)?.[0] !== input) return undefined
  return new URL(input.startsWith('https://') ? input : `/companys/${input}.html`, origin)
}

/** Read open positions shown in the selected company's native profile section after BOSS sign-in. */
export const bossEmployerOpenings: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {},
  authCookies: { url: origin, names: [sessionCookies] },
  networkOrigins: [origin], maxRequests: 1,
  input: { kind: 'account', argument: 'employer', pattern: employerInput },
  parameters: [{ name: 'employer', required: true }, { name: 'limit' }],
  async read({ page, args }) {
    const target = employerPage(args.employer)
    const limit = args.limit
    if (!page || !target || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('Invalid BOSS employer selection')
    }
    await page.goto(target.href)
    const result = await page.evaluate((expectedOrigin, expectedPath, jobIdPattern, maxItems) => {
      if (location.hostname === 'login.zhipin.com' || location.pathname.startsWith('/web/user/')) return 'sign-in'
      if (location.origin !== expectedOrigin) return null
      if (/^\/web\/passport\/zp\/(?:security|verify)\.html$/.test(location.pathname)) return 'verification'
      if (location.pathname !== expectedPath || location.search || !document.querySelector('h1')?.textContent.trim()) return null
      const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')]
      const [heading, duplicate] = headings.filter(element => element.textContent.trim() === '在招职位')
      if (!heading || duplicate) return null
      const follows = (first: Node, second: Node) => !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
      const nextSection = headings.find(element => follows(heading, element) && element.tagName <= heading.tagName)
      const pathPattern = new RegExp(`^/job_detail/(${jobIdPattern})\\.html$`)
      const lists = [...document.querySelectorAll('ul,ol')].filter(list =>
        follows(heading, list) && (!nextSection || follows(list, nextSection)))
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const list of lists) {
        for (const link of list.querySelectorAll<HTMLAnchorElement>('li a[href]')) {
          if (link.closest('ul,ol') !== list || link.origin !== expectedOrigin || link.username || link.password) continue
          const id = pathPattern.exec(link.pathname)?.[1]
          if (!id || items.has(id)) continue
          const walker = document.createTreeWalker(link, NodeFilter.SHOW_TEXT)
          let title = link.querySelector('.job-name')?.textContent.trim() || link.getAttribute('title')?.trim()
          while (!title && walker.nextNode()) title = walker.currentNode.textContent?.trim()
          if (!title) return null
          items.set(id, { id, title: title.slice(0, 512), url: expectedOrigin + link.pathname })
          if (items.size === maxItems) break
        }
        if (items.size) return [...items.values()]
      }
      return null
    }, origin, target.pathname, jobId.source.slice(1, -1), limit)
    if (result === 'sign-in') throw new FeedAuthRequiredError()
    if (result === 'verification') throw new FeedPublicVerificationRequiredError()
    if (!result) throw new Error('BOSS did not return the requested employer openings')
    return result
  },
}
