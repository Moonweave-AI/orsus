/** Public CMS subscriptions use the feed advertised by the selected site or author page. */
import { parse } from 'parse5'
import type { FeedInputAdapter } from '../input-routes.ts'
import { parseFeed } from '../parse.ts'
import { attribute, elements } from '../platform-batches/wave4/d11-html.ts'

function publicUrl(value: string, base?: URL): URL | undefined {
  const url = URL.parse(value, base)
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash ? url : undefined
}

/** Read a direct syndication document or the selected page's same-origin advertised feed. */
export const cmsFeedInput: FeedInputAdapter = {
  input: 'site', flows: ['F2', 'F5'], format: 'xml', maxRequests: 2,
  accept: 'application/rss+xml, application/atom+xml, application/feed+json, text/html;q=0.9, application/xml;q=0.8',
  resolve(input, flow) {
    return flow === 'F2' || flow === 'F5' ? publicUrl(input) : undefined
  },
  async read(url, get) {
    const body = await get(url)
    const prefix = body.trimStart().replace(/^<\?xml[^?]*\?>\s*/i, '')
    if (/^(?:\{|<(?:rss|feed|rdf:RDF)\b)/i.test(prefix)) return parseFeed(body, url.href)
    const document = parse(body)
    const head = [...elements(document)].find(node => node.tagName === 'head')
    if (!head) throw new Error('CMS page does not advertise a feed')
    const links = [...elements(head)].filter(node => node.tagName === 'link')
    const canonical = links.find(node => attribute(node, 'rel') === 'canonical')
    const canonicalUrl = publicUrl(canonical ? attribute(canonical, 'href') ?? '' : '', url)
    const base = canonicalUrl?.origin === url.origin ? canonicalUrl : url
    const link = links.find((node) => {
      const rel = attribute(node, 'rel')?.toLowerCase().split(/\s+/)
      const type = attribute(node, 'type')?.toLowerCase()
      return rel?.includes('alternate') && type !== undefined
        && ['application/rss+xml', 'application/atom+xml', 'application/feed+json'].includes(type)
        && !/comments|评论|留言/i.test(`${attribute(node, 'title') ?? ''} ${attribute(node, 'href') ?? ''}`)
    })
    const feed = link && publicUrl(attribute(link, 'href') ?? '', base)
    if (!feed || feed.origin !== url.origin || feed.href === url.href) throw new Error('CMS page does not advertise a same-origin feed')
    return parseFeed(await get(feed), feed.href)
  },
}
