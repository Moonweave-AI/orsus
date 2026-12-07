/**
 * Hugging Face papers adapter: paper search, lookup by arXiv id, and the daily listing.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/huggingface
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { buildUrl, invalidIdentifier, names, normalizeDate, optionalText, parseJson, textOf, type SourceAdapter } from './common.ts'
import { isArxivId } from './arxiv.ts'

const BASE = 'https://huggingface.co/api'

const paperSchema = z.object({
  id: z.string(),
  title: z.string().nullish(),
  summary: z.string().nullish(),
  publishedAt: z.string().nullish(),
  authors: z.array(z.object({ name: z.string().nullish() })).default([]),
})

const listSchema = z.array(z.object({ paper: paperSchema }))

function toPaper(paper: z.infer<typeof paperSchema>): ScholarPaper {
  return {
    source: 'huggingface',
    id: paper.id,
    title: textOf(paper.title),
    authors: names(paper.authors.map(author => author.name)),
    publishedAt: normalizeDate(paper.publishedAt),
    arxivId: paper.id,
    abstract: optionalText(paper.summary),
    url: `https://huggingface.co/papers/${paper.id}`,
    openAccessUrl: `https://arxiv.org/pdf/${paper.id}`,
  }
}

/** Hugging Face papers adapter. */
export const huggingface: SourceAdapter = {
  source: 'huggingface',
  hosts: ['huggingface.co'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(`${BASE}/papers/search`, { q: query }))
    return parseJson(listSchema, text, 'huggingface').slice(0, limit).map(entry => toPaper(entry.paper))
  },
  async lookup(context, id) {
    if (!isArxivId(id)) throw invalidIdentifier('huggingface', 'an arXiv id such as 1706.03762')
    return toPaper(parseJson(paperSchema, await context.getText(`${BASE}/papers/${id}`), 'huggingface'))
  },
  async daily(context, date, limit) {
    const text = await context.getText(buildUrl(`${BASE}/daily_papers`, { date, limit }))
    return parseJson(listSchema, text, 'huggingface').slice(0, limit).map(entry => toPaper(entry.paper))
  },
}
