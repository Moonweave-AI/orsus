/** Public feeds for wave 1 group a02. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const gitlabOrigin = 'https://gitlab.com/'
const githubUser = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function articleUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
    return url.href
  } catch (error) {
    // Publisher links that are not absolute URLs are dropped.
    void error
    return undefined
  }
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password) return undefined
    return url.href
  } catch (error) {
    // Provider links that are not absolute URLs are dropped.
    void error
    return undefined
  }
}

function parseFreshlyPressed(body: string): readonly ParsedFeedItem[] {
  const posts = record(JSON.parse(body)).posts
  if (!Array.isArray(posts)) throw new Error('Invalid WordPress.com freshly pressed feed')
  return posts.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    const title = typeof post.title === 'string' ? post.title.trim() : ''
    const url = articleUrl(post.URL)
    if (typeof post.ID !== 'number' || typeof post.site_ID !== 'number' || !title || !url) return []
    const publishedAt = typeof post.date === 'string' && post.date ? post.date : undefined
    return [{ id: `${post.site_ID}:${post.ID}`, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGitLabProjects(body: string): readonly ParsedFeedItem[] {
  const projects: unknown = JSON.parse(body)
  if (!Array.isArray(projects)) throw new Error('Invalid GitLab projects feed')
  return projects.flatMap((value): ParsedFeedItem[] => {
    const project = record(value)
    const title = typeof project.name === 'string' ? project.name.trim() : ''
    const url = httpsUrl(project.web_url)
    if (typeof project.id !== 'number' || !title || !url || !url.startsWith(gitlabOrigin) || url.length === gitlabOrigin.length) return []
    const publishedAt = typeof project.last_activity_at === 'string' && project.last_activity_at ? project.last_activity_at : undefined
    const summary = typeof project.description === 'string' && project.description.trim() ? project.description.trim() : undefined
    return [{ id: String(project.id), title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseSubstackCategory(body: string): readonly ParsedFeedItem[] {
  const publications = record(JSON.parse(body)).publications
  if (!Array.isArray(publications)) throw new Error('Invalid Substack category feed')
  return publications.flatMap((value): ParsedFeedItem[] => {
    const publication = record(value)
    const title = typeof publication.name === 'string' ? publication.name.trim() : ''
    const url = httpsUrl(publication.base_url)
    if (typeof publication.id !== 'number' || !title || !url) return []
    const summary = typeof publication.hero_text === 'string' && publication.hero_text.trim() ? publication.hero_text.trim() : undefined
    return [{ id: String(publication.id), title, url, ...(summary && { summary }) }]
  })
}

function gitlabUser(input: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(input) && !input.includes('..') && !/[._-]$/.test(input)
}

function selectedAccount(input: string, flow: FeedFlow, expected: FeedFlow, pattern: (value: string) => boolean,
  href: (value: string) => string): URL | undefined {
  if (flow !== expected || !pattern(input)) return undefined
  return new URL(href(input))
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Medium', flow: 'F4', userAgent: DEFAULT_USER_AGENT, url: 'https://medium.com/feed/tag/technology' },
  // Category 4 is Technology in Substack's public categories list. The document title is "Top in Technology".
  { sourceName: 'Substack', flow: 'F4', userAgent: DEFAULT_USER_AGENT, url: 'https://substack.com/api/v1/category/public/4/all', parse: parseSubstackCategory },
  { sourceName: 'WordPress.com', flow: 'F3', url: 'https://wordpress.com/tag/technology/feed/' },
  { sourceName: 'WordPress.com', flow: 'F4', userAgent: DEFAULT_USER_AGENT, url: 'https://public-api.wordpress.com/rest/v1.1/freshly-pressed/?number=10', parse: parseFreshlyPressed },
  { sourceName: 'GitHub', flow: 'F3', url: 'https://github.com/timeline' },
  { sourceName: 'GitLab', flow: 'F3', userAgent: DEFAULT_USER_AGENT, url: 'https://gitlab.com/api/v4/projects?order_by=updated_at&sort=desc&per_page=20&simple=true', parse: parseGitLabProjects },
  { sourceName: 'GitLab', flow: 'F4', userAgent: DEFAULT_USER_AGENT, url: 'https://gitlab.com/api/v4/projects?order_by=star_count&sort=desc&per_page=20&simple=true', parse: parseGitLabProjects },
  { sourceName: 'arXiv', flow: 'F4', url: 'https://export.arxiv.org/api/query?search_query=all&sortBy=submittedDate&sortOrder=descending&max_results=20' },
  { sourceName: 'Bloomberg', flow: 'F4', url: 'https://www.bloomberg.com/feeds/news.rss' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['GitHub', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://github.com',
    resolve: (input, flow) => selectedAccount(input, flow, 'F5', value => githubUser.test(value), value => `https://github.com/${value}.atom`),
  }],
  ['GitLab', {
    input: 'account', flows: ['F6'], format: 'json', fixedOrigin: 'https://gitlab.com', parse: parseGitLabProjects,
    resolve: (input, flow) => selectedAccount(input, flow, 'F6', gitlabUser, value => `https://gitlab.com/api/v4/users/${encodeURIComponent(value)}/starred_projects?per_page=20&simple=true`),
  }],
])
