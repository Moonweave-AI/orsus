/** CoinDesk's publisher-ranked Most Read articles from the anonymous homepage. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.coindesk.com'
const home = `${origin}/`

const read: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('CoinDesk Most Read requires a browser')
  const items = await page.evaluate((expected) => {
    if (location.origin !== expected || !['/', '/index', '/en'].includes(location.pathname)) throw new Error('Unexpected CoinDesk homepage')
    if (document.title === 'Vercel Security Checkpoint') return null
    const module = document.querySelector('[data-homepage-module="most-read"]')
    if (module?.querySelector('h2')?.textContent.trim() !== 'Most Read') throw new Error('CoinDesk Most Read module unavailable')
    const cards = [...module.querySelectorAll('article')]
    if (!cards.length) throw new Error('CoinDesk Most Read list has no articles')
    const rows = new Map<string, { id: string; title: string; url: string; summary: string; publishedAt?: string }>()
    for (const [index, card] of cards.slice(0, 10).entries()) {
      const anchor = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].find(link => link.textContent.trim())
      const url = anchor && URL.parse(anchor.href, expected)
      const title = anchor?.textContent.trim().slice(0, 512)
      if (!url || url.origin !== expected || url.username || url.password || !title || rows.has(url.pathname)
        || !/^\/[a-z-]+\/\d{4}\/\d{2}\/\d{2}\/[a-z\d]+(?:-[a-z\d]+)+\/?$/.test(url.pathname)) {
        throw new Error('Invalid CoinDesk Most Read entry')
      }
      const stamp = card.querySelector('time[datetime]')?.getAttribute('datetime')
      const date = stamp ? Date.parse(stamp) : NaN
      rows.set(url.pathname, {
        id: url.pathname, title, url: expected + url.pathname, summary: `Most Read · #${index + 1}`,
        ...(Number.isFinite(date) && { publishedAt: new Date(date).toISOString() }),
      })
    }
    return [...rows.values()]
  }, origin)
  if (!items) throw new FeedPublicVerificationRequiredError()
  return items
}

/** The exact CoinDesk homepage Most Read list, in native article order. */
export const coinDeskMostReadFeed = defineFeedSource('CoinDesk', origin, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: home, args: {}, read },
}, { publicVerificationUrl: home })
