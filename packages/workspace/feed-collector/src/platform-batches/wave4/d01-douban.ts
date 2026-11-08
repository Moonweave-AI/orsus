/** Public reviews by one selected Douban account. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const origin = 'https://www.douban.com'
const accountId = '[A-Za-z0-9_-]{1,64}'
const validAccount = new RegExp('^' + accountId + '$')
const profile = new RegExp('^/people/(' + accountId + ')/?$')
const reviewPage = new RegExp('^/people/(' + accountId + ')/reviews$')
const reviewUrl = /^https:\/\/(?:movie|book|music|game)\.douban\.com\/review\/([1-9][0-9]*)\/?$/

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find(attr => attr.name === name)?.value
}

function className(element: Element, name: string): boolean {
  return attribute(element, 'class')?.split(/\s+/).includes(name) === true
}

function* elements(node: Node): Iterable<Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) {
    for (const child of node.childNodes) yield* elements(child)
  }
}

function content(node: Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(content).join('') : ''
}

function parseAuthorReviews(body: string, account: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const list = [...elements(page)].find(element => className(element, 'review-list'))
  if (!list) throw new Error('Douban author reviews are unavailable')

  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(list)) {
    if (!className(row, 'review-item')) continue
    const id = attribute(row, 'id')
    const children = [...elements(row)]
    const author = children.find(element => element.tagName === 'a' && className(element, 'name'))
    const authorUrl = author && URL.parse(attribute(author, 'href') ?? '', origin)
    if (authorUrl?.origin !== origin || authorUrl.username || authorUrl.password
      || profile.exec(authorUrl.pathname)?.[1] !== account) continue

    const heading = children.find(element => element.tagName === 'h2')
    const link = heading && [...elements(heading)].find(element => element.tagName === 'a')
    const href = link && attribute(link, 'href')
    const title = link && content(link).trim()
    if (!id || !title || !href || reviewUrl.exec(href)?.[1] !== id) continue

    const time = children.find(element => className(element, 'main-meta'))
    const date = time && /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(content(time).trim())
    const publishedAt = date ? `${date[1]}T${date[2]}+08:00` : undefined
    const short = children.find(element => className(element, 'short-content'))
    const summary = short?.childNodes.filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value.trim())
      .find(value => value && value !== '(' && value !== ')')?.replace(/\s+/g, ' ').slice(0, 512)
    items.set(id, { id, title, url: href.endsWith('/') ? href : href + '/',
      ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
  }
  if (!items.size) throw new Error('Douban returned no verified reviews for the selected author')
  return [...items.values()]
}

/** Read the selected author's public review page without accepting the site-wide RSS fallback. */
export const doubanReviewInputs: readonly (readonly [string, FeedInputAdapter])[] = [['豆瓣', {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: origin, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F5' || !validAccount.test(input)) return undefined
    return new URL('/people/' + input + '/reviews', origin)
  },
  async readFixed(url, fetcher) {
    const account = reviewPage.exec(url.pathname)?.[1]
    if (!account || url.origin !== origin || url.search || url.hash) throw new Error('Invalid Douban author')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Douban author reviews returned HTTP ${response.status}`)
    return parseAuthorReviews(await response.text(), account)
  },
}]]
