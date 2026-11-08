/** Liepin's public browser-rendered keyword search. */
import { defineFeedSource, type FeedCommand } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.liepin.com'
const RESULT = /^\/job\/([1-9]\d{6,13})\.shtml$/
const PART_TIME = /^\/lptjob\/([1-9]\d{6,13})\/?$/
const HEADHUNTER = /^\/a\/([1-9]\d{6,13})\.shtml$/

const search: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '[^\\x00-\\x1f\\x7f]{1,100}' },
  async read({ page, args }) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (!page || !query) throw new Error('Missing Liepin keyword')
    const target = new URL('/zhaopin/', ORIGIN)
    target.searchParams.set('key', query)
    const limit = typeof args.limit === 'number' ? args.limit : 20
    await page.goto(target.href)
    const expires = Date.now() + 10_000
    do {
      const result = await page.evaluate(({ origin, query }) => {
        const current = new URL(location.href)
        if (current.origin !== origin || current.pathname !== '/zhaopin/' || current.searchParams.getAll('key').length !== 1
          || current.searchParams.get('key') !== query) return { status: 'wrong-query' as const }
        const searchBox = document.querySelector<HTMLInputElement>('input[placeholder="搜索职位、公司"]')
        if (searchBox?.value !== query) return { status: 'pending' as const }
        const main = document.querySelector('section.content-left-section')
        const links = Array.from(main?.querySelectorAll('.job-list-box a[data-nick="job-detail-job-info"][href]') ?? []).filter((anchor) => {
          const card = anchor.closest('.jobCardPcContainer')
          return card && !card.closest('[hidden], [aria-hidden="true"]') && getComputedStyle(card).display !== 'none'
        })
        if (links.length) return { status: 'results' as const, rows: links.slice(0, 40).map(anchor => ({
          href: anchor.getAttribute('href') ?? '',
          title: anchor.querySelector('.jobTitleBox [title]')?.textContent.trim() ?? '',
        })) }
        const empty = main?.querySelector('.ant-empty-description')?.textContent.trim()
        return empty === '非常抱歉！暂时没有合适的职位' ? { status: 'empty' as const } : { status: 'pending' as const }
      }, { origin: ORIGIN, query })
      if (result.status === 'wrong-query') throw new Error('Liepin returned a different search page')
      if (result.status === 'empty') return []
      if (result.status === 'results') {
        const items = new Map<string, { id: string; title: string; url: string }>()
        for (const { href, title } of result.rows) {
          const url = URL.parse(href, target)
          if (!url || url.origin !== ORIGIN || url.username || url.password || !title) continue
          const fullTime = RESULT.exec(url.pathname)?.[1]
          const partTime = PART_TIME.exec(url.pathname)?.[1]
          const headhunter = HEADHUNTER.exec(url.pathname)?.[1]
          const id = fullTime ?? (partTime ? `parttime:${partTime}` : undefined) ?? (headhunter ? `headhunter:${headhunter}` : undefined)
          if (id && !items.has(id)) items.set(id, { id, title, url: `${ORIGIN}${url.pathname}` })
          if (items.size >= limit) break
        }
        if (items.size === 0) throw new Error('Liepin did not return supported job results')
        return [...items.values()]
      }
      await page.wait({ time: 0.25 })
    } while (Date.now() < expires)
    throw new Error('Liepin search results did not become readable')
  },
}

/** Anonymous search for Liepin postings through the publisher's search page. */
export const liepinSearchFeed = defineFeedSource('猎聘', ORIGIN, {}, { search: { flow: 'F5', command: search } })
