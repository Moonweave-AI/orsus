/**
 * OpenAlex adapter: `GET /works` search and `GET /works/<id>` lookup in the polite pool (`mailto`).
 * @module @moonweaveai/cantilune-experimental-scholar/sources/openalex
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import {
  absent, arxivIdFromDoi, buildUrl, encodePath, invalidIdentifier, names, normalizeDate, normalizeDoi, optionalText, parseJson, textOf,
  type SourceAdapter,
} from './common.ts'

const BASE = 'https://api.openalex.org/works'

const workSchema = z.object({
  id: z.string(),
  doi: z.string().nullish(),
  title: z.string().nullish(),
  display_name: z.string(),
  publication_date: z.string().nullish(),
  authorships: z.array(z.object({ author: z.object({ display_name: z.string().nullish() }) })).default([]),
  primary_location: z.object({ source: z.object({ display_name: z.string().nullish() }).nullish() }).nullish(),
  cited_by_count: z.number().nullish(),
  abstract_inverted_index: z.record(z.string(), z.array(z.number())).nullish(),
  open_access: z.object({ oa_url: z.string().nullish() }).nullish(),
  ids: z.object({ pmid: z.string().nullish() }).nullish(),
})

const searchSchema = z.object({ results: z.array(workSchema) })

/** Rebuild abstract text from OpenAlex's `word -> positions` index. */
function abstractFrom(index: Readonly<Record<string, readonly number[]>> | null | undefined): string | undefined {
  if (index === undefined || index === null) return undefined
  const words: string[] = []
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) words[position] = word
  }
  return optionalText(words.join(' '))
}

function toPaper(work: z.infer<typeof workSchema>): ScholarPaper {
  const doi = normalizeDoi(work.doi)
  const pmid = work.ids?.pmid?.split('/').filter(part => part !== '').pop()
  return {
    source: 'openalex',
    id: work.id.replace(/^https:\/\/openalex\.org\//, ''),
    title: textOf(work.title ?? work.display_name),
    authors: names(work.authorships.map(entry => entry.author.display_name)),
    publishedAt: normalizeDate(work.publication_date),
    venue: optionalText(work.primary_location?.source?.display_name),
    doi,
    arxivId: arxivIdFromDoi(doi),
    pmid,
    abstract: abstractFrom(work.abstract_inverted_index),
    url: work.id,
    openAccessUrl: absent(work.open_access?.oa_url),
    citationCount: absent(work.cited_by_count),
  }
}

/** OpenAlex adapter. */
export const openalex: SourceAdapter = {
  source: 'openalex',
  hosts: ['api.openalex.org'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(BASE, { search: query, 'per-page': limit, mailto: context.contact }))
    return parseJson(searchSchema, text, 'openalex').results.map(toPaper)
  },
  async lookup(context, id) {
    const doi = normalizeDoi(id)
    const key = /^W\d+$/.test(id) ? id : doi === undefined ? undefined : `doi:${doi}`
    if (key === undefined) throw invalidIdentifier('openalex', 'a work id such as W2741809807 or a DOI')
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(key)}`, { mailto: context.contact }))
    return toPaper(parseJson(workSchema, text, 'openalex'))
  },
}
