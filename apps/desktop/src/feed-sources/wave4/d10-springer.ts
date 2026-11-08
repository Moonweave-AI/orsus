/** Springer Nature Link's anonymous publication pages and native search. */
import { defineFeedSource, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const SPRINGER = 'https://link.springer.com'
const NETWORK_ORIGINS = [SPRINGER, 'https://idp.springer.com']
const AUTHOR = /^[\p{L}\p{M}][\p{L}\p{M} .’'-]{0,99}$/u
const JOURNAL = /^[1-9]\d{1,7}$/
const ARTICLE = /^\/article\/(10\.\d{4,9}\/[A-Za-z0-9._;()/-]{1,180})$/

type Listing = 'author' | 'journal' | 'search'

function listing(kind: Listing): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page || typeof args.query !== 'string') throw new Error('Missing Springer publication selector')
    const value = args.query.trim()
    let target: URL
    if (kind === 'journal') {
      if (!JOURNAL.test(value)) throw new Error('Invalid Springer journal selector')
      target = new URL(`/journal/${value}/articles`, SPRINGER)
    } else {
      target = new URL('/search', SPRINGER)
      if (kind === 'author') {
        if (!AUTHOR.test(value)) throw new Error('Invalid Springer contributor selector')
        target.search = new URLSearchParams({ advancedSearch: 'true', contributor: `"${value}"`, sortBy: 'newestFirst' }).toString()
      } else {
        if (!value || value.length > 240) throw new Error('Invalid Springer search query')
        target.searchParams.set('query', value)
      }
    }
    await page.goto(target.href)
    return page.evaluate(({ expected, kind, value, limit }) => {
      const current = new URL(location.href)
      const desired = new URL(expected)
      if (current.origin !== desired.origin || current.pathname !== desired.pathname
        || [...desired.searchParams].some(([key, val]) => current.searchParams.get(key) !== val)) {
        throw new Error('Springer publication page did not open')
      }
      const list = kind === 'journal' ? document.querySelector('[data-test="article-listing"]')
        : document.querySelector('[data-test="darwin-search"]')
      if (!list) {
        const count = document.querySelector('[data-test="results-data-total"]')?.textContent
        if (count && /\b0 (?:results|articles)\b/i.test(count)) return []
        throw new Error('Springer publication listing unavailable')
      }
      const rows = list.querySelectorAll(kind === 'journal' ? 'article.app-card-open' : '[data-test="search-result-item"]')
      const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
      for (const row of rows) {
        const anchor = row.querySelector(kind === 'journal' ? 'h2 > a[href]' : '[data-test="title"] > a[href]')
        const href = anchor?.getAttribute('href')
        const url = href ? URL.parse(href, desired) : null
        const identity = url && /^\/(?:article|chapter|book)\/(10\.\d{4,9}\/[A-Za-z0-9._;()/-]{1,180})$/.exec(url.pathname)?.[1]
        const title = anchor?.textContent.replace(/\s+/g, ' ').trim()
        if (!url || url.origin !== desired.origin || url.username || url.password || !identity || !title) continue
        const rawDate = row.querySelector(kind === 'journal' ? '[data-test="meta"] .c-meta__item:not(.c-meta__type)' : '[data-test="published"]')?.textContent.trim()
        const publishedAt = rawDate && /^\d{4}$/.test(rawDate) ? rawDate
          : rawDate && /^\d{1,2} [A-Za-z]+ \d{4}$/.test(rawDate) && Number.isFinite(Date.parse(rawDate))
            ? new Date(Date.parse(rawDate)).toISOString().slice(0, 10) : undefined
        const snippet = row.querySelector('[data-test="description"]')?.textContent.replace(/\s+/g, ' ').trim()
        const scope = kind === 'journal' ? `Cantilune subscription · Springer journal ${value}`
          : kind === 'author' ? `Springer Nature Link · contributor ${value}` : ''
        const summary = [scope, snippet].filter(Boolean).join('\n\n')
        items.set(identity, { id: identity, title, url: new URL(url.pathname, desired).href,
          ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
        if (items.size >= limit) break
      }
      if (rows.length > 0 && items.size === 0) throw new Error('Invalid Springer publication rows')
      return [...items.values()]
    }, { expected: target.href, kind, value, limit: typeof args.limit === 'number' ? args.limit : 30 })
  }
}

const trending: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Missing Springer research page')
  await page.goto(SPRINGER + '/')
  return page.evaluate(({ origin, article, limit }) => {
    const current = new URL(location.href)
    if (current.origin !== origin || current.pathname !== '/') throw new Error('Springer research page did not open')
    const section = document.querySelector('#trending-research-section')
    const heading = section?.querySelector('h2')?.textContent.replace(/\s+/g, ' ').trim()
    const list = section?.querySelector('[data-test="featured-trending-research"]')
    if (!list || heading !== 'Trending research') throw new Error('Springer trending research unavailable')
    const pattern = new RegExp(article)
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of list.querySelectorAll('article h3 > a[href]')) {
      const href = anchor.getAttribute('href')
      const url = href ? URL.parse(href, origin) : null
      const id = url && pattern.exec(url.pathname)?.[1]
      const title = anchor.textContent.replace(/\s+/g, ' ').trim()
      if (!url || url.origin !== origin || url.username || url.password || !id || !title) continue
      if (!items.has(id)) items.set(id, { id, title, url: origin + url.pathname, summary: 'Springer Nature Link · homepage trending research' })
      if (items.size >= limit) break
    }
    if (!items.size) throw new Error('Springer trending research has no readable articles')
    return [...items.values()]
  }, { origin: SPRINGER, article: ARTICLE.source, limit: typeof args.limit === 'number' ? args.limit : 30 })
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const url = typeof args.url === 'string' ? URL.parse(args.url) : null
  const id = url && ARTICLE.exec(url.pathname)?.[1]
  if (!page || !url || url.origin !== SPRINGER || url.username || url.password || url.search || url.hash || !id) {
    throw new Error('Invalid Springer article')
  }
  await page.goto(url.href)
  return page.evaluate(({ expected, id }) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const doi = document.querySelector('meta[name="citation_doi"]')?.getAttribute('content')
    const article = document.querySelector('article#main')
    const title = article?.querySelector('h1')?.textContent.trim()
    if (canonical !== expected || doi !== id || !article || !title) return []
    if (!article.querySelector('.c-article-access-provider, [data-test="access-options"]')
      && [...document.querySelectorAll('script[type="application/ld+json"]')].some(node => /"isAccessibleForFree"\s*:\s*(?:true\b|"true")/.test(node.textContent))) {
      const sections = [...article.querySelectorAll('main section[data-title]')].filter(section =>
        section.querySelector('.c-article-section__content') && !/^(?:abstract|references|rights and permissions)$/i.test(section.getAttribute('data-title') ?? ''))
      const body = sections.filter(section => !sections.some(parent => parent !== section && parent.contains(section)))
        .map(section => section.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n')
      if (body.length >= 300) return [{ id, title, url: expected, content: body }]
    }
    const abstract = article.querySelector('[data-title="Abstract"] .c-article-section__content')?.textContent.trim()
    return [{ id, title, url: expected, ...(abstract && { summary: abstract }) }]
  }, { expected: url.href, id })
}

function command(kind: Listing, inputKind: 'channel' | 'account' | 'query', pattern: string): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: NETWORK_ORIGINS, args: {},
    parameters: [{ name: 'query', required: true }, { name: 'limit' }],
    input: { kind: inputKind, argument: 'query', pattern }, fields: { summary: 'summary', publishedAt: 'publishedAt' },
    read: listing(kind),
  }
}

/** Public journal updates, trending research, contributor publications, and article reads. */
export const springerNatureLinkFeeds = defineFeedSource('Springer Nature Link', SPRINGER, {
  F2: command('journal', 'channel', JOURNAL.source),
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: NETWORK_ORIGINS, args: {},
    parameters: [{ name: 'limit' }], fields: { summary: 'summary' }, read: trending,
  },
  F5: command('author', 'account', '[^\r\n"]{1,100}'),
}, {
  search: { flow: 'F5', command: command('search', 'query', '[^\r\n]{1,240}') },
  detail: {
    input: 'url',
    command: {
      driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: NETWORK_ORIGINS, args: {},
      parameters: [{ name: 'url', required: true }], input: { kind: 'url', argument: 'url', pattern: 'https://link\\.springer\\.com/article/[^?#\\s]+' },
      fields: { content: 'content', contentFormat: 'text', summary: 'summary' }, read: detail,
    },
  },
})
