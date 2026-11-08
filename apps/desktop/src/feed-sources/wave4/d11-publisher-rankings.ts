/** Rankings displayed by public news pages in the Desktop browser. */
import { setTimeout as delay } from 'node:timers/promises'
import { defineFeedSource, FeedPublicVerificationRequiredError, type FeedSourceOptions, type LocalFeedReader } from '../../feed-descriptor.ts'

interface Ranking {
  readonly name: string
  readonly origin: string
  readonly page: string
  readonly heading: string
  readonly label: string
  readonly sections: string
  readonly headings: string
  readonly links: string
  readonly article: string
  readonly max: number
  readonly rank?: 'cnbc' | 'wsj'
  readonly period?: string
}

const rankings: readonly Ranking[] = [
  {
    name: 'CNBC', origin: 'https://www.cnbc.com', page: '/', heading: 'Trending Now', label: 'Trending Now',
    sections: '.TrendingNow-container', headings: 'h2.TrendingNow-heading', links: '.TrendingNowItem-storyItem a.TrendingNowItem-title[href]',
    article: '^/\\d{4}/\\d{2}/\\d{2}/[a-z0-9-]+\\.html$', max: 5, rank: 'cnbc',
  },
  {
    name: 'Science Magazine', origin: 'https://www.science.org', page: '/news', heading: 'most read', label: 'Most Read · Past Month',
    sections: 'div.row', headings: ':scope > div.col-12 > h2 > span', links: '.multi-search--numbered .card--numeric h3 a[href]',
    article: '^/content/article/[a-z0-9-]+$', max: 8, period: 'Our most popular articles from the past month',
  },
  {
    name: 'The Wall Street Journal', origin: 'https://www.wsj.com', page: '/', heading: 'Most Popular', label: 'Most Popular · Opinion',
    sections: '[data-layout-type="most-popular-opinion"]', headings: 'h2, h3', links: 'a[data-testid="flexcard-headline"][href]',
    article: '^/opinion/[a-z0-9-]+-[a-f0-9]{8}$', max: 5, rank: 'wsj',
  },
]

function readRank(ranking: Ranking): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Publisher ranking requires its platform browser')
    if (ranking.rank === 'wsj') await openJournalPage(page, ranking.origin + ranking.page)
    for (let attempt = 0; attempt < 6; attempt++) {
      const result = await page.evaluate((spec) => {
        if (spec.rank === 'wsj' && location.href === 'about:blank') return { kind: 'missing' } as const
        if (location.origin !== spec.origin || location.pathname !== spec.page) throw new Error('Unexpected ranking page')
        const sections = [...document.querySelectorAll(spec.sections)].filter(section => [...section.querySelectorAll(spec.headings)]
          .some(heading => heading.textContent.trim() === spec.heading))
        if (!sections.length) return { kind: document.getElementById('cmsg') || /^(?:Just a moment|Attention Required)/i.test(document.title)
          ? 'verification' : 'missing' } as const
        const section = sections.length === 1 ? sections[0] : undefined
        const period = section?.querySelector('h2 i.section-info')
        if (!section || (spec.period && (period?.getAttribute('data-original-title') || period?.getAttribute('title')) !== spec.period)) {
          throw new Error('Invalid publisher ranking section')
        }
        const links = [...section.querySelectorAll(spec.links)]
        if (!links.length || links.length > spec.max) throw new Error('Invalid publisher ranking list')
        const synopses = new Map<string, string>()
        if (spec.rank === 'wsj') {
          for (const excerpt of document.querySelectorAll('a[href] p[data-testid="flexcard-text"]')) {
            const href = excerpt.closest('a')?.getAttribute('href')
            const article = href ? URL.parse(href, spec.origin) : null
            const summary = excerpt.textContent.trim()
            if (article?.origin === spec.origin && !article.username && !article.password && summary
              && !excerpt.closest('[hidden], [aria-hidden="true"]')) {
              synopses.set(article.pathname, summary)
            }
          }
        }
        const pattern = new RegExp(spec.article)
        const seen = new Set<string>()
        return { kind: 'items', items: links.map((anchor, index) => {
          const title = anchor.textContent.trim()
          const href = anchor.getAttribute('href')
          const url = href && URL.parse(href, spec.origin)
          const position = String(index + 1)
          if (!url || url.origin !== spec.origin || url.username || url.password || !pattern.test(url.pathname)
            || !title || title.length > 512 || seen.has(url.pathname)
            || (spec.rank === 'cnbc' && anchor.closest('li')?.querySelector('.TrendingNowItem-number')?.textContent.trim() !== position)
            || (spec.rank === 'wsj' && url.searchParams.get('mod') !== `opinion_trendingnow_article_pos${position}`)) {
            throw new Error('Invalid publisher ranking article')
          }
          seen.add(url.pathname)
          const canonical = url.origin + url.pathname
          const synopsis = synopses.get(url.pathname)
          const rank = `${spec.label} · #${position}`
          return { id: canonical, url: canonical, title, summary: synopsis ? `${rank}\n${synopsis}` : rank }
        }) } as const
      }, ranking)
      if (result.kind === 'items') return result.items
      if (attempt < 5) await delay(1_500)
      else if (result.kind === 'verification') throw new FeedPublicVerificationRequiredError()
    }
    throw new Error('Publisher ranking is unavailable')
  }
}

function openJournalPage(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, url: string): Promise<void> {
  // The ranking is visible before third-party requests allow the document load event to settle.
  return page.evaluate((target) => {
    if (location.href !== target) setTimeout(() => { location.assign(target) }, 0)
  }, url)
}

function publisherDetail(ranking: Ranking): NonNullable<FeedSourceOptions['detail']> {
  const pattern = new RegExp(ranking.article)
  const read: LocalFeedReader = async ({ page, args }) => {
    const url = typeof args.url === 'string' && URL.parse(args.url)
    if (!page || !url || url.origin !== ranking.origin || url.search || url.hash
      || url.username || url.password || !pattern.test(url.pathname)) {
      throw new Error('Invalid publisher article URL')
    }
    if (ranking.rank === 'wsj') await openJournalPage(page, url.href)
    else await page.goto(url.href)
    const attempts = ranking.rank === 'wsj' ? 6 : 1
    for (let attempt = 0; attempt < attempts; attempt++) {
      const item = await page.evaluate((expected) => {
        const target = new URL(expected)
        if (location.origin !== target.origin || location.pathname !== target.pathname || document.readyState === 'loading') return null
        if (document.getElementById('cmsg') || /^(?:Just a moment|Attention Required)/i.test(document.title)) return null
        const meta = (name: string) => document.querySelector(`meta[property="og:${name}"]`)?.getAttribute('content')?.trim()
        const identity = meta('url')
        if (!identity && (!document.title || document.title === 'wsj.com')) return null
        if (identity !== expected || meta('type') !== 'article') return undefined
        const title = meta('title')
        const summary = meta('description')
        return title && summary ? { id: expected, url: expected, title, summary } : undefined
      }, url.href)
      if (item) return [item]
      if (item === undefined) break
      if (attempt < attempts - 1) await delay(1_500)
    }
    return []
  }
  return { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read,
    input: { kind: 'url', argument: 'url', pattern: ranking.origin.replaceAll('.', '\\.') + ranking.article.slice(1, -1) },
    parameters: [{ name: 'url', required: true }],
  } }
}

/** Collect native publisher ranks and open matching public story synopses. */
export const publisherRankingFeeds = rankings.map((ranking) => {
  const page = ranking.origin + ranking.page
  return defineFeedSource(ranking.name, ranking.origin, {
    F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {},
      ...(ranking.rank !== 'wsj' && { origin: page }), read: readRank(ranking) },
  }, { publicVerificationUrl: page, detail: publisherDetail(ranking) })
})
