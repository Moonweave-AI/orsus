/** Maimai public articles, job postings and event hot openings. */
import { defineFeedSource, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://maimai.cn'
const browser = { driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: [ORIGIN], maxRequests: 1 } as const
const POST_URL = 'https://maimai\\.cn/article/detail\\?[^#\\r\\n]{1,180}'
const JOB_ID = '[A-Za-z0-9_-]{8,128}'
const JOB_URL = `https://maimai\\.cn/(?:n/job/geo/${JOB_ID}|jobs/job_detail\\?ejid=${JOB_ID})`
const EVENT_PAGE = '/mobile/company/ai-talent-festival'
const EVENT_URL = `${ORIGIN}/n/content${EVENT_PAGE}`
const EVENT_JOB_PATH = '/jobs/job_detail'
type ReadContext = Parameters<LocalFeedReader>[0]

const postDetail: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'query', argument: 'url', pattern: POST_URL },
  async read({ page, args }: ReadContext) {
    const url = typeof args.url === 'string' ? URL.parse(args.url) : null
    const id = url?.searchParams.get('fid')
    const publicId = url?.searchParams.get('efid')
    if (!page || url?.origin !== ORIGIN || url.pathname !== '/article/detail' || url.username || url.password || url.hash
      || url.searchParams.getAll('fid').length !== 1 || url.searchParams.getAll('efid').length !== 1
      || !id || !/^[1-9][0-9]{0,15}$/.test(id) || !publicId || !/^[A-Za-z0-9_-]{12,64}$/.test(publicId)) {
      throw new Error('Invalid Maimai article address')
    }
    const target = new URL('/article/detail', ORIGIN)
    target.search = new URLSearchParams({ efid: publicId, fid: id }).toString()
    await page.goto(target.href)
    const row = await page.evaluate((expected, itemId, key) => {
      if (location.href !== expected) return null
      const record = (value: unknown): Record<string, unknown> | undefined => value !== null
        && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const state = document.getElementById('__NEXT_DATA__')?.textContent
      if (!state) return null
      const documentState = record(JSON.parse(state))
      const feed = record(record(record(record(documentState?.props)?.pageProps)?.data)?.feed)
      const main = record(feed?.main)
      const title = typeof main?.title === 'string' ? main.title.trim().slice(0, 512) : ''
      const html = typeof main?.html === 'string' ? main.html.trim() : ''
      const text = typeof main?.text === 'string' ? main.text.trim() : ''
      const body = html || text
      const id = feed?.id
      if (documentState?.page !== '/article/detail' || (typeof id !== 'string' && typeof id !== 'number')
        || String(id) !== itemId || feed?.efid !== key || feed.del !== 0 || !title || !body) return null
      const limit = 24_000
      return { id: itemId, title, url: expected,
        content: { text: body.slice(0, limit), format: html ? 'html' : 'text', ...(body.length > limit && { truncated: true }) } }
    }, target.href, id, publicId)
    if (!row) throw new Error('Maimai did not return the requested public article')
    return [row]
  },
}

const jobDetail: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'query', argument: 'url', pattern: JOB_URL },
  async read({ page, args }: ReadContext) {
    const target = typeof args.url === 'string' && new RegExp(`^${JOB_URL}$`).test(args.url) ? args.url : undefined
    if (!page || !target) throw new Error('Invalid Maimai job address')
    const url = new URL(target)
    const id = url.searchParams.get('ejid') ?? url.pathname.slice('/n/job/geo/'.length)
    await page.goto(target)
    if (url.pathname === EVENT_JOB_PATH) {
      const row = await page.evaluate((expected, itemId) => {
        if (location.href !== expected) return null
        const record = (value: unknown): Record<string, unknown> | undefined => value !== null
          && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
        for (const script of document.querySelectorAll<HTMLScriptElement>('script:not([src])')) {
          const literal = /^share_data = JSON\.parse\(("(?:[^"\\]|\\.)*")\);\s*$/m.exec(script.textContent)?.[1]
          if (!literal) continue
          const encoded: unknown = JSON.parse(literal)
          if (typeof encoded !== 'string') return null
          const detail = record(record(JSON.parse(encoded))?.data)
          const job = record(detail?.job)
          const title = typeof job?.position === 'string' ? job.position.trim().slice(0, 512) : ''
          const body = typeof job?.description === 'string' ? job.description.trim() : ''
          if (detail?.result !== 'ok' || job?.ejid !== itemId || !Number.isSafeInteger(job.id) || detail.jid !== job.id || !title || !body) return null
          const limit = 24_000
          return { id: itemId, title, url: expected,
            content: { format: 'text', text: body.slice(0, limit), ...(body.length > limit && { truncated: true }) } }
        }
        return null
      }, target, id)
      if (!row) throw new Error('Maimai did not return the requested public job')
      return [row]
    }
    const row = await page.evaluate((expected, itemId) => {
      if (location.href !== expected || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== expected) return null
      const record = (value: unknown): Record<string, unknown> | undefined => value !== null
        && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        let job: Record<string, unknown> | undefined
        try {
          job = record(JSON.parse(script.textContent))
        } catch (error) {
          if (error instanceof SyntaxError) continue
          throw error
        }
        const title = typeof job?.title === 'string' ? job.title.trim().slice(0, 512) : ''
        const body = typeof job?.description === 'string' ? job.description.trim() : ''
        if (job?.['@type'] !== 'JobPosting' || job.url !== expected || !title || !body) continue
        const limit = 24_000
        return { id: itemId, title, url: expected,
          content: { text: body.slice(0, limit), format: 'text', ...(body.length > limit && { truncated: true }) } }
      }
      return null
    }, target, id)
    if (!row) throw new Error('Maimai did not return the requested public job')
    return [row]
  },
}

const hotEventJobs: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'limit' }],
  async read({ page, args }: ReadContext) {
    const limit = args.limit
    if (!page || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid Maimai event read')
    await page.goto(EVENT_URL)
    const rows = await page.evaluate((url, route, detailPath, idPattern, maxItems) => {
      if (location.href !== url) return null
      const record = (value: unknown): Record<string, unknown> | undefined => value !== null
        && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const embedded = document.getElementById('__NEXT_DATA__')?.textContent
      if (!embedded) return null
      const state = record(JSON.parse(embedded))
      const props = record(record(state?.props)?.pageProps)
      const section = record(props?.worthCompany)
      if (state?.page !== route || props?.pageTitle !== 'AI人才节' || props.pageStatus !== 'success' || props.initialTabIndex !== 0
        || section?.result !== 'ok' || section.page !== 0 || !Array.isArray(section.data)) return null
      const jobId = new RegExp(`^${idPattern}$`)
      const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
      const employers: readonly unknown[] = section.data
      for (const value of employers) {
        const employer = record(value)
        if (!Array.isArray(employer?.jobs) || typeof employer.name !== 'string' || !employer.name.trim()) return null
        const jobs: readonly unknown[] = employer.jobs
        for (const value of jobs) {
          const job = record(value)
          const id = job?.ejid
          const target = typeof job?.target === 'string' ? URL.parse(job.target) : null
          const title = typeof job?.title === 'string' ? job.title.trim() : ''
          if (typeof id !== 'string' || jobId.exec(id)?.[0] !== id || target?.origin !== location.origin
            || target.pathname !== detailPath || target.searchParams.getAll('ejid').length !== 1 || target.searchParams.get('ejid') !== id
            || target.username || target.password || target.hash || !title) return null
          if (rows.has(id)) continue
          const tags: readonly unknown[] = Array.isArray(job?.tags) ? job.tags : []
          const summary = [employer.name, job?.sub_title, ...tags]
            .filter((value): value is string => typeof value === 'string' && value.trim().length > 0).join(' · ').slice(0, 4096)
          rows.set(id, { id, title: title.slice(0, 512), url: new URL(`${detailPath}?ejid=${id}`, location.origin).href, summary })
          if (rows.size === maxItems) return [...rows.values()]
        }
      }
      return rows.size ? [...rows.values()] : null
    }, EVENT_URL, EVENT_PAGE, EVENT_JOB_PATH, JOB_ID, limit)
    if (!rows) throw new Error('Maimai did not return the event’s hot openings')
    return rows
  },
}

/** Public Maimai event hot openings and detail reads for exact publisher URLs. */
export const maimaiPublicDetailFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('脉脉', ORIGIN, {}, { detail: { input: 'url', command: postDetail } }),
  defineFeedSource('脉脉职场动态', ORIGIN, {}, { detail: { input: 'url', command: postDetail } }),
  defineFeedSource('脉脉招聘', ORIGIN, { F4: hotEventJobs }, { detail: { input: 'url', command: jobDetail } }),
]
