/** Public Micro.blog book synopses preserve the bestseller chart's ISBN identities. */
import { defineFeedSource, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://micro.blog'
const bookSynopsis: LocalFeedReader = async ({ page, args }) => {
  const target = typeof args.book === 'string' ? URL.parse(args.book) : null
  const isbn = target && /^\/books\/([0-9]{13})$/.exec(target.pathname)?.[1]
  if (!page || !target || target.origin !== ORIGIN || target.username || target.password
    || target.port || target.search || target.hash || !isbn) {
    throw new Error('Select one Micro.blog book ISBN URL')
  }
  await page.goto(target.href)
  return page.evaluate(({ origin, isbn }) => {
    if (location.origin !== origin || location.pathname !== `/books/${isbn}` || location.search || location.hash) {
      throw new Error('Micro.blog opened a different book')
    }
    const identity = [...document.querySelectorAll('.books_show_meta a[href]')].some((anchor) => {
      const link = URL.parse(anchor.getAttribute('href') ?? '', origin)
      return link?.origin === 'https://indiebookclub.biz' && link.pathname === '/new' && link.searchParams.get('isbn') === isbn
    })
    const title = document.title.trim()
    const synopsis = document.querySelector('.books_description')?.textContent.trim()
    if (!identity || !title || !synopsis) throw new Error('Missing Micro.blog book identity or synopsis')
    return [{ id: `book:${isbn}`, title, url: `${origin}/books/${isbn}`, summary: synopsis }]
  }, { origin: ORIGIN, isbn })
}

/** Book descriptions are native summaries; this reader does not fetch a book's full text. */
export const wave7CreatorCommunityFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Micro.blog', ORIGIN, {}, {
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [ORIGIN],
    input: { kind: 'url', argument: 'book', pattern: 'https://micro\\.blog/books/[0-9]{13}' },
    parameters: [{ name: 'book', required: true }], read: bookSynopsis,
  } },
})]
