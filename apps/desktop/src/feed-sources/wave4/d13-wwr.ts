/** Native We Work Remotely trending jobs, keyword search, and exact listing details. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedPublicVerificationRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://weworkremotely.com'
const TRENDING = `${ORIGIN}/top-trending-remote-jobs`
const SEARCH = `${ORIGIN}/remote-jobs/search`
const JOB_URL = 'https://weworkremotely\\.com/remote-jobs/[a-z0-9][a-z0-9-]{0,199}'
const browser = { driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: [ORIGIN], maxRequests: 1 } as const
type ReadContext = Parameters<LocalFeedReader>[0]

async function rejectRead(page: IPage, target: URL, message: string): Promise<never> {
  const challenge = await page.evaluate((origin, pathname) =>
    location.origin === origin && location.pathname === pathname
      && document.title.trim() === 'Just a moment...'
      && Boolean(Reflect.get(window, '_cf_chl_opt')), target.origin, target.pathname)
  if (challenge) throw new FeedPublicVerificationRequiredError()
  throw new Error(message)
}

async function readListings(page: IPage | null, target: URL, mode: 'trending' | 'search', limit: unknown) {
  if (!page) throw new Error('We Work Remotely requires a browser')
  await page.goto(target.href)
  const rows = await page.evaluate((expected, kind, maximum) => {
    const current = new URL(location.href)
    const requested = new URL(expected)
    if (current.origin !== requested.origin || current.pathname !== requested.pathname
      || current.searchParams.toString() !== requested.searchParams.toString()) return null
    const root = document.querySelector(kind === 'trending' ? '#job_list > section.jobs > article' : '#search-results')
    if (!root) return null
    if (kind === 'trending' && !root.querySelector('h2')?.textContent.trim().startsWith('Top Trending Remote Jobs')) return null
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of root.querySelectorAll<HTMLAnchorElement>('li.new-listing-container > a[href]')) {
      const url = URL.parse(anchor.getAttribute('href') ?? '', requested.origin)
      const title = anchor.querySelector('.new-listing__header__title__text')?.textContent.trim().slice(0, 512)
      if (!url || url.origin !== requested.origin || url.username || url.password
        || !/^\/remote-jobs\/[a-z0-9][a-z0-9-]{0,199}$/.test(url.pathname) || !title) continue
      const link = url.origin + url.pathname
      if (items.has(link)) continue
      const company = anchor.querySelector('.new-listing__company-name')?.textContent.trim().slice(0, 180)
      const boosted = anchor.querySelector('[title="Boosted listing"]') ? 'Boosted listing' : undefined
      const summary = [company, boosted, 'We Work Remotely'].filter(Boolean).join(' · ')
      items.set(link, { id: link, title, url: link, summary })
      if (items.size >= maximum) break
    }
    if (items.size) return [...items.values()]
    return kind === 'search' && root.querySelector('.advanced_no_results h1')?.textContent.trim()
      === 'There aren’t any jobs that match your search.' ? [] : null
  }, target.href, mode, typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 40) : 20)
  if (!Array.isArray(rows)) return rejectRead(page, target, 'We Work Remotely did not return the requested job listings')
  return rows
}

const trending: FeedCommand = {
  ...browser, args: { limit: 40 }, parameters: [{ name: 'limit' }],
  read: ({ page, args }: ReadContext) => readListings(page, new URL(TRENDING), 'trending', args.limit),
}

const search: FeedCommand = {
  ...browser, args: { limit: 40 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,160}' },
  read({ page, args }: ReadContext) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!query) throw new Error('Missing We Work Remotely search term')
    const target = new URL(SEARCH)
    target.searchParams.set('term', query)
    return readListings(page, target, 'search', args.limit)
  },
}

const detail: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'query', argument: 'url', pattern: JOB_URL },
  async read({ page, args }: ReadContext) {
    const url = typeof args.url === 'string' && new RegExp(`^${JOB_URL}$`).test(args.url) ? args.url : undefined
    if (!page || !url) throw new Error('Invalid We Work Remotely job address')
    await page.goto(url)
    const result = await page.evaluate((expected) => {
      if (location.href !== expected || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== expected) return null
      const title = document.querySelector('h1.lis-container__header__hero__company-info__title')?.textContent.trim().slice(0, 512)
      const body = document.querySelector('.lis-container__job__content__description')?.innerHTML.trim()
      if (!title || !body) return null
      const limit = 24_000
      const content = { text: body.slice(0, limit), format: 'html', ...(body.length > limit && { truncated: true }) }
      return { id: expected, title, url: expected, summary: 'We Work Remotely', content }
    }, url)
    if (!result) return rejectRead(page, new URL(url), 'We Work Remotely did not return the requested job')
    return [result]
  },
}

/** Desktop readers for WWR's public site and its publisher-ordered trending feed. */
export const weWorkRemotelyFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('We Work Remotely', ORIGIN, { F4: trending }, {
    publicVerificationUrl: TRENDING,
    search: { flow: 'F5', command: search },
    detail: { input: 'url', command: detail },
  }),
]
