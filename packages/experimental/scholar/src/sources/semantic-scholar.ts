/**
 * Semantic Scholar adapter: Graph API paper search and lookup without an API key (shared anonymous pool).
 * @module @moonweaveai/cantilune-experimental-scholar/sources/semantic-scholar
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { absent, buildUrl, encodePath, invalidIdentifier, names, normalizeDate, normalizeDoi, optionalText, parseJson, textOf, type SourceAdapter } from './common.ts'

const GRAPH = 'https://api.semanticscholar.org/graph/v1'
const BASE = `${GRAPH}/paper`
const AUTHOR_ID = /^\d{1,15}$/
const FIELDS = 'title,authors,year,venue,externalIds,abstract,publicationDate,citationCount,openAccessPdf,url'
const ID_FORMS = 'a 40-character paper id or DOI:, ARXIV:, PMID:, PMCID:, CorpusId:, MAG:, ACL: followed by the id'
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

/** A citation edge names a paper that Semantic Scholar may not have resolved, so its id is optional. */
const nodeSchema = paperSchema.extend({ paperId: z.string().nullish() })
const citationsSchema = z.object({
  data: z.array(z.object({ citingPaper: nodeSchema.nullish(), citedPaper: nodeSchema.nullish() })).default([]),
})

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
  async authorPapers(context, authorId, limit) {
    if (!AUTHOR_ID.test(authorId)) throw invalidIdentifier('semantic-scholar', 'a numeric author id such as 1741101')
    const text = await context.getText(buildUrl(`${GRAPH}/author/${authorId}/papers`, { fields: FIELDS, limit }))
    return parseJson(searchSchema, text, 'semantic-scholar').data.map(toPaper)
  },
  async citations(context, paperId, direction, limit) {
    if (!ID_PATTERN.test(paperId)) throw invalidIdentifier('semantic-scholar', ID_FORMS)
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(paperId)}/${direction}`, { fields: FIELDS, limit }))
    const edges = parseJson(citationsSchema, text, 'semantic-scholar').data
    return edges.flatMap((edge) => {
      const node = direction === 'citations' ? edge.citingPaper : edge.citedPaper
      const paperId = node?.paperId
      // A reference Semantic Scholar could not resolve has no paper id and nothing to normalize.
      return node === undefined || node === null || paperId === undefined || paperId === null ? [] : [toPaper({ ...node, paperId })]
    })
  },
  async lookup(context, id) {
    if (!ID_PATTERN.test(id)) throw invalidIdentifier('semantic-scholar', ID_FORMS)
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(id)}`, { fields: FIELDS }))
    return toPaper(parseJson(paperSchema, text, 'semantic-scholar'))
  },
}
