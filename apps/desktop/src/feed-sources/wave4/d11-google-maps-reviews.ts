/** Public review previews and owner posts for selected Google Maps businesses. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.google.com'
const selection = '(?:https://(?:www|maps)\\.google\\.com/maps\\?cid=)?([1-9][0-9]{0,19})'
const reviewCard = '[role="main"] div[data-review-id][aria-label]'
const ownerShare = 'https://posts\\.gle/[A-Za-z0-9_-]{4,64}(?:\\?g_st=[A-Za-z0-9_-]{1,64})?'
const ownerList = '[role="list"][aria-label="Latest from the owner"][data-feature-id]'
const ownerDialog = '[role="dialog"] article[data-feature-id][data-post-id]'
const morePostText = '[role="button"][jsname="WUPT1e"]'

function captureReviews({ origin: expected, cid, expand }: { origin: string; cid: string; expand: boolean }) {
  const actual = new URL(location.href)
  const placeId = /!1s0x[0-9a-f]+:0x([0-9a-f]{1,16})(?:!|\/|$)/i.exec(actual.pathname)?.[1]
  const matches = actual.pathname === '/maps' && actual.searchParams.get('cid') === cid
    || actual.pathname.startsWith('/maps/place/') && placeId && BigInt(`0x${placeId}`).toString() === cid
  const panel = document.querySelector('[role="main"]')
  const clean = (node: Element | null | undefined) => node?.textContent.trim() || ''
  const place = clean(panel?.querySelector('h1'))
  if (actual.origin !== expected || !matches || !panel || !place) throw new Error('Google Maps opened another place')
  const cards = [...panel.querySelectorAll('div[data-review-id][aria-label]')].slice(0, 20)
  const toggle = 'button[jsaction*="review.expandReview"][aria-expanded="false"]'
  if (expand) {
    for (const card of cards) for (const button of card.querySelectorAll<HTMLButtonElement>(toggle)) button.click()
    return []
  }
  const rows = new Map<string, {
    id: string
    title: string
    url: string
    summary: string
    content: { format: 'text'; text: string; truncated?: true }
  }>()
  for (const card of cards) {
    const rawId = card.getAttribute('data-review-id')
    const author = card.getAttribute('aria-label')?.trim()
    const rating = card.querySelector('[role="img"][aria-label]')?.getAttribute('aria-label')
    if (!rawId || !/^[A-Za-z0-9_-]{12,200}$/.test(rawId) || !author || !rating || !/^[1-5] stars?$/.test(rating)) continue
    const body = clean(card.querySelector('.MyEned > .wiI7pd'))
    const owner = [...card.querySelectorAll('.CDe7pd')].find(node => clean(node.querySelector('.fontTitleSmall')) === 'Response from the owner')
    const reply = clean(owner?.querySelector('.wiI7pd'))
    const summary = reply ? `${rating} · Owner replied` : rating
    const text = [body || rating, reply && `Response from the owner\n${reply}`].filter(Boolean).join('\n\n')
    const id = `review:${cid}:${rawId}`
    rows.set(id, { id, title: `${place} · ${author}`, url: `${expected}/maps?cid=${cid}`, summary,
      content: { format: 'text', text, ...(card.querySelector(toggle) && { truncated: true as const }) },
    })
  }
  if (!rows.size) throw new Error('Google Maps did not show a review preview for the selected place')
  return [...rows.values()]
}

const read: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.place === 'string' ? args.place : ''
  const cid = new RegExp(`^${selection}$`).exec(input)?.[1]
  if (!page || !cid || BigInt(cid) > 18_446_744_073_709_551_615n) throw new Error('Select a Google Maps place CID')
  await page.goto(`${origin}/maps?cid=${cid}&hl=en`)
  await page.wait({ selector: reviewCard })
  await page.evaluate(captureReviews, { origin, cid, expand: true })
  return page.evaluate(captureReviews, { origin, cid, expand: false })
}

function openOwnerUpdates({ origin: expected, ownerList }: { origin: string; ownerList: string }) {
  const url = new URL(location.href)
  const cids = url.searchParams.getAll('ludocid')
  const lists = document.querySelectorAll(ownerList)
  const list = lists[0]
  const feature = list?.getAttribute('data-feature-id') ?? ''
  const suffix = /^0x[0-9a-f]{1,16}:0x([0-9a-f]{1,16})$/i.exec(feature)?.[1]
  const cid = cids[0]
  if (url.origin !== expected || url.pathname !== '/search' || cids.length !== 1
    || !url.searchParams.get('lpsid') || !suffix || !cid || BigInt(`0x${suffix}`).toString() !== cid || !list || lists.length !== 1) {
    throw new Error('Google did not open the shared business’s owner updates')
  }
  const cards = [...list.querySelectorAll('[role="listitem"] [data-post-id]')].slice(0, 10)
  const ids = cards.map(card => card.getAttribute('data-post-id') ?? '')
  if (!ids.length || new Set(ids).size !== ids.length || ids.some(id => !/^[1-9][0-9]{0,19}$/.test(id))
    || cards.some(card => card.getAttribute('data-feature-id') !== feature)) {
    throw new Error('Google returned mismatched owner post cards')
  }
  const first = cards[0]?.querySelector<HTMLElement>('[role="button"]')
  if (!first) throw new Error('Google owner updates are unavailable')
  first.click()
  return { cid, feature, ids }
}

function captureOwnerUpdates({ origin: expected, cid, feature, ids, more, expand }: {
  origin: string
  cid: string
  feature: string
  ids: string[]
  more: string
  expand: boolean
}) {
  const url = new URL(location.href)
  const cids = url.searchParams.getAll('ludocid')
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(dialog =>
    !dialog.closest('[hidden], [aria-hidden="true"]') && !/display:\s*none/.test(dialog.getAttribute('style') ?? '')
    && dialog.querySelector('[role="heading"]')?.textContent.trim() === 'Updates')
  const dialog = dialogs[0]
  if (url.origin !== expected || url.pathname !== '/search' || cids.length !== 1 || cids[0] !== cid || !dialog || dialogs.length !== 1) {
    throw new Error('Google did not display the selected business’s owner updates')
  }
  const posts = [...dialog.querySelectorAll('article[data-post-id][data-feature-id]')]
  return ids.flatMap((postId) => {
    const matching = posts.filter(post => post.getAttribute('data-post-id') === postId)
    const post = matching[0]
    if (!post || matching.some(candidate => candidate.getAttribute('data-feature-id') !== feature)) {
      throw new Error('Google returned a different business’s update')
    }
    const button = post.querySelector<HTMLElement>(more)
    const canExpand = button?.textContent.trim() === 'More' && button.style.display !== 'none' && !button.hidden
    if (expand) {
      if (canExpand) button.click()
      return []
    }
    const body = post.querySelector('.ILesAc .A5yTVb')?.textContent.trim()
    const business = post.querySelector('.LHVjrc')?.textContent.trim()
    const date = post.querySelector('.aYexud')?.textContent.trim()
    if (!business || !date || !body) return []
    const firstLine = body.split('\n', 1)[0]?.trim() || body
    const title = firstLine.length <= 120 ? firstLine : firstLine.slice(0, 119).trimEnd() + '…'
    const absolute = /^[A-Z][a-z]{2} [1-9][0-9]?, 20[0-9]{2}$/.test(date) ? Date.parse(date + ' UTC') : NaN
    return [{
      id: `post:${cid}:${postId}`, title, summary: `${business} · ${date}`,
      ...(Number.isFinite(absolute) && { publishedAt: new Date(absolute).toISOString().slice(0, 10) }),
      content: { format: 'text', text: body, ...((canExpand || body.endsWith('…')) && { truncated: true }) },
    }]
  })
}

const readOwnerUpdates: LocalFeedReader = async ({ page, args }) => {
  const link = typeof args.share === 'string' ? args.share : ''
  if (!page || !new RegExp(`^${ownerShare}$`).test(link)) throw new Error('Select a Google Business Profile post share link')
  const target = new URL(link)
  target.search = ''
  await page.goto(target.href)
  await page.wait({ selector: ownerList })
  const place = await page.evaluate(openOwnerUpdates, { origin, ownerList })
  await page.wait({ selector: ownerDialog })
  const query = { ...place, origin, more: morePostText }
  await page.evaluate(captureOwnerUpdates, { ...query, expand: true })
  await page.wait(1)
  const posts = await page.evaluate(captureOwnerUpdates, { ...query, expand: false })
  if (!posts.length) throw new Error('Google owner updates did not expose any post text')
  return posts
}

/** Collect public Overview reviews or posts from the business selected by a provider share link. */
export const googleMapsReviewFeeds = defineFeedSource('Google Maps商家', origin, {
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'query', argument: 'place', pattern: selection }, parameters: [{ name: 'place', required: true }], read,
    fields: { content: 'content', contentFormat: 'text' },
  },
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'share', pattern: ownerShare }, parameters: [{ name: 'share', required: true }],
    read: readOwnerUpdates, fields: { content: 'content', contentFormat: 'text' },
  },
})
