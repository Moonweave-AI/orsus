/** Baijiahao article search through Baidu's public reader index. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const articles = 'https://baijiahao.baidu.com'
type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find(value => value.name === name)?.value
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

function results(body: string): readonly ParsedFeedItem[] {
  const page = [...elements(parse(body))].find(element => attribute(element, 'id') === 'results')
  if (!page) throw new Error('Baidu did not return a search results page')
  const items = new Map<string, ParsedFeedItem>()
  for (const result of elements(page)) {
    if (result.tagName !== 'article') continue
    const url = URL.parse(attribute(result, 'rl-link-data-url') ?? '')
    if (url?.origin !== articles || url.username || url.password || url.pathname !== '/s') continue
    const ids = url.searchParams.getAll('id')
    const id = ids.length === 1 ? ids[0] : undefined
    if (!id || !/^[1-9][0-9]{0,30}$/.test(id) || items.has(id)) continue
    const children = [...elements(result)]
    const heading = children.find(element => element.tagName === 'h3')
    const title = heading && content(heading).trim().replace(/\s+/g, ' ').slice(0, 200)
    if (!title) continue
    const excerpt = children.find(element => attribute(element, 'data-module') === 'abstract')
    const summary = excerpt && content(excerpt).trim().replace(/\s+/g, ' ').slice(0, 512)
    items.set(id, { id, title, url: articles + '/s?id=' + id, ...(summary && { summary }) })
  }
  if (!items.size) throw new Error('Baidu returned no verified Baijiahao article results')
  return [...items.values()]
}

/** Search the Baidu reader index for published Baijiahao articles with unambiguous IDs. */
export const baijiahaoSearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: '百度百家号', flow: 'F5',
  resolve(query) {
    const url = new URL('https://m.baidu.com/s')
    const word = 'site:baijiahao.baidu.com ' + query
    url.search = new URLSearchParams({ word, wd: word }).toString()
    return url
  },
  parse: results,
}]
