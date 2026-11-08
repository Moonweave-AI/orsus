/** Public feeds for wave 1 group a10. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import { parseMastodonStatuses } from '../../routes/mastodon-account.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseHimalayasJobs(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!Array.isArray(payload.jobs)) throw new Error('Invalid Himalayas jobs')
  return payload.jobs.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = record(value)
    const title = text(job.title)
    if (!title || typeof job.guid !== 'string') return []
    const url = URL.parse(job.guid)
    if (!url || url.origin !== 'https://himalayas.app' || url.username || url.password) return []
    const publishedAt = typeof job.pubDate === 'number' && Number.isFinite(job.pubDate) ? new Date(job.pubDate * 1000).toISOString() : undefined
    const summary = text(job.excerpt)
    return [{ id: url.href, title, url: url.href, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function subjectTitle(subject: Record<string, unknown>, localized: string): string {
  return text(subject[localized]) || text(subject.name)
}

function bangumiItem(subject: Record<string, unknown>, localized: string): ParsedFeedItem[] {
  if (typeof subject.id !== 'number' || !Number.isInteger(subject.id) || subject.id <= 0) return []
  const title = subjectTitle(subject, localized)
  if (!title) return []
  return [{ id: String(subject.id), title, url: `https://bangumi.tv/subject/${subject.id}` }]
}

function parseBangumiCalendar(body: string): readonly ParsedFeedItem[] {
  const days: unknown = JSON.parse(body)
  if (!Array.isArray(days)) throw new Error('Invalid Bangumi calendar')
  return days.flatMap((day: unknown) => {
    const items = record(day).items
    if (!Array.isArray(items)) return []
    return items.flatMap((item: unknown) => bangumiItem(record(item), 'name_cn'))
  })
}

function parseBangumiTrending(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body)).data
  if (!Array.isArray(data)) throw new Error('Invalid Bangumi trending subjects')
  return data.flatMap((entry: unknown) => bangumiItem(record(record(entry).subject), 'nameCN'))
}

function repoName(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value) ? value : ''
}

function sitePage(value: unknown, origin: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value)
  if (!url || url.origin !== origin || url.username || url.password) return undefined
  return url.href
}

function giteePage(value: unknown): string | undefined {
  const page = sitePage(value, 'https://gitee.com')
  if (!page) return undefined
  const url = new URL(page)
  if (url.pathname.startsWith('/api/')) return undefined
  if (url.pathname.endsWith('.git')) url.pathname = url.pathname.slice(0, -4)
  return url.href
}

function parseGiteeEvents(body: string): readonly ParsedFeedItem[] {
  const events: unknown = JSON.parse(body)
  if (!Array.isArray(events)) throw new Error('Invalid Gitee events')
  return events.flatMap((entry: unknown): ParsedFeedItem[] => {
    const event = record(entry)
    const repo = repoName(record(event.repo).full_name)
    if (typeof event.id !== 'string' || !event.id || !repo) return []
    const payload = record(event.payload)
    const title = text(record(payload.issue).title) || text(payload.title) || `${text(event.type) || 'Event'} ${repo}`
    const page = giteePage(record(payload.comment).html_url) || giteePage(record(payload.issue).html_url) || giteePage(payload.html_url) || `https://gitee.com/${repo}`
    const publishedAt = text(event.created_at)
    return [{ id: event.id, title, url: page, ...(publishedAt && { publishedAt }) }]
  })
}

function githubPage(value: unknown): string | undefined {
  return sitePage(value, 'https://github.com')
}

function githubEventPage(payload: Record<string, unknown>, repo: string): string {
  for (const candidate of [record(payload.comment).html_url, record(payload.issue).html_url,
    record(payload.pull_request).html_url, record(payload.release).html_url, record(payload.forkee).html_url, payload.html_url]) {
    const page = githubPage(candidate)
    if (page) return page
  }
  return `https://github.com/${repo}`
}

function parseGitHubEvents(value: unknown): readonly ParsedFeedItem[] {
  if (!Array.isArray(value)) throw new Error('Invalid GitHub events')
  return value.flatMap((entry: unknown): ParsedFeedItem[] => {
    const event = record(entry)
    const repo = repoName(record(event.repo).name)
    const id = typeof event.id === 'string' && event.id ? event.id : typeof event.id === 'number' && Number.isFinite(event.id) ? String(event.id) : ''
    if (!id || !repo) return []
    const payload = record(event.payload)
    const title = text(record(payload.issue).title) || text(record(payload.pull_request).title) || text(record(payload.release).name) || `${text(event.type) || 'Event'} ${repo}`
    const publishedAt = text(event.created_at)
    return [{ id, title, url: githubEventPage(payload, repo), ...(publishedAt && { publishedAt }) }]
  })
}

function parseGitHubStars(value: unknown): readonly ParsedFeedItem[] {
  if (!Array.isArray(value)) throw new Error('Invalid GitHub stars')
  return value.flatMap((entry: unknown): ParsedFeedItem[] => {
    const repo = record(entry)
    const name = repoName(repo.full_name)
    const url = githubPage(repo.html_url)
    if (!name || !url) return []
    const summary = text(repo.description)
    const publishedAt = text(repo.updated_at)
    return [{ id: name, title: name, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function himalayasCompany(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F2' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input) || input.length > 80) return undefined
  const url = new URL('/jobs/api/search', 'https://himalayas.app')
  url.searchParams.set('company', input)
  url.searchParams.set('sort', 'recent')
  return url
}

const v2exName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const gitHubName = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const giteeName = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}[A-Za-z0-9])?$/
const remoteCategories = new Set([
  'remote-customer-support-jobs', 'remote-product-jobs', 'remote-full-stack-programming-jobs',
  'remote-back-end-programming-jobs', 'remote-front-end-programming-jobs', 'remote-programming-jobs',
  'remote-sales-and-marketing-jobs', 'remote-management-and-finance-jobs', 'remote-design-jobs',
  'remote-devops-sysadmin-jobs', 'all-other-remote-jobs',
])

function gitHubEndpoint(input: string, flow: FeedFlow): URL | undefined {
  if (!gitHubName.test(input)) return undefined
  const path = flow === 'F2' ? 'received_events/public' : flow === 'F5' ? 'events/public' : flow === 'F6' ? 'starred' : ''
  if (!path) return undefined
  return new URL(`/users/${input}/${path}?per_page=30`, 'https://api.github.com')
}

function giteeEndpoint(input: string, flow: FeedFlow): URL | undefined {
  if (flow === 'F3') {
    const [owner, repo, extra] = input.split('/')
    if (extra !== undefined || !owner || !repo || !giteeName.test(owner) || !giteeName.test(repo)) return undefined
    return new URL(`/api/v5/repos/${owner}/${repo}/events?limit=20`, 'https://gitee.com')
  }
  if (!giteeName.test(input)) return undefined
  const path = flow === 'F2' ? 'received_events/public' : flow === 'F5' ? 'events/public' : ''
  if (!path) return undefined
  return new URL(`/api/v5/users/${input}/${path}?limit=20`, 'https://gitee.com')
}

function parseGiteeDiscussions(body: string): readonly ParsedFeedItem[] {
  const events: unknown = JSON.parse(body)
  if (!Array.isArray(events)) throw new Error('Invalid Gitee events')
  return parseGiteeEvents(JSON.stringify(events.filter((entry) => {
    const type = record(entry).type
    return type === 'IssueEvent' || type === 'IssueCommentEvent'
  })))
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Himalayas Jobs', flow: 'F1', url: 'https://himalayas.app/jobs/api/search?sort=relevant', parse: parseHimalayasJobs },
  { sourceName: 'Bangumi番组计划', flow: 'F3', url: 'https://api.bgm.tv/calendar', userAgent: DEFAULT_USER_AGENT, parse: parseBangumiCalendar },
  { sourceName: 'Bangumi番组计划', flow: 'F4', url: 'https://next.bgm.tv/p1/trending/subjects?type=2&limit=20', userAgent: DEFAULT_USER_AGENT, parse: parseBangumiTrending },
  { sourceName: 'Mastodon', flow: 'F3', url: 'https://fosstodon.org/api/v1/timelines/public?local=true&limit=20', userAgent: DEFAULT_USER_AGENT, parse: body => parseMastodonStatuses(JSON.parse(body), 'public') },
  { sourceName: 'Reddit', flow: 'F4', url: 'https://www.reddit.com/r/popular.rss' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['Himalayas Jobs', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://himalayas.app', resolve: himalayasCompany, parse: parseHimalayasJobs,
  }],
  ['We Work Remotely', {
    input: 'query', flows: ['F2'], format: 'xml', fixedOrigin: 'https://weworkremotely.com',
    resolve: (input, flow) => flow === 'F2' && remoteCategories.has(input) ? new URL(`/categories/${input}.rss`, 'https://weworkremotely.com') : undefined,
  }],
  ['V2EX', {
    input: 'community', inputByFlow: { F5: 'account' }, flows: ['F3', 'F5'], format: 'xml', fixedOrigin: 'https://www.v2ex.com',
    resolve(input, flow) {
      if (!v2exName.test(input)) return undefined
      if (flow === 'F3') return new URL(`/feed/${input}.xml`, 'https://www.v2ex.com')
      if (flow === 'F5') return new URL(`/feed/member/${input}.xml`, 'https://www.v2ex.com')
      return undefined
    },
  }],
  ['GitHub中国开发者关注', {
    input: 'account', flows: ['F2', 'F5', 'F6'], format: 'json', fixedOrigin: 'https://api.github.com', resolve: gitHubEndpoint,
    readFixed: async (url, fetcher): Promise<readonly ParsedFeedItem[]> => {
      const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/vnd.github+json' } })
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`)
      const body: unknown = await response.json()
      return url.pathname.endsWith('/starred') ? parseGitHubStars(body) : parseGitHubEvents(body)
    },
  }],
  ['Gitee', {
    input: 'account', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://gitee.com', maxRequests: 1,
    resolve: giteeEndpoint, parse: parseGiteeEvents,
    async readFixed(url, fetcher) {
      const response = await fetcher(url)
      if (!response.ok) throw new Error('Gitee request failed')
      const body = await response.text()
      return url.pathname.includes('/repos/') ? parseGiteeDiscussions(body) : parseGiteeEvents(body)
    },
  }],
])
