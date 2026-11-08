/** Official update feeds, GitHub Changelog search, and publisher-owned release notes. */
import { defaultTreeAdapter, parse, parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const SOURCE = '官方产品Changelog'
const GITHUB_BLOG = 'https://github.blog'
const GITHUB = 'https://github.com'
const GITHUB_API = 'https://api.github.com'
const VSCODE = 'https://code.visualstudio.com'
const GITHUB_CHANGELOG_PATH = /^\/changelog\/\d{4}-\d{2}-\d{2}-([a-z0-9][a-z0-9-]{0,239})\/?$/
const NODE_RELEASE_PATH = /^\/nodejs\/node\/releases\/tag\/(v\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,80})?)$/
const VSCODE_UPDATE_PATH = /^\/updates\/v\d{1,3}_\d{1,4}(?:_\d{1,3})?$/
const CHANGELOGS = new Map([
  ['github', `${GITHUB_BLOG}/changelog/feed/`],
  ['vscode', `${VSCODE}/feed.xml`],
  ['nodejs', `${GITHUB}/nodejs/node/releases.atom`],
])
const CHANGELOG_URLS = new Set(CHANGELOGS.values())

type HtmlNode = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function pageUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  return url && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function changelogLink(value: unknown): string | undefined {
  const url = pageUrl(value)
  return url?.origin === GITHUB_BLOG && GITHUB_CHANGELOG_PATH.test(url.pathname) ? url.href.replace(/\/$/, '') : undefined
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function text(node: HtmlNode): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function find(node: HtmlNode, match: (element: Element) => boolean): Element | undefined {
  if (defaultTreeAdapter.isElementNode(node) && match(node)) return node
  if (!('childNodes' in node)) return undefined
  for (const child of node.childNodes) {
    const found = find(child, match)
    if (found) return found
  }
  return undefined
}

/** Official RSS and Atom updates for a selected publisher. */
export const changelogInputs: FeedInputAdapter = {
  input: 'url', flows: ['F2', 'F5'], format: 'xml',
  resolve(input, flow) {
    if (flow !== 'F2' && flow !== 'F5') return undefined
    const endpoint = CHANGELOGS.get(input.toLowerCase()) ?? input
    return CHANGELOG_URLS.has(endpoint) ? new URL(endpoint) : undefined
  },
}

/** GitHub Changelog keyword search through the publisher's WordPress API. */
export const changelogSearch: NativeFeedSearchRoute = {
  sourceName: SOURCE,
  flow: 'F5',
  resolve(query) {
    const endpoint = new URL('/wp-json/wp/v2/search', GITHUB_BLOG)
    endpoint.search = new URLSearchParams({
      search: query, type: 'post', subtype: 'changelog', per_page: '20', _fields: 'title,url,type,subtype',
    }).toString()
    return endpoint
  },
  parse(body) {
    const results: unknown = JSON.parse(body)
    if (!Array.isArray(results)) throw new Error('Invalid GitHub Changelog search')
    const rows = new Map<string, ParsedFeedItem>()
    for (const result of results) {
      const row = record(result)
      const url = changelogLink(row.url)
      if (!url || row.type !== 'post' || row.subtype !== 'changelog' || typeof row.title !== 'string') continue
      const title = text(parseFragment(row.title)).trim()
      if (!title || rows.has(url)) continue
      rows.set(url, { id: url, url, title })
      if (rows.size === 20) break
    }
    if (results.length > 0 && rows.size === 0) throw new Error('Invalid GitHub Changelog search')
    return [...rows.values()]
  },
}

type Release = { url: URL } & ({ publisher: 'github'; slug: string } | { publisher: 'vscode' } | { publisher: 'nodejs'; tag: string })

function release(id: string, link: string | undefined): Release | undefined {
  const url = pageUrl(link)
  if (!url) return undefined
  const githubLink = changelogLink(link)
  const slug = githubLink && GITHUB_CHANGELOG_PATH.exec(url.pathname)?.[1]
  if (githubLink && slug && changelogLink(id) === githubLink) return { publisher: 'github', url: new URL(githubLink), slug }
  if (url.origin === VSCODE && VSCODE_UPDATE_PATH.test(url.pathname) && id === url.href) return { publisher: 'vscode', url }
  const tag = url.origin === GITHUB && NODE_RELEASE_PATH.exec(url.pathname)?.[1]
  if (tag && id === `tag:github.com,2008:Repository/27193779/${tag}`) return { publisher: 'nodejs', url, tag }
  return undefined
}

function detail(body: string, entry: Release): FeedItemBody | undefined {
  switch (entry.publisher) {
    case 'github': {
      const rows: unknown = JSON.parse(body)
      if (!Array.isArray(rows)) return undefined
      const matches = rows.map(record).filter(row => row.status === 'publish' && changelogLink(row.link) === entry.url.href)
      if (matches.length !== 1) return undefined
      const content = record(matches[0]?.content)
      return content.protected === false && typeof content.rendered === 'string' && content.rendered.trim()
        ? { text: content.rendered, format: 'html' }
        : undefined
    }
    case 'vscode': {
      const page = parse(body)
      const canonical = find(page, node => node.tagName === 'meta' && attr(node, 'property') === 'og:url')
      if (!canonical || attr(canonical, 'content') !== entry.url.href) return undefined
      const article = find(page, node => node.tagName === 'main' && attr(node, 'class')?.split(/\s+/).includes('docs-main-content') === true)
      return article && text(article).trim() ? { text: serialize(article).trim(), format: 'html' } : undefined
    }
    case 'nodejs': {
      const row = record(JSON.parse(body))
      return row.draft === false && row.html_url === entry.url.href && row.tag_name === entry.tag
        && typeof row.body === 'string' && row.body.trim() ? { text: row.body, format: 'text' } : undefined
    }
  }
}

/** Match a retained GitHub, VS Code, or Node.js entry to the publisher's release notes. */
export const changelogDetail: NativeFeedDetailRoute = {
  sourceName: SOURCE,
  resolve(item) {
    const entry = release(item.id, item.url)
    if (!entry) return undefined
    switch (entry.publisher) {
      case 'github': {
        const url = new URL('/wp-json/wp/v2/changelogs', GITHUB_BLOG)
        url.search = new URLSearchParams({ slug: entry.slug, _fields: 'link,status,content' }).toString()
        return url
      }
      case 'vscode': return entry.url
      case 'nodejs': return new URL(`/repos/nodejs/node/releases/tags/${entry.tag}`, GITHUB_API)
    }
  },
  parse(body, item) {
    const entry = release(item.id, item.url)
    return entry && detail(body, entry)
  },
}
