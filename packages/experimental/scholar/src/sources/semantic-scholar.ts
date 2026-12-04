/**
 * Semantic Scholar adapter: Graph API paper search and lookup without an API key (shared anonymous pool).
 * @module @moonweaveai/dsh-experimental-scholar/sources/semantic-scholar
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { absent, buildUrl, encodePath, invalidIdentifier, names, normalizeDate, normalizeDoi, optionalText, parseJson, textOf, type SourceAdapter } from './common.ts'

const BASE = 'https://api.semanticscholar.org/graph/v1/paper'
const FIELDS = 'title,authors,year,venue,externalIds,abstract,publicationDate,citationCount,openAccessPdf,url'
const ID_PATTERN = /^(?:[0-9a-f]{40}|(?:DOI|ARXIV|PMID|PMCID|CorpusId|MAG|ACL):\S+)$/

const paperSchema = z.object({
  paperId: z.string(),
  title: z.string().nullish(),
  abstract: z.string().nullish(),
  year: z.number().nullish(),
  venue: z.string().nullish(),
  publicationDate: z.string().nullish(),
  citationCount: z.number().nullish(),
  url: z.string().nullish(),
  externalIds: z.object({ DOI: z.string().nullish(), ArXiv: z.string().nullish(), PubMed: z.string().nullish() }).nullish(),
  openAccessPdf: z.object({ url: z.string().nullish() }).nullish(),
  authors: z.array(z.object({ name: z.string().nullish() })).default([]),
})

const searchSchema = z.object({ data: z.array(paperSchema).default([]) })

function toPaper(paper: z.infer<typeof paperSchema>): ScholarPaper {
  return {
    source: 'semantic-scholar',
    id: paper.paperId,
    title: textOf(paper.title),
    authors: names(paper.authors.map(author => author.name)),
    publishedAt: normalizeDate(paper.publicationDate ?? paper.year),
    venue: optionalText(paper.venue),
    doi: normalizeDoi(paper.externalIds?.DOI),
    arxivId: absent(paper.externalIds?.ArXiv),
    pmid: absent(paper.externalIds?.PubMed),
    abstract: optionalText(paper.abstract),
    url: absent(paper.url),
    openAccessUrl: absent(paper.openAccessPdf?.url),
    citationCount: absent(paper.citationCount),
  }
}

/** Semantic Scholar adapter. */
export const semanticScholar: SourceAdapter = {
  source: 'semantic-scholar',
  hosts: ['api.semanticscholar.org'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(`${BASE}/search`, { query, limit, fields: FIELDS }))
    return parseJson(searchSchema, text, 'semantic-scholar').data.map(toPaper)
  },
  async lookup(context, id) {
    if (!ID_PATTERN.test(id)) throw invalidIdentifier('semantic-scholar', 'a 40-character paper id or DOI:, ARXIV:, PMID:, PMCID:, CorpusId:, MAG:, ACL: followed by the id')
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(id)}`, { fields: FIELDS }))
    return toPaper(parseJson(paperSchema, text, 'semantic-scholar'))
  },
}
