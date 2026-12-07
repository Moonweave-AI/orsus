/** Expedia Group press releases distributed through its PR Newswire channel. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from './d11-html.ts'

const ORIGIN = 'https://www.prnewswire.com'
const CHANNEL = '/news/expedia-group/'
const RELEASES = ORIGIN + CHANNEL
const RELEASE_PATH = /^\/news-releases\/[a-z0-9-]{1,280}-([1-9][0-9]{8})\.html$/

function releaseAddress(href: string): { id: string; url: URL } | undefined {
  const url = URL.parse(href, ORIGIN)
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  const id = RELEASE_PATH.exec(url.pathname)?.[1]
  return id ? { id, url } : undefined
}

function headingText(heading: DefaultTreeAdapterTypes.Element): string {
  return heading.childNodes.filter(node => !defaultTreeAdapter.isElementNode(node) || node.tagName !== 'small')
    .map(node => text(node)).filter(Boolean).join(' ')
}

function releaseDate(label: string): string | undefined {
  const [, month, day, year] = new RegExp(
    String.raw`^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (0?[1-9]|[12][0-9]|3[01]), (20[0-9]{2})`
    + String.raw`, (?:[01][0-9]|2[0-3]):[0-5][0-9] ET$`,
    '',
  ).exec(label) ?? []
  if (!month || !day || !year) return undefined
  const epoch = Date.parse(`${day} ${month} ${year} UTC`)
  if (!Number.isFinite(epoch)) return undefined
  const date = new Date(epoch).toISOString().slice(0, 10)
  return Number(date.slice(-2)) === Number(day) ? date : undefined
}

function parseReleases(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const main = element(page, node => node.tagName === 'main' && hasClass(node, 'headline-listing'))
  const heading = main && element(main, node => node.tagName === 'h1')
  const list = main && element(main, node => hasClass(node, 'card-list'))
  if (!canonical || attribute(canonical, 'href') !== RELEASES || !heading || headingText(heading) !== 'News from Expedia Group' || !list) {
    throw new Error('Invalid Expedia Group PR Newswire channel')
  }

  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(list)) {
    if (!hasClass(row, 'newsCards')) continue
    const link = element(row, node => node.tagName === 'a' && hasClass(node, 'newsreleaseconsolidatelink'))
    const address = link && releaseAddress(attribute(link, 'href') ?? '')
    const titleNode = link && element(link, node => node.tagName === 'h3')
    const title = titleNode && headingText(titleNode)
    const date = titleNode && element(titleNode, node => node.tagName === 'small')
    const publishedAt = date && releaseDate(text(date))
    const teaser = link && element(link, node => node.tagName === 'p' && hasClass(node, 'remove-outline'))
    const summary = teaser && text(teaser)
    if (!address || !title || !publishedAt || items.has(address.id)) throw new Error('Invalid Expedia Group press release card')
    items.set(address.id, { id: address.id, url: address.url.href, title, publishedAt, ...(summary && { summary }) })
  }
  if (!items.size) throw new Error('Missing Expedia Group press release cards')
  return [...items.values()]
}

/** Current first page of the publisher channel in PR Newswire’s displayed order. */
export const expediaPressReleases: FeedRoute = {
  sourceName: 'Expedia', flow: 'F5', url: RELEASES, userAgent: DEFAULT_USER_AGENT, parse: parseReleases,
}

/** Read the full release only when its address and declared publisher match the retained item. */
export const expediaPressReleaseDetail: NativeFeedDetailRoute = {
  sourceName: 'Expedia', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    const address = item.url && releaseAddress(item.url)
    return flow === 'F5' && address && address.id === item.id ? address.url : undefined
  },
  parse(body, item) {
    const page = parse(body)
    const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
    const address = canonical && releaseAddress(attribute(canonical, 'href') ?? '')
    if (!address || address.url.href !== item.url || address.id !== item.id) return undefined
    const attribution = element(page, node => node.tagName === 'h2' && hasClass(node, 'meta') && text(node) === 'News provided by')
    const publisher = attribution?.parentNode && element(attribution.parentNode, node => node.tagName === 'a' && text(node) === 'Expedia Group')
    const publisherHref = publisher && attribute(publisher, 'href')
    if (!publisherHref || URL.parse(publisherHref, ORIGIN)?.href !== RELEASES) return undefined
    const release = element(page, node => node.tagName === 'section' && hasClass(node, 'release-body'))
    const article = release && element(release, node => hasClass(node, 'release-content'))
    if (!article) return undefined
    for (const node of [...elements(article)]) {
      if (['script', 'style'].includes(node.tagName) || hasClass(node, 'continue-reading') || hasClass(node, 'inline-gallery-container')) {
        defaultTreeAdapter.detachNode(node)
      }
    }
    return text(article) ? { text: serialize(article).trim(), format: 'html' } : undefined
  },
}
