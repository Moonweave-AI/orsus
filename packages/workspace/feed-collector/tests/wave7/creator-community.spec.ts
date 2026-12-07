/** Native Micro.blog chart order, book identity, and retained summary coverage. */
import { describe, expect, it } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { feedCatalog } from '../../src/catalog.ts'
import { FeedCollection } from '../../src/collection.ts'
import { wave7CreatorCommunityRoutes } from '../../src/platform-batches/wave7/creator-community.ts'
import type { FeedSourceId } from '../../src/types.ts'

const route = wave7CreatorCommunityRoutes[0]
if (!route?.parse) throw new Error('Missing Micro.blog chart parser')
const parse = route.parse
const list = 'combined-print-and-e-book-fiction'
const books = [
  { id: '9781639739134', title: 'First book', url: 'https://micro.blog/books/9781639739134', content_text: 'First native synopsis.',
    _microblog: { isbn: '9781639739134', rank: 1, book_author: 'First Author' } },
  { id: '9780593873358', title: 'Second book', url: 'https://micro.blog/books/9780593873358', content_text: 'Second native synopsis.',
    _microblog: { isbn: '9780593873358', rank: 2, book_author: 'Second Author' } },
]
function payload(items: unknown[] = books, metadata = { list, published_date: '2026-11-15' }) {
  return JSON.stringify({ title: 'Micro.blog - NYT Best Sellers', feed_url: `https://micro.blog/posts/discover/books/bestsellers?list=${list}`,
    _microblog: metadata, items })
}

describe('Micro.blog native Bookshelves fiction bestsellers', () => {
  it('keeps native rank order and labels the supplied future edition date without inventing publication times', () => {
    const items = parse(payload())
    expect(route.url).toBe(`https://micro.blog/posts/discover/books/bestsellers?list=${list}`)
    expect(items.map(item => item.id)).toEqual(['book:9781639739134', 'book:9780593873358'])
    expect(items.every(item => item.publishedAt === undefined && item.content === undefined)).toBe(true)
    expect(items[0]?.summary).toBe('Micro.blog · NYT Combined Print & E-Book Fiction · edition 2026-11-15 · #1\n\nFirst Author\n\nFirst native synopsis.')
  })

  it('rejects empty, different-list, malformed, reordered, duplicate, and mismatched-ISBN responses', () => {
    expect(() => parse(payload([]))).toThrow('Invalid Micro.blog fiction bestseller chart')
    expect(() => parse(payload(books, { list: 'hardcover-nonfiction', published_date: '2026-11-15' }))).toThrow('Invalid Micro.blog fiction bestseller chart')
    expect(() => parse(payload(books, { list, published_date: '2026-02-30' }))).toThrow('Invalid Micro.blog fiction bestseller chart')
    expect(() => parse(payload([...books].reverse()))).toThrow('Invalid Micro.blog ranked book identity or order')
    expect(() => parse(payload([books[0], books[0]]))).toThrow('Invalid Micro.blog ranked book identity or order')
    expect(() => parse(payload([{ ...books[0], url: 'https://micro.blog/books/9780593873358' }]))).toThrow('Invalid Micro.blog ranked book identity or order')
    expect(() => parse('{}')).toThrow('Invalid Micro.blog fiction bestseller chart')
  })

  it('retains the same ISBN entity for collected search and summary-only reading', () => {
    const source = feedCatalog.find(source => source.name === 'Micro.blog')
    if (!source) throw new Error('Missing source')
    const sourceId = brandString<FeedSourceId>(source.id)
    const collection = new FeedCollection(64 * 1024)
    const projected = collection.retain(sourceId, 'F4', undefined, { status: 'ok', fetchedAt: '2026-11-07T12:00:00Z', items: [...parse(payload())] })
    const search = collection.search({ source: sourceId, flow: 'F4', mode: 'collected', query: 'First book' })
    if (search.status !== 'ok' || !search.items[0]) throw new Error('Missing retained book')
    const read = collection.readItem(search.items[0].ref)
    expect(read.status === 'ok' && read.hit.item.id).toBe(projected.items[0]?.id)
    expect(read.status === 'ok' && read.content.kind).toBe('summary')
    expect({ chartItems: projected.items.map(({ ref: _ref, ...item }) => item),
      search: search.items.map(hit => ({ id: hit.item.id, title: hit.item.title })),
      read: read.status === 'ok' ? { id: read.hit.item.id, content: read.content } : read,
    }).toMatchSnapshot()
  })
})
