/** Read the anonymous InfoQ China weekly Hot Articles page. */
import { setTimeout as delay } from 'node:timers/promises'
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const INFOQ = 'https://www.infoq.cn'
const WEEKLY = `${INFOQ}/hotlist?tag=day`

const readInfoqWeekly: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('InfoQ 热点 requires the Desktop browser')
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await page.evaluate(({ origin, target }) => {
      if (location.href !== target) throw new Error('InfoQ opened another list')
      const section = document.querySelector('.layout-section.hot-section')
      const title = section?.querySelector('.layout-section-title')?.textContent.trim()
      const period = section?.querySelector('.date-tab .selected')?.textContent.replace(/\s/g, '')
      if (!section || title !== '热点' || period !== '7天') return []
      const cards = [...section.querySelectorAll('.article-list > .list > .article-item')]
      if (cards.length < 2 || cards.length > 30) return []
      const seen = new Set<string>()
      return cards.map((card, index) => {
        const anchor = card.querySelector('a.com-article-title[href]')
        const title = anchor?.textContent.trim()
        const href = anchor?.getAttribute('href')
        const url = href && URL.parse(href, target)
        const match = url && /^\/(?:article|news)\/([a-zA-Z0-9]{16,40})\/?$/.exec(url.pathname)
        const id = match?.[1]
        if (!url || url.origin !== origin || url.username || url.password || !id || !title || title.length > 512 || seen.has(id)) {
          throw new Error('Invalid InfoQ 热点 article')
        }
        seen.add(id)
        return { id, title, url: `${origin}${url.pathname.replace(/\/$/, '')}`, summary: `热点 · 7 天 · #${index + 1}` }
      })
    }, { origin: INFOQ, target: WEEKLY })
    if (result.length) return result
    if (attempt < 3) await delay(1700)
  }
  throw new Error('InfoQ 7 天热点 list is unavailable')
}

/** Collect the publisher's current weekly Hot Articles in its native order. */
export const infoqPopularFeed = defineFeedSource('InfoQ中国', INFOQ, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: WEEKLY, read: readInfoqWeekly },
})
