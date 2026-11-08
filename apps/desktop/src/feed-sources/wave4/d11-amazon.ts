/** Amazon US shopping recommendations, account collections and product detail. */
import { isNativeError } from 'node:util/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.amazon.com'
const profile = `${origin}/gp/profile`
const recommendations = `${origin}/gp/yourstore`
const follows = `${origin}/hz/follow/follows`
const lists = `${origin}/hz/wishlist/ls`
const history = `${origin}/gp/history`
const orders = `${origin}/gp/css/order-history`
const limit = 20
const detailId = '(?:(?:list:[A-Z0-9]{7,32}:[A-Z0-9]{1,32}:|history:|order:(?:[0-9]{3}|D[0-9]{2})-[0-9]{7}-[0-9]{7}:))?([A-Z0-9]{10})'

type View = 'recommendations' | 'follows' | 'authorReleases' | 'lists' | 'history' | 'orders'
type Row = { id: string; title: string; url: string; summary?: string }

const account: FeedPageActor = {
  url: profile,
  async verifyActor(page) {
    return page.evaluate((expected) => {
      if (location.origin !== expected) throw new Error('Amazon opened another account site')
      if (location.pathname === '/ap/signin') return null
      const nav = document.querySelector('#nav-link-accountList[href], #nav-link-accountList a[href]')
      const href = nav?.getAttribute('href')
      const navLink = href && URL.parse(href, expected)
      if (navLink && navLink.origin === expected && navLink.pathname === '/ap/signin') return null
      if (!/^\/gp\/profile(?:\/amzn1\.account\.[A-Z0-9]{8,80})?\/?$/i.test(location.pathname)) {
        throw new Error('Amazon account profile unavailable')
      }
      const controls = [...document.querySelectorAll('a, button, input[type="submit"]')]
      const own = controls.some(node => /^Edit (?:your )?(?:public )?profile$/i.test(
        (node.getAttribute('aria-label') || node.getAttribute('value') || node.textContent || '').trim()))
      if (!own || !navLink || navLink.origin !== expected || navLink.pathname !== '/gp/css/homepage.html') {
        throw new Error('Amazon did not verify ownership of the profile')
      }
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      for (const address of [location.href, canonical]) {
        const url = address && URL.parse(address, expected)
        const id = url && /^\/gp\/profile\/(amzn1\.account\.[A-Z0-9]{8,80})\/?$/i.exec(url.pathname)?.[1]
        if (url && url.origin === expected && !url.username && !url.password && id) return id
      }
      throw new Error('Amazon did not expose a stable profile identity')
    }, origin)
  },
}

function captureAmazon({ origin: expected, view, limit: max }: {
  origin: string
  view: View
  limit: number
}): readonly Row[] | null {
  if (location.origin !== expected) throw new Error('Amazon opened another marketplace')
  if (location.pathname === '/ap/signin') return null
  const accountLink = document.querySelector('#nav-link-accountList[href], #nav-link-accountList a[href]')?.getAttribute('href')
  const nav = accountLink && URL.parse(accountLink, expected)
  if (nav && nav.origin === expected && nav.pathname === '/ap/signin') return null
  if (!nav || nav.origin !== expected || nav.pathname !== '/gp/css/homepage.html') {
    throw new Error('Amazon did not show a signed-in account navigation')
  }
  const clean = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const links = (root: ParentNode, selector = 'a[href]') => [...root.querySelectorAll<HTMLAnchorElement>(selector)]
  const heading = (pattern: RegExp) => [...document.querySelectorAll('h1,h2,h3,[role="heading"]')]
    .find(node => pattern.test(clean(node)))
  const visible = (node: Element | null) => node && !node.closest('[hidden], [aria-hidden="true"], .aok-hidden')
  const safe = (link: HTMLAnchorElement) => {
    const url = URL.parse(link.href)
    return url?.origin === expected && !url.username && !url.password ? url : null
  }
  const add = (rows: Map<string, Row>, id: string, title: string, url: string, summary?: string) => {
    if (title && title.length <= 512 && (view === 'authorReleases' || rows.size < max) && !rows.has(id)) {
      rows.set(id, { id, title, url, ...(summary && { summary }) })
    }
  }
  const product = (rows: Map<string, Row>, link: HTMLAnchorElement, idPrefix: string, summary: string, expectedAsin?: string) => {
    const url = safe(link)
    const asin = url && /(?:^|\/)(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/.exec(url.pathname)?.[1]
    if (!asin || (expectedAsin !== undefined && asin !== expectedAsin) || !visible(link)) return
    const title = link.getAttribute('title')?.trim() || clean(link.querySelector('h2,h3,[class*="truncate"]')) || clean(link)
      || link.querySelector('img[alt]')?.getAttribute('alt')?.trim()
    if (title) add(rows, idPrefix + asin, title, `${expected}/dp/${asin}`, summary)
  }
  const rows = new Map<string, Row>()
  const path = location.pathname.replace(/\/$/, '')
  let empty = false

  if (view === 'recommendations') {
    if (path !== '/gp/yourstore') throw new Error('Amazon opened another recommendation page')
    const section = heading(/^Top picks for you$/i)?.closest('[id^="CardInstance"]')
    const grid = section?.querySelector('.p13n-desktop-grid[data-client-recs-list]')
    if (!grid || !visible(grid)) throw new Error('Amazon Top picks for you panel unavailable')
    for (const link of links(grid, 'a[href*="/dp/"],a[href*="/gp/product/"]')) product(rows, link, '', 'Top picks for you')
  } else if (view === 'history') {
    if (path !== '/gp/history' || !heading(/^Your browsing history$/i)) throw new Error('Amazon browsing history unavailable')
    const grid = document.querySelector('.p13n-ybh-grid .p13n-desktop-grid[data-client-recs-list]')
    const raw = grid?.getAttribute('data-client-recs-list')
    if (!grid || !raw || raw.length > 200_000) throw new Error('Amazon browsing history grid unavailable')
    const historyItems: unknown = JSON.parse(raw)
    if (!Array.isArray(historyItems)) throw new Error('Invalid Amazon browsing history list')
    const marker = document.querySelector('.p13n-empty-ybh')
    empty = historyItems.length === 0 && !!visible(marker) && clean(marker) === 'You have no recently viewed items.'
    const historyEntries: readonly unknown[] = historyItems
    for (const entry of historyEntries) {
      if (!entry || typeof entry !== 'object' || !('id' in entry)
        || typeof entry.id !== 'string' || !/^[A-Z0-9]{10}$/.test(entry.id)) throw new Error('Invalid Amazon browsing history item')
      const card = grid.querySelector(`[data-csa-c-item-id="amzn1.asin.${entry.id}"]`)
      if (!card) continue
      for (const link of links(card, 'a[href*="/dp/"],a[href*="/gp/product/"]')) {
        product(rows, link, 'history:', 'Browsing history', entry.id)
      }
      if (rows.size === max) break
    }
  } else if (view === 'lists') {
    const listId = /^\/hz\/wishlist\/ls\/([A-Z0-9]{7,32})$/.exec(path)?.[1]
    const ownTab = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].some(node => clean(node) === 'Your Lists')
    const grid = document.querySelector('#g-items')
    if (!listId || !ownTab || !grid) throw new Error('Amazon did not open an owned wish list')
    const count = grid.querySelector<HTMLInputElement>('#viewItemCount')?.value
    empty = count === '0' && !grid.querySelector('li[data-itemid]')
    for (const entry of grid.querySelectorAll('li[data-itemid][data-id]')) {
      const id = entry.getAttribute('data-itemid')
      const link = entry.querySelector<HTMLAnchorElement>('a[id^="itemName_"][href]')
      if (!id || !/^[A-Z0-9]{1,32}$/.test(id) || entry.getAttribute('data-id') !== listId || link?.id !== `itemName_${id}`) continue
      product(rows, link, `list:${listId}:${id}:`, 'Your Lists')
    }
  } else if (view === 'follows' || view === 'authorReleases') {
    if (path !== '/hz/follow/follows') throw new Error('Amazon opened another follow page')
    const title = heading(/^Who you follow$/i)
    const section = title?.closest('main,[role="main"],[id*="follow"]')
      ?? title?.parentElement?.parentElement
    if (!section) throw new Error('Amazon Who You Follow panel unavailable')
    empty = [...section.querySelectorAll('p,[role="status"]')]
      .some(node => /^(?:You aren't following anyone yet|You are not following anyone yet)[.!]?$/i.test(clean(node)))
    for (const link of links(section)) {
      const url = safe(link)
      const identity = url && new RegExp(
        String.raw`^(?:\/stores\/(?:author\/[A-Z0-9]{10}|(?:[A-Z0-9_.-]{1,80}\/){0,2}page\/[a-f0-9-]{36})|` +
          String.raw`\/author\/[A-Z0-9]{10}|\/shop\/[A-Z0-9_.-]{2,80}|` +
          String.raw`\/gp\/profile\/amzn1\.account\.[A-Z0-9]{8,80})\/?$`,
        'i',
      ).exec(url.pathname)?.[0]
      if (identity && visible(link)) add(rows, identity.replace(/\/$/, ''), clean(link) || link.getAttribute('aria-label') || '',
        `${expected}${identity.replace(/\/$/, '')}`, 'Who You Follow')
    }
  } else {
    if (!['/gp/css/order-history', '/gp/your-account/order-history', '/your-orders/orders'].includes(path)
      || !heading(/^Your orders$/i)) throw new Error('Amazon order history unavailable')
    const orders = document.querySelector('.js-yo-container, #ordersContainer, [data-component="orderHistory"]')
    if (!orders) throw new Error('Amazon order history list unavailable')
    const count = orders.querySelector('.num-orders')
    empty = clean(count) === '0 orders'
    for (const card of orders.querySelectorAll('.order-card, [data-component="orderCard"]')) {
      const details = card.querySelector<HTMLAnchorElement>('a.yohtmlc-order-details-link[href],a[href*="/your-orders/order-details"]')
      const url = details && safe(details)
      const id = url && (url.searchParams.get('orderID') ?? url.searchParams.get('orderId'))
      if (!id || !/^(?:\d{3}|D\d{2})-\d{7}-\d{7}$/.test(id)) continue
      for (const link of links(card, '.yohtmlc-product-title a[href],a:has(> .yohtmlc-product-title),[data-component="itemTitle"] a[href],.yo-enhanced-title a[href],.yohtmlc-item a[href]')) {
        product(rows, link, `order:${id}:`, 'Order history')
      }
    }
  }
  if (!rows.size && !empty) throw new Error('Amazon did not return readable items for the selected view')
  return [...rows.values()]
}

function target(view: View): string {
  switch (view) {
    case 'recommendations': return recommendations
    case 'authorReleases':
    case 'follows': return follows
    case 'lists': return lists
    case 'history': return history
    case 'orders': return orders
  }
}

async function authorBooks(
  page: NonNullable<Parameters<LocalFeedReader>[0]['page']>,
  authorId: string,
  authorName: string,
): Promise<Row[]> {
  const grid = `[data-widgettype="ProductGrid"][data-widgetid="author-productgrid-${authorId}"]`
  const sortButton = `${grid} button[class*="OptionDropdown__dropdown-button__"]`
  const selectedSort = `${grid} button[aria-label="Publication Date"][class*="OptionTag__selected__"]`
  await page.goto(`${origin}/stores/author/${authorId}`)
  await page.wait({ selector: sortButton })
  const selected = await page.evaluate(({ origin, authorId, sortButton, selectedSort }) => {
    if (location.origin !== origin || ![`/stores/author/${authorId}`, `/author/${authorId}`].includes(location.pathname.replace(/\/$/, ''))) {
      throw new Error('Amazon opened a different author store')
    }
    const button = [...document.querySelectorAll<HTMLButtonElement>(sortButton)]
      .find(node => node.textContent.trim().startsWith('Sort by:'))
    if (!button) throw new Error('Amazon author publication sort unavailable')
    if (document.querySelector(selectedSort) && button.textContent.trim() === 'Sort by: Publication Date') return true
    button.click()
    return false
  }, { origin, authorId, sortButton, selectedSort })
  if (!selected) {
    const option = `${grid} button[aria-label="Publication Date"]`
    await page.wait({ selector: option })
    await page.evaluate((option) => {
      const choices = document.querySelectorAll<HTMLButtonElement>(option)
      if (choices.length !== 1 || choices[0]?.textContent.trim() !== 'Publication Date') {
        throw new Error('Amazon author publication sort unavailable')
      }
      choices[0].click()
    }, option)
    await page.wait({ selector: selectedSort })
  }
  return page.evaluate(({ origin, authorId, authorName, grid, sortButton, selectedSort }) => {
    if (location.origin !== origin || ![`/stores/author/${authorId}`, `/author/${authorId}`].includes(location.pathname.replace(/\/$/, ''))
      || !document.querySelector(selectedSort)
      || ![...document.querySelectorAll(sortButton)].some(node => node.textContent.trim() === 'Sort by: Publication Date')) {
      throw new Error('Amazon did not display the selected author’s Publication Date order')
    }
    const panel = document.querySelector(grid)
    const rows = new Map<string, Row>()
    for (const link of panel?.querySelectorAll<HTMLAnchorElement>('a[href][aria-label]') ?? []) {
      const url = URL.parse(link.href)
      if (!url || url.origin !== origin || url.username || url.password || url.searchParams.get('ref_') !== 'ast_author_dp_rw') continue
      const id = /\/dp\/([A-Z0-9]{10})(?:\/|$)/.exec(url.pathname)?.[1]
      const title = link.getAttribute('aria-label')?.trim()
      if (!id || !title || rows.has(id)) continue
      const release = link.closest('[class*="ProductGridItem__itemOuter__"]')?.textContent
        .match(/This title will be released on [A-Za-z]+ \d{1,2}, \d{4}\./)?.[0]
      rows.set(id, { id, title, url: `${origin}/dp/${id}`, summary: `${authorName} · ${release ?? 'Publication Date'}` })
    }
    if (!rows.size) throw new Error('Amazon author books unavailable')
    return [...rows.values()]
  }, { origin, authorId, authorName, grid, sortButton, selectedSort })
}

function captureBrandNew({ expected, home, target, brand }: { expected: string; home: string; target?: string; brand: string }) {
  const pageId = (href: string) => {
    const url = URL.parse(href, expected)
    return url?.origin === expected && !url.username && !url.password
      ? /^\/stores\/(?:[A-Z0-9_.-]{1,80}\/){0,2}page\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i
        .exec(url.pathname)?.[1]?.toUpperCase()
      : undefined
  }
  const clean = (node: Element) => node.textContent.replace(/\s+/g, ' ').trim()
  const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  const current = target ?? home
  if (location.origin !== expected || pageId(location.href) !== current || !canonical || pageId(canonical.href) !== current) {
    throw new Error('Amazon opened a different brand store page')
  }
  const nav = document.querySelector('nav[aria-label="Home page Navigation Bar"]')
  const links = [...nav?.querySelectorAll<HTMLAnchorElement>('[data-testid="nav-item"] > a[href]') ?? []]
  const homeLink = links.find(link => clean(link) === 'Home' && pageId(link.href) === home)
  const newTabs = links.filter(link => /^(?:New|New Arrivals)$/i.test(clean(link)) && !link.closest('[aria-hidden="true"]'))
  const active = newTabs[0]
  if (!target) {
    if (!homeLink || !active || newTabs.length !== 1) return []
    const selected = pageId(active.href)
    return selected && selected !== home ? [{ id: selected, title: clean(active), url: `${expected}/stores/page/${selected}` }] : []
  }
  if (!homeLink || !active || newTabs.length !== 1 || active.getAttribute('aria-current') !== 'page' || pageId(active.href) !== target) {
    throw new Error('Amazon did not display the followed brand’s New Arrivals page')
  }
  const rows = new Map<string, Row>()
  const grid = document.querySelector('[data-widgettype="ProductGrid"]')
  for (const link of grid?.querySelectorAll<HTMLAnchorElement>('a[class*="ProductGridItem__overlay__"][aria-label]') ?? []) {
    const url = URL.parse(link.href)
    const title = link.getAttribute('aria-label')?.trim()
    const id = url?.origin === expected && !url.username && !url.password
      && /\/dp\/([A-Z0-9]{10})(?:\/|$)/.exec(url.pathname)?.[1]
    if (id && title && !rows.has(id)) rows.set(id, { id, title, url: `${expected}/dp/${id}`, summary: `${brand} · ${clean(active)}` })
  }
  if (!rows.size) throw new Error('Amazon brand arrivals were unavailable')
  return [...rows.values()]
}

async function brandArrivals(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, store: Row, home: string) {
  await page.goto(store.url)
  const details = { expected: origin, home, brand: store.title }
  const [tab] = await page.evaluate(captureBrandNew, details)
  if (!tab) return []
  await page.goto(tab.url)
  await page.wait({ selector: '[data-widgettype="ProductGrid"] a[class*="ProductGridItem__overlay__"][aria-label]' })
  return page.evaluate(captureBrandNew, { ...details, target: tab.id })
}

function readView(fixed?: View): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new FeedAuthRequiredError()
    const view = fixed ?? args.view
    if (view !== 'recommendations' && view !== 'follows' && view !== 'authorReleases'
      && view !== 'lists' && view !== 'history' && view !== 'orders') {
      throw new Error('Select lists, history, or orders')
    }
    const actor = await account.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    await page.goto(target(view))
    const rows = await page.evaluate(captureAmazon, { origin, view, limit })
    if (!rows) throw new FeedAuthRequiredError()
    const updates = []
    let unavailableBrand: unknown
    if (view === 'authorReleases') {
      const authors = new Set<string>()
      const brands = new Set<string>()
      for (const row of rows) {
        const id = /^\/(?:stores\/)?author\/([A-Z0-9]{10})$/i.exec(row.id)?.[1]?.toUpperCase()
        if (id && !authors.has(id)) {
          authors.add(id)
          updates.push(await authorBooks(page, id, row.title))
        }
        const store = /^\/stores\/(?:[A-Z0-9_.-]{1,80}\/){0,2}page\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i
          .exec(row.id)?.[1]?.toUpperCase()
        if (store && !brands.has(store)) {
          brands.add(store)
          try {
            updates.push(await brandArrivals(page, row, store))
          } catch (error) {
            unavailableBrand ??= error
          }
        }
      }
    }
    await page.goto(profile)
    if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    if (view !== 'authorReleases') return rows
    const releases = new Map<string, Row>()
    for (let offset = 0; offset < limit && releases.size < limit; offset++) {
      for (const items of updates) {
        const item = items[offset]
        if (item && !releases.has(item.id)) releases.set(item.id, item)
        if (releases.size === limit) break
      }
    }
    if (!releases.size && rows.length) {
      if (isNativeError(unavailableBrand)) throw unavailableBrand
      throw new Error('Amazon did not show verified updates for the followed accounts', { cause: unavailableBrand })
    }
    return [...releases.values()]
  }
}

const privateCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: profile, authPage: account, args: {},
} satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>
const followRoster = readView('follows')
const authorReleases = readView('authorReleases')

const productDetail: LocalFeedReader = async ({ page, args }) => {
  const id = typeof args.id === 'string' ? args.id : ''
  const asin = new RegExp(`^${detailId}$`).exec(id)?.[1]
  if (!page || !asin) throw new Error('Amazon product detail requires an ASIN')
  await page.goto(`${origin}/dp/${asin}`)
  const row = await page.evaluate(({ origin: expected, asin: selected }) => {
    if (location.origin !== expected || !new RegExp(`/(?:dp|gp/product)/${selected}(?:/|$)`).test(location.pathname)) {
      throw new Error('Amazon opened a different product')
    }
    const clean = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
    const title = clean(document.querySelector('#productTitle'))
    const description = clean(document.querySelector('#productDescription'))
      || clean(document.querySelector(`#bookDescription_feature_div[data-csa-c-asin="${selected}"] [data-a-expander-name="book_description_expander"] .a-expander-content`))
    const features = [...document.querySelectorAll('#feature-bullets li .a-list-item')].map(clean).filter(Boolean)
    if (!title || (!description && !features.length)) throw new Error('Amazon product description unavailable')
    return { title, url: `${expected}/dp/${selected}`, content: [description, ...features].filter(Boolean).join('\n') }
  }, { origin, asin })
  return [{ id, ...row }]
}

/** Use the signed-in Amazon US account for recommendations, followed author and brand releases, and selected saved views. */
export const amazonConsumerFeeds = defineFeedSource('Amazon', origin, {
  F1: { ...privateCommand, read: readView('recommendations') },
  F2: { ...privateCommand, inputChoices: { argument: 'view', values: ['authorReleases', 'followedAccounts'] },
    parameters: [{ name: 'view' }],
    read: (context: Parameters<LocalFeedReader>[0]) => context.args.view === 'followedAccounts' ? followRoster(context) : authorReleases(context) },
  F6: {
    ...privateCommand, input: { kind: 'query', argument: 'view', pattern: 'lists|history|orders' },
    parameters: [{ name: 'view', required: true }], read: readView(),
  },
}, {
  loginUrl: profile,
  detail: { input: 'id', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'id', pattern: detailId },
    parameters: [{ name: 'id', required: true }], read: productDetail,
    fields: { content: 'content', contentFormat: 'text' },
  } },
})
