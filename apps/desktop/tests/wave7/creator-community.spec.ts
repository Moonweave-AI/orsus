// @vitest-environment jsdom
/** Public Micro.blog book synopsis reads require the exact native ISBN. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { wave7CreatorCommunityFeeds } from '../../src/feed-sources/wave7/creator-community.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const command = wave7CreatorCommunityFeeds[0]?.detail?.command
if (command?.driver !== 'local') throw new Error('Missing book detail')
const url = 'https://micro.blog/books/9781639739134'
function fixture(isbn = '9781639739134', target = url, text = 'Actual native synopsis.') {
  const doc = new DOMParser().parseFromString(`<title>Native book</title><div class="books_show_meta"><a href="https://indiebookclub.biz/new?isbn=${isbn}">Book</a></div>
    <div class="books_description">${text}</div><div>Unrelated page text</div>`, 'text/html')
  const goto = vi.fn(async () => {
    vi.stubGlobal('document', doc)
    vi.stubGlobal('location', new URL(target))
  })
  return { page: feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) }), goto }
}

afterEach(() => vi.unstubAllGlobals())

describe('Micro.blog native book synopsis detail', () => {
  it('returns a summary with the bestseller chart ISBN identity and no full-book content', async () => {
    const { page, goto } = fixture()
    await expect(command.read({ page, args: { book: url }, fetch: vi.fn() })).resolves.toEqual([
      { id: 'book:9781639739134', title: 'Native book', url, summary: 'Actual native synopsis.' },
    ])
    expect(goto).toHaveBeenCalledWith(url)
    expect(command.authentication).toBe('anonymous')
  })

  it('rejects mismatched ISBN, redirected pages, missing synopsis, and unrelated or credentialed URLs', async () => {
    await expect(command.read({ page: fixture('9780593873358').page, args: { book: url }, fetch: vi.fn() }))
      .rejects.toThrow('Missing Micro.blog book identity or synopsis')
    await expect(command.read({ page: fixture(undefined, 'https://micro.blog/signin').page, args: { book: url }, fetch: vi.fn() }))
      .rejects.toThrow('Micro.blog opened a different book')
    await expect(command.read({ page: fixture(undefined, undefined, '').page, args: { book: url }, fetch: vi.fn() }))
      .rejects.toThrow('Missing Micro.blog book identity or synopsis')
    for (const book of ['https://evil.example/books/9781639739134', 'https://user@micro.blog/books/9781639739134', `${url}?other=1`]) {
      const { page, goto } = fixture()
      await expect(command.read({ page, args: { book }, fetch: vi.fn() })).rejects.toThrow('Select one Micro.blog book ISBN URL')
      expect(goto).not.toHaveBeenCalled()
    }
  })
})
