/** Booking.com accommodation recommendations from its signed-in consumer homepage. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.booking.com'
const home = `${origin}/`
const accountContext = `${origin}/content/how_we_work.html`
const limit = 20

const account: FeedPageActor = {
  url: accountContext,
  async verifyActor(page) {
    return page.evaluate((expected) => {
      if (location.origin !== expected) throw new Error('Booking.com opened another account site')
      if (location.pathname === '/signin.html') return null
      const raw = document.querySelector('script[data-capla-application-context][type="application/json"]')?.textContent
      if (!raw || raw.length > 250_000) throw new Error('Booking.com account context unavailable')
      const state: unknown = JSON.parse(raw)
      const user: unknown = state && typeof state === 'object' ? Reflect.get(state, 'userIdentity') : undefined
      const assurance: unknown = state && typeof state === 'object' ? Reflect.get(state, 'unpackedGuestAccessToken') : undefined
      if (!user || typeof user !== 'object' || Reflect.get(user, 'type') !== 'customer'
        || !assurance || typeof assurance !== 'object') throw new Error('Booking.com account context unavailable')
      const level: unknown = Reflect.get(assurance, 'authenticatorAssuranceLevel')
      const rawId: unknown = Reflect.get(user, 'userId')
      const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId) : rawId
      // CAPLA uses 3 for AAL1, its minimum assurance for a signed-in customer.
      if (typeof level === 'number' && level < 3 && (id === undefined || id === null) && Reflect.get(user, 'authLevel') === 0) return null
      if (typeof level === 'number' && Number.isInteger(level) && level >= 3 && level <= 5
        && typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id)) return id
      throw new Error('Booking.com did not expose a stable signed-in customer identity')
    }, origin)
  },
}

const read: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await account.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  await page.goto(home)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(({ origin: expected, limit: max }) => {
    if (location.origin !== expected || !['/', '/index.en-us.html', '/index.html'].includes(location.pathname)) {
      throw new Error('Booking.com opened another recommendation page')
    }
    const main = document.querySelector('main, [role="main"], #bodyconstraint')
    const text = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
    const visible = (node: Element) => !node.closest('[hidden], [aria-hidden="true"]')
    const heading = [...main?.querySelectorAll('h1,h2,h3,[role="heading"]') ?? []]
      .find(node => visible(node) && /^(?:Recommended for you|Personalized recommendations|Picked for you)$/i.test(text(node)))
    const section = heading?.closest('section, [role="region"], [data-testid*="recommend"]')
      ?? heading?.parentElement?.parentElement
    if (!section) throw new Error('Booking.com did not show a personalized accommodation panel')
    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const card of section.querySelectorAll('[data-testid="property-card"], [data-testid="card"], li, article')) {
      const anchor = card.querySelector<HTMLAnchorElement>('a[href*="/hotel/"]')
      const url = anchor && URL.parse(anchor.href)
      const id = url && /^\/hotel\/([a-z]{2}\/[-a-z0-9]{1,200})(?:\.[a-z-]{2,8})?\.html$/.exec(url.pathname)?.[1]
      const title = text(card.querySelector('[data-testid="title"],h2,h3,[role="heading"]')) || anchor?.getAttribute('aria-label')?.trim()
      if (!id || url.origin !== expected || url.username || url.password || !title || title.length > 512
        || !visible(card) || rows.has(id)) continue
      rows.set(id, { id, title, url: `${expected}${url.pathname}`, summary: text(heading ?? null) })
      if (rows.size === max) break
    }
    if (!rows.size) throw new Error('Booking.com recommendation panel had no recognizable properties')
    return [...rows.values()]
  }, { origin, limit })
  await page.goto(accountContext)
  if (await account.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return rows
}

/** Read the signed-in Booking.com recommendation panel when the account exposes it. */
export const bookingConsumerFeeds = defineFeedSource('Booking.com', origin, {
  F1: { driver: 'local', browser: true, authentication: 'required', origin: accountContext, authPage: account, args: {}, read },
}, { loginUrl: `${origin}/signin.html` })
