/** Native eBay Watchlist items and delivered eBay/Epic subscription mail through ordinary user sign-in. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { publisherGmailCommand } from '../wave4/d10-scholar-gmail.ts'

const origin = 'https://www.ebay.com'
const watchlist = `${origin}/mye/myebay/watchlist?custom_list_id=WATCH_LIST&filter=listing_status:ACTIVE&page=1`

function readWatchlistDocument({ origin: expected, target, items }: { origin: string; target: string; items: boolean }) {
  const actual = new URL(location.href)
  if (actual.origin === 'https://signin.ebay.com') return { status: 'auth-required' as const }
  if (actual.origin !== expected || actual.pathname.toLowerCase() !== '/mye/myebay/watchlist') {
    throw new Error('eBay did not open the native Watchlist')
  }
  const field = (value: unknown, key: string): unknown => value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
  const identity = field(field(Reflect.get(globalThis, 'GH'), '__private'), 'identity')
  const state = field(identity, 'SIGNIN_ENUM')
  if (state === 'SIGNED-OUT' || state === 'RECOGNIZED') return { status: 'auth-required' as const }
  const user = field(identity, 'userId')
  if (state !== 'SIGNED-IN' || typeof user !== 'string' || !user || user.length > 128) {
    throw new Error('eBay signed-in account identity unavailable')
  }
  const profile = document.querySelector<HTMLAnchorElement>('a.m-top-nav__username[href]')
  const profileUrl = profile && URL.parse(profile.href)
  const username = profileUrl?.origin === expected && !profileUrl.username && !profileUrl.password
    ? /^\/usr\/([A-Za-z0-9_.-]{1,100})\/?$/.exec(profileUrl.pathname)?.[1]?.toLowerCase() : undefined
  if (!username) throw new Error('eBay Watchlist account navigation unavailable')
  const actor = JSON.stringify([user, username])
  if (!items) return { status: 'captured' as const, actor, rows: [] }
  const requested = new URL(target)
  if (actual.searchParams.size !== requested.searchParams.size || actual.hash
    || [...requested.searchParams].some(([key, value]) => actual.searchParams.get(key) !== value)) {
    throw new Error('eBay opened another saved list, filter, or page')
  }
  const main = document.querySelector('main, [role="main"]')
  if (!main || !document.querySelector('input[name="MyEbayNode_AjaxHandler_watchlist_remove_and_get_entries_POSTToken"]')) {
    throw new Error('eBay native Watchlist document unavailable')
  }
  const clean = (node: Element | null): string => {
    if (!node) return ''
    const copy = node.cloneNode(true)
    if (!(copy instanceof Element)) return ''
    for (const hidden of copy.querySelectorAll('.clipped, script, style, [hidden], [aria-hidden="true"]')) hidden.remove()
    return copy.textContent.replace(/\s+/gu, ' ').trim()
  }
  const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (const details of main.querySelectorAll('.m-item-3-col__column--details')) {
    if (details.closest('[hidden], [aria-hidden="true"]')) continue
    const card = details.parentElement
    const link = details.querySelector<HTMLAnchorElement>('[data-testid="title"] a[href]')
    const url = link && URL.parse(link.href)
    const id = url?.origin === expected && !url.username && !url.password
      ? /^\/itm\/(?:[^/]+\/)?([1-9][0-9]{8,14})\/?$/.exec(url.pathname)?.[1] : undefined
    const title = clean(link)
    const price = card && clean(card.querySelector('[data-testid="price"] .BOLD, [data-testid="price"]'))
    if (!id || !title || !price || rows.has(id)) throw new Error('eBay returned an invalid or duplicate Watchlist item')
    const shipping = clean(card.querySelector('[data-testid="logistics-cost"]'))
    const timeLeft = clean(card.querySelector('[data-testid="time-left"]'))
    rows.set(id, { id, title, url: `${expected}/itm/${id}`,
      summary: ['eBay US · Active Watchlist · native first page', price, shipping, timeLeft].filter(Boolean).join(' · ') })
  }
  if (!rows.size) throw new Error('eBay returned no readable active Watchlist items')
  return { status: 'captured' as const, actor, rows: [...rows.values()] }
}

const actor: FeedPageActor = {
  url: watchlist,
  async verifyActor(page) {
    const result = await page.evaluate(readWatchlistDocument, { origin, target: watchlist, items: false })
    return result.status === 'auth-required' ? null : result.actor
  },
}

const read: LocalFeedReader = async ({ page, actor: expectedActor }) => {
  if (!page) throw new FeedAuthRequiredError()
  await page.goto(watchlist)
  const result = await page.evaluate(readWatchlistDocument, { origin, target: watchlist, items: true })
  if (result.status === 'auth-required') throw new FeedAuthRequiredError()
  if (expectedActor !== undefined && result.actor !== expectedActor) throw new FeedAuthRequiredError()
  const after = await actor.verifyActor(page)
  if (after !== result.actor) throw new FeedUnavailableError('eBay account changed while reading the Watchlist')
  return result.rows
}

/** Read the provider's first active-Watchlist page; custom lists, ended items and browsing history are outside this view. */
export const ebayWatchlistFeed = defineFeedSource('Ebay', origin, {
  F6: { driver: 'local', browser: true, authentication: 'required', origin: watchlist, authPage: actor, args: {}, read },
})

/** English eBay US saved-search new-listing alerts delivered directly to the selected Gmail account. */
export const ebaySavedSearchAlertFeed = defineFeedSource('Ebay', origin, {
  F2: publisherGmailCommand({
    sender: 'ebay@ebay.com', label: 'eBay saved-search alerts', requireNonempty: true, requireDirectRecipient: true,
    accept(message) {
      const text = message.content.replace(/\s+/gu, ' ')
      if (!/New day, new search matches/iu.test(text) || !/Manage search alerts or unsave a search in My eBay/iu.test(text)
        || !/\b[1-9][0-9]{0,5}\s+new:\s*\S/iu.test(text)) return false
      const accountNotice = /\b(?:receipt|invoice|refund|verification|security|password|order confirmed|order confirmation)\b/iu
      if (accountNotice.test(message.title)) return false
      const links = message.links.flatMap((href) => {
        const url = URL.parse(href)
        return url?.origin === origin && !url.username && !url.password ? [url] : []
      })
      return links.some(url => /^\/(?:myb\/SavedSearches|mye\/myebay\/savedsearches)\/?$/iu.test(url.pathname))
        && links.some(url => url.pathname === '/sch/i.html' && url.searchParams.get('_svsrch') === '1'
          && url.searchParams.get('_sop') === '10')
        && links.some(url => /^\/itm\/(?:[^/]+\/)?[1-9][0-9]{8,14}\/?$/u.test(url.pathname))
    },
  }),
})

/** Delivered Epic Store opt-in newsletters in Gmail; account notices, receipts and in-store follows are outside this view. */
export const epicNewsletterFeed = defineFeedSource('Epic Games Store', 'https://store.epicgames.com', {
  F2: publisherGmailCommand({
    senderDomain: 'email.epicgames.com', label: 'Epic Games Store newsletter', requireNonempty: true, requireDirectRecipient: true,
    accept(message) {
      const unsubscribe = message.headers.filter(header => header.key === 'list-unsubscribe')
      if (unsubscribe.length !== 1 || !/<(?:https:\/\/[^<>\s]+|mailto:[^<>\s]+)>/iu.test(unsubscribe[0]?.value ?? '')) return false
      const transactional = /\b(?:receipt|invoice|refund|verification|security|password|authentication)\b|验证码|驗證碼|領収書|收据|收據/iu
      if (transactional.test(message.title)) return false
      if (/verification code|reset your password|two-factor authentication|invoice number/iu.test(message.content)) return false
      const body = [message.text, message.html].filter(Boolean).join('\n')
      return /Epic Games Store/iu.test(message.content) && /https:\/\/store\.epicgames\.com\//iu.test(body)
    },
  }),
})
