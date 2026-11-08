/** Exact public NetEase article bodies for retained recommendation and hot-list stories. */
import { parse } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from '../wave4/d11-html.ts'

function articleUrl(item: Pick<ParsedFeedItem, 'id' | 'url'>): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== 'https://www.163.com' || url.username || url.password || url.search || url.hash
    || !/^[A-Za-z0-9]{16}$/.test(item.id) || !new RegExp(`^/(?:dy|news)/article/${item.id}\\.html$`).test(url.pathname)) return undefined
  return url
}

/** Complete paragraphs from the selected, explicitly free desktop article; other identities and restricted documents do not supply text. */
export const round8NeteaseDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '网易新闻', accept: 'text/html, application/xhtml+xml',
  resolve: item => articleUrl(item),
  parse(body, item) {
    if (!articleUrl(item)) return undefined
    const doc = parse(body)
    const canonical = element(doc, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
    const declared = canonical && attribute(canonical, 'href')
    if (!declared || !articleUrl({ id: item.id, url: declared })) return undefined
    const container = element(doc, node => attribute(node, 'data-docid') === item.id && attribute(node, 'data-ispay') === 'false')
    const article = container && element(container, node => hasClass(node, 'post_body'))
    if (!article) return undefined
    const paragraphs = [...elements(article)].filter(node => ['p', 'h2', 'h3'].includes(node.tagName)).map(node => text(node)).filter(Boolean)
    return paragraphs.length ? { text: paragraphs.join('\n\n'), format: 'text' } : undefined
  },
}]
