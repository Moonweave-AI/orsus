/**
 * PubMed adapter: NCBI E-utilities `esearch` plus `esummary` for search, `esummary` for lookup by PMID.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/pubmed
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { buildUrl, invalidIdentifier, names, noRecord, normalizeDate, normalizeDoi, optionalText, parseJson, textOf, type SourceAdapter } from './common.ts'

const BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'
const TOOL = 'cantilune-scholar'

const searchSchema = z.object({ esearchresult: z.object({ idlist: z.array(z.string()).default([]) }) })

const recordSchema = z.object({
  uid: z.string(),
  title: z.string(),
  authors: z.array(z.object({ name: z.string().nullish() })).default([]),
  pubdate: z.string().nullish(),
  source: z.string().nullish(),
  fulljournalname: z.string().nullish(),
  articleids: z.array(z.object({ idtype: z.string(), value: z.string() })).default([]),
})

const summarySchema = z.object({ result: z.object({ uids: z.array(z.string()).default([]) }).catchall(z.unknown()) })

function toPaper(record: z.infer<typeof recordSchema>): ScholarPaper {
  const doi = record.articleids.find(entry => entry.idtype === 'doi')?.value
  return {
    source: 'pubmed',
    id: record.uid,
    title: textOf(record.title).replace(/\.$/, ''),
    authors: names(record.authors.map(author => author.name)),
    publishedAt: normalizeDate(record.pubdate),
    venue: optionalText(record.fulljournalname ?? record.source),
    doi: normalizeDoi(doi),
    pmid: record.uid,
    url: `https://pubmed.ncbi.nlm.nih.gov/${record.uid}/`,
  }
}

async function summaries(context: Parameters<NonNullable<SourceAdapter['search']>>[0], ids: readonly string[]): Promise<ScholarPaper[]> {
  if (ids.length === 0) return []
  const text = await context.getText(buildUrl(`${BASE}/esummary.fcgi`, { db: 'pubmed', id: ids.join(','), retmode: 'json', tool: TOOL, email: context.contact }))
  const { result } = parseJson(summarySchema, text, 'pubmed')
  return result.uids.flatMap((uid) => {
    const record = recordSchema.safeParse(result[uid])
    return record.success ? [toPaper(record.data)] : []
  })
}

/** PubMed adapter; summaries carry no abstract. */
export const pubmed: SourceAdapter = {
  source: 'pubmed',
  hosts: ['eutils.ncbi.nlm.nih.gov'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(`${BASE}/esearch.fcgi`, { db: 'pubmed', term: query, retmax: limit, retmode: 'json', tool: TOOL, email: context.contact }))
    return summaries(context, parseJson(searchSchema, text, 'pubmed').esearchresult.idlist)
  },
  async lookup(context, id) {
    if (!/^\d{1,9}$/.test(id)) throw invalidIdentifier('pubmed', 'a numeric PMID')
    const [paper] = await summaries(context, [id])
    if (paper === undefined) throw noRecord('pubmed')
    return paper
  },
}
