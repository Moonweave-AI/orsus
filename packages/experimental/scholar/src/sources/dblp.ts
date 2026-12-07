/**
 * DBLP adapter: publication search API; DBLP offers no lookup by key.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/dblp
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { buildUrl, names, normalizeDate, normalizeDoi, optionalText, parseJson, textOf, type SourceAdapter } from './common.ts'

const BASE = 'https://dblp.org/search/publ/api'

const authorSchema = z.object({ text: z.string() })
const oneOrMany = <T extends z.ZodType>(schema: T) => z.union([schema, z.array(schema)])

const infoSchema = z.object({
  key: z.string(),
  title: z.string(),
  authors: z.object({ author: oneOrMany(authorSchema) }).optional(),
  venue: oneOrMany(z.string()).optional(),
  year: z.string().optional(),
  doi: z.string().optional(),
  ee: oneOrMany(z.string()).optional(),
  url: z.string().optional(),
})

const searchSchema = z.object({ result: z.object({ hits: z.object({ hit: z.array(z.object({ info: infoSchema })).default([]) }) }) })

const listOf = <T>(value: T | readonly T[] | undefined): readonly T[] => {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value as T]
}

function toPaper(info: z.infer<typeof infoSchema>): ScholarPaper {
  return {
    source: 'dblp',
    id: info.key,
    title: textOf(info.title).replace(/\.$/, ''),
    authors: names(listOf(info.authors?.author).map(author => author.text)),
    publishedAt: normalizeDate(info.year),
    venue: optionalText(listOf(info.venue).join(', ')),
    doi: normalizeDoi(info.doi),
    url: info.url,
    openAccessUrl: listOf(info.ee)[0],
  }
}

/** DBLP adapter. */
export const dblp: SourceAdapter = {
  source: 'dblp',
  hosts: ['dblp.org'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(BASE, { q: query, format: 'json', h: limit }))
    return parseJson(searchSchema, text, 'dblp').result.hits.hit.map(hit => toPaper(hit.info))
  },
}
