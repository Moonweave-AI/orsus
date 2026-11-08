/** Public recommendations and destination hot posts from Mafengwo's mobile website. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const mafengwo = 'https://m.mafengwo.cn'
const mafengwoNotes = 'https://www.mafengwo.cn'
const mobileUserAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function* elements(root: Node): Iterable<Element> {
  if (defaultTreeAdapter.isElementNode(root)) yield root
  if ('childNodes' in root) {
    for (const child of root.childNodes) yield* elements(child)
  }
}

function attr(element: Element, name: string): string | undefined {
  return element.attrs.find(attribute => attribute.name === name)?.value
}

function findClass(root: Node, name: string): Element | undefined {
  for (const element of elements(root)) {
    if (attr(element, 'class')?.split(/\s+/).includes(name)) return element
  }
  return undefined
}

function text(node: Node | undefined): string {
  if (!node) return ''
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function parseMafengwoRecommendations(html: string): readonly ParsedFeedItem[] {
  const section = findClass(parse(html), 'guideflow')
  const board = section && findClass(section, 'bd')
  if (!section || !board || text(findClass(section, 'recommand-strategy')).trim() !== '推荐攻略') {
    throw new Error('Mafengwo did not return the homepage recommendation section')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const node of board.childNodes) {
    if (!defaultTreeAdapter.isElementNode(node) || node.tagName !== 'a' || attr(node, 'data-ine-mn') !== '信息流') continue
    const id = attr(node, 'data-ine-it')
    const title = text(findClass(node, 'title')).trim()
    const href = URL.parse(attr(node, 'href') ?? '', mafengwo)
    if (!id || !/^[1-9]\d{0,15}$/.test(id) || !title || href?.origin !== mafengwo || href.username || href.password
      || href.pathname !== '/nb/public/sharejump.php' || href.searchParams.get('type') !== '7'
      || href.searchParams.get('id') !== id || items.has(id)) continue
    const summary = text(findClass(node, 'summary')).trim()
    items.set(id, { id, title, url: `${mafengwoNotes}/i/${id}.html`, ...(summary && { summary }) })
    if (items.size >= 30) break
  }
  if (items.size === 0) throw new Error('Mafengwo did not show any recognizable recommended guides')
  return [...items.values()]
}

/** Public recommendations published by Mafengwo on its mobile browser homepage. */
export const wave4D06Routes: readonly FeedRoute[] = [{
  sourceName: '马蜂窝', flow: 'F1', url: `${mafengwo}/?page=1`,
  userAgent: DEFAULT_USER_AGENT, parse: parseMafengwoRecommendations,
}]

function parseMafengwoDestinationPosts(value: unknown, destination: string): readonly ParsedFeedItem[] {
  if (!value || typeof value !== 'object' || !('html' in value) || typeof value.html !== 'string') {
    throw new Error('Mafengwo did not return a destination community module')
  }
  const document = parse(value.html)
  const board = findClass(document, 'cityNotes')
  const footer = board && findClass(board, 'showall')
  const heading = board?.parentNode?.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'h3')
  const more = footer && [...elements(footer)].find(element => element.tagName === 'a')
  if (!board || text(heading).trim() !== '热门游记' || !more || attr(more, 'href') !== `/yj/${destination}`) {
    throw new Error('Mafengwo did not show hot travel posts for the selected destination')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const element of board.childNodes) {
    if (!defaultTreeAdapter.isElementNode(element) || element.tagName !== 'a') continue
    const id = /^\/i\/([1-9]\d{0,15})\.html$/.exec(attr(element, 'href') ?? '')?.[1]
    const title = text(findClass(element, 't2')).trim()
    if (!id || !title || items.has(id)) continue
    items.set(id, { id, title, url: `${mafengwoNotes}/i/${id}.html` })
    if (items.size >= 20) break
  }
  if (!items.size) throw new Error('Mafengwo did not show recognizable destination hot posts')
  return [...items.values()]
}

/** The hot travel posts shown in the selected Mafengwo destination's public community section. */
export const wave4D06Inputs: readonly (readonly [string, FeedInputAdapter])[] = [['马蜂窝', {
  input: 'community', flows: ['F4'], format: 'json', fixedOrigin: mafengwo,
  resolve(input, flow) {
    const destination = /^(?:https:\/\/m\.mafengwo\.cn\/mdd\/)?([1-9]\d{0,7})\/?$/.exec(input)?.[1]
    return flow === 'F4' && destination ? new URL(`/mdd/${destination}`, mafengwo) : undefined
  },
  async readFixed(url, fetcher) {
    const destination = /^\/mdd\/([1-9]\d{0,7})$/.exec(url.pathname)?.[1]
    if (!destination) throw new Error('Invalid Mafengwo destination')
    const response = await fetcher(`${mafengwo}/mdd/mdd/getCommunity`, {
      method: 'POST', body: new URLSearchParams({ mddid: destination }),
      headers: { 'user-agent': mobileUserAgent, 'x-requested-with': 'XMLHttpRequest', referer: url.href },
    })
    if (!response.ok) throw new Error(`Mafengwo returned HTTP ${response.status}`)
    return parseMafengwoDestinationPosts(await response.json(), destination)
  },
}]]
