/** Steam's rendered public store recommendations. */
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'

const steamStore = 'https://store.steampowered.com'
const recommendationsPage = `${steamStore}/?l=english`
const steamApp = /^\/app\/([1-9]\d{0,9})(?:\/[^/]+)?\/?$/

const readRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Steam recommendations require a browser page')
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await page.evaluate((origin) => {
      if (location.origin !== origin || location.pathname !== '/') return null
      const carousel = document.querySelector('#home_maincap_v7 .carousel_items[aria-labelledby="home_featured_and_recommended"]')
      const heading = document.getElementById('home_featured_and_recommended')
      if (!carousel || heading?.textContent.trim() !== 'Featured & Recommended') return null
      return Array.from(carousel.querySelectorAll<HTMLAnchorElement>('a[data-ds-appid]')).map(link => ({
        id: link.getAttribute('data-ds-appid'),
        href: link.href,
        title: link.querySelector('.app_name, .title, .app-name')?.textContent.trim(),
      }))
    }, steamStore)
    if (result?.length) {
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const row of result) {
        const url = URL.parse(row.href)
        if (!row.id || !row.title || url?.origin !== steamStore || url.username || url.password
          || steamApp.exec(url.pathname)?.[1] !== row.id) continue
        if (!items.has(row.id)) items.set(row.id, { id: row.id, title: row.title, url: `${steamStore}/app/${row.id}` })
      }
      if (items.size) return [...items.values()]
    }
    await page.sleep(0.4)
  }
  throw new Error('Steam Featured & Recommended games are unavailable')
}

/** The Steam Store Featured & Recommended carousel in an anonymous session. */
export const steamRecommendations: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: recommendationsPage,
  networkOrigins: [steamStore], maxRequests: 1, read: readRecommendations,
}
