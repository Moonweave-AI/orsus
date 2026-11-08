/** Epic Games Store publisher announcements from its official public news page. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type FeedCommand } from '../../feed-descriptor.ts'

const EPIC = 'https://store.epicgames.com'
const NEWS = `${EPIC}/en-US/news`

const publisherUpdates: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', origin: NEWS,
  args: {}, parameters: [{ name: 'account', required: true }],
  input: { kind: 'account', argument: 'account', pattern: 'epic-games' }, networkOrigins: [EPIC],
  async read({ page, args }) {
    if (!page || args.account !== 'epic-games') throw new Error('Select the Epic Games publisher channel')
    const result = await page.evaluate((expected) => {
      if (location.origin !== expected || !/^\/(?:en-US\/)?news\/?$/.test(location.pathname)) {
        return { kind: 'wrong-page' } as const
      }
      if (/please complete a security check to continue/i.test(document.body.innerText || document.body.textContent || '')) {
        return { kind: 'verification' } as const
      }
      const path = /^\/(?:en-US\/)?(?:news|blog)\/([a-z0-9][a-z0-9-]{0,200})\/?$/
      const dateText = /^(?:January|February|March|April|May|June|July|August|September|October|November|December) [1-9][0-9]?, [0-9]{4}$/
      const articlePath = (link: HTMLAnchorElement) => {
        const url = new URL(link.href, location.href)
        const slug = url.origin === expected && !url.username && !url.password && !url.hash
          && (!url.search || (url.searchParams.size === 1 && url.searchParams.get('lang') === 'en-US'))
          ? path.exec(url.pathname)?.[1] : undefined
        return slug ? `/news/${slug}` : undefined
      }
      const publishedDate = (card: Element) => {
        const values = new Set<string>()
        for (const node of [card, ...card.querySelectorAll('*')]) {
          const declared = node.tagName === 'TIME' ? node.getAttribute('datetime') : null
          const plain = node.childElementCount === 0 ? node.textContent.replace(/\s+/g, ' ').trim() : undefined
          const value = declared && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(declared) ? declared
            : plain && dateText.test(plain) ? `${plain} UTC` : undefined
          if (!value) continue
          const date = Date.parse(value)
          if (Number.isFinite(date)) values.add(new Date(date).toISOString())
        }
        return values.size === 1 ? [...values][0] : undefined
      }
      const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
      const news = document.querySelector('main') ?? document.body
      for (const link of news.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        const article = articlePath(link)
        if (!article) continue
        const heading = link.querySelector('h1,h2,h3,h4')
        const title = (heading?.textContent ?? link.textContent).replace(/\s+/g, ' ').trim()
        if (!title || /^read more$/i.test(title) || title.length > 512) continue
        let card: Element | null = link
        let publishedAt: string | undefined
        while (card && card !== document.body) {
          const paths = new Set([...card.querySelectorAll<HTMLAnchorElement>('a[href]')].map(articlePath).filter(Boolean))
          if (paths.size > 1) break
          const date = publishedDate(card)
          if (date) {
            publishedAt = date
            break
          }
          card = card.parentElement
        }
        const url = expected + article
        items.set(article, { id: url, title, url, ...(publishedAt && { publishedAt }) })
      }
      return { kind: 'posts', items: [...items.values()] } as const
    }, EPIC)
    if (result.kind === 'verification') throw new FeedPublicVerificationRequiredError()
    if (result.kind !== 'posts') throw new Error('Epic Games opened a different publisher page')
    if (!result.items.length) throw new Error('Epic Games publisher announcements unavailable')
    return result.items
  },
}

/** The selected Epic Games Store news channel's posts; arbitrary publishers and account follow lists are unsupported. */
export const nov7EpicPublisherFeed = defineFeedSource('Epic Games Store', EPIC, {
  F5: publisherUpdates,
}, { publicVerificationUrl: NEWS })
