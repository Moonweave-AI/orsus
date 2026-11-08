/** Recent public records from the unaffiliated Figshare repository. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const OAI = 'https://api.figshare.com/v3/oai?verb=ListRecords&metadataPrefix=oai_dc&set=portal_0'
const ARTICLE = /^oai:figshare\.com:article\/([1-9]\d{0,14})$/
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/
const REPOSITORY = 'https://figshare.com'
const PARSER = new XMLParser({
  ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false,
  isArray: (_name, path) => typeof path === 'string'
    && (path === 'OAI-PMH.ListRecords.record' || path.endsWith('.header.setSpec') || path.endsWith('.dc.relation')),
})

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(node: DefaultTreeAdapterTypes.Node): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(text).join('') : ''
}

function published(value: unknown): string | undefined {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value))) return undefined
  return value
}

function canonicalLink(links: unknown, id: string): URL | undefined {
  if (!Array.isArray(links)) return undefined
  for (const link of links) {
    if (typeof link !== 'string') continue
    const url = URL.parse(link)
    if (url?.origin === REPOSITORY && !url.username && !url.password && !url.search && !url.hash
      && url.pathname.startsWith('/articles/') && url.pathname.endsWith(`/${id}`)) return url
  }
}

function parsePublications(body: string): readonly ParsedFeedItem[] {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) throw new Error('Unsupported Figshare XML declaration')
  SyntaxValidator.validate(body)
  const envelope = record(record(PARSER.parse(body))['OAI-PMH'])
  const rows = record(envelope.ListRecords).record
  if (envelope.error || !Array.isArray(rows)) throw new Error('Invalid Figshare OAI-PMH listing')
  const items = new Map<string, ParsedFeedItem & { publishedAt: string }>()
  let previous = Number.POSITIVE_INFINITY
  for (const value of rows) {
    const row = record(value)
    const header = record(row.header)
    const stamp = published(header.datestamp)
    if (!stamp || Date.parse(stamp) > previous) throw new Error('Unexpected Figshare OAI-PMH order')
    previous = Date.parse(stamp)
    const { setSpec } = header
    if (header['@_status'] === 'deleted' || !Array.isArray(setSpec) || !setSpec.includes('portal_0')) continue
    const id = typeof header.identifier === 'string' ? ARTICLE.exec(header.identifier)?.[1] : undefined
    const dc = record(record(row.metadata).dc)
    const publishedAt = published(dc.date)
    const title = typeof dc.title === 'string' ? text(parseFragment(dc.title)).trim() : ''
    const url = id && canonicalLink(dc.relation, id)
    if (!id || !publishedAt || !title || !url) continue
    items.set(id, { id, title, url: url.href, publishedAt, summary: 'Public Figshare repository · OAI-PMH records' })
  }
  if (items.size === 0) throw new Error('Figshare returned no public publication records')
  return [...items.values()].sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt))
}

/** Latest publication dates in Figshare's recent public OAI-PMH page, scoped to portal_0. */
export const figshareLatest: FeedRoute = {
  sourceName: 'Figshare', flow: 'F5', url: OAI, userAgent: DEFAULT_USER_AGENT, parse: parsePublications,
}
