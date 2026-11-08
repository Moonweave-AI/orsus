/** Harvard Wyss Institute's annual Most-read stories and their public article bodies. */
import { defaultTreeAdapter, parse, serialize } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, hasClass, text } from './d11-html.ts'

const ORIGIN = 'https://wyss.harvard.edu'
const REVIEW = /^https:\/\/wyss\.harvard\.edu\/news\/a-year-in-review-(20[0-9]{2})\/$/
const STORY = /^https:\/\/wyss\.harvard\.edu\/news\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/
const INVALID_BOARD = 'Invalid Wyss Institute Most-read stories'

function parseStories(body: string, target: string): readonly ParsedFeedItem[] {
  const year = REVIEW.exec(target)?.[1]
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const article = element(page, node => node.tagName === 'article' && hasClass(node, 'article--news'))
  if (!year || !canonical || attribute(canonical, 'href') !== target || !article
    || classText(article, 'font__h1').toLowerCase() !== `a year in review: ${year}`) throw new Error(INVALID_BOARD)
  const content = element(article, node => hasClass(node, 'article__body'))
  const blocks = content?.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)) ?? []
  const heading = blocks.findIndex(node => node.tagName === 'h3' && text(node) === 'Most-read stories')
  const lead = blocks[heading + 1]
  const group = blocks[heading + 2]
  if (heading < 0 || lead?.tagName !== 'p' || !/most-read news stories includ(?:e|ed) the following/i.test(text(lead))
    || !group || !hasClass(group, 'callout_posts_section')) throw new Error(INVALID_BOARD)
  const list = element(group, node => node.tagName === 'ul' && hasClass(node, 'list-callout-posts-simple'))
  const rows = list?.childNodes.filter(node => defaultTreeAdapter.isElementNode(node)) ?? []
  if (!rows.length) throw new Error(INVALID_BOARD)
  const seen = new Set<string>()
  return rows.map((row) => {
    const link = row.tagName === 'li' && element(row, node => node.tagName === 'a')
    const url = link && attribute(link, 'href')
    const title = link && classText(link, 'list-article__title')
    const description = link && classText(link, 'list-article__text')
    if (!url || !STORY.test(url) || url === target || !title || seen.has(url)) throw new Error(INVALID_BOARD)
    seen.add(url)
    const label = `Wyss Institute · ${year} Most-read stories`
    return { id: url, url, title, summary: description ? `${label} · ${description}` : label }
  })
}

/** Read a selected official Wyss annual review's Most-read stories in publication order. */
export const wyssLabPopularInput: FeedInputAdapter = {
  input: 'site', flows: ['F4'], format: 'xml', fixedOrigin: ORIGIN, accept: 'text/html',
  resolve(input, flow) {
    return flow === 'F4' && REVIEW.test(input) ? new URL(input) : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Wyss Institute returned HTTP ${response.status}`)
    return parseStories(await response.text(), url.href)
  },
}

/** Read only the exact retained Wyss Institute news article. */
export const wyssLabPopularDetail: NativeFeedDetailRoute = {
  sourceName: '高校实验室公告', accept: 'text/html',
  resolve(item, flow) {
    return flow === 'F4' && item.url === item.id && STORY.test(item.id) && !REVIEW.test(item.id)
      ? new URL(item.id) : undefined
  },
  parse(body, item) {
    if (item.url !== item.id || !STORY.test(item.id) || REVIEW.test(item.id)) return undefined
    const page = parse(body)
    const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
    if (!canonical || attribute(canonical, 'href') !== item.url) return undefined
    const article = element(page, node => node.tagName === 'article' && hasClass(node, 'article--news'))
    const content = article && element(article, node => hasClass(node, 'article__body'))
    return content && text(content) ? { text: serialize(content), format: 'html' } : undefined
  },
}
