/** GitLab's authenticated Followed users activity and native developer catalog queries. */
import { kaggleAccountFeeds, semanticScholarAccountFeeds } from './d10-research-accounts.ts'
import { createHash } from 'node:crypto'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { academicBrowserFeeds } from './d10-academic.ts'
import { civitaiAccountFeeds } from './d10-civitai.ts'
import { googleScholarLibraryFeeds } from './d10-google-scholar.ts'
import { papersWithCodeAccount } from './d10-papers-with-code.ts'
import { productHuntBrowserFeeds } from './d10-product-hunt.ts'
import { researchGateFeeds } from './d10-researchgate.ts'
import { roboflowUniverseFeeds } from './d10-roboflow.ts'
import { scholarInboxAccountFeeds } from './d10-scholar-inbox.ts'
import { scienceDirectRankFeeds } from './d10-sciencedirect.ts'
import { springerNatureLinkFeeds } from './d10-springer.ts'
import { ssrnAuthorBrowserFeed } from './d10-ssrn.ts'

const GITLAB = 'https://gitlab.com'
const FOLLOWING = `${GITLAB}/dashboard/activity?filter=followed`
const ACTIVITY = `${GITLAB}/dashboard/activity.json`
const ACTIVITY_PAGE_SIZE = 20
const ACTIVITY_PAGES = 5
const INVALID_ACTIVITY = 'Invalid GitLab followed users activity'

function object(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

async function gitlabActor(fetcher: typeof fetch, origin: string): Promise<string> {
  const response = await fetcher(new URL('/api/v4/user', origin), { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status}`)
  const account = object(await response.json())
  if (typeof account?.id !== 'number' || !Number.isSafeInteger(account.id) || account.id < 1
    || typeof account.username !== 'string' || !account.username) throw new FeedAuthRequiredError()
  return String(account.id)
}

const gitlabCookies = { url: GITLAB, names: ['_gitlab_session'], verifyActor: gitlabActor }
const STARRED_PAGES = 4
const STARRED_PAGE_SIZE = 20

const gitlabStarred: LocalFeedReader = async ({ sessionFetch, args }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await gitlabActor(sessionFetch, GITLAB)
  const limit = typeof args.limit === 'number' ? args.limit : STARRED_PAGE_SIZE
  const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (let page = 1; page <= STARRED_PAGES && items.size < limit; page++) {
    const url = new URL(`/api/v4/users/${actor}/starred_projects`, GITLAB)
    url.search = new URLSearchParams({ page: String(page), per_page: String(STARRED_PAGE_SIZE) }).toString()
    const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status}`)
    const rows: unknown = await response.json()
    if (!Array.isArray(rows) || rows.length > STARRED_PAGE_SIZE) throw new Error('Invalid GitLab starred projects')
    for (const entry of rows) {
      const row = object(entry)
      const path = row?.path_with_namespace
      const project = typeof row?.web_url === 'string' ? URL.parse(row.web_url) : null
      if (typeof row?.id !== 'number' || !Number.isSafeInteger(row.id) || row.id < 1 || typeof path !== 'string'
        || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(path) || !project || project.origin !== GITLAB
        || project.username || project.password || project.search || project.hash || project.pathname !== `/${path}`) {
        throw new Error('Invalid GitLab starred project')
      }
      const id = String(row.id)
      items.set(id, { id, title: path, url: project.href, summary: 'GitLab · starred projects' })
    }
    const next = response.headers.get('x-next-page')
    if (!next || rows.length === 0) break
    if (next !== String(page + 1)) throw new Error('Invalid GitLab starred pagination')
  }
  if (await gitlabActor(sessionFetch, GITLAB) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].slice(0, limit)
}

const gitlabFollowing: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const actor = await gitlabActor(sessionFetch, GITLAB)
  const limit = typeof args.limit === 'number' ? args.limit : ACTIVITY_PAGE_SIZE
  const items = new Map<string, { id: string; title: string; url?: string; publishedAt: string }>()
  for (let pageIndex = 0; pageIndex < ACTIVITY_PAGES && items.size < limit; pageIndex++) {
    const url = new URL(ACTIVITY)
    url.searchParams.set('filter', 'followed')
    url.searchParams.set('limit', String(ACTIVITY_PAGE_SIZE))
    url.searchParams.set('offset', String(pageIndex * ACTIVITY_PAGE_SIZE))
    const response = await sessionFetch(url, { headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`GitLab returned HTTP ${response.status}`)
    const payload = object(await response.json())
    const count = payload?.count
    if (typeof payload?.html !== 'string' || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > ACTIVITY_PAGE_SIZE) {
      throw new Error(INVALID_ACTIVITY)
    }
    if (count === 0) break
    const rows = await page.evaluate(({ html, origin }) => {
      const document = new DOMParser().parseFromString(html, 'text/html')
      const text = (element: Element | null) => element?.textContent.replace(/\s+/g, ' ').trim()
      return Array.from(document.querySelectorAll('li.event-item')).map((row) => {
        const author = text(row.querySelector('.event-user-info .username'))
        const label = text(row.querySelector('.event-title'))
        const action = row.querySelector('.event-type')?.getAttribute('class')
        const date = row.querySelector('.event-item-timestamp time')?.getAttribute('datetime')
        const href = (row.querySelector('.event-target-link[href]')
          ?? row.querySelector('.event-title a.ref-name[href]')
          ?? row.querySelector('.event-title a[href]'))?.getAttribute('href')
        const target = href ? URL.parse(href, origin) : null
        const url = target?.origin === origin && !target.username && !target.password
          ? `${target.origin}${target.pathname}${target.hash}`
          : undefined
        const identity = row.getAttribute('data-event-id')
        return { author, label, date, url, identity, action }
      })
    }, { html: payload.html, origin: GITLAB })
    if (rows.length !== count) throw new Error(INVALID_ACTIVITY)
    for (const { author, label, date, url: eventUrl, identity, action } of rows) {
      if (!author || !label || !date || !Number.isFinite(Date.parse(date))) throw new Error(INVALID_ACTIVITY)
      const publishedAt = new Date(date).toISOString()
      const id = identity && /^\d+$/.test(identity) ? identity
        : createHash('sha256').update(JSON.stringify([author, publishedAt, action, eventUrl ?? label])).digest('hex')
      if (!items.has(id)) items.set(id, { id, title: `${author} ${label}`, ...(eventUrl && { url: eventUrl }), publishedAt })
    }
  }
  if (await gitlabActor(sessionFetch, GITLAB) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].slice(0, limit)
}

/** Session-backed flows in the developer and scholarly source group. */
export const wave4D10Feeds: readonly OpenCliFeedDescriptor[] = [
  ...academicBrowserFeeds,
  googleScholarLibraryFeeds,
  productHuntBrowserFeeds,
  researchGateFeeds,
  roboflowUniverseFeeds,
  civitaiAccountFeeds,
  papersWithCodeAccount,
  scholarInboxAccountFeeds,
  scienceDirectRankFeeds,
  springerNatureLinkFeeds,
  ssrnAuthorBrowserFeed,
  kaggleAccountFeeds,
  semanticScholarAccountFeeds,
  defineFeedSource('GitLab', GITLAB, {
    F2: {
      driver: 'local', browser: true, args: {}, parameters: [{ name: 'limit' }],
      origin: FOLLOWING, authentication: 'required', authCookies: gitlabCookies,
      maxRequests: ACTIVITY_PAGES + 2, fields: { publishedAt: 'publishedAt' },
      read: gitlabFollowing,
    },
    F6: {
      driver: 'local', browser: true, args: {}, parameters: [{ name: 'limit' }],
      origin: `${GITLAB}/explore/projects`, authentication: 'required', authCookies: gitlabCookies,
      maxRequests: STARRED_PAGES + 2, fields: { summary: 'summary' }, read: gitlabStarred,
    },
  }, { loginUrl: `${GITLAB}/users/sign_in` }),
]
