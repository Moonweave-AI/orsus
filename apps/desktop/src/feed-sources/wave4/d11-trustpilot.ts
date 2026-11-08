/** Trustpilot's public business reviews, company replies and category order by review count. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.trustpilot.com'
const domainPattern = '(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.){1,8}[a-zA-Z]{2,63}'
const reviewPagePattern = `https://www\\.trustpilot\\.com/review/(${domainPattern})/?`
const reviewIdPattern = '[a-f0-9]{24}'
const categoryPattern = '([A-Z]{2})/([a-z0-9]+(?:_[a-z0-9]+)*)'

type View = 'reviews' | 'activity' | 'ranking' | 'detail'

function captureTrustpilot({ origin: expected, view, selector, country }: {
  origin: string
  view: View
  selector: string
  country?: string
}) {
  const object = (value: unknown): Record<string, unknown> | undefined => value !== null
    && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  const text = (value: unknown): string | undefined => typeof value === 'string' ? value.trim() || undefined : undefined
  const timestamp = (value: unknown) => {
    const iso = text(value)
    return iso && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(iso) && Number.isFinite(Date.parse(iso)) ? iso : undefined
  }
  const raw = document.querySelector('script#__NEXT_DATA__[type="application/json"]')?.textContent
  if (location.origin !== expected || !raw || raw.length > 2_000_000) throw new Error('Trustpilot public data unavailable')
  const state = object(JSON.parse(raw))
  const props = object(object(state?.props)?.pageProps)
  const query = object(state?.query)
  const url = new URL(location.href)
  const path = url.pathname.replace(/\/$/, '')
  if (view === 'ranking') {
    const filters = object(props?.filters)
    const category = object(object(props?.categories)?.currentCategory)
    if (!country || path !== `/categories/${selector}` || state?.page !== '/categories/[categoryId]'
      || category?.categoryId !== selector || query?.categoryId !== selector || query.country !== country
      || filters?.country !== country || filters.sort !== 'reviews_count'
      || url.searchParams.get('country') !== country || url.searchParams.get('sort') !== 'reviews_count') {
      throw new Error('Trustpilot did not return the selected country and category in review-count order')
    }
    const businesses = object(props?.businessUnits)
    if (!Array.isArray(businesses?.businesses) || businesses.businesses.length > 20) throw new Error('Trustpilot category companies unavailable')
    let previous = Infinity
    const name = text(category.displayName)
    if (!name) throw new Error('Trustpilot category name unavailable')
    return businesses.businesses.map((entry: unknown) => {
      const business = object(entry)
      const id = text(business?.businessUnitId)
      const domain = text(business?.identifyingName)
      const title = text(business?.displayName)
      const count = business?.numberOfReviews
      if (!id || !/^[a-f0-9]{24}$/.test(id) || !domain || !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/i.test(domain)
        || !title || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > previous) {
        throw new Error('Invalid Trustpilot category company order')
      }
      previous = count
      const summary = `${name} · ${country} · Highest number of reviews · ${count} reviews`
      return { id: `company:${id}`, title, url: `${expected}/review/${domain}`, summary }
    })
  }

  const reviewRow = (value: unknown) => {
    const review = object(value)
    const id = text(review?.id)
    const title = text(review?.title)
    const body = text(review?.text)
    const score = review?.rating
    const dates = object(review?.dates)
    const reviewPublished = timestamp(dates?.publishedDate)
    if (!review || !id || !/^[a-f0-9]{24}$/.test(id) || !title || !reviewPublished || typeof score !== 'number'
      || !Number.isInteger(score) || score < 1 || score > 5 || review.filtered !== false || review.isPending !== false) {
      throw new Error('Invalid Trustpilot review')
    }
    const reply = object(review.reply)
    const replyBody = text(reply?.message)
    const replyDate = timestamp(reply?.updatedDate) ?? timestamp(reply?.publishedDate)
    if (reply && (!replyBody || !replyDate)) throw new Error('Invalid Trustpilot company reply')
    const reviewDate = timestamp(dates?.updatedDate) ?? reviewPublished
    const latest = replyDate && replyDate > reviewDate ? replyDate : reviewDate
    const summary = `${score}/5${replyBody ? ' · Company replied' : ''}`
    const content = [body ?? title, replyBody && `Company reply (${replyDate})\n${replyBody}`].filter(Boolean).join('\n\n')
    return { id, title, summary, content, publishedAt: view === 'activity' ? latest : reviewPublished, url: `${expected}/reviews/${id}` }
  }
  if (view === 'detail') {
    if (path !== `/reviews/${selector}` || state?.page !== '/reviews/[review]' || query?.review !== selector
      || object(props?.review)?.id !== selector) throw new Error('Trustpilot opened another review')
    return [reviewRow(props?.review)]
  }
  const unit = object(props?.businessUnit)
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
  if (path !== `/review/${selector}` || canonical !== `${expected}${path}` || state?.page !== '/review/[businessUnit]'
    || query?.businessUnit !== selector || unit?.identifyingName !== selector) {
    throw new Error('Trustpilot opened another business profile')
  }
  const filters = object(props?.filters)
  if (object(filters?.pagination)?.currentPage !== 1 || object(filters?.selected)?.sort !== 'recency'
    || !Array.isArray(props?.reviews) || props.reviews.length > 20) throw new Error('Trustpilot recent reviews unavailable')
  return props.reviews.map(reviewRow)
}

function read(view: View): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Trustpilot requires the platform browser')
    const input = typeof args.resource === 'string' ? args.resource : ''
    if (view === 'ranking') {
      const selection = new RegExp(`^${categoryPattern}$`).exec(input)
      const country = selection?.[1]
      const selector = selection?.[2]
      if (!country || !selector || selector.length > 120) throw new Error('Select a Trustpilot country and category')
      await page.goto(`${origin}/categories/${selector}?country=${country}&sort=reviews_count`)
      return page.evaluate(captureTrustpilot, { origin, view, selector, country })
    }
    const selector = view === 'detail' ? new RegExp(`^${reviewIdPattern}$`).exec(input)?.[0]
      : new RegExp(`^${reviewPagePattern}$`).exec(input)?.[1]?.toLowerCase()
    if (!selector) throw new Error('Select a Trustpilot business or review')
    await page.goto(`${origin}/${view === 'detail' ? 'reviews' : 'review'}/${selector}`)
    return page.evaluate(captureTrustpilot, { origin, view, selector })
  }
}

const command = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  parameters: [{ name: 'resource', required: true }], fields: { content: 'content', contentFormat: 'text' },
} as const

/** Collect public selected reviews and the platform's review-count category ranking. */
export const trustpilotPublicFeeds = defineFeedSource('Trustpilot', origin, {
  F3: { ...command, input: { kind: 'url', argument: 'resource', pattern: reviewPagePattern }, read: read('reviews') },
  F4: { ...command, input: { kind: 'query', argument: 'resource', pattern: categoryPattern }, read: read('ranking') },
  F5: { ...command, input: { kind: 'url', argument: 'resource', pattern: reviewPagePattern }, read: read('activity') },
}, {
  detail: { input: 'id', command: {
    ...command, input: { kind: 'account', argument: 'resource', pattern: reviewIdPattern }, read: read('detail'),
  } },
})
