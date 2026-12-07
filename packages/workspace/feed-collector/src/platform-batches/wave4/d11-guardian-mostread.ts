/** The Guardian's cross-edition Most Read list in publisher order. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parse } from 'parse5'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from './d11-html.ts'

const ORIGIN = 'https://www.theguardian.com'
const ARTICLE_PATH = /^\/[a-z-]+(?:\/[a-z-]+)?\/\d{4}\/[a-z]{3}\/\d{2}\/[a-z0-9-]+\/?$/

function mostRead(body: string): readonly ParsedFeedItem[] {
  const response: unknown = JSON.parse(body)
  if (!response || typeof response !== 'object' || !('html' in response) || typeof response.html !== 'string') {
    throw new Error('Invalid Guardian Most Read response')
  }
  const module = element(parse(response.html), node => attribute(node, 'id') === 'popular-trails')
  const pane = module && element(module, node => attribute(node, 'id') === 'tabs-popular-1'
    && attribute(node, 'data-link-context') === 'most-read/')
  const list = pane && element(pane, node => node.tagName === 'ul' && hasClass(node, 'headline-list'))
  if (!list) throw new Error('Missing Guardian Most Read list')

  const rows = [...elements(list)].filter(node => node.tagName === 'li' && hasClass(node, 'headline-list__item'))
  if (!rows.length || rows.length > 10) throw new Error('Invalid Guardian Most Read list length')
  const seen = new Set<string>()
  return rows.map((row, index) => {
    const rank = index + 1
    const numbered = element(row, node => hasClass(node, 'headline-list__link')
      && attribute(node, 'data-link-name') === `${rank} | text`)
    const link = numbered && element(numbered, node => node.tagName === 'a' && hasClass(node, 'fc-item__link'))
    const headline = link && element(link, node => hasClass(node, 'js-headline-text'))
    const url = link && URL.parse(attribute(link, 'href') ?? '')
    const title = headline && text(headline)
    if (!url || url.origin !== ORIGIN || url.username || url.password || !ARTICLE_PATH.test(url.pathname) || !title) {
      throw new Error('Invalid Guardian Most Read entry')
    }
    const id = ORIGIN + url.pathname
    if (seen.has(id)) throw new Error('Duplicate Guardian Most Read article')
    seen.add(id)
    return { id, url: id, title, summary: `Most Read · Across the Guardian · #${rank}` }
  })
}

/** Read the publisher's current public Most Read module across editions. */
export const guardianMostReadRoutes: readonly FeedRoute[] = [{
  sourceName: 'The Guardian', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
  url: 'https://api.nextgen.guardianapps.co.uk/most-read.json', parse: mostRead,
}]
