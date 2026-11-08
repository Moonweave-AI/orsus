/** Native public ITPUB blog search, author posts and article bodies. */
import type { FeedCommand, FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'
import { fixedUrl, publicOperation, text, type D02Item } from './d02-remote.ts'

const BLOG = 'https://blog.itpub.net'
const SEARCH = '/search/blog/'
const AUTHOR_ID = '[1-9]\\d{0,14}'
const ARTICLE = new RegExp(`^/(${AUTHOR_ID})/viewspace-(${AUTHOR_ID})/$`)
const PAGE_LIMIT = 2

function plain(value: string | undefined): string {
  return (value ?? '').replace(/<[^>]+>/g, '').replaceAll('&quot;', '"').replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim()
}

function articleDate(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(value)) return undefined
  return `${value.replace(' ', 'T')}${value.length === 16 ? ':00' : ''}+08:00`
}

function articles(body: string, author?: string): D02Item[] | undefined {
  const list = /<ul\b[^>]*id="list"[^>]*>([\s\S]*?)<\/ul>/.exec(body)?.[1]
  if (list === undefined) return undefined
  const rows: D02Item[] = []
  for (const entry of list.matchAll(/<li\b[^>]*class="list-item"[^>]*>([\s\S]*?)<\/li>/g)) {
    const row = entry[1] ?? ''
    const hit = /<a\b[^>]*href="([^"]+)"[^>]*>\s*<p class="title">([\s\S]*?)<\/p>/.exec(row)
    const link = fixedUrl(hit?.[1], BLOG)
    const match = link && ARTICLE.exec(link.pathname)
    const title = plain(hit?.[2])
    if (!link || !match?.[2] || !title || (author && match[1] !== author)) continue
    const summary = plain(/<p class="info">([\s\S]*?)<\/p>/.exec(row)?.[1])
    const publishedAt = articleDate(/<span class="fr colorbb">([^<]+)<\/span>/.exec(row)?.[1])
    rows.push({ id: `blog:${match[2]}`, title, url: `${BLOG}${link.pathname}`,
      ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  return rows
}

function nextLink(body: string): URL | undefined {
  const href = /<a\b[^>]*class="next"[^>]*href="([^"]+)"/.exec(body)?.[1]
  if (!href) return undefined
  const url = fixedUrl(plain(href), BLOG)
  if (!url || url.hash) throw new Error('Invalid ITPUB blog continuation')
  return url
}

async function html(fetcher: typeof fetch, url: URL): Promise<string> {
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`ITPUB blog returned HTTP ${response.status}`)
  return response.text()
}

async function search(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(context.args.resource)
  if (!query || query.length > 200) throw new Error('Invalid ITPUB blog query')
  const url = new URL(SEARCH, BLOG)
  url.searchParams.set('keyword', query)
  const items = new Map<string, D02Item>()
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const body = await html(context.fetch, url)
    const echoed = /<input\b[^>]*class="search-input"[^>]*value="([^"]*)"/.exec(body)?.[1]
    if (plain(echoed) !== query) throw new Error('Invalid ITPUB blog search query response')
    const results = articles(body)
    if (!results) {
      if (page === 1 && /class="blog-default"[\s\S]*?<p>未找到相关内容<\/p>/.test(body)) return []
      throw new Error('ITPUB blog search result is unavailable')
    }
    if (results.length === 0) throw new Error('ITPUB blog search result contains no valid articles')
    for (const row of results) if (!items.has(row.id)) items.set(row.id, row)
    const next = nextLink(body)
    if (!next || page === PAGE_LIMIT) break
    if (next.pathname !== SEARCH || next.searchParams.get('keyword') !== query
      || next.searchParams.get('page') !== String(page + 1)) throw new Error('Invalid ITPUB blog search continuation')
    url.searchParams.set('page', String(page + 1))
  }
  return [...items.values()]
}

async function authorPosts(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const author = text(context.args.resource)
  if (!author || !new RegExp(`^${AUTHOR_ID}$`).test(author)) throw new Error('Invalid ITPUB blog author')
  const profile = `/${author}/`
  let url = new URL(profile, BLOG)
  const items = new Map<string, D02Item>()
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const body = await html(context.fetch, url)
    const owner = /<div class="author-name">\s*<a\b[^>]*href="([^"]+)"[^>]*>/.exec(body)?.[1]
    const link = fixedUrl(owner, BLOG)
    if (link?.pathname !== profile || !/class="top-title mt30">\s*<span>\s*全部博文\s*<\/span>/.test(body)) {
      throw new Error('ITPUB author publication list is unavailable')
    }
    const results = articles(body, author)
    if (!results?.length) {
      if (page === 1 && /class="item-num blognum">0<\/span>/.test(body)) return []
      throw new Error('ITPUB author publication list contains no valid articles')
    }
    for (const row of results) if (!items.has(row.id)) items.set(row.id, row)
    const next = nextLink(body)
    if (!next || page === PAGE_LIMIT) break
    if (next.pathname !== `${profile}list/${page + 1}/` || next.search) throw new Error('Invalid ITPUB author pagination')
    url = next
  }
  return [...items.values()]
}

async function detail(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const selected = fixedUrl(context.args.resource, BLOG)
  const id = selected && ARTICLE.exec(selected.pathname)?.[2]
  if (!selected || !id) throw new Error('Invalid ITPUB blog article URL')
  const url = new URL(selected.pathname, BLOG)
  const body = await html(context.fetch, url)
  const canonical = fixedUrl(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/.exec(body)?.[1], BLOG)
  const title = plain(/<h1\b[^>]*class="preview-title\b[^"]*"[^>]*>([\s\S]*?)<\/h1>/.exec(body)?.[1])
  const content = /<div\b[^>]*id="doc-content"[^>]*>([\s\S]*?)<\/div>\s*<p style="clear:both;"><\/p>/.exec(body)?.[1]?.trim()
  if (canonical?.pathname !== url.pathname || !title || !content) throw new Error('ITPUB blog article body is unavailable')
  const publishedAt = articleDate(/<span>时间：([^<]+)<\/span>/.exec(body)?.[1])
  return [{ id: `blog:${id}`, title, url: url.href, content: { text: content, format: 'html' }, ...(publishedAt && { publishedAt }) }]
}

/** Public articles published by the exact ITPUB blog account. */
export const d02ItpubAuthor: FeedCommand = {
  driver: 'local', browser: false, args: {}, networkOrigins: [BLOG], maxRequests: PAGE_LIMIT,
  input: { kind: 'actor', argument: 'resource', pattern: AUTHOR_ID }, parameters: [{ name: 'resource', required: true }], read: authorPosts,
}

/** Public blog operations on ITPUB's publisher site. */
export const d02ItpubBlogOperations: FeedSourceOptions = {
  search: { flow: 'F3', command: publicOperation(BLOG, 'query', search, PAGE_LIMIT) },
  detail: { input: 'url', command: publicOperation(BLOG, 'url', detail) },
}
