/** GitHub public issue and pull request search and retained item detail. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const GITHUB = 'https://github.com'
const API = 'https://api.github.com'
const REPO = /^\/([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})(?:\/(issues|pull)\/([1-9]\d{0,12}))?$/
const ID = /^[1-9]\d{0,15}$/
const RELEASE_TAG = /^[A-Za-z0-9_+-][A-Za-z0-9._+/\-]{0,199}$/
const decoder = new TextDecoder('utf-8', { fatal: true })

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function webPath(value: unknown): RegExpExecArray | null {
  if (typeof value !== 'string') return null
  const url = URL.parse(value)
  return url?.origin === GITHUB && !url.username && !url.password && !url.search ? REPO.exec(url.pathname) : null
}

/** Native public issue and pull request search for the GitHub community flow. */
export const githubIssueSearch: NativeFeedSearchRoute = {
  sourceName: 'GitHub', flow: 'F3', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/search/issues', API)
    url.search = new URLSearchParams({ q: query, per_page: '20' }).toString()
    return url
  },
  parse(body) {
    const { items } = record(JSON.parse(body))
    if (!Array.isArray(items)) throw new Error('Invalid GitHub issue search response')
    return items.flatMap((value): ParsedFeedItem[] => {
      const { id, html_url: url, title, updated_at: date } = record(value)
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || !ID.test(String(id)) || typeof url !== 'string'
        || !webPath(url)?.[3] || typeof title !== 'string' || !title.trim()) return []
      const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
      return [{ id: `issue:${id}`, title: title.trim(), url, ...(publishedAt && { publishedAt }) }]
    })
  },
}

/** Fetch the public repository README or issue body for a retained GitHub item. */
export const githubItemDetail: NativeFeedDetailRoute = {
  sourceName: 'GitHub', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const path = webPath(item.url)
    if (!path) return undefined
    const [, repo, kind, number] = path
    if (!repo || repo.endsWith('/.') || repo.endsWith('/..')) return undefined
    if (!kind) return new URL(`/repos/${repo}/readme`, API)
    return new URL(`/repos/${repo}/${kind === 'pull' ? 'pulls' : 'issues'}/${number}`, API)
  },
  parse(body, item) {
    const path = webPath(item.url)
    const row = record(JSON.parse(body))
    if (!path?.[1]) return undefined
    if (path[3]) {
      const resultPath = webPath(row.html_url)
      if (!resultPath || resultPath[0].toLowerCase() !== path[0].toLowerCase() || String(row.number) !== path[3]
        || (item.id.startsWith('issue:') && item.id !== `issue:${String(row.id)}`)
        || typeof row.body !== 'string' || !row.body.trim()) return undefined
      return { text: row.body.trim(), format: 'text' }
    }
    if (row.type !== 'file' || row.encoding !== 'base64' || typeof row.html_url !== 'string') return undefined
    const readme = URL.parse(row.html_url)
    if (readme?.origin !== GITHUB || readme.username || readme.password
      || !readme.pathname.toLowerCase().startsWith(`/${path[1].toLowerCase()}/blob/`)) return undefined
    return parseRepositoryFile(row.content, row.size)
  },
}

function releaseTag(value: string): string | undefined {
  const tag = value.replace(/%2f/gi, '/').replace(/%2b/gi, '+')
  return RELEASE_TAG.test(tag) && !tag.includes('..') && tag.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.'))
    ? tag : undefined
}

function releasePage(value: unknown): { repo: string; tag: string } | undefined {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.origin !== GITHUB || url.username || url.password || url.search || url.hash) return undefined
  const path = /^(.+)\/releases\/tag\/(.+)$/.exec(url.pathname)
  const repo = path?.[1] && REPO.exec(path[1])?.[1]
  const tag = path?.[2] && releaseTag(path[2])
  return repo && tag ? { repo, tag } : undefined
}

function releaseQuery(query: string): { repo: string; tag?: string } | undefined {
  const [name, selector, trailing] = query.trim().split(/\s+/)
  const path = REPO.exec(`/${name}`)
  const repo = path?.[1]
  if (!repo || path[2] || repo.endsWith('/.') || repo.endsWith('/..') || trailing !== undefined) return undefined
  const tag = selector && releaseTag(selector)
  return selector && !tag ? undefined : { repo, ...(tag && { tag }) }
}

function releaseItem(value: unknown, repo: string, tag?: string): ParsedFeedItem | undefined {
  const row = record(value)
  const url = typeof row.html_url === 'string' ? row.html_url : undefined
  const page = releasePage(url)
  if (!url || !page || page.repo.toLowerCase() !== repo.toLowerCase() || row.tag_name !== page.tag
    || (tag !== undefined && page.tag !== tag) || row.draft !== false || !Number.isSafeInteger(row.id)
      || !ID.test(String(row.id))) return undefined
  const publishedAt = typeof row.published_at === 'string' && Number.isFinite(Date.parse(row.published_at)) ? row.published_at : undefined
  const title = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : page.tag
  return { id: `release:${String(row.id)}`, title, url, ...(publishedAt && { publishedAt }) }
}

/** Query releases for owner/repository, or append a space and an exact release tag. */
export const githubReleaseSearch: NativeFeedSearchRoute = {
  sourceName: 'GitHub Releases', flow: 'F5', userAgent: DEFAULT_USER_AGENT, accept: 'application/vnd.github+json',
  resolve(query) {
    const scope = releaseQuery(query)
    if (!scope) throw new Error('Use owner/repository and an optional exact release tag')
    return new URL(scope.tag ? `/repos/${scope.repo}/releases/tags/${encodeURIComponent(scope.tag)}`
      : `/repos/${scope.repo}/releases?per_page=10`, API)
  },
  parse(body, query) {
    const scope = query && releaseQuery(query)
    const response: unknown = JSON.parse(body)
    const rows = scope && (scope.tag ? [response] : response)
    if (!scope || !Array.isArray(rows)) throw new Error('Invalid GitHub releases response')
    return rows.flatMap(value => releaseItem(value, scope.repo, scope.tag) ?? [])
  },
}

function retainedRelease(item: Pick<ParsedFeedItem, 'id' | 'url'>): ReturnType<typeof releasePage> {
  const page = releasePage(item.url)
  if (!page) return undefined
  const atom = /^tag:github\.com,2008:Repository\/[1-9]\d{0,15}\/(.+)$/.exec(item.id)
  return /^release:[1-9]\d{0,15}$/.test(item.id) || (atom?.[1] && releaseTag(atom[1]) === page.tag) ? page : undefined
}

/** Read GitHub release notes for the retained repository and exact tag. */
export const githubReleaseDetail: NativeFeedDetailRoute = {
  sourceName: 'GitHub Releases', userAgent: DEFAULT_USER_AGENT, accept: 'application/vnd.github+json',
  resolve(item) {
    const page = retainedRelease(item)
    return page ? new URL(`/repos/${page.repo}/releases/tags/${encodeURIComponent(page.tag)}`, API) : undefined
  },
  parse(body, item) {
    const page = retainedRelease(item)
    const row = record(JSON.parse(body))
    const published = page && releaseItem(row, page.repo, page.tag)
    if (!published || (item.id.startsWith('release:') && item.id !== published.id) || typeof row.body !== 'string' || !row.body.trim()) return undefined
    return { text: row.body.trim(), format: 'text' }
  },
}

function trendingQuery(query: string): { language?: string; since: string } | undefined {
  const [first, second, trailing] = query.toLowerCase().trim().split(/\s+/)
  const periods = ['daily', 'weekly', 'monthly']
  if (!first || trailing !== undefined) return undefined
  if (periods.includes(first) && second === undefined) return { since: first }
  if (!/^[a-z0-9][a-z0-9.+#-]{0,49}$/.test(first) || (second && !periods.includes(second))) return undefined
  return { language: first, since: second ?? 'daily' }
}

function trendingUrl(scope: NonNullable<ReturnType<typeof trendingQuery>>): URL {
  const url = new URL(scope.language ? `/trending/${encodeURIComponent(scope.language)}` : '/trending', GITHUB)
  url.searchParams.set('since', scope.since)
  return url
}

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function* descendants(node: Node): Iterable<Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* descendants(child)
}

function trendingText(node: Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(trendingText).join('') : ''
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function trendingCanonical(path: string): string {
  return path.replace(/%2b/gi, '+')
}

/** Query GitHub's actual Trending page by programming language and daily, weekly, or monthly period. */
export const githubTrendingQuery: NativeFeedSearchRoute = {
  sourceName: 'GitHub Trending', flow: 'F4', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve(query) {
    const scope = trendingQuery(query)
    if (!scope) throw new Error('Use a GitHub Trending language and an optional daily, weekly, or monthly period')
    return trendingUrl(scope)
  },
  parse(body, query) {
    const scope = query && trendingQuery(query)
    const elements = [...descendants(parse(body))]
    const canonical = elements.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
    if (!scope || !canonical || trendingCanonical(attr(canonical, 'href') ?? '') !== GITHUB + trendingCanonical(trendingUrl(scope).pathname)
      || !elements.some(node => node.tagName === 'h1' && trendingText(node).trim() === 'Trending')) throw new Error('Invalid GitHub Trending page')
    const results = new Map<string, ParsedFeedItem>()
    for (const row of elements) {
      if (row.tagName !== 'article' || !attr(row, 'class')?.split(/\s+/).includes('Box-row')) continue
      const children = [...descendants(row)]
      const heading = children.find(node => node.tagName === 'h2')
      const link = heading && [...descendants(heading)].find(node => node.tagName === 'a')
      const href = link && attr(link, 'href')
      const path = href && REPO.exec(href)
      const id = path && !path[2] && path[1]
      if (!id || id.endsWith('/.') || id.endsWith('/..') || results.has(id)) continue
      const description = children.find(node => node.tagName === 'p')
      const summary = description && trendingText(description).replace(/\s+/g, ' ').trim()
      results.set(id, { id, title: id, url: GITHUB + href, ...(summary && { summary }) })
      if (results.size === 25) break
    }
    return [...results.values()]
  },
}

function trendingRepository(item: Pick<ParsedFeedItem, 'id' | 'url'>): boolean {
  const path = webPath(item.url)
  return path?.[1]?.toLowerCase() === item.id.toLowerCase() && !path[2]
}

/** Fetch the repository README for a retained GitHub Trending result. */
export const githubTrendingDetail: NativeFeedDetailRoute = {
  ...githubItemDetail,
  sourceName: 'GitHub Trending',
  resolve(item, flow) {
    return trendingRepository(item) ? githubItemDetail.resolve(item, flow) : undefined
  },
  parse(body, item) {
    return trendingRepository(item) ? githubItemDetail.parse(body, item) : undefined
  },
}

/** Decode a bounded UTF-8 file returned by a Git forge Contents API.
 * @param content - Provider's base64 file field.
 * @param size - Provider's decoded byte count.
 * @returns File text when the payload has the expected length and encoding.
 */
export function parseRepositoryFile(content: unknown, size: unknown): { text: string; format: 'text' } | undefined {
  if (typeof content !== 'string' || !/^[A-Za-z0-9+/=\r\n]+$/.test(content)) return undefined
  const bytes = Buffer.from(content, 'base64')
  if (bytes.length !== size) return undefined
  const text = decoder.decode(bytes).trim()
  return text ? { text, format: 'text' } : undefined
}
