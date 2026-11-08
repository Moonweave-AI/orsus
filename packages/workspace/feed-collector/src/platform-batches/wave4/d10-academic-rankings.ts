/** Publisher-selected scholarly and scientific news rankings. */
import { parse } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedSearchHit, ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text } from './d11-html.ts'

const PUBMED = 'https://pubmed.ncbi.nlm.nih.gov'
const NATURE = 'https://www.nature.com'
const PMID_PATH = /^\/([1-9][0-9]{0,11})\/$/
const NATURE_NEWS_PATH = /^\/(?:articles\/d41586-\d{3}-\d{5}-[a-z0-9]|nature-index\/news\/[a-z0-9]+(?:-[a-z0-9]+)*)$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function pubMedTrending(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid PubMed Trending Articles list'
  const section = element(parse(body), node => node.tagName === 'div' && hasClass(node, 'trending-list'))
  if (!section || classText(section, 'title') !== 'Trending Articles'
    || classText(section, 'description') !== 'PubMed records with recent increases in activity') throw new Error(invalid)
  const list = element(section, node => node.tagName === 'ul' && hasClass(node, 'items-list'))
  if (!list) throw new Error(invalid)
  const rows = [...elements(list)].filter(node => node.tagName === 'li' && hasClass(node, 'full-docsum'))
  if (!rows.length) throw new Error(invalid)
  const seen = new Set<string>()
  return rows.slice(0, 20).map((row, index) => {
    const link = element(row, node => node.tagName === 'a' && attribute(node, 'data-ga-action') === 'trending')
    const path = link && attribute(link, 'href')
    const id = path && PMID_PATH.exec(path)?.[1]
    const title = link && text(link).slice(0, 512)
    if (!link || !id || !title || attribute(link, 'data-ga-label') !== id
      || classText(row, 'docsum-pmid') !== id || seen.has(id)) throw new Error(invalid)
    seen.add(id)
    return {
      id, title, url: PUBMED + path, summary: `#${index + 1} · PubMed Trending Articles · recent increase in activity`,
    }
  })
}

function natureIndexMostViewed(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Nature Index Most viewed news articles list'
  const heading = element(parse(body), node => node.tagName === 'h2' && text(node) === 'Most viewed news articles')
  const headingContainer = heading?.parentNode
  const section = headingContainer && 'parentNode' in headingContainer && headingContainer.parentNode
  if (!section || !element(section, node => node.tagName === 'p'
    && text(node) === 'The following Nature Index news articles have been the most viewed in the past 28 days.')) {
    throw new Error(invalid)
  }
  const list = element(section, node => node.tagName === 'ol')
  if (!list) throw new Error(invalid)
  const rows = [...elements(list)].filter(node => node.tagName === 'li')
  if (!rows.length) throw new Error(invalid)
  const seen = new Set<string>()
  return rows.slice(0, 20).map((row, index) => {
    const link = element(row, node => node.tagName === 'a')
    const path = link && attribute(link, 'href')
    const title = link && text(link).replace(/ \| Nature$/, '').slice(0, 512)
    if (!path || !NATURE_NEWS_PATH.test(path) || !title || seen.has(path)) throw new Error(invalid)
    seen.add(path)
    return {
      id: path, title, url: NATURE + path, summary: `#${index + 1} · Nature Index · most viewed news in the past 28 days`,
    }
  })
}

/** Native homepage rankings in publisher order, with their activity and news scopes. */
export const academicPublisherRankings: readonly FeedRoute[] = [
  { sourceName: 'PubMed', flow: 'F4', url: `${PUBMED}/`, userAgent: DEFAULT_USER_AGENT, parse: pubMedTrending },
  { sourceName: 'Nature News', flow: 'F4', url: `${NATURE}/nature-index/`, parse: natureIndexMostViewed },
]

function pubMedItem(item: FeedSearchHit['item']): boolean {
  return /^[1-9][0-9]{0,11}$/.test(item.id) && item.url === `${PUBMED}/${item.id}/`
}

function natureNewsItem(item: FeedSearchHit['item']): boolean {
  return NATURE_NEWS_PATH.test(item.id) && item.url === NATURE + item.id
}

/** Exact PubMed abstracts and Nature Index news summaries for retained publisher records. */
export const academicPublisherDetails: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: 'PubMed', accept: 'application/json', coverage: 'summary', desktopPreferred: 'anonymous',
    resolve(item) {
      if (pubMedItem(item)) return new URL(`https://www.ncbi.nlm.nih.gov/research/bionlp/RESTful/pubmed.cgi/BioC_json/${item.id}/unicode`)
    },
    parse(body, item) {
      if (!pubMedItem(item) || body.trimStart().startsWith('[Error] : No result can be found.')) return undefined
      const response: unknown = JSON.parse(body)
      if (!Array.isArray(response)) throw new Error('Invalid PubMed BioC response')
      const documents = response.flatMap((collection) => {
        const docs = record(collection).documents
        if (!Array.isArray(docs)) throw new Error('Invalid PubMed BioC document list')
        return docs.map(record)
      })
      const exact = documents.filter(doc => doc.id === item.id)
      if (exact.length !== 1 || !Array.isArray(exact[0]?.passages)) return undefined
      const abstract = exact[0].passages.map(record)
        .filter(passage => record(passage.infons).type === 'abstract' && typeof passage.text === 'string')
        .map(passage => String(passage.text).trim()).filter(Boolean).join('\n\n')
      return abstract ? { text: abstract, format: 'text' } : undefined
    },
  },
  {
    sourceName: 'Nature News', accept: 'text/html', coverage: 'summary', desktopPreferred: 'anonymous',
    resolve(item) {
      if (natureNewsItem(item)) return new URL(NATURE + item.id)
    },
    parse(body, item) {
      if (!natureNewsItem(item)) return undefined
      const page = parse(body)
      const meta = (name: string) => {
        const node = element(page, node => node.tagName === 'meta' && attribute(node, 'property') === name)
        return node && attribute(node, 'content')?.trim()
      }
      const summary = meta('og:description')
      if (meta('og:url') === item.url && summary) return { text: summary, format: 'text' }
    },
  },
]
