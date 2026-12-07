/** Publisher-ranked articles from crypto news homepages. */
import { parse } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text } from './d11-html.ts'

const cointelegraph = 'https://cointelegraph.com'
const cointelegraphArticle = /^\/news\/[a-z\d]+(?:-[a-z\d]+)+$/

function cointelegraphMostRead(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const list = element(page, node => attribute(node, 'data-testid') === 'post-most-read'
    && attribute(node, 'data-card-source') === 'home_most_read')
  const section = list?.parentNode
  if (!list || !section || !element(section, node => node.tagName === 'h2' && text(node) === 'Most read')
    || !element(section, node => node.tagName === 'span' && text(node) === '24h')) {
    throw new Error('Cointelegraph 24-hour Most read list unavailable')
  }
  const cards = [...elements(list)].filter(node => node.tagName === 'article' && attribute(node, 'data-testid') === 'article-card')
  if (cards.length === 0) throw new Error('Cointelegraph Most read list has no articles')
  const items = new Map<string, ParsedFeedItem>()
  for (const [index, card] of cards.slice(0, 10).entries()) {
    const path = attribute(card, 'data-card-href')
    const slug = attribute(card, 'data-card-slug')
    const headline = element(card, node => node.tagName === 'h3' && attribute(node, 'data-testid') === 'article-card__title')
    const title = headline && text(headline)
    const link = element(card, node => node.tagName === 'a' && attribute(node, 'href') === path)
    if (!path || !cointelegraphArticle.test(path) || path !== `/news/${slug}` || !link || !title || items.has(path)) {
      throw new Error('Invalid Cointelegraph Most read entry')
    }
    items.set(path, { id: path, title: title.slice(0, 512), url: cointelegraph + path, summary: `Most read · 24h · #${index + 1}` })
  }
  return [...items.values()]
}

/** The publisher's 24-hour Most read module, in its displayed article order. */
export const cointelegraphMostReadRoute: FeedRoute = {
  sourceName: 'Cointelegraph', flow: 'F4', url: `${cointelegraph}/`, userAgent: DEFAULT_USER_AGENT, parse: cointelegraphMostRead,
}
