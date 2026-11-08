/** Native book search, public previews, and the authorized Douban Read bookshelf. */
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type LocalFeedReader } from '../../feed-descriptor.ts'

const DOUBAN_READ = 'https://read.douban.com'
const BOOKSHELF = `${DOUBAN_READ}/bookshelf/`
const BOOKSHELF_MEMBERSHIP = '[data-action="bookshelf"]:is(.btn-bookshelf.is-in-library, button:disabled)'
const BOOKSHELF_CARD = `.works-item[data-works-id]:has(${BOOKSHELF_MEMBERSHIP})`
const BOOKSHELF_TITLE = 'a.title-container[itemprop="name"][href*="dcs=bookshelf"]'
const BOOKSHELF_LIMIT = 30
const BOOKSHELF_PAGE_LIMIT = 3
const CHAPTER_PATH = /^\/reader\/column\/([1-9]\d{0,14})\/chapter\/([1-9]\d{0,14})\/?$/
const MAX_PREVIEW_TEXT = 24_000
const WORK_PATH = /^\/(ebook|column|bundle)\/([1-9]\d{0,14})\/?$/

// The storefront search uses this persisted query for book results.
const DOUBAN_SEARCH_QUERY = 'sha256:92911ffc68782f44a56764094edc0068f283c29fb447277f8ed2911af6bbd0a0'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function workUrl(path: string): URL | undefined {
  const url = new URL(path, DOUBAN_READ)
  if (url.origin !== DOUBAN_READ || url.username || url.password || !WORK_PATH.test(url.pathname)) return undefined
  return new URL(`${url.pathname.replace(/\/$/, '')}/`, DOUBAN_READ)
}

const verifyDoubanActor: FeedActorVerifier = async (fetcher) => {
  const response = await fetcher(`${DOUBAN_READ}/`, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Douban Read account returned HTTP ${response.status}`)
  const html = await response.text()
  const data = /\bArk\.user\s*=\s*(\{[^<]*?\})\s*;?\s*Ark\.CDN_PUBLIC_PATH\s*=/.exec(html)?.[1]
  if (!data) throw new Error('Douban Read account state is unavailable')
  const actor = record(JSON.parse(data))
  const id = typeof actor?.id === 'number' || typeof actor?.id === 'string' ? String(actor.id) : ''
  if (actor?.isAnonymous === true || !/^[1-9]\d{0,14}$/.test(id)) throw new FeedAuthRequiredError()
  return id
}

function bookshelfActor(href: string): string | null {
  const expected = new URL(href)
  if (location.origin === 'https://accounts.arkread.com'
    || (location.origin === expected.origin && location.pathname === '/oidc/login')) return null
  if (location.origin !== expected.origin || location.pathname !== expected.pathname) {
    throw new Error('Douban Read opened a different page')
  }
  const ark: unknown = Reflect.get(window, 'Ark')
  const user: unknown = ark && typeof ark === 'object' ? Reflect.get(ark, 'user') : undefined
  if (!user || typeof user !== 'object') throw new Error('Douban Read bookshelf account state is unavailable')
  if ('isAnonymous' in user && user.isAnonymous === true) return null
  const id = 'id' in user && (typeof user.id === 'number' || typeof user.id === 'string') ? String(user.id) : ''
  return /^[1-9]\d{0,14}$/.test(id) ? id : null
}

async function readBookshelfPage(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, index: number) {
  await page.wait({ selector: `${BOOKSHELF_CARD} ${BOOKSHELF_TITLE}` })
  return page.evaluate(({ href, index, cardSelector, titleSelector, membershipSelector, limit, pattern }) => {
    const expected = new URL(href)
    const current = new URL(location.href)
    if (current.origin !== expected.origin || current.pathname !== expected.pathname
      || (current.searchParams.get('page') ?? '1') !== String(index)) {
      throw new Error('Douban Read opened a different page')
    }
    const entries = new Map<string, { id: string; title: string; url: string }>()
    const workPath = new RegExp(pattern)
    for (const card of document.querySelectorAll(cardSelector)) {
      if (entries.size >= limit) break
      const membership = card.querySelector(membershipSelector)
      if (!membership?.classList.contains('is-in-library') && membership?.textContent.trim() !== '已在书架') continue
      const link = card.querySelector<HTMLAnchorElement>(titleSelector)
      if (!link?.getClientRects().length || getComputedStyle(link).visibility !== 'visible') continue
      const id = card.getAttribute('data-works-id')
      const title = link.getAttribute('title')?.trim()
      const url = URL.parse(link.href)
      const match = url && workPath.exec(url.pathname)
      if (!id || !/^[1-9]\d{0,14}$/.test(id) || !title || !url || url.origin !== expected.origin
        || url.username || url.password || url.searchParams.get('dcs') !== 'bookshelf' || !match
        || (match[1] === 'ebook' && match[2] !== id)) {
        throw new Error('Invalid Douban Read bookshelf work')
      }
      const canonical = new URL(`${url.pathname.replace(/\/$/, '')}/`, expected.origin).href
      if (!entries.has(id)) entries.set(id, { id, title, url: canonical })
    }
    if (!entries.size) throw new Error('Douban Read bookshelf items are unavailable')
    const paginators = [...document.querySelectorAll('.paginator-full')].filter(node => node.getClientRects().length)
    const paginator = paginators[0]
    const active = paginator?.querySelector('ul > li > .page.active')?.textContent.trim()
    const nextLink = paginator?.querySelector<HTMLAnchorElement>('ul > li:last-child > a.page-next[href]:not(.disabled)')
    if ((paginators.length > 1) || ((index > 1 || nextLink) && active !== String(index))) {
      throw new Error('Invalid Douban Read bookshelf pagination')
    }
    if (nextLink) {
      const next = URL.parse(nextLink.href)
      if (!next || next.origin !== expected.origin || next.pathname !== expected.pathname || next.username || next.password || next.hash
        || next.searchParams.getAll('page').join(',') !== String(index + 1) || next.searchParams.get('dcm') !== 'paginator-full'
        || [...next.searchParams.keys()].some(key => !['page', 'dcs', 'dcm', 'dcn', 'dcc', 'dct'].includes(key))) {
        throw new Error('Invalid Douban Read bookshelf next page')
      }
    }
    return { items: [...entries.values()], next: Boolean(nextLink) }
  }, {
    href: BOOKSHELF, index, cardSelector: BOOKSHELF_CARD, titleSelector: BOOKSHELF_TITLE, membershipSelector: BOOKSHELF_MEMBERSHIP,
    limit: BOOKSHELF_LIMIT, pattern: WORK_PATH.source,
  })
}

const readBookshelf: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Douban Read bookshelf requires a browser session')
  const actor = await page.evaluate(bookshelfActor, BOOKSHELF)
  if (!actor) throw new FeedAuthRequiredError()
  const entries = new Map<string, { id: string; title: string; url: string }>()
  for (let index = 1; index <= BOOKSHELF_PAGE_LIMIT; index++) {
    if (index > 1) {
      await page.goto(`${BOOKSHELF}?page=${index}`)
      if (await page.evaluate(bookshelfActor, BOOKSHELF) !== actor) throw new Error('Douban Read bookshelf account changed while reading')
    }
    const { items, next } = await readBookshelfPage(page, index)
    if (await page.evaluate(bookshelfActor, BOOKSHELF) !== actor) throw new Error('Douban Read bookshelf account changed while reading')
    const previous = entries.size
    for (const item of items) {
      if (entries.size >= BOOKSHELF_LIMIT) break
      if (!entries.has(item.id)) entries.set(item.id, item)
    }
    if (entries.size === previous) throw new Error('Douban Read bookshelf page did not advance')
    if (!next || entries.size >= BOOKSHELF_LIMIT) break
  }
  return [...entries.values()]
}

const searchBooks: LocalFeedReader = async ({ fetch, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query || query.length > 200) throw new Error('Invalid Douban Read search query')
  const response = await fetch(`${DOUBAN_READ}/j/search_v2`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', origin: DOUBAN_READ },
    body: JSON.stringify({
      q: query,
      page: 1,
      extensions: { persistedQuery: { version: 1, sha256Hash: DOUBAN_SEARCH_QUERY } },
      variables: {
        includeRating: false, includeBookRating: false, includeUpdateTime: false, includeSaleInfo: false,
        includePurchase: false, includeLibraryCount: false, includeFandom: false, includeFanfictionTags: false,
      },
    }),
  })
  if (!response.ok) throw new Error(`Douban Read search returned HTTP ${response.status}`)
  const list = record(await response.json())?.list
  if (!Array.isArray(list) || list.length > 30) throw new Error('Invalid Douban Read search results')
  const items = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const value of list) {
    const item = record(value)
    const id = typeof item?.id === 'string' || typeof item?.id === 'number' ? String(item.id) : ''
    const title = typeof item?.title === 'string' ? item.title.trim() : ''
    const url = typeof item?.url === 'string' && workUrl(item.url)
    if (!/^[1-9]\d{0,14}$/.test(id) || !title || !url) throw new Error('Invalid Douban Read search item')
    if (items.has(id)) continue
    const summary = typeof item.abstract === 'string' ? item.abstract.trim() : ''
    items.set(id, { id, title, url: url.href, ...(summary && { summary }) })
  }
  return [...items.values()]
}

function meta(body: string, key: 'title' | 'description' | 'url'): string | undefined {
  const value = new RegExp(`<meta property="og:${key}" content="([^"]*)"`).exec(body)?.[1]
  return value?.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&').trim()
}

const readBookSummary: LocalFeedReader = async ({ fetch, args }) => {
  const url = typeof args.url === 'string' && workUrl(args.url)
  if (!url) throw new Error('Invalid Douban Read item URL')
  const response = await fetch(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Douban Read item returned HTTP ${response.status}`)
  const body = await response.text()
  const canonical = meta(body, 'url')
  const title = meta(body, 'title')
  const summary = meta(body, 'description')
  if (canonical !== url.href || !title || !summary) throw new Error('Invalid Douban Read item metadata')
  return [{ id: url.pathname, title, summary, url: url.href }]
}

const readDoubanItem: LocalFeedReader = async (context) => {
  const { args, page } = context
  const link = typeof args.url === 'string' ? URL.parse(args.url) : undefined
  const match = link && CHAPTER_PATH.exec(link.pathname)
  if (!link || !match) return readBookSummary(context)
  if (!page || link.origin !== DOUBAN_READ || link.username || link.password || link.search || link.hash) {
    throw new Error('Invalid Douban Read chapter URL')
  }
  const id = `${match[1]}:${match[2]}`
  const url = new URL(`${link.pathname.replace(/\/$/, '')}/`, DOUBAN_READ)
  await page.goto(url.href)
  const selector = '#ark-reader .article > .inner > .page > .bd'
  await page.wait({ selector })
  const entry = await page.evaluate(({ href, id, selector, limit }) => {
    const expected = new URL(href)
    const canonical = document.querySelector('meta[property="og:url"]')?.getAttribute('content')
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim()
    const body = document.querySelector('#ark-reader')
    if (location.origin !== expected.origin || location.pathname !== expected.pathname || canonical !== href
      || !title || !body || body.getClientRects().length === 0) {
      throw new Error('Douban Read did not open the selected public chapter reader')
    }
    const paragraphs = new Set<string>()
    let length = 0
    for (const block of document.querySelectorAll(selector)) {
      if (!(block instanceof HTMLElement)) continue
      const text = block.innerText.trim()
      if (!text || paragraphs.has(text)) continue
      const remaining = limit - length - (paragraphs.size ? 2 : 0)
      if (remaining <= 0) break
      paragraphs.add(text.slice(0, remaining))
      length += text.length + 2
    }
    const text = [...paragraphs].join('\n\n')
    if (!text) throw new Error('Douban Read chapter text is unavailable to guests')
    // The web reader can expose a sample or only the currently loaded pages.
    return { id, title, url: href, content: { format: 'text', text, truncated: true } }
  }, { href: url.href, id, selector, limit: MAX_PREVIEW_TEXT })
  return [entry]
}

/** Douban Read's account bookshelf, public search, and visible reading material. */
export const doubanReadFeed = defineFeedSource('豆瓣阅读', DOUBAN_READ, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', origin: BOOKSHELF, args: {},
    authCookies: { url: DOUBAN_READ, names: ['uaid'], verifyActor: verifyDoubanActor },
    read: readBookshelf,
  },
}, {
  loginUrl: BOOKSHELF,
  search: {
    flow: 'F5',
    command: {
      driver: 'local', browser: false, args: {}, parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '.{1,200}' }, read: searchBooks,
    },
  },
  detail: {
    input: 'url',
    command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, parameters: [{ name: 'url', required: true }],
      input: { kind: 'url', argument: 'url', pattern: 'https://read\\.douban\\.com/(?:(?:ebook|column|bundle)/[1-9][0-9]{0,14}|reader/column/[1-9][0-9]{0,14}/chapter/[1-9][0-9]{0,14})/?' },
      read: readDoubanItem,
    },
  },
})
