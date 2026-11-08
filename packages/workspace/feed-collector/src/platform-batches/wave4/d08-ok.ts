/** Public search, authored posts, group Popular Topics, and detail from Odnoklassniki's rendered pages. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const OK = 'https://ok.ru'
const SOURCE = 'Odnoklassniki'
const ID = '[1-9][0-9]{0,19}'
const AUTHOR = new RegExp(`^(group|profile)/(${ID})$`)
const GROUP = new RegExp(`^/group/(${ID})$`)
const GROUP_TOPIC = new RegExp(`^/(?:group/(${ID})|[A-Za-z0-9_.-]{1,64})/topic/(${ID})$`)
const POST = new RegExp(`^/(?:(?:group/${ID}|[A-Za-z0-9_.-]{1,64})/topic|profile/${ID}/statuses)/(${ID})$`)
const ARTICLE = new RegExp(`^/collection/a(${ID})-[^/]{1,320}$`)
const SEARCH_PATH = '/search/content/'
const LIMIT = 20

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function* nodes(root: Node): Iterable<Node> {
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()
    if (!node) break
    yield node
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i]
        if (child) pending.push(child)
      }
    }
  }
}

function elements(root: Node): Element[] {
  return [...nodes(root)].filter(node => defaultTreeAdapter.isElementNode(node))
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function has(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function text(node: Element): string {
  const parts: string[] = []
  for (const child of nodes(node)) {
    if (defaultTreeAdapter.isTextNode(child)) parts.push(child.value)
    if (defaultTreeAdapter.isElementNode(child) && (child.tagName === 'br' || child.tagName === 'p')) parts.push('\n')
  }
  return parts.join('').replace(/[ \t\u00a0]+/g, ' ').trim()
}

function localUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined
  const url = URL.parse(value, OK)
  if (!url || (url.origin !== OK && url.origin !== 'https://m.ok.ru') || url.username || url.password) return undefined
  const local = new URL(OK)
  local.pathname = url.pathname
  return local
}

function postId(url: URL | undefined): string | undefined {
  return url && (POST.exec(url.pathname)?.[1] ?? ARTICLE.exec(url.pathname)?.[1])
}

function canonical(document: readonly Element[]): URL | undefined {
  const link = document.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  return link && localUrl(attr(link, 'href'))
}

function dataId(node: Element, field: string): string | undefined {
  const fields = attr(node, 'data-l')?.split(',') ?? []
  const position = fields.indexOf(field)
  return position < 0 ? undefined : fields[position + 1]
}

function cardPost(card: Element, expectedId?: string): ParsedFeedItem | undefined {
  const children = elements(card)
  const links = children.filter(node => node.tagName === 'a' && ['media_more_a', 'media-text_a', 'media-block_ovr', 'media-text_heading-lnk-v2'].some(name => has(node, name)))
  for (const link of links) {
    const url = localUrl(attr(link, 'href'))
    const id = postId(url)
    if (!url || !id || (expectedId !== undefined && id !== expectedId)) continue
    const excerpt = children.find(node => has(node, 'media-text_cnt_tx') && dataId(node, 'ti') === id)
    const summary = excerpt && text(excerpt)
    const headline = children.find(node => has(node, 'media-text_heading-lnk-v2') && postId(localUrl(attr(node, 'href'))) === id)
    const author = children.find(node => node.tagName === 'a' && (has(node, 'group-link') || has(node, 'user-link') || has(node, 'o')))
    const title = ((headline && text(headline)) || summary?.split(/\r?\n/, 1)[0] || (author && text(author)))?.slice(0, 512)
    if (title) return { id, title, url: url.href, ...(summary && { summary }) }
  }
  return undefined
}

/** The site's public search specifically for posts and topics. */
export const okSearch: NativeFeedSearchRoute = {
  sourceName: SOURCE, flow: 'F3', accept: 'text/html',
  resolve: query => new URL(SEARCH_PATH + encodeURIComponent(query), OK),
  parse(body, query) {
    const document = elements(parse(body))
    const route = canonical(document)
    const shownQuery = document.find(node => node.tagName === 'input' && has(node, 'anonym_content_search_input2')
      && (query === undefined ? Boolean(attr(node, 'value')) : attr(node, 'value') === query))
    const echoed = shownQuery && attr(shownQuery, 'value')
    if (!echoed || !route?.pathname.startsWith(SEARCH_PATH) || route.pathname === SEARCH_PATH) {
      throw new Error('Odnoklassniki search did not show the requested query')
    }
    const results = document.find(node => has(node, 'anonym_content_search_feeds'))
    if (!results) throw new Error('Missing Odnoklassniki search results')
    const children = elements(results)
    const list = children.find(node => has(node, 'anonym_content_search_feeds-list'))
    if (!list) {
      if (children.some(node => has(node, 'anonym_content_search_stub2') && text(node) === 'Нет результатов для вашего запроса')) return []
      throw new Error('Missing Odnoklassniki search result list')
    }
    const items = new Map<string, ParsedFeedItem>()
    for (const card of elements(list).filter(node => has(node, 'anonym_content_search_feed-item'))) {
      const item = cardPost(card)
      if (item && !items.has(item.id)) items.set(item.id, item)
      if (items.size === LIMIT) break
    }
    return [...items.values()]
  },
}

function detailBlock(node: Element, id: string): boolean {
  const tracking = attr(node, 'data-l')
  if (!has(node, 'media-text_cnt_tx') || (tracking !== `ti,${id},t,text` && tracking !== `ti,${id},t,linkInt`)) return false
  let parent = node.parentNode
  while (parent && defaultTreeAdapter.isElementNode(parent)) {
    if (has(parent, 'mlr_cnts') || has(parent, 'collection_article_content')) return true
    parent = parent.parentNode
  }
  return false
}

function popularTopics(document: readonly Element[], groupId: string): ParsedFeedItem[] {
  const selected = document.filter((node) => {
    const tracking = attr(node, 'data-l') ?? ''
    return tracking.endsWith(',t,group-main-portlet.POPULAR_TOPICS')
      && dataId(node, 'entityType') === 'GROUP' && dataId(node, 'entityId') === groupId
      && dataId(node, 'location') === 'GROUP_MAIN' && dataId(node, 'placement') === 'GROUP_TOPIC_LIST'
  })
  const rail = selected[0]
  if (!rail || selected.length !== 1) throw new Error('Missing Odnoklassniki group Popular Topics')
  const list = elements(rail).find(node => has(node, 'scroll-slider_list'))
  if (!list) throw new Error('Missing Odnoklassniki Popular Topics list')
  const items = new Map<string, ParsedFeedItem>()
  const cards = elements(list).filter(node => has(node, 'media-topic'))
  for (const [position, card] of cards.slice(0, LIMIT).entries()) {
    const topic = dataId(card, 'entityId')
    const children = elements(card)
    const link = children.find(node => node.tagName === 'a' && has(node, 'media-topic_a'))
    const match = link && GROUP_TOPIC.exec(localUrl(attr(link, 'href'))?.pathname ?? '')
    if (!topic || dataId(card, 'entityType') !== 'GROUP_TOPIC' || dataId(card, 'parentEntityId') !== groupId
      || dataId(card, 'parentEntityType') !== 'GROUP' || dataId(card, 'position') !== String(position)
      || match?.[2] !== topic || (match[1] !== undefined && match[1] !== groupId) || items.has(topic)) {
      throw new Error('Invalid Odnoklassniki Popular Topics entry')
    }
    const caption = children.find(node => has(node, 'media-topic_tx'))
    const summary = caption ? text(caption) : ''
    const url = `${OK}/group/${groupId}/topic/${topic}`
    const title = summary.split(/\r?\n/, 1)[0]?.slice(0, 512) || topic
    items.set(topic, { id: topic, title, url, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/** Read the selected group's public Popular Topics or the selected author's public posts. */
export const okAuthor: FeedInputAdapter = {
  input: 'account', flows: ['F4', 'F5'], format: 'json', fixedOrigin: OK,
  resolve(input, flow) {
    const author = AUTHOR.exec(input)
    if (!author) return undefined
    if (flow === 'F4' && author[1] === 'group') return new URL(`/${input}`, OK)
    if (flow !== 'F5') return undefined
    return new URL(`/${input}/${author[1] === 'group' ? 'topics' : 'statuses'}`, OK)
  },
  async readFixed(url, fetcher) {
    const group = GROUP.exec(url.pathname)?.[1]
    const resource = /^\/(group|profile)\/(\d+)\/(?:topics|statuses)$/.exec(url.pathname)
    if (!resource && !group) throw new Error('Invalid Odnoklassniki author')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Odnoklassniki author returned HTTP ${response.status}`)
    const document = elements(parse(await response.text()))
    if (group) {
      if (canonical(document)?.pathname !== url.pathname) throw new Error('Odnoklassniki group identity does not match')
      return popularTopics(document, group)
    }
    const [, kind, id] = resource ?? []
    if (!kind || !id) throw new Error('Invalid Odnoklassniki author')
    const expected = kind === 'group' ? url.pathname : `${url.pathname}/all`
    if (canonical(document)?.pathname !== expected) throw new Error('Odnoklassniki author identity does not match')
    const list = document.find(node => has(node, kind === 'group' ? 'group-feed-list' : 'user-statuses-list'))
    if (!list) throw new Error('Missing Odnoklassniki authored posts')
    const header = document.find(node => node.tagName === 'a' && has(node, 'compact-profile_a'))
    const groupPath = header && localUrl(attr(header, 'href'))?.pathname
    if (kind === 'group' && !groupPath) throw new Error('Missing Odnoklassniki group identity')
    const items = new Map<string, ParsedFeedItem>()
    for (const card of elements(list)) {
      if (kind === 'group') {
        if (!has(card, 'groups_post') || dataId(card, 'groupId') !== id) continue
        const authors = elements(card).filter(node => node.tagName === 'a' && has(node, 'o') && node.parentNode
          && defaultTreeAdapter.isElementNode(node.parentNode) && has(node.parentNode, 'shortcut-wrap'))
        const author = authors[0]
        if (!author || authors.length !== 1 || localUrl(attr(author, 'href'))?.pathname !== groupPath) continue
      } else if (!has(card, 'feed_cnt') || dataId(card, 'ownerUserId') !== id) continue
      const topic = dataId(card, 'topicId')
      if (!topic) continue
      const item = cardPost(card, topic)
      if (item && !items.has(item.id)) items.set(item.id, item)
      if (items.size === LIMIT) break
    }
    return [...items.values()]
  },
}

/** Read only full text blocks belonging to the retained topic. */
export const okDetail: NativeFeedDetailRoute = {
  sourceName: SOURCE, accept: 'text/html',
  resolve(item) {
    const url = localUrl(item.url)
    const id = postId(url)
    if (!url || !id || (/^\d+$/.test(item.id) && item.id !== id)) return undefined
    return url
  },
  parse(body, item) {
    const url = localUrl(item.url)
    const id = postId(url)
    if (!id || (/^\d+$/.test(item.id) && item.id !== id)) return undefined
    const document = elements(parse(body))
    if (postId(canonical(document)) !== id) return undefined
    const blocks = document.filter(node => detailBlock(node, id))
    const content = blocks.map(text).filter(Boolean).join('\n\n')
    return content ? { text: content, format: 'text' } : undefined
  },
}
