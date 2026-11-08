/** Public Tripadvisor homepage editorial recommendations and their complete article documents. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text } from '../wave4/d11-html.ts'

const ORIGIN = 'https://www.tripadvisor.com'
const HOME = ORIGIN + '/'
const HEADING = 'Inspiration to get you going'
const ARTICLE = /^\/Articles-l([A-Za-z0-9_-]{11})-([A-Za-z0-9_%-]{1,240})\.html$/u

/** Resolve only canonical Tripadvisor editorial article addresses.
 * @param input - Provider article address.
 * @returns Its stable article key and address, or no match.
 */
export function resolveTripadvisorArticle(input: string): { id: string; url: string } | undefined {
  const url = URL.parse(input, ORIGIN)
  const match = url && ARTICLE.exec(url.pathname)
  if (!url || url.origin !== ORIGIN || url.username || url.password || !match?.[1] || url.hash || url.search) return undefined
  return { id: `article:${match[1]}`, url: url.href }
}

/** Read every card in the public homepage's editorial inspiration shelf, in displayed order.
 * @param body - Complete provider homepage HTML.
 * @returns Editorial article identities and titles; missing or empty shelves reject.
 */
export function parseTripadvisorRecommendations(body: string): readonly ParsedFeedItem[] {
  const doc = parse(body)
  const canonical = element(doc, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  if (!canonical || attribute(canonical, 'href') !== HOME) throw new Error('Tripadvisor returned another homepage')
  const shelves = [...elements(doc)].filter(node => attribute(node, 'data-curated-shelf-id') !== undefined
    && Boolean(element(node, child => child.tagName === 'h2' && text(child) === HEADING)))
  if (shelves.length !== 1) throw new Error('Tripadvisor homepage inspiration shelf unavailable')
  const shelf = shelves[0]
  if (!shelf) throw new Error('Tripadvisor homepage inspiration shelf unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of elements(shelf)) {
    if (row.tagName !== 'li') continue
    const link = element(row, child => child.tagName === 'a' && attribute(child, 'aria-hidden') !== 'true'
      && resolveTripadvisorArticle(attribute(child, 'href') ?? '') !== undefined && text(child).length > 0)
    const identity = link && resolveTripadvisorArticle(attribute(link, 'href') ?? '')
    const title = link && text(link)
    if (!identity || !title || title.length > 512 || items.has(identity.id)) throw new Error('Invalid Tripadvisor inspiration card')
    items.set(identity.id, { ...identity, title, summary: `Public homepage · ${HEADING}` })
  }
  if (!items.size) throw new Error('Tripadvisor homepage inspiration shelf had no article cards')
  return [...items.values()]
}

/** Read the complete selected editorial article after matching its canonical address and structured identity.
 * @param body - Complete provider article HTML.
 * @param requested - Retained article identity.
 * @returns One item containing all editorial paragraphs and section headings; other articles reject.
 */
export function parseTripadvisorArticle(body: string, requested: { id: string; url: string }): ParsedFeedItem {
  const expected = resolveTripadvisorArticle(requested.url)
  if (!expected || expected.id !== requested.id) throw new Error('Invalid Tripadvisor article identity')
  const doc = parse(body)
  const canonical = element(doc, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  if (!canonical || attribute(canonical, 'href') !== expected.url) throw new Error('Tripadvisor returned another article')
  const articles = [...elements(doc)].filter(node => node.tagName === 'article')
  const article = articles[0]
  const heading = article && element(article, node => node.tagName === 'h1')
  const title = heading && text(heading)
  if (articles.length !== 1 || !article || !title || title.length > 512) throw new Error('Tripadvisor article text unavailable')
  const declarations = [...elements(doc)].filter(node => node.tagName === 'script' && attribute(node, 'type') === 'application/ld+json')
  let identified = false
  let publishedAt: string | undefined
  for (const declaration of declarations) {
    const raw = declaration.childNodes.filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value).join('')
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.get(value, '@type') !== 'Article') continue
    const entity: unknown = Reflect.get(value, 'mainEntityOfPage')
    if (Reflect.get(value, 'url') !== expected.url || Reflect.get(value, 'headline') !== title
      || !entity || typeof entity !== 'object' || Reflect.get(entity, '@id') !== expected.url) continue
    const date: unknown = Reflect.get(value, 'datePublished')
    publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined
    identified = true
  }
  if (!identified) throw new Error('Tripadvisor did not identify the selected editorial article')
  const parts = [...elements(article)].filter(node => ['h1', 'h2', 'h3', 'p'].includes(node.tagName)
    && !hasNonEditorialParent(node, article)).map(node => text(node)).filter(Boolean)
  if (!parts.some(part => part !== title)) throw new Error('Tripadvisor article has no editorial paragraphs')
  return { ...expected, title, ...(publishedAt && { publishedAt }), content: { format: 'text', text: parts.join('\n\n') } }
}

function hasNonEditorialParent(node: DefaultTreeAdapterTypes.Element, article: DefaultTreeAdapterTypes.Element): boolean {
  let parent: DefaultTreeAdapterTypes.ParentNode | null = node
  while (parent && parent !== article) {
    if (defaultTreeAdapter.isElementNode(parent) && (['footer', 'nav', 'aside'].includes(parent.tagName)
      || attribute(parent, 'aria-hidden') === 'true' || attribute(parent, 'hidden') !== undefined)) return true
    parent = 'parentNode' in parent ? parent.parentNode : null
  }
  return false
}
