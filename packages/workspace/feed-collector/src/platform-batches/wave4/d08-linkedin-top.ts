/** LinkedIn's ranked public member posts for a selected Top Content topic. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const LINKEDIN = 'https://www.linkedin.com'
const SLUG = '[a-z0-9][a-z0-9-]{0,119}'
const TOPIC = new RegExp(`^/top-content/${SLUG}/${SLUG}/${SLUG}/?$`)
const ACTIVITY = /^urn:li:activity:([1-9][0-9]{0,24})$/
const POST = /^\/posts\/[^/]{1,600}-activity-([1-9][0-9]{0,24})-[A-Za-z0-9_-]{3,20}\/?$/

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function attribute(node: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function topicUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.origin !== LINKEDIN || url.username || url.password || url.hash || !TOPIC.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/?$/, '/'), LINKEDIN)
}

function topContent(html: string, target: URL): readonly ParsedFeedItem[] {
  const activityIds = new Set<string>()
  const collections: Record<string, unknown>[] = []
  const canonicals: (string | undefined)[] = []
  const nodes: DefaultTreeAdapterTypes.Node[] = [parse(html)]
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    if ('childNodes' in node) nodes.push(...node.childNodes)
    if (!defaultTreeAdapter.isElementNode(node)) continue
    if (node.tagName === 'link' && attribute(node, 'rel') === 'canonical') canonicals.push(attribute(node, 'href'))
    if (node.tagName === 'article' && attribute(node, 'class')?.split(/\s+/).includes('keyword-landing-page__post')) {
      const id = ACTIVITY.exec(attribute(node, 'data-featured-activity-urn') ?? '')?.[1]
      if (id && attribute(node, 'data-activity-urn') === `urn:li:activity:${id}`) activityIds.add(id)
    }
    if (node.tagName !== 'script' || attribute(node, 'type') !== 'application/ld+json') continue
    const json = node.childNodes.flatMap(child => defaultTreeAdapter.isTextNode(child) ? [child.value] : []).join('')
    const data = record(JSON.parse(json))
    const publisher = record(data.publisher)
    if (data['@context'] === 'https://schema.org' && data['@type'] === 'CollectionPage' && data.url === target.href
      && publisher['@type'] === 'Organization' && publisher.name === 'LinkedIn') collections.push(data)
  }
  const collection = collections[0]
  const name = collection?.name
  if (canonicals.length !== 1 || canonicals[0] !== target.href || collections.length !== 1 || !Array.isArray(collection?.hasPart)
    || typeof name !== 'string' || !name.trim()) throw new Error('Missing LinkedIn Top Content topic')

  const positions = new Set<number>()
  const seen = new Set<string>()
  const rows = collection.hasPart.map((value) => {
    const post = record(value)
    const topic = record(post.isPartOf)
    const url = typeof post.url === 'string' && URL.parse(post.url)
    const id = url && url.origin === LINKEDIN && !url.username && !url.password && !url.search && !url.hash
      ? POST.exec(url.pathname)?.[1] : undefined
    const position = post.position
    if (post['@type'] !== 'SocialMediaPosting' || topic['@type'] !== 'CollectionPage' || topic.url !== target.href
      || !url || !id || !activityIds.has(id) || seen.has(id) || typeof position !== 'number' || !Number.isSafeInteger(position)
      || position < 1 || positions.has(position) || typeof post.articleBody !== 'string' || !post.articleBody.trim()) {
      throw new Error('Invalid ranked LinkedIn member post')
    }
    positions.add(position)
    seen.add(id)
    const body = post.articleBody.trim()
    const title = (body.split(/\r?\n/, 1)[0] ?? body).slice(0, 512)
    const publishedAt = typeof post.datePublished === 'string' && Number.isFinite(Date.parse(post.datePublished))
      ? new Date(post.datePublished).toISOString() : undefined
    return { position, item: { id, title, url: url.href, summary: `#${position} · LinkedIn Top Content · ${name}`,
      ...(publishedAt && { publishedAt }), content: { text: body.slice(0, 8000), format: 'text' as const,
        ...(body.length > 8000 && { truncated: true as const }) } } }
  })
  return rows.sort((left, right) => left.position - right.position).slice(0, 20).map(row => row.item)
}

/** A selected LinkedIn Top Content topic's public, publisher-positioned member posts. */
export const linkedinTopContent: FeedInputAdapter = {
  input: 'url', flows: ['F4'], format: 'json', fixedOrigin: LINKEDIN,
  resolve: (input, flow) => flow === 'F4' ? topicUrl(input) : undefined,
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`LinkedIn Top Content returned HTTP ${response.status}`)
    return topContent(await response.text(), url)
  },
}
