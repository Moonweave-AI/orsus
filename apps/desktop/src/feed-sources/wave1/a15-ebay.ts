/** Current public eBay US listings in a selected seller's native newly listed order. */
import { FeedPublicVerificationRequiredError, type FeedCommand, type FeedPublicVerificationRoute, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.ebay.com'
const SELLER = '[A-Za-z0-9_.-]{1,100}'
const CATEGORY = '[1-9][0-9]{0,9}'
const SELECTION = `${SELLER}(?:/${CATEGORY})?`
const selectedSeller = new RegExp(`^(${SELLER})(?:/(${CATEGORY}))?$`)

const DESCRIPTION = 'https://itm.ebaydesc.com'
const ITEM_ID = '[1-9][0-9]{8,14}'
const listingId = new RegExp(`^${ITEM_ID}$`)

function sellerPage(input: string | undefined): URL | undefined {
  const match = input === undefined ? null : selectedSeller.exec(input)
  if (!match?.[1]) return undefined
  const [, username, category] = match
  const seller = username.toLowerCase()
  const url = new URL('/sch/i.html', ORIGIN)
  url.search = new URLSearchParams({ _ssn: seller, _sop: '10', _dmd: '1', ...(category && { _sacat: category }) }).toString()
  return url
}

function itemPage(id: string | undefined): URL | undefined {
  if (id && listingId.test(id)) return new URL(`/itm/${id}`, ORIGIN)
}

function challengePage(target: URL, original: URL): boolean {
  const keys = ['ap', 'appName', 'ru', 'iid', 'iim', 'iia', 'iiz']
  return target.origin === ORIGIN && !target.username && !target.password && !target.hash
    && (target.pathname === '/splashui/challenge' || target.pathname === '/splashui/captcha')
    && target.searchParams.size === keys.length && keys.every((key) => {
    const value = target.searchParams.get(key)
    return value && value.length <= (key === 'ru' ? 2048 : 64)
  })
    && target.searchParams.get('ru') === original.href
}

/** Restrict the public verification window to eBay's observed challenge and the selected listing request. */
export const ebayPublicVerification: FeedPublicVerificationRoute = {
  target(operation, input) {
    if (operation === 'F5') return sellerPage(input)
    if (operation === 'detail') return itemPage(input)
  },
  allowsNavigation(target, original, current) {
    if (target.href === original.href || challengePage(target, original)) return true
    return target.href === ORIGIN + '/splashui/captcha_submit' && current?.pathname === '/splashui/captcha'
      && challengePage(current, original)
  },
}

const readSeller: LocalFeedReader = async ({ page, args }) => {
  const url = sellerPage(typeof args.seller === 'string' ? args.seller : undefined)
  const seller = url?.searchParams.get('_ssn')
  if (!page || !url || !seller) throw new Error('Select an eBay seller')
  await page.goto(url.href)
  const capture = await page.evaluate(({ expected, seller }) => {
    const target = new URL(expected)
    const current = new URL(location.href)
    if (current.origin === target.origin && /^\/splashui\/(?:captcha|challenge)$/.test(current.pathname)
      && ['Pardon Our Interruption...', 'Security Measure | eBay'].includes(document.title.trim())) {
      return { kind: 'challenge' as const, challenge: current.href }
    }
    if (current.origin !== target.origin || current.pathname !== target.pathname || current.hash
      || current.searchParams.size !== target.searchParams.size
      || [...target.searchParams].some(([key, value]) => current.searchParams.get(key) !== value)) {
      throw new Error('eBay opened another seller or search order')
    }

    const normalized = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim() ?? ''
    const result = document.querySelector('ul.srp-results')
    if (!result) throw new Error('eBay seller listings are unavailable')
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const card of result.children) {
      if (card.classList.contains('srp-river-answer--REWRITE_START')) break
      if (card.localName !== 'li' || !card.classList.contains('s-card')) continue
      const sellerName = normalized(card.querySelector('.s-card__seller-info-text')?.textContent).split(' ')[0]
      if (sellerName?.toLowerCase() !== seller.toLowerCase()) continue
      const href = card.querySelector('a.s-card__link[href]')?.getAttribute('href')
      const item = href && URL.parse(href, target.origin)
      const id = item && item.origin === target.origin && !item.username && !item.password
        ? /^\/itm\/(?:[^/]+\/)?([1-9][0-9]{8,14})\/?$/.exec(item.pathname)?.[1] : undefined
      const titleNode = card.querySelector('.s-card__title')?.cloneNode(true)
      if (!(titleNode instanceof Element)) continue
      for (const label of titleNode.querySelectorAll('.clipped, .LIGHT_HIGHLIGHT')) label.remove()
      const title = normalized(titleNode.textContent)
      if (!id || !title || rows.has(id)) continue
      const price = normalized(card.querySelector('.s-card__price')?.textContent)
      const subtitle = [...card.querySelectorAll('.s-card__subtitle')].map(node => normalized(node.textContent))
      const summary = [`eBay US · ${sellerName} · Newly listed`, price, ...subtitle].filter(Boolean).join(' · ').slice(0, 1024)
      rows.set(id, { id, title: title.slice(0, 512), url: `${target.origin}/itm/${id}`, summary })
      if (rows.size === 20) break
    }
    if (!rows.size) throw new Error('eBay returned no verified listings for this seller')
    return { kind: 'rows' as const, rows: [...rows.values()] }
  }, { expected: url.href, seller })
  if (capture.kind === 'challenge') {
    if (challengePage(new URL(capture.challenge), url)) throw new FeedPublicVerificationRequiredError()
    throw new Error('eBay requested verification for another page')
  }
  return capture.rows
}

/** Read the latest exact seller listings, optionally within a selected category. */
export const ebaySellerListings: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readSeller,
  input: { kind: 'account', argument: 'seller', pattern: SELECTION },
  parameters: [{ name: 'seller', required: true }],
}

const readItem: LocalFeedReader = async ({ page, args }) => {
  const id = typeof args.id === 'string' ? args.id : undefined
  const url = itemPage(id)
  if (!page || !id || !url) throw new Error('Select an eBay item')
  await page.goto(url.href)
  const listing = await page.evaluate(({ origin, description, id }) => {
    const current = new URL(location.href)
    if (current.origin === origin && /^\/splashui\/(?:captcha|challenge)$/.test(current.pathname)
      && ['Pardon Our Interruption...', 'Security Measure | eBay'].includes(document.title.trim())) {
      return { kind: 'challenge' as const, challenge: current.href }
    }
    const item = /^\/itm\/(?:[^/]+\/)?([1-9][0-9]{8,14})\/?$/.exec(current.pathname)?.[1]
    if (current.origin !== origin || item !== id || current.hash) throw new Error('eBay opened another item')
    const title = document.querySelector('h1')?.textContent.replace(/\s+/g, ' ').trim()
    const links = new Set([...document.querySelectorAll('iframe[src]')].flatMap((frame) => {
      const href = frame.getAttribute('src')
      const link = href ? URL.parse(href, origin) : null
      return link?.origin === description && link.pathname === `/itmdesc/${id}` && !link.username && !link.password && !link.hash
        && link.href.length <= 2048 ? [link.href] : []
    }))
    const frame = links.size === 1 ? [...links][0] : undefined
    if (!title || !frame) throw new Error('eBay item description is unavailable')
    return { kind: 'item' as const, title: title.slice(0, 512), frame }
  }, { origin: ORIGIN, description: DESCRIPTION, id })
  if (listing.kind === 'challenge') {
    if (challengePage(new URL(listing.challenge), url)) throw new FeedPublicVerificationRequiredError()
    throw new Error('eBay requested verification for another page')
  }
  await page.goto(listing.frame)
  const content = await page.evaluate((expected) => {
    if (location.href !== expected) throw new Error('eBay opened another seller description')
    const body = document.querySelector<HTMLElement>('[data-testid="x-item-description-child"]')
    const text = (body?.innerText ?? body?.textContent)?.trim()
    if (!text) throw new Error('eBay seller description is unavailable')
    return text
  }, listing.frame)
  return [{ id, title: listing.title, url: url.href, content }]
}

/** Open the native seller-written description for the retained public item ID. */
export const ebayItemDetail: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readItem,
  networkOrigins: [ORIGIN, DESCRIPTION],
  input: { kind: 'query', argument: 'id', pattern: ITEM_ID },
  parameters: [{ name: 'id', required: true }],
  fields: { content: 'content', contentFormat: 'text' },
}
