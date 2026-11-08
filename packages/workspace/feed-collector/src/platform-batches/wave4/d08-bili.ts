/** Public creator videos, search, and descriptions from Bilibili International's rendered pages. */
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://www.bilibili.tv'
const VIDEO_ID = /^\d{1,19}$/
const VIDEO_PATH = /^\/en\/video\/(\d{1,19})$/
const SPACE_ID = /^[1-9][0-9]{0,18}$/
type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

function* elements(root: Node): Iterable<Element> {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (node === undefined) break
    if (defaultTreeAdapter.isElementNode(node)) yield node
    if ('childNodes' in node) {
      for (const child of node.childNodes.toReversed()) pending.push(child)
    }
  }
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function videoId(href: string): string | undefined {
  const url = URL.parse(href, ORIGIN)
  return url?.origin === ORIGIN && !url.username && !url.password ? VIDEO_PATH.exec(url.pathname)?.[1] : undefined
}

function videoCards(section: Element): readonly ParsedFeedItem[] {
  const results = new Map<string, ParsedFeedItem>()
  for (const link of elements(section)) {
    if (link.tagName !== 'a' || !hasClass(link, 'bstar-video-card__cover-link')) continue
    const id = videoId(attr(link, 'href') ?? '')
    if (!id || results.has(id)) continue
    const image = [...elements(link)].find(node => node.tagName === 'img')
    const title = image && attr(image, 'alt')?.trim().slice(0, 512)
    if (!title) continue
    results.set(id, { id, title, url: `${ORIGIN}/en/video/${id}` })
    if (results.size === 20) break
  }
  return [...results.values()]
}

/** Public uploads from the selected creator’s English-site Bilibili International profile. */
export const bilibiliIntlAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: ORIGIN,
  resolve(input, flow) {
    return flow === 'F5' && SPACE_ID.test(input) ? new URL(`/en/space/${input}`, ORIGIN) : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Bilibili International creator page returned HTTP ${response.status}`)
    const nodes = [...elements(parse(await response.text()))]
    const canonical = nodes.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
    if (!canonical || attr(canonical, 'href') !== url.href) throw new Error('Bilibili International creator identity does not match')
    const profile = nodes.find(node => hasClass(node, 'personal-space'))
    const children = profile?.childNodes.filter(node => defaultTreeAdapter.isElementNode(node))
    const section = children?.find(node => node.tagName === 'section' && hasClass(node, 'card-section'))
    const list = section?.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && hasClass(node, 'section__list'))
    if (!children?.some(node => hasClass(node, 'space-info')) || !list || !defaultTreeAdapter.isElementNode(list)) {
      throw new Error('Missing Bilibili International creator uploads')
    }
    return videoCards(list)
  },
}

/** Public English-site video search, scoped to the matching UGC result module. */
export const bilibiliIntlSearch: NativeFeedSearchRoute = {
  sourceName: 'Bilibili海外站',
  flow: 'F5',
  resolve(query) {
    const url = new URL('/en/search-result', ORIGIN)
    url.searchParams.set('q', query)
    return url
  },
  parse(body) {
    const main = [...elements(parse(body))].find(node => hasClass(node, 'search-result__main'))
    const sheet = main && [...elements(main)].find(node => hasClass(node, 'all-sheet'))
    if (!sheet) throw new Error('Missing Bilibili International search results')
    const results = new Map<string, ParsedFeedItem>()
    for (const section of sheet.childNodes) {
      if (!defaultTreeAdapter.isElementNode(section) || !hasClass(section, 'all-sheet__ugc')) continue
      for (const item of videoCards(section)) {
        if (results.has(item.id)) continue
        results.set(item.id, item)
        if (results.size === 20) return [...results.values()]
      }
    }
    return [...results.values()]
  },
}

/** Creator-supplied description from the retained public video page. */
export const bilibiliIntlDetail: NativeFeedDetailRoute = {
  sourceName: 'Bilibili海外站',
  resolve(item) {
    if (!VIDEO_ID.test(item.id) || (item.url && videoId(item.url) !== item.id)) return undefined
    return new URL(`/en/video/${item.id}`, ORIGIN)
  },
  parse(body, item) {
    const nodes = [...elements(parse(body))]
    const canonical = nodes.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
    if (!canonical || videoId(attr(canonical, 'href') ?? '') !== item.id) return undefined
    const description = nodes.find(node => hasClass(node, 'bstar-meta__desc'))
    const content = description && serialize(description).trim()
    return content ? { text: content, format: 'html' } : undefined
  },
}
