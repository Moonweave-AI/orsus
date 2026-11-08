/** Read public Yelp Connect posts or customer reviews from a selected business page. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.yelp.com'
const aliasPattern = '(?:[a-zA-Z0-9-]|%[0-9a-fA-F]{2}){1,180}'
const selectorPattern = `(?:reviews:)?(?:https://www\\.yelp\\.com/biz/)?${aliasPattern}/?`

const read: LocalFeedReader = async ({ page, args }) => {
  const selection = typeof args.business === 'string' ? args.business : ''
  if (!page || !new RegExp(`^${selectorPattern}$`).test(selection)) throw new Error('Select a Yelp business')
  const reviews = selection.startsWith('reviews:')
  const input = reviews ? selection.slice('reviews:'.length) : selection
  const path = new URL(input.startsWith('https:') ? input : `/biz/${input}`, origin).pathname.replace(/\/$/, '')
  const alias = decodeURIComponent(path.slice('/biz/'.length))
  if (!/^[\p{L}\p{M}\p{N}-]+$/u.test(alias)) throw new Error('Invalid Yelp business alias')
  const url = new URL(path, origin).href
  await page.goto(url)
  return page.evaluate(({ origin: expected, alias: selected, url: target, reviews }) => {
    const matches = (address: string) => {
      const pageUrl = URL.parse(address)
      if (!pageUrl || pageUrl.origin !== expected || pageUrl.username || pageUrl.password) return false
      const path = /^\/biz\/([^/]+)\/?$/.exec(pageUrl.pathname)
      return path !== null && decodeURIComponent(path[1] ?? '') === selected
    }
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (!canonical || !matches(canonical) || !matches(location.href)) throw new Error('Yelp opened another business page')
    const raw = document.querySelector('script[type="application/json"][data-apollo-state]')?.textContent.trim()
    if (!raw || raw.length > 2_000_000 || !raw.startsWith('<!--') || !raw.endsWith('-->')) {
      throw new Error('Yelp business data unavailable')
    }
    // Yelp HTML-escapes the Apollo cache inside its inert script.
    const escaped = document.createElement('textarea')
    escaped.innerHTML = raw.slice(4, -3)
    const object = (value: unknown): Record<string, unknown> | undefined => value !== null
      && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    const cache = object(JSON.parse(escaped.value))
    const root = object(cache?.ROOT_QUERY)
    const businessRefs = Object.entries(root ?? {}).flatMap(([key, value]) => {
      const id = /^business\(\{"encid":"([A-Za-z0-9_-]{22})"\}\)$/.exec(key)?.[1]
      return id && object(value)?.__ref === `Business:${id}` ? [id] : []
    })
    const [businessId] = businessRefs
    const business = businessId && object(cache?.[`Business:${businessId}`])
    if (!business || businessRefs.length !== 1 || business.__typename !== 'Business'
      || business.encid !== businessId || business.alias !== selected) throw new Error('Yelp did not identify the selected business')
    if (reviews) {
      if (business.reviewCount === 0) return []
      const section = document.querySelector('section[aria-label="Recommended Reviews"]')
      if (!section) throw new Error('Yelp business reviews unavailable')
      const rows = new Map<string, { id: string; title: string; url: string; publishedAt: string; content?: string; summary?: string }>()
      for (const marker of section.querySelectorAll('[data-testid^="reactions-wrapper-"]')) {
        const id = /^reactions-wrapper-([A-Za-z0-9_-]{22})$/u.exec(marker.getAttribute('data-testid') ?? '')?.[1]
        const row = marker.closest('li')
        const author = row?.querySelector('[role="region"][aria-label]')?.getAttribute('aria-label')?.trim()
        const rating = row?.querySelector('[role="img"][aria-label$=" star rating"]')
        const stars = /^([1-5]) star rating$/u.exec(rating?.getAttribute('aria-label') ?? '')?.[1]
        const bodyNode = row?.querySelector('p span[lang]')
        const date = bodyNode && [...(row?.querySelectorAll('span') ?? [])]
          .filter(value => Boolean(value.compareDocumentPosition(bodyNode) & Node.DOCUMENT_POSITION_FOLLOWING))
          .map(value => value.textContent.trim())
          .find(value => /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/u.test(value))
        const timestamp = date ? Date.parse(`${date} UTC`) : Number.NaN
        const body = bodyNode?.cloneNode(true)
        if (!id || !author || !stars || !Number.isFinite(timestamp) || !(body instanceof HTMLElement)) {
          throw new Error('Yelp returned an invalid customer review')
        }
        body.querySelectorAll('br').forEach((line) => { line.replaceWith('\n') })
        const content = body.textContent.trim()
        if (!content) throw new Error('Yelp customer review text unavailable')
        const reviewUrl = new URL(target)
        reviewUrl.searchParams.set('hrid', id)
        const truncated = [...(row?.querySelectorAll('button') ?? [])].some(button => button.textContent.trim() === 'Read more')
        rows.set(id, {
          id: `review:${id}`, title: `${author} · ${stars}/5`, url: reviewUrl.href,
          publishedAt: new Date(timestamp).toISOString().slice(0, 10), ...(truncated ? { summary: content } : { content }),
        })
        if (rows.size === 10) break
      }
      if (!rows.size) throw new Error('Yelp business reviews unavailable')
      return [...rows.values()]
    }
    const posts = object(business['nonDeletedPosts({"after":null,"first":30})'])
    if (posts?.__typename !== 'BusinessPostConnection' || !Array.isArray(posts.edges) || posts.edges.length > 30) {
      throw new Error('Yelp business updates unavailable')
    }
    if (posts.edges.length && !document.querySelector('section[aria-label="Updates From This Business"]')) {
      throw new Error('Yelp did not show the business updates section')
    }
    const rows = new Map<string, { id: string; title: string; url: string; content: string; publishedAt: string }>()
    for (const value of posts.edges) {
      const edge = object(value)
      const ref = object(edge?.node)?.__ref
      const id = typeof ref === 'string' ? /^BusinessPost:([A-Za-z0-9_-]{22})$/.exec(ref)?.[1] : undefined
      const post = id && object(cache?.[`BusinessPost:${id}`])
      const title = post && typeof post.headline === 'string' && post.headline.trim()
      const content = post && typeof post.description === 'string' && post.description.trim()
      const publishedAt = post && object(post.created)?.utcDateTime
      if (!id || !post || post.__typename !== 'BusinessPost' || post.encId !== id
        || !title || title.length > 512 || !content || content.length > 10_000 || typeof publishedAt !== 'string'
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(publishedAt) || !Number.isFinite(Date.parse(publishedAt))) {
        throw new Error('Yelp returned an invalid business update')
      }
      rows.set(id, { id: `post:${id}`, title, content, url: target, publishedAt })
    }
    return [...rows.values()]
  }, { origin, alias, url, reviews })
}

/** Collect Yelp Connect posts by default and customer reviews when selected with `reviews:`. */
export const yelpBusinessFeeds = defineFeedSource('Yelp', origin, {
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'actor', argument: 'business', pattern: selectorPattern },
    parameters: [{ name: 'business', required: true }], read,
    fields: { content: 'content', contentFormat: 'text' },
  },
})
