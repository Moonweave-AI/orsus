/** Etsy's signed-in consumer home and Favorites, and public listing operations. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.etsy.com'
const home = `${origin}/`
const limit = 20
const listingId = '(?:history:)?([1-9][0-9]{4,19})'
type AccountView = 'recommendations' | 'activity' | 'shops' | 'people' | 'items' | 'history'
type View = AccountView | 'search'

const etsyActor: FeedPageActor = {
  url: home,
  async verifyActor(page) {
    return page.evaluate((expected) => {
      if (location.origin !== expected) throw new Error('Etsy opened another account site')
      if (location.pathname === '/signin') return null
      const header = document.querySelector('#gnav-header-inner, header, [role="banner"]')
      if (!header) throw new Error('Etsy account navigation unavailable')
      const elements = [...header.querySelectorAll('a[href], button')]
      const text = (node: Element) => (node.getAttribute('aria-label') || node.textContent || '').trim()
      const profiles = new Set<string>()
      for (const link of elements) {
        if (text(link).toLowerCase() !== 'view your profile') continue
        const raw = link.getAttribute('href')
        const url = raw && URL.parse(raw, expected)
        const actor = url && /^\/people\/([a-zA-Z0-9_-]{2,80})\/?$/.exec(url.pathname)?.[1]
        if (url && url.origin === expected && !url.username && !url.password && actor) profiles.add(actor)
      }
      if (profiles.size === 1) return [...profiles][0] ?? null
      if (!profiles.size && elements.some(node => /^sign in$/i.test(text(node)))) return null
      throw new Error('Etsy did not expose one signed-in member profile')
    }, origin)
  },
}

function readEtsyView({ origin: expected, view, actor, query, limit: max }: {
  origin: string
  view: View
  actor?: string
  query?: string
  limit: number
}) {
  if (location.origin !== expected) throw new Error('Etsy opened another marketplace')
  if (location.pathname === '/signin') return null
  const text = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const visible = (node: Element | null) => node && !node.closest('[hidden], [aria-hidden="true"]')
  const main = document.querySelector('main, [role="main"], #content')
  if (!main) throw new Error('Etsy content unavailable')
  const path = location.pathname.replace(/\/$/, '') || '/'
  const search = new URL(location.href).searchParams
  const circle = view === 'people' && path === `/people/${actor}/circle` && search.get('type') === 'your'
  const heading = (labels: RegExp) => [...main.querySelectorAll('h1,h2,h3,[role="heading"]')]
    .find(node => visible(node) && labels.test(text(node)))
  const homeSection = (labels: RegExp) => {
    const node = heading(labels)
    if (!node) return undefined
    return node.closest('section, [role="region"], [data-module-name]') ?? node.parentElement?.parentElement ?? undefined
  }
  let area: Element | undefined
  let empty: RegExp | undefined
  let summary = ''
  if (view === 'search') {
    if (path !== '/search' || search.get('q') !== query) {
      throw new Error('Etsy opened a different search')
    }
    area = main
    empty = /^(?:We couldn't find any results|No results found)[.!]?$/i
    summary = 'Etsy search'
  } else if (view === 'recommendations' || view === 'activity' || view === 'history') {
    if (path !== '/') throw new Error('Etsy opened another home view')
    const labels = view === 'recommendations'
      ? new RegExp(
        String.raw`^(?:Your picks for you|Our picks for you|Recommended for you|Recommended shops|` +
          String.raw`Shops worth exploring|Because you viewed(?: .+)?|Similar to your recent favorites)$`,
        'i',
      )

      : view === 'activity' ? /^From people you follow$/i : /^Recently viewed(?: items)?$/i
    area = view === 'history' ? main.querySelector('[data-appears-component-name="Homepage_RecentlyViewedListings_ApiSpec"]')
      ?? homeSection(labels) : homeSection(labels)
    summary = view === 'recommendations' ? 'Recommended for you' : view === 'activity' ? 'From people you follow' : 'Recently viewed'
  } else if (view === 'people') {
    if (!actor || !([`/people/${actor}`, `/people/${actor}/following`].includes(path) || circle)) {
      throw new Error('Etsy did not open the current member’s Following')
    }
    if (circle) {
      const active = main.querySelector('ul.tabs > li.active > a[href*="type=your"]')
      if (text(active) !== 'Following') throw new Error('Etsy did not select the Following tab')
      area = main.querySelector('.members > ul.users, .blank-slate .primary-content') ?? undefined
    } else {
      area = homeSection(/^Following$/i)
        ?? [...main.querySelectorAll('[role="dialog"]')].find(node => visible(node) && /^Following\b/i.test(text(node)))
    }
    empty = /^(?:You aren't following anyone yet|No one followed yet|.+ isn't following anyone yet)[.!]?$/i
    summary = 'Following'
  } else {
    const profile = `/people/${actor}`
    const owned = actor && (path === profile || path === `${profile}/favorites` || path.startsWith(`${profile}/favorites/`)
      || path === '/your/favorites')
    if (!owned) throw new Error('Etsy did not open the current member’s Favorites')
    const labels = view === 'shops' ? /^(?:Favorite shops|Followed shops|Shops)$/i : /^(?:Favorite items|Items)$/i
    const tab = [...main.querySelectorAll('[role="tab"][aria-selected="true"], [aria-current="page"]')]
      .find(node => visible(node) && labels.test(text(node)))
    const panel = tab?.getAttribute('aria-controls')
    const selectedPanel = panel && document.getElementById(panel)
    area = selectedPanel || (view === 'shops' ? main.querySelector('#favorite-shops-content') : null) || homeSection(labels)
    if (!area && tab && /\/favorites(?:\/|$)/.test(path)) area = main
    empty = view === 'shops' ? /^(?:No favorite shops yet|You haven't followed any shops yet)[.!]?$/i
      : /^(?:No favorite items yet|You haven't favorited any items yet)[.!]?$/i
    summary = view === 'shops' ? 'Favorite shops' : 'Favorite items'
  }
  if (!area || !visible(area)) throw new Error('Etsy did not show the selected collection')
  const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
  const shopCards = view === 'shops' && area.id === 'favorite-shops-content'
  const links = circle ? '.user-name > a[href]' : shopCards ? 'a.wt-card__link[href]' : 'a[href]'
  for (const link of area.querySelectorAll<HTMLAnchorElement>(links)) {
    if (!visible(shopCards ? link.parentElement : link) || link.closest('header,footer,nav,[role="navigation"]')) continue
    const url = URL.parse(link.href)
    if (!url || url.origin !== expected || url.username || url.password) continue
    const listing = /^\/listing\/([1-9][0-9]{4,19})(?:\/[A-Za-z0-9%_-]{1,240})?\/?$/.exec(url.pathname)
    const shop = /^\/shop\/([A-Za-z0-9_]{2,80})\/?$/.exec(url.pathname)
    const member = /^\/people\/([A-Za-z0-9_-]{2,80})\/?$/.exec(url.pathname)
    if (view === 'shops' ? !shop : view === 'people' ? !member || member[1] === actor
      : view === 'activity' || view === 'recommendations' ? !listing && !shop : !listing) continue
    const id = listing?.[1] ? `${view === 'history' ? 'history:' : ''}${listing[1]}`
      : shop?.[1] ? `shop:${shop[1].toLowerCase()}` : member?.[1] && `member:${member[1].toLowerCase()}`
    const label = link.getAttribute('title')?.trim() || text(link.querySelector('h2,h3,[data-listing-title],p.wt-text-caption-title'))
      || link.getAttribute('aria-label')?.trim() || text(link) || (circle ? member?.[1] : undefined)
    if (!id || !label || label.length > 512 || rows.has(id)) continue
    rows.set(id, { id, title: label, url: `${expected}${url.pathname.replace(/\/$/, '')}`, summary })
    if (rows.size === max) break
  }
  const explicitEmpty = empty && [...area.querySelectorAll('h1,p,[role="status"]')].some(node => visible(node) && empty.test(text(node)))
  if (!rows.size && !explicitEmpty) throw new Error('Etsy did not return readable results for the selected collection')
  return [...rows.values()]
}

type BrowserPage = NonNullable<Parameters<LocalFeedReader>[0]['page']>

async function openProfileView(page: BrowserPage, actor: string, view: 'shops' | 'people' | 'items'): Promise<void> {
  await page.goto(`${origin}/people/${actor}`)
  if (await etsyActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const selected = await page.evaluate(({ origin: expected, actor: owner, view: wanted }) => {
    const main = document.querySelector('main, [role="main"], #content')
    if (location.origin !== expected || location.pathname.replace(/\/$/, '') !== `/people/${owner}` || !main) return { type: 'unavailable' } as const
    const label = wanted === 'shops' ? /^(?:[\d,]+ )?Favorite shops$/i : wanted === 'people'
      ? /^(?:[\d,]+ )?Following$/i : /^(?:[\d,]+ )?Favorite items$/i
    const controls = [...main.querySelectorAll<HTMLElement>('a[href], [role="tab"], button')]
    const chosen = controls.find(node => label.test((node.getAttribute('aria-label') || node.textContent || '').replace(/\s+/g, ' ').trim()))
      ?? (wanted === 'shops' ? main.querySelector<HTMLElement>('#favorite-shops-content a[href*="?tab=shops"]') : null)
    if (!chosen) return wanted === 'people'
      ? { type: 'link', url: `${expected}/people/${owner}/circle?type=your` } as const
      : { type: 'current' } as const
    const raw = chosen.getAttribute('href')
    if (raw) {
      const url = URL.parse(raw, expected)
      const profile = `/people/${owner}`
      const path = url?.pathname.replace(/\/$/, '')
      const favorites = `${profile}/favorites`
      const allowed = wanted === 'people' ? path === `${profile}/following` || path === `${profile}/circle` && url?.searchParams.get('type') === 'your'
        : path === favorites || path?.startsWith(`${favorites}/`) || path === '/your/favorites'
          || path === profile && url?.searchParams.get('tab') === (wanted === 'shops' ? 'shops' : 'items')
      if (url && url.origin === expected && !url.username && !url.password && allowed) return { type: 'link', url: url.href } as const
    }
    if (chosen.getAttribute('role') === 'tab' && chosen.getAttribute('aria-controls')) {
      if (chosen.getAttribute('aria-selected') !== 'true') chosen.click()
      return { type: 'current' } as const
    }
    return { type: 'unavailable' } as const
  }, { origin, actor, view })
  if (selected.type === 'unavailable') throw new Error('Etsy did not show this profile collection')
  if (selected.type === 'link') await page.goto(selected.url)
}

function readPrivate(fixed?: AccountView): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new FeedAuthRequiredError()
    const view = fixed ?? args.view
    if (view !== 'recommendations' && view !== 'activity' && view !== 'shops' && view !== 'people'
      && view !== 'items' && view !== 'history') throw new Error('Select an Etsy collection')
    const actor = await etsyActor.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    if (view === 'shops' || view === 'people' || view === 'items') await openProfileView(page, actor, view)
    if (await etsyActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    const rows = await page.evaluate(readEtsyView, { origin, actor, view, limit })
    if (!rows) throw new FeedAuthRequiredError()
    await page.goto(home)
    if (await etsyActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    return rows
  }
}

const search: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query.length > 120) throw new Error('Etsy search requires a query')
  const url = new URL('/search', origin)
  url.searchParams.set('q', query)
  await page.goto(url.href)
  const rows = await page.evaluate(readEtsyView, { origin, view: 'search', query, limit })
  if (!rows) throw new Error('Etsy search opened sign-in')
  return rows
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const id = typeof args.id === 'string' ? args.id : ''
  const numeric = new RegExp(`^${listingId}$`).exec(id)?.[1]
  if (!page || !numeric) throw new Error('Select an Etsy listing')
  await page.goto(`${origin}/listing/${numeric}`)
  const row = await page.evaluate(({ origin: expected, id: selected }) => {
    const matches = (value: URL | null) => value?.origin === expected && !value.username && !value.password
      && /^\/listing\/([1-9][0-9]{4,19})(?:\/[A-Za-z0-9%_-]{1,240})?\/?$/.exec(value.pathname)?.[1] === selected
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (!matches(URL.parse(location.href)) || !canonical || !matches(URL.parse(canonical))) throw new Error('Etsy opened a different listing')
    const title = document.querySelector('main h1, [data-buy-box-region] h1, h1')?.textContent.trim()
    const visibleDescription = document.querySelector(
      '[data-product-details-description-text-content], #listing-description-text',
    )?.textContent.trim()
    const productDescription = () => {
      for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
        const raw = script.textContent
        if (!raw || raw.length > 1_000_000) continue
        let value: unknown
        try {
          value = JSON.parse(raw)
        } catch (error) {
          // The page also contains independent structured-data scripts.
          void error
          continue
        }
        if (value && typeof value === 'object' && '@type' in value && value['@type'] === 'Product'
          && 'sku' in value && (typeof value.sku === 'string' || typeof value.sku === 'number') && String(value.sku) === selected
          && 'url' in value && typeof value.url === 'string' && matches(URL.parse(value.url))
          && 'description' in value && typeof value.description === 'string' && value.description.trim()) return value.description.trim()
      }
    }
    const content = visibleDescription || productDescription()
    if (!title || !content) throw new Error('Etsy listing description unavailable')
    return { title, url: canonical, content }
  }, { origin, id: numeric })
  return [{ id, ...row }]
}

const privateCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: home, authPage: etsyActor, args: {},
} satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

/** Read the signed-in Etsy home and selected native buyer collections. */
export const etsyConsumerFeeds = defineFeedSource('Etsy', origin, {
  F1: { ...privateCommand, read: readPrivate('recommendations') },
  F2: {
    ...privateCommand, input: { kind: 'query', argument: 'view', pattern: 'shops|people|activity' },
    parameters: [{ name: 'view', required: true }], read: readPrivate(),
  },
  F6: {
    ...privateCommand, input: { kind: 'query', argument: 'view', pattern: 'items|history' },
    parameters: [{ name: 'view', required: true }], read: readPrivate(),
  },
}, {
  loginUrl: `${origin}/signin`,
  search: { flow: 'F1', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'query', argument: 'query', pattern: '[^\\s][^\\r\\n]{0,119}' },
    parameters: [{ name: 'query', required: true }], read: search,
  } },
  detail: { input: 'id', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'id', pattern: listingId },
    parameters: [{ name: 'id', required: true }], read: detail,
    fields: { content: 'content', contentFormat: 'text' },
  } },
})
