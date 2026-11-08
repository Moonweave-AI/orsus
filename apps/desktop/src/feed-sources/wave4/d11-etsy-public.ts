/** Etsy's public Bestsellers feature and a selected shop's most recent listings. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.etsy.com'
const bestsellers = '/featured/bestsellers'
const shopPattern = 'https://www\\.etsy\\.com/shop/([A-Za-z0-9_]{2,80})/?'

function captureListings({ origin: expected, path, shop }: { origin: string; path: string; shop?: string }) {
  const matches = (url: URL | null) => url?.origin === expected && !url.username && !url.password
    && url.pathname.replace(/\/$/, '').toLowerCase() === path.toLowerCase()
  const actual = new URL(location.href)
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
  if (!matches(actual) || !canonical || !matches(URL.parse(canonical))) throw new Error('Etsy opened another listing collection')
  let section: Element | null | undefined
  let summary: string
  if (shop) {
    const items = document.querySelector('#sh-wider-items')
    const sort = items?.querySelector('[role="menuitemradio"][data-sort-param="date_desc"][aria-checked="true"]')
    if (!sort || actual.searchParams.get('sort_order') !== 'date_desc') throw new Error('Etsy did not apply the shop’s Most Recent sort')
    section = items
    summary = `${shop} · Most Recent`
  } else {
    if (document.querySelector('main h1')?.textContent.trim() !== 'Bestsellers') throw new Error('Etsy Bestsellers feature unavailable')
    const heading = [...document.querySelectorAll('main .finds-content--collage > h2')]
      .find(node => node.textContent.trim() === 'Bestseller badge-worthy')
    section = heading?.nextElementSibling
    const region = document.body.getAttribute('data-region')
    if (!region || !/^[A-Z]{2}$/.test(region)) throw new Error('Etsy Bestsellers region unavailable')
    summary = `Bestseller badge-worthy · ${region}`
  }
  if (!section) throw new Error('Etsy did not show the selected listing collection')
  const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (const link of section.querySelectorAll<HTMLAnchorElement>('a[data-listing-id][data-listing-link][href]')) {
    const url = URL.parse(link.href)
    const id = url && /^\/listing\/([1-9][0-9]{4,19})(?:\/[A-Za-z0-9%_-]{1,240})?\/?$/.exec(url.pathname)?.[1]
    const title = link.getAttribute('title')?.trim()
    if (!id || url.origin !== expected || url.username || url.password
      || id !== link.getAttribute('data-listing-id') || !title || rows.has(id)) continue
    rows.set(id, { id, title, url: `${expected}${url.pathname}`, summary })
    if (rows.size === 20) break
  }
  if (!rows.size) throw new Error('Etsy did not return recognizable listings')
  return [...rows.values()]
}

/** Read editorial candidates without treating the feature heading as a sales badge.
 * @param context - Guarded provider browser operation.
 * @returns Unverified first-page feature listings for subsequent exact-item checks.
 */
export const readEtsyBestsellerCandidates: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Etsy Bestsellers requires the platform browser')
  await page.goto(`${origin}${bestsellers}`)
  return page.evaluate(captureListings, { origin, path: bestsellers })
}

const readShop: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.shop === 'string' ? args.shop : ''
  const shop = new RegExp(`^${shopPattern}$`).exec(input)?.[1]
  if (!page || !shop) throw new Error('Select a public Etsy shop')
  const path = `/shop/${shop}`
  await page.goto(`${origin}${path}?sort_order=date_desc`)
  return page.evaluate(captureListings, { origin, path, shop })
}

/** Collect listings in the native Etsy feature and selected storefronts. */
export const etsyPublicFeeds = defineFeedSource('Etsy', origin, {
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'shop', pattern: shopPattern },
    parameters: [{ name: 'shop', required: true }], read: readShop,
  },
})
