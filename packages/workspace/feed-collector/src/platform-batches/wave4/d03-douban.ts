/** Publisher catalogs for selected Douban Read serials and authors. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const DOUBAN = 'https://read.douban.com'
const COLUMN_PATH = /^\/column\/([1-9]\d{0,14})\/?$/
const CHAPTER_PATH = /^\/j\/column_v2\/([1-9]\d{0,14})\/chapters$/
const AUTHOR_PATH = /^\/author\/([1-9]\d{0,14})(?:\/published)?\/?$/
const PUBLICATION_PATH = /^\/(ebook|column)\/([1-9]\d{0,14})\/$/
const CHAPTER_LIMIT = 12
const AUTHOR_WORK_LIMIT = 20

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

async function readChapterPage(url: URL, start: number, limit: number, referer: string, fetcher: typeof fetch) {
  const request = new URL(url)
  request.search = new URLSearchParams({ start: String(start), limit: String(limit) }).toString()
  const response = await fetcher(request, {
    headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json', 'x-requested-with': 'XMLHttpRequest', referer },
  })
  if (!response.ok) throw new Error(`Douban Read chapter catalog returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const total = payload?.total
  const list = payload?.list
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(list)
    || list.length !== Math.min(limit, Math.max(total - start, 0))) {
    throw new Error('Invalid Douban Read chapter page')
  }
  return { total, list }
}

async function readRecentChapters(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const column = CHAPTER_PATH.exec(url.pathname)?.[1]
  if (!column) throw new Error('Invalid Douban Read column')
  const referer = `${DOUBAN}/column/${column}/`
  const first = await readChapterPage(url, 0, 1, referer, fetcher)
  if (first.total === 0) return []
  const recent = first.total === 1 ? first : await readChapterPage(url, Math.max(0, first.total - CHAPTER_LIMIT),
    CHAPTER_LIMIT, referer, fetcher)
  if (recent.total !== first.total) throw new Error('Douban Read chapter catalog changed while collecting')
  const chapters = new Map<string, ParsedFeedItem>()
  for (const value of recent.list) {
    const chapter = record(value)
    if (chapter?.isWithdrawn === true || chapter?.isOnSale === false) continue
    const id = chapter?.id
    const title = typeof chapter?.title === 'string' ? chapter.title.trim() : ''
    const time = typeof chapter?.onSaleTime === 'string' ? Date.parse(chapter.onSaleTime) : NaN
    const link = record(chapter?.links)?.reader
    if (chapter?.isOnSale !== true || chapter.isWithdrawn !== false || typeof id !== 'string'
      || !/^[1-9]\d{0,14}$/.test(id) || !title || !Number.isFinite(time)
      || link !== `/reader/column/${column}/chapter/${id}/`) {
      throw new Error('Invalid Douban Read chapter identity')
    }
    const key = `${column}:${id}`
    if (!chapters.has(key)) {
      chapters.set(key, { id: key, title, url: new URL(link, DOUBAN).href, publishedAt: new Date(time).toISOString() })
    }
  }
  return [...chapters.values()].sort((left, right) => Date.parse(right.publishedAt ?? '') - Date.parse(left.publishedAt ?? ''))
}

async function readAuthorPublications(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'text/html' } })
  if (!response.ok) throw new Error(`Douban Read author page returned HTTP ${response.status}`)
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(await response.text(), { url: url.href })
  try {
    const { document } = window
    const canonical = document.querySelector('meta[property="og:url"]')?.getAttribute('content')
    const publications = document.querySelector('.published-items-pagebody .published-items')
    const count = publications?.querySelector('.hd .total-number')?.textContent.trim()
    const rows = publications?.querySelectorAll('.auhtor-published-items > li.item')
    if (canonical !== url.href || !count || !/^\d{1,9}$/.test(count)
      || (rows?.length ?? 0) > Number(count) || (Number(count) > 0 && !rows?.length)) {
      throw new Error('Invalid Douban Read author publications')
    }
    if (!rows?.length) return []
    const entries = new Map<string, ParsedFeedItem>()
    for (const row of Array.from(rows).slice(0, AUTHOR_WORK_LIMIT)) {
      const link = row.querySelector('.info > .title > a')
      const href = link?.getAttribute('href')
      const work = href ? URL.parse(href, DOUBAN) : undefined
      const match = work && PUBLICATION_PATH.exec(work.pathname)
      const title = link?.textContent.trim()
      const identity = row.querySelector('.author-reco[data-item-id]')
      if (!work || work.origin !== DOUBAN || work.username || work.password || !match?.[2] || !title
        || identity?.getAttribute('data-item-id') !== match[2]
        || identity.getAttribute('data-item-is-column') !== String(match[1] === 'column')) {
        throw new Error('Invalid Douban Read author work')
      }
      const id = match[2]
      if (!entries.has(id)) entries.set(id, { id, title, url: new URL(work.pathname, DOUBAN).href })
    }
    return [...entries.values()]
  } finally {
    window.close()
  }
}

/** Published chapters and works of a serial or author selected within Cantilune. */
export const doubanReadInputs: FeedInputAdapter = {
  input: 'url', flows: ['F2', 'F5'], format: 'json', fixedOrigin: DOUBAN, maxRequests: 2,
  resolve(input, flow) {
    const url = URL.parse(input)
    if (!url || url.origin !== DOUBAN || url.username || url.password) return undefined
    if (flow === 'F2') {
      const column = COLUMN_PATH.exec(url.pathname)?.[1]
      if (column) return new URL(`/j/column_v2/${column}/chapters`, DOUBAN)
    }
    if (flow === 'F5') {
      const author = AUTHOR_PATH.exec(url.pathname)?.[1]
      if (author) return new URL(`/author/${author}/published`, DOUBAN)
    }
  },
  readFixed(url, fetcher) {
    return AUTHOR_PATH.test(url.pathname) ? readAuthorPublications(url, fetcher) : readRecentChapters(url, fetcher)
  },
}
