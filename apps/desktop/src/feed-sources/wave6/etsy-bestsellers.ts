/** Etsy feature candidates admitted only after the exact listing exposes Etsy's sales-based Bestseller badge. */
import { defineFeedSource, FeedUnavailableError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { etsyConsumerFeeds } from '../wave4/d11-etsy.ts'
import { readEtsyBestsellerCandidates } from '../wave4/d11-etsy-public.ts'

const origin = 'https://www.etsy.com'

const read: LocalFeedReader = async (context) => {
  const detail = etsyConsumerFeeds.detail?.command
  if (!context.page || detail?.driver !== 'local') {
    throw new FeedUnavailableError('Etsy bestseller listing reader unavailable')
  }
  const response: unknown = await readEtsyBestsellerCandidates(context)
  if (!Array.isArray(response)) throw new FeedUnavailableError('Invalid Etsy feature candidates')
  const rows: { id: string; title: string; url: string; summary: string; content: string }[] = []
  const candidates: readonly unknown[] = response
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || !('id' in candidate) || typeof candidate.id !== 'string'
      || !/^[1-9][0-9]{4,19}$/.test(candidate.id)) throw new FeedUnavailableError('Invalid Etsy feature listing identity')
    const id = candidate.id
    const description = await detail.read({ ...context, args: { ...context.args, id } })
    if (!Array.isArray(description) || description.length !== 1) throw new FeedUnavailableError('Invalid Etsy listing description')
    const item: unknown = description[0]
    if (!item || typeof item !== 'object' || !('id' in item) || item.id !== id || !('title' in item) || typeof item.title !== 'string'
      || !('url' in item) || typeof item.url !== 'string' || !('content' in item) || typeof item.content !== 'string') {
      throw new FeedUnavailableError('Etsy returned another listing description')
    }
    const badge = await context.page.evaluate(({ origin: expected, id: selected }) => {
      const matches = (value: URL | null) => value?.origin === expected && !value.username && !value.password
        && /^\/listing\/([1-9][0-9]{4,19})(?:\/[A-Za-z0-9%_-]{1,240})?\/?$/.exec(value.pathname)?.[1] === selected
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      if (!matches(URL.parse(location.href)) || !canonical || !matches(URL.parse(canonical))) throw new Error('Etsy opened another bestseller listing')
      const main = document.querySelector('main')
      const heading = main?.querySelector('h1')
      if (!main || !heading) throw new Error('Etsy listing title unavailable')
      // Etsy places this listing's sales badge before its title; seller prose and related cards follow it.
      const labels = [...main.querySelectorAll('*')].filter(node => node !== heading
        && !node.closest('script, style, template, [data-product-details-description-text-content], #listing-description-text')
        && Boolean(node.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING))
      const text = (node: Element) => node.textContent.replace(/\s+/gu, ' ').trim()
      const bestseller = labels.some(node => text(node) === 'Bestseller')
      const explanation = labels.some(node => text(node) === 'This item has had a high sales volume over the past 6 months.')
      const region = document.body.getAttribute('data-region')
      if (!region || !/^[A-Z]{2}$/.test(region)) throw new Error('Etsy bestseller region unavailable')
      return { confirmed: bestseller && explanation, region }
    }, { origin, id })
    if (badge.confirmed) rows.push({ id, title: item.title, url: item.url,
      summary: `Etsy Bestseller badge · high sales volume over the past 6 months · ${badge.region} · badge-confirmed feature subset`,
      content: item.content })
  }
  if (!rows.length) throw new FeedUnavailableError('Etsy feature contains no badge-confirmed bestseller listings')
  return rows
}

/** Preserve feature order for its first page's badge-confirmed listings; this is not a global sales ranking. */
export const etsyBestsellerFeed = defineFeedSource('Etsy', origin, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read,
    fields: { content: 'content', contentFormat: 'text' } },
})
