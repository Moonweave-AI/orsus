/**
 * arXiv adapter: Atom API search and lookup on `export.arxiv.org`, plus the source-archive URL on `arxiv.org`.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/arxiv
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { buildUrl, invalidIdentifier, names, noRecord, normalizeDate, normalizeDoi, optionalText, textOf, type SourceAdapter } from './common.ts'
import { parseXml } from './xml.ts'
import { ScholarError } from '../errors.ts'

const API = 'https://export.arxiv.org/api/query'
const NEW_ID = /^\d{4}\.\d{4,5}(?:v\d+)?$/
const CATEGORY = /^[a-z][a-z-]*(?:\.[A-Za-z]{1,10})?$/
const OLD_ID = /^[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?$/

/** Hosts of the API and of source-archive downloads. */
export const ARXIV_HOSTS: readonly string[] = ['export.arxiv.org', 'arxiv.org']

const linkSchema = z.object({ '@_href': z.string().optional(), '@_title': z.string().optional(), '@_rel': z.string().optional() })

/** Element text, which fast-xml-parser wraps in `#text` when the element also carries attributes such as `xmlns:arxiv`. */
const textSchema = z.union([z.string(), z.object({ '#text': z.string() }).transform(node => node['#text'])])

const entrySchema = z.object({
  id: z.string(),
  title: textSchema.optional(),
  summary: textSchema.optional(),
  published: z.string().optional(),
  author: z.array(z.object({ name: z.string() })).default([]),
  link: z.array(linkSchema).default([]),
  'arxiv:doi': textSchema.optional(),
  'arxiv:journal_ref': textSchema.optional(),
})

const feedSchema = z.object({ feed: z.object({ entry: z.array(entrySchema).default([]) }) })

/**
 * Validate an arXiv identifier.
 * @param id - new-style (`1706.03762`) or old-style (`hep-th/9901001`) identifier, with an optional version.
 * @returns whether the identifier is well formed.
 */
export function isArxivId(id: string): boolean {
  return NEW_ID.test(id) || OLD_ID.test(id)
}

/**
 * URL of an arXiv paper's source archive.
 * @param id - valid arXiv identifier.
 * @returns the `e-print` URL.
 */
export function arxivArchiveUrl(id: string): string {
  return `https://arxiv.org/e-print/${id}`
}

function toPaper(entry: z.infer<typeof entrySchema>): ScholarPaper {
  const full = entry.id.replace(/^https?:\/\/arxiv\.org\/abs\//, '')
  const id = full.replace(/v\d+$/, '')
  const pdf = entry.link.find(link => link['@_title'] === 'pdf')?.['@_href']
  return {
    source: 'arxiv',
    id,
    title: textOf(entry.title),
    authors: names(entry.author.map(author => author.name)),
    publishedAt: normalizeDate(entry.published),
    venue: optionalText(entry['arxiv:journal_ref']),
    doi: normalizeDoi(entry['arxiv:doi']),
    arxivId: id,
    abstract: optionalText(entry.summary),
    url: `https://arxiv.org/abs/${id}`,
    openAccessUrl: pdf ?? `https://arxiv.org/pdf/${id}`,
  }
}

function entriesOf(text: string): ScholarPaper[] {
  const entries = parseXml(feedSchema, text, 'arxiv').feed.entry
  if (entries.some(entry => entry.id.includes('/api/errors'))) {
    throw new ScholarError('arxiv rejected the query', 'SCHOLAR_RESPONSE_INVALID', { source: 'arxiv' })
  }
  return entries.map(toPaper)
}

/** arXiv adapter. */
export const arxiv: SourceAdapter = {
  source: 'arxiv',
  hosts: ARXIV_HOSTS,
  async search(context, query, limit, filters) {
    const clauses = query.split(/\s+/).map(term => term.replace(/["()]/g, '')).filter(term => term !== '').map(term => `all:${term}`)
    const categories = filters.categories ?? []
    for (const category of categories) {
      if (!CATEGORY.test(category)) throw invalidIdentifier('arxiv', 'a category such as cs.LG or hep-th')
    }
    if (categories.length > 0) clauses.push(`(${categories.map(category => `cat:${category}`).join(' OR ')})`)
    if (filters.submittedAfter !== undefined || filters.submittedBefore !== undefined) {
      const from = filters.submittedAfter === undefined ? '199101010000' : `${filters.submittedAfter.replaceAll('-', '')}0000`
      const to = filters.submittedBefore === undefined ? '999912312359' : `${filters.submittedBefore.replaceAll('-', '')}2359`
      clauses.push(`submittedDate:[${from} TO ${to}]`)
    }
    const sort = filters.sort === 'submitted' ? { sortBy: 'submittedDate', sortOrder: 'descending' } : {}
    const text = await context.getText(buildUrl(API, { search_query: clauses.join(' AND '), start: 0, max_results: limit, ...sort }))
    return entriesOf(text)
  },
  async lookup(context, id) {
    if (!isArxivId(id)) throw invalidIdentifier('arxiv', 'an arXiv id such as 1706.03762 or hep-th/9901001')
    const [paper] = entriesOf(await context.getText(buildUrl(API, { id_list: id })))
    if (paper === undefined) throw noRecord('arxiv')
    return paper
  },
}
