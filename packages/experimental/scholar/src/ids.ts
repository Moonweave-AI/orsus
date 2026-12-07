/**
 * Source vocabulary and the cache key of the scholar service.
 * @module @moonweaveai/cantilune-experimental-scholar/ids
 */

import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Every scholarly source the service can query. */
export const SCHOLAR_SOURCES = [
  'openalex',
  'semantic-scholar',
  'crossref',
  'arxiv',
  'europe-pmc',
  'pubmed',
  'openreview',
  'dblp',
  'huggingface',
  'unpaywall',
] as const

/** Identifier of one scholarly source. */
export type ScholarSource = typeof SCHOLAR_SOURCES[number]

/**
 * Narrow a string to a {@link ScholarSource}.
 * @param value - candidate source id.
 * @returns whether the value names a known source.
 */
export function isScholarSource(value: string): value is ScholarSource {
  return (SCHOLAR_SOURCES as readonly string[]).includes(value)
}

/** Operations whose normalized results the cache stores. */
export type ScholarOperation = 'search' | 'lookup' | 'open-access' | 'daily'

/** Key of one `scholar_cache` row: `<source>|<operation>|<sha256 of the request fields>`. */
export type ScholarCacheKey = Branded<'ScholarCacheKey'>

/**
 * Build the cache key of one request.
 * @param source - source the request goes to.
 * @param operation - operation being cached.
 * @param fields - request fields that determine the result; their order does not matter.
 * @returns the branded row key.
 */
export function scholarCacheKey(
  source: ScholarSource,
  operation: ScholarOperation,
  fields: Readonly<Record<string, string | number>>,
): ScholarCacheKey {
  const canonical = JSON.stringify(Object.keys(fields).sort().map(name => [name, fields[name]]))
  const digest = createHash('sha256').update(canonical).digest('hex')
  return brandString<ScholarCacheKey>(`${source}|${operation}|${digest}`)
}
