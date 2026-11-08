/** Native SHEIN account, bestseller and storefront lists. */
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://us.shein.com'
const LOGIN = `${ORIGIN}/user/auth/login`
const PERSONAL = '/user/index'
const PERSONAL_RECOMMENDATIONS = '[data-component-type="cccxRecommendFlow"][data-component-name="PRODUCT_RECOMMEND_COMPONENT_1"][data-poskey="GeneralSimilarEdge"][role="region"]'
const BEST_SELLERS = '/NewResult/Best-Sellers-sc-0295388051.html'
const STORE = '/store/home'
const FOLLOWING = '/store/following'
const LISTS = [
  { path: '/user/wishlist', root: '.j-wish-list', nav: 'Wish List', kind: 'wishlist' },
  { path: '/user/recently_view', root: '.j-recently-view', nav: 'Recently Viewed', kind: 'recently-viewed' },
] as const
const PER_LIST_LIMIT = 15
const FOLLOWED_UPDATE_ITEMS_PER_SECTION = 2

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : undefined
}

const verifyActor: FeedActorVerifier = async (fetcher) => {
  const response = await fetcher(`${ORIGIN}/`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`SHEIN account page returned HTTP ${response.status}`)
  const html = await response.text()
  const payload = /window\.gbRawData\s*=\s*(\{[^\r\n]+\})\s*\r?\n\s*document\.dispatchEvent\(new Event\("SRenderInitialPropsLoaded"\)\);/
    .exec(html)?.[1]
  if (!payload) throw new Error('SHEIN account state unavailable')
  const state = record(record(JSON.parse(payload))?.bsLibsEnvs)
  if (state?.SiteUID !== 'us' || state.forceHttp !== ORIGIN) throw new Error('Unexpected SHEIN account state')
  if (state.isLogin === false) throw new FeedAuthRequiredError()
  if (state.isLogin !== true || typeof state.memberId !== 'string' || !/^[1-9]\d{0,19}$/.test(state.memberId)) {
    throw new Error('SHEIN account identity unavailable')
  }
  return state.memberId
}

const personalRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('SHEIN Personal Center recommendations require an account browser')
  const locationState = await page.evaluate(({ origin, path }) => {
    if (location.origin !== origin) return 'invalid'
    if (location.pathname === '/user/auth/login') return 'signed-out'
    return location.pathname === path && !location.search && !location.hash ? 'personal' : 'invalid'
  }, { origin: ORIGIN, path: PERSONAL })
  if (locationState === 'signed-out') throw new FeedAuthRequiredError()
  if (locationState !== 'personal') throw new Error('Unexpected SHEIN Personal Center page')
  const selector = `${PERSONAL_RECOMMENDATIONS} [role="list"] a[href*="-p-"]`
  await page.evaluate(panel => document.querySelector(panel)?.scrollIntoView({ block: 'start' }), PERSONAL_RECOMMENDATIONS)
  await page.wait({ selector })
  return page.evaluate(({ origin, path, panel, selector, limit }) => {
    if (location.origin !== origin || location.pathname !== path || location.search || location.hash
      || document.querySelectorAll(panel).length !== 1) throw new Error('SHEIN Personal Center recommendations were unavailable')
    const rows = new Map<string, { id: string; title: string; url: string }>()
    for (const link of document.querySelectorAll<HTMLAnchorElement>(selector)) {
      const url = URL.parse(link.href)
      const id = url?.origin === origin && !url.username && !url.password
        && /-p-([1-9]\d{0,19})(?:-cat-[1-9]\d*)?\.html$/.exec(url.pathname)?.[1]
      const title = (link.getAttribute('aria-label') || link.getAttribute('title')
        || link.querySelector('img[alt]')?.getAttribute('alt') || link.textContent).trim()
      if (!url || !id || !title || rows.has(id)) continue
      rows.set(id, { id, title, url: `${origin}${url.pathname}` })
      if (rows.size === limit) break
    }
    if (!rows.size) throw new Error('SHEIN did not display Personal Center recommendation products')
    return [...rows.values()]
  }, { origin: ORIGIN, path: PERSONAL, panel: PERSONAL_RECOMMENDATIONS, selector, limit: PER_LIST_LIMIT })
}

const following: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('SHEIN followed stores require an account browser')
  const actor = await verifyActor(sessionFetch, ORIGIN)
  const selector = 'a[href*="/store/home"][href*="store_code="]'
  await page.wait({ selector })
  const roster = await page.evaluate(({ origin, path, store, selector }) => {
    if (location.origin !== origin || location.pathname !== path || location.search || location.hash) {
      throw new Error('Unexpected SHEIN following page')
    }
    const content = document.querySelector('main, [role="main"]')
    const headings = content?.querySelectorAll('h1,h2,[role="heading"]')
    if (!content || headings?.length !== 1 || headings[0]?.textContent.trim() !== 'Following') {
      throw new Error('SHEIN followed stores were unavailable')
    }
    const stores = new Map<string, { id: string; title: string }>()
    for (const link of content.querySelectorAll<HTMLAnchorElement>(selector)) {
      const url = URL.parse(link.href)
      const codes = url?.searchParams.getAll('store_code')
      const id = codes?.length === 1 ? codes[0] : undefined
      const title = (link.getAttribute('aria-label') || link.getAttribute('title') || link.textContent).trim()
      if (!url || url.origin !== origin || url.username || url.password || url.pathname !== store
        || !id || !/^[1-9]\d{0,19}$/.test(id) || !title || stores.has(id)) continue
      stores.set(id, { id, title })
    }
    if (!stores.size) throw new Error('SHEIN did not display followed stores')
    return [...stores.values()]
  }, { origin: ORIGIN, path: FOLLOWING, store: STORE, selector })
  const updates = []
  for (const store of roster) {
    let rows: Awaited<ReturnType<typeof readStorefront>>
    try {
      rows = await readStorefront(page, store.id, FOLLOWED_UPDATE_ITEMS_PER_SECTION)
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) throw error
      continue
    }
    updates.push(rows.map(row => ({
      ...row, id: `store:${store.id}:${row.id}`,
      summary: `${store.title} · ${row.summary ?? 'New Arrivals'}`,
    })))
  }
  await page.goto(`${ORIGIN}/`)
  if (await verifyActor(sessionFetch, ORIGIN) !== actor) throw new FeedAuthRequiredError()
  const products = []
  for (let offset = 0; offset < FOLLOWED_UPDATE_ITEMS_PER_SECTION * 2; offset++) {
    for (const store of updates) {
      const product = store[offset]
      if (product) products.push(product)
    }
  }
  if (!products.length) throw new Error('SHEIN followed stores did not return verified updates')
  return products
}

const bestSellers: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('SHEIN Best Sellers requires a browser')
  await page.wait({ selector: 'a[href*="-p-"]' })
  return page.evaluate(({ origin, path, limit }) => {
    if (location.origin !== origin || location.pathname !== path || location.search || location.hash
      || ![...document.querySelectorAll('h2')].some(heading => heading.textContent.trim() === 'Product list')) {
      throw new Error('Unexpected SHEIN Best Sellers page')
    }
    function product(link: HTMLAnchorElement) {
      const url = URL.parse(link.href)
      if (!url || url.origin !== origin || url.username || url.password) return
      const id = /-p-([1-9]\d{0,19})(?:-cat-[1-9]\d*)?\.html$/.exec(url.pathname)?.[1]
      if (id) return { id, url: `${origin}${url.pathname}` }
    }
    const selector = 'a[href*="-p-"]'
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const link of document.querySelectorAll<HTMLAnchorElement>(selector)) {
      const target = product(link)
      const title = (link.getAttribute('aria-label') || link.getAttribute('title')
        || link.querySelector('img[alt]')?.getAttribute('alt') || link.textContent).trim()
      if (!target || !title || items.has(target.id)) continue
      for (let card = link.parentElement, depth = 0; card && depth < 5; card = card.parentElement, depth++) {
        const linked = new Set([...card.querySelectorAll<HTMLAnchorElement>(selector)].map(product).map(item => item?.id))
        if (linked.size !== 1 || !linked.has(target.id)) break
        const labels = [...card.querySelectorAll('span,div')].map(label => label.textContent.replace(/\s+/g, ' ').trim())
        const rank = labels.find(label => /^#[1-9]\d{0,2} Bestseller$/.test(label))
        const category = labels.find(label => /^in .{1,120}$/.test(label))
        if (!rank || !category) continue
        items.set(target.id, { ...target, title, summary: `${rank} ${category}` })
        break
      }
      if (items.size === limit) break
    }
    if (!items.size) throw new Error('SHEIN did not display ranked Best Sellers items')
    return [...items.values()]
  }, { origin: ORIGIN, path: BEST_SELLERS, limit: PER_LIST_LIMIT })
}

async function readStorefront(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, storeCode: string, limit: number) {
  await page.goto(`${ORIGIN}${STORE}?store_code=${storeCode}&tab=home`)
  const path = await page.evaluate(origin => location.origin === origin ? location.pathname : null, ORIGIN)
  if (path === '/user/auth/login') throw new FeedAuthRequiredError()
  if (path !== STORE) throw new Error('Unexpected SHEIN storefront')
  await page.wait({ selector: 'a[href*="-p-"]' })
  return page.evaluate(({ origin, path, storeCode, limit }) => {
    const url = new URL(location.href)
    const codes = url.searchParams.getAll('store_code')
    if (url.origin !== origin || url.pathname !== path || codes.length !== 1 || codes[0] !== storeCode
      || url.searchParams.get('tab') !== 'home' || !/\S+ \| SHEIN USA$/.test(document.title)
      || /^Women's & Men's Clothing/.test(document.title)) throw new Error('Unexpected SHEIN storefront')
    const headings = 'h1,h2,h3,[role="heading"]'
    const selector = 'a[href*="-p-"]'
    const rows: { id: string; title: string; url: string; summary?: string }[] = []
    for (const labelText of ['New Arrivals', 'All Discount']) {
      const promotion = labelText === 'All Discount'
      const labels = [...document.querySelectorAll(headings)].filter(heading => heading.textContent.trim() === labelText)
      if (labels.length !== 1) continue
      const label = labels[0]
      let shelf = promotion ? label?.closest('.ccc-store_discount') : label?.parentElement
      for (let depth = 0; shelf && depth < 4; depth++, shelf = shelf.parentElement) {
        if ([...shelf.querySelectorAll(headings)].some(heading => heading !== label && !heading.closest(selector))) break
        const products = new Map<string, typeof rows[number]>()
        for (const link of shelf.querySelectorAll<HTMLAnchorElement>(selector)) {
          const target = URL.parse(link.href)
          const sku = target?.origin === origin && !target.username && !target.password
            && /-p-([1-9]\d{0,19})(?:-cat-[1-9]\d*)?\.html$/.exec(target.pathname)?.[1]
          const title = (link.getAttribute('aria-label') || link.getAttribute('title')
            || link.querySelector('img[alt]')?.getAttribute('alt') || link.textContent).trim()
          if (!target || !sku || !title || products.has(sku)) continue
          products.set(sku, {
            id: promotion ? 'discount:' + sku : sku, title, url: `${origin}${target.pathname}`,
            ...(promotion && { summary: labelText }),
          })
          if (products.size === limit) break
        }
        if (products.size) {
          rows.push(...products.values())
          break
        }
        if (promotion) break
      }
    }
    return rows
  }, { origin: ORIGIN, path: STORE, storeCode, limit })
}

const storefrontUpdates: LocalFeedReader = async ({ page, args }) => {
  const storeCode = typeof args.store === 'string' ? args.store : ''
  if (!page || !/^[1-9]\d{0,19}$/.test(storeCode)) throw new Error('A SHEIN store code is required')
  const rows = await readStorefront(page, storeCode, PER_LIST_LIMIT)
  if (!rows.length) throw new Error('SHEIN storefront did not display New Arrivals or All Discount items')
  return rows
}

const savedAndViewed: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('SHEIN account lists require a browser')
  const rows = []
  for (const list of LISTS) {
    await page.goto(`${ORIGIN}${list.path}`)
    const path = await page.evaluate(origin => location.origin === origin ? location.pathname : null, ORIGIN)
    if (path === '/user/auth/login') throw new FeedAuthRequiredError()
    if (path !== list.path) throw new Error('Unexpected SHEIN account list page')
    const section = `${list.root}:not([v-cloak])`
    await page.wait({ selector: section })
    const data = await page.evaluate(({ origin, list, section, limit }) => {
      if (location.origin === origin && location.pathname === '/user/auth/login') return null
      if (location.origin !== origin || location.pathname !== list.path || location.search || location.hash) {
        throw new Error('Unexpected SHEIN account list page')
      }
      const active = document.querySelector('.menu-item-button[aria-current="page"]')
      const root = document.querySelector(section)
      if (active?.getAttribute('aria-label') !== list.nav || !root) throw new Error('SHEIN account list was not rendered')
      const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
      for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href*="-p-"]')) {
        const url = URL.parse(link.href)
        const id = url?.origin === origin && !url.username && !url.password
          && /-p-([1-9]\d{0,19})(?:-cat-[1-9]\d*)?\.html$/.exec(url.pathname)?.[1]
        const title = (link.getAttribute('aria-label') || link.getAttribute('title')
          || link.querySelector('img[alt]')?.getAttribute('alt') || link.textContent).trim()
        if (!url || !id || !title || items.has(id)) continue
        items.set(id, { id: `${list.kind}:${id}`, title, url: `${origin}${url.pathname}`, summary: list.nav })
        if (items.size === limit) break
      }
      if (!items.size) throw new Error('SHEIN list items were unavailable')
      return [...items.values()]
    }, { origin: ORIGIN, list, section, limit: PER_LIST_LIMIT })
    if (!data) throw new FeedAuthRequiredError()
    rows.push(...data)
  }
  return rows
}

const accountCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {},
  authCookies: { url: ORIGIN, names: ['memberId', 'sessionID_shein'], verifyActor },
} as const

/** SHEIN account recommendations and lists, bestseller ranks, and selected storefront updates. */
export const d11SheinFeed = defineFeedSource('SHEIN', ORIGIN, {
  F1: { ...accountCommand, origin: `${ORIGIN}${PERSONAL}`, read: personalRecommendations },
  F2: { ...accountCommand, origin: `${ORIGIN}${FOLLOWING}`, maxRequests: 2, read: following },
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: `${ORIGIN}${BEST_SELLERS}`, args: {}, read: bestSellers },
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'store', pattern: '[1-9][0-9]{0,19}' },
    parameters: [{ name: 'store', required: true }], read: storefrontUpdates,
  },
  F6: { ...accountCommand, origin: ORIGIN, read: savedAndViewed },
}, { loginUrl: LOGIN })
