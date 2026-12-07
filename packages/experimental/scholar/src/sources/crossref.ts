/**
 * Crossref adapter: REST `works` search and DOI lookup in the polite pool (`mailto`).
 * @module @moonweaveai/cantilune-experimental-scholar/sources/crossref
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import {
  absent, arxivIdFromDoi, buildUrl, dateFromParts, encodePath, invalidIdentifier, names, normalizeDoi, optionalText, parseJson,
  stripTags, textOf,
  type SourceAdapter,
} from './common.ts'

const BASE = 'https://api.crossref.org/works'

const datePartsSchema = z.object({ 'date-parts': z.array(z.array(z.number().nullable())).default([]) })

const itemSchema = z.object({
  DOI: z.string(),
  title: z.array(z.string()).default([]),
  author: z.array(z.object({ given: z.string().nullish(), family: z.string().nullish(), name: z.string().nullish() })).default([]),
  issued: datePartsSchema.nullish(),
  'container-title': z.array(z.string()).default([]),
  abstract: z.string().nullish(),
  URL: z.string().nullish(),
  'is-referenced-by-count': z.number().nullish(),
})

const searchSchema = z.object({ message: z.object({ items: z.array(itemSchema).default([]) }) })
const itemEnvelopeSchema = z.object({ message: itemSchema })

function toPaper(item: z.infer<typeof itemSchema>): ScholarPaper {
  const doi = normalizeDoi(item.DOI)
  return {
    source: 'crossref',
    id: item.DOI.toLowerCase(),
    title: textOf(item.title[0]),
    authors: names(item.author.map(author => author.name ?? `${author.given ?? ''} ${author.family ?? ''}`)),
    publishedAt: dateFromParts(item.issued?.['date-parts'][0]),
    venue: optionalText(item['container-title'][0]),
    doi,
    arxivId: arxivIdFromDoi(doi),
    abstract: stripTags(item.abstract),
    url: absent(item.URL),
    citationCount: absent(item['is-referenced-by-count']),
  }
}

/** Crossref adapter. */
export const crossref: SourceAdapter = {
  source: 'crossref',
  hosts: ['api.crossref.org'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(BASE, { query, rows: limit, mailto: context.contact }))
    return parseJson(searchSchema, text, 'crossref').message.items.map(toPaper)
  },
  async lookup(context, id) {
    const doi = normalizeDoi(id)
    if (doi === undefined) throw invalidIdentifier('crossref', 'a DOI')
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(doi)}`, { mailto: context.contact }))
    return toPaper(parseJson(itemEnvelopeSchema, text, 'crossref').message)
  },
}
