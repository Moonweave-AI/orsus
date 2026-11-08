/** Product Hunt's public all-time Shopping / E-Commerce product board. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../feed-descriptor.ts'

const ORIGIN = 'https://www.producthunt.com'
const TARGET = `${ORIGIN}/products?order=most_followed&parentTopic=shopping&period=all-time&topic=e-commerce`

const readStoreRanking: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Product Hunt E-Commerce ranking requires a browser page')
  await page.goto(TARGET)
  const result = await page.evaluate((target) => {
    if (document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running')
      || /^just a moment/i.test(document.title)) return { status: 'challenge' } as const

    const normalize = (value: string | null) => value?.replace(/\s+/g, ' ').trim() ?? ''
    const heading = [...document.querySelectorAll('h1')].find(node => normalize(node.textContent) === 'Best E-Commerce products on Product Hunt')
    const lead = [...document.querySelectorAll('h2')].find(node => normalize(node.textContent)
      === 'Discover the best E-Commerce products of all time as chosen by Product Hunt users.')
    const current = new URL(location.href)
    const expected = new URL(target)
    current.searchParams.sort()
    expected.searchParams.sort()
    if (current.href !== expected.href || !heading || !lead
      || !(heading.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      return { status: 'invalid' } as const
    }

    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    let lastRank = 0
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href*="/products/"]')) {
      if (!(lead.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
      const url = URL.parse(anchor.getAttribute('href') ?? '', current)
      const slug = url && /^\/products\/([a-z0-9][a-z0-9-]{0,119})\/?$/.exec(url.pathname)?.[1]
      const lines = (anchor.innerText || anchor.textContent || '').split(/\r?\n/).map(normalize).filter(Boolean)
      const label = /^(\d{1,2})\.\s*(.*)$/.exec(lines[0] ?? '')
      if (!url || url.origin !== current.origin || url.username || url.password || !slug || !label) continue
      const rank = Number(label[1])
      const name = label[2] || lines[1]
      if (rank !== lastRank + 1 || !name || name.length > 512) return { status: 'invalid' } as const
      lastRank = rank

      if (!items.has(slug)) {
        const caption = [label[2], ...lines.slice(1)].filter(Boolean).join(' ')
        items.set(slug, {
          id: slug, title: name, url: `${current.origin}/products/${slug}`,
          summary: `Product Hunt · E-Commerce all-time board #${rank} · ${caption}`,
        })
      }
      if (lastRank === 10) break
    }
    return lastRank === 10 ? { status: 'ok', items: [...items.values()] } as const : { status: 'invalid' } as const
  }, TARGET)
  if (result.status === 'challenge') throw new FeedPublicVerificationRequiredError()
  if (result.status !== 'ok') throw new Error('Product Hunt E-Commerce ranking unavailable')
  return result.items
}

/** Read the first page of the native all-time E-Commerce board in published rank order. */
export const productHuntStoreRanking = defineFeedSource('Product Hunt商店发现', ORIGIN, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readStoreRanking },
}, { publicVerificationUrl: `${ORIGIN}/topics/e-commerce` })
