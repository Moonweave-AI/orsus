/** Product Hunt's published daily launch ranking in Pacific time. */
import type { LocalFeedReader } from '../feed-descriptor.ts'

const ORIGIN = 'https://www.producthunt.com'
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: 'long', day: 'numeric',
})
const MONTH_FORMAT = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric' })

/** Read the ranked launches from today's featured daily leaderboard. */
export const readProductHuntDailyRank: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Product Hunt daily ranking requires a browser page')
  const now = new Date()
  const parts = DAY_FORMAT.formatToParts(now)
  const year = parts.find(part => part.type === 'year')?.value
  const day = parts.find(part => part.type === 'day')?.value
  if (!year || !day) throw new Error('Product Hunt daily ranking date is unavailable')
  const month = MONTH_FORMAT.format(now)
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const target = `${ORIGIN}/leaderboard/daily/${year}/${month}/${day}`
  await page.goto(target)
  return page.evaluate(({ target, date, heading, limit }) => {
    const normalize = (value: string | null) => value?.replace(/\s+/g, ' ').trim() ?? ''
    const title = [...document.querySelectorAll('h1')].find(node => normalize(node.textContent) === heading)
    const current = new URL(location.href)
    const unavailable = 'Product Hunt daily ranking unavailable'
    if (current.origin + current.pathname !== target || current.search || !title) throw new Error(unavailable)

    const items = new Map<string, { id: string; title: string; url: string; publishedAt: string; summary: string }>()
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href*="/products/"]')) {
      if (!(title.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
      const url = URL.parse(anchor.getAttribute('href') ?? '', target)
      const slug = url && /^\/products\/([a-z0-9][a-z0-9-]{0,119})\/?$/.exec(url.pathname)?.[1]
      const ranked = /^([1-9]\d{0,2})\.\s*(\S.{0,159})$/.exec(normalize(anchor.textContent))
      const rankedTitle = ranked?.[2]
      const rank = ranked?.[1]
      if (!url || url.origin !== current.origin || url.username || url.password || !slug || !rankedTitle || items.has(slug)) continue
      if (Number(rank) !== items.size + 1) throw new Error(unavailable)
      items.set(slug, {
        id: `${date}:${slug}`, title: rankedTitle, url: `${current.origin}/products/${slug}`, publishedAt: date,
        summary: `Product Hunt · Daily Featured #${rank} · ${date} Pacific time`,
      })
      if (items.size >= limit) break
    }
    if (!items.size) throw new Error(unavailable)
    return [...items.values()]
  }, { target, date, heading: `Best of Product Hunt ${DAY_FORMAT.format(now)}`, limit: typeof args.limit === 'number' ? args.limit : 20 })
}
