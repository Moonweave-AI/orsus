/**
 * Europe PMC adapter: REST `search` with `resultType=core` for search and lookup by `SRC:ID`.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/europe-pmc
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { absent, buildUrl, invalidIdentifier, names, noRecord, normalizeDate, normalizeDoi, optionalText, parseJson, stripTags, textOf, type SourceAdapter } from './common.ts'

const SEARCH = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search'
const ID_PATTERN = /^(?:(MED|PMC|PPR|AGR|CBA|CTX|ETH|HIR|PAT):)?([A-Za-z0-9]+)$/
const PMCID_PATTERN = /^PMC\d+$/iu

const fullTextSchema = z.object({
  url: z.string(),
  availability: z.string().nullish(),
  documentStyle: z.string().nullish(),
})

const resultSchema = z.object({
  id: z.string(),
  source: z.string(),
  pmid: z.string().nullish(),
  pmcid: z.string().nullish(),
  doi: z.string().nullish(),
  title: z.string().nullish(),
  authorString: z.string().nullish(),
  journalTitle: z.string().nullish(),
  firstPublicationDate: z.string().nullish(),
  pubYear: z.string().nullish(),
  abstractText: z.string().nullish(),
  citedByCount: z.number().nullish(),
  fullTextUrlList: z.object({ fullTextUrl: z.array(fullTextSchema).default([]) }).nullish(),
})

const searchSchema = z.object({ resultList: z.object({ result: z.array(resultSchema).default([]) }) })

function normalizePmcid(value: string | null | undefined): string | undefined {
  const text = optionalText(value)?.toUpperCase()
  return text !== undefined && PMCID_PATTERN.test(text) ? text : undefined
}

function toPaper(result: z.infer<typeof resultSchema>): ScholarPaper {
  const free = result.fullTextUrlList?.fullTextUrl.find(entry => entry.availability === 'Open access' || entry.availability === 'Free')
  return {
    source: 'europe-pmc',
    id: `${result.source}:${result.id}`,
    title: textOf(stripTags(result.title)).replace(/\.$/, ''),
    authors: names(textOf(result.authorString).replace(/\.$/, '').split(',')),
    publishedAt: normalizeDate(result.firstPublicationDate ?? result.pubYear),
    venue: optionalText(result.journalTitle),
    doi: normalizeDoi(result.doi),
    pmid: absent(result.pmid),
    pmcid: normalizePmcid(result.pmcid) ?? (result.source === 'PMC' ? normalizePmcid(result.id) : undefined),
    abstract: stripTags(result.abstractText),
    url: `https://europepmc.org/article/${result.source}/${result.id}`,
    openAccessUrl: free?.url,
    citationCount: absent(result.citedByCount),
  }
}

async function run(context: Parameters<NonNullable<SourceAdapter['search']>>[0], query: string, limit: number): Promise<ScholarPaper[]> {
  const text = await context.getText(buildUrl(SEARCH, { query, format: 'json', resultType: 'core', pageSize: limit, email: context.contact }))
  return parseJson(searchSchema, text, 'europe-pmc').resultList.result.map(toPaper)
}

/** Europe PMC adapter. */
export const europePmc: SourceAdapter = {
  source: 'europe-pmc',
  hosts: ['www.ebi.ac.uk'],
  search: (context, query, limit) => run(context, query, limit),
  async lookup(context, id) {
    const match = ID_PATTERN.exec(id)
    if (match === null) throw invalidIdentifier('europe-pmc', 'SRC:ID such as MED:28410191 or PMC:PMC5523008, or a bare PMID')
    const [paper] = await run(context, `EXT_ID:${match[2]} AND SRC:${match[1] ?? 'MED'}`, 1)
    if (paper === undefined) throw noRecord('europe-pmc')
    return paper
  },
}
