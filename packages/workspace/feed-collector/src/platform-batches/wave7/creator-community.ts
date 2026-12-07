/** Micro.blog's native Bookshelves fiction bestseller chart; social Discover remains curated. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://micro.blog'
const LIST = 'combined-print-and-e-book-fiction'
const ENDPOINT = `${ORIGIN}/posts/discover/books/bestsellers`
const ISBN = /^[0-9]{13}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function editionDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return undefined
  const stamp = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value ? value : undefined
}

function chart(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const info = record(payload?._microblog)
  const date = editionDate(info?.published_date)
  const feed = typeof payload?.feed_url === 'string' ? URL.parse(payload.feed_url) : null
  const items = payload?.items
  if (payload?.title !== 'Micro.blog - NYT Best Sellers' || info?.list !== LIST || !date
    || feed?.origin !== ORIGIN || feed.pathname !== '/posts/discover/books/bestsellers'
    || feed.searchParams.get('list') !== LIST || feed.username || feed.password || feed.port
    || !Array.isArray(items) || items.length === 0) throw new Error('Invalid Micro.blog fiction bestseller chart')
  const seen = new Set<string>()
  let previousRank = 0
  return items.map((value): ParsedFeedItem => {
    const book = record(value)
    const native = record(book?._microblog)
    const isbn = native?.isbn
    const rank = native?.rank
    const title = typeof book?.title === 'string' ? book.title.trim() : ''
    if (!native || typeof isbn !== 'string' || !ISBN.test(isbn) || book?.id !== isbn || !title || seen.has(isbn)
      || book.url !== `${ORIGIN}/books/${isbn}` || typeof rank !== 'number' || !Number.isSafeInteger(rank) || rank <= previousRank) {
      throw new Error('Invalid Micro.blog ranked book identity or order')
    }
    previousRank = rank
    seen.add(isbn)
    const author = typeof native.book_author === 'string' ? native.book_author.trim() : ''
    const synopsis = typeof book.content_text === 'string' ? book.content_text.trim() : ''
    const summary = [`Micro.blog · NYT Combined Print & E-Book Fiction · edition ${date} · #${rank}`, author, synopsis]
      .filter(Boolean).join('\n\n')
    return { id: `book:${isbn}`, title, url: `${ORIGIN}/books/${isbn}`, summary }
  })
}

/** Native default fiction chart in provider order, with its edition date rather than an inferred book publication date. */
export const wave7CreatorCommunityRoutes: readonly FeedRoute[] = [{
  sourceName: 'Micro.blog', flow: 'F4', url: `${ENDPOINT}?list=${LIST}`, userAgent: DEFAULT_USER_AGENT, parse: chart,
}]
