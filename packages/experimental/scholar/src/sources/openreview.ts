/**
 * OpenReview adapter: API 2 note search and lookup by note id.
 * @module @moonweaveai/dsh-experimental-scholar/sources/openreview
 */

import { z } from 'zod'
import type { ScholarPaper } from '../types.ts'
import { absent, buildUrl, invalidIdentifier, names, noRecord, normalizeDate, optionalText, parseJson, type SourceAdapter } from './common.ts'

const BASE = 'https://api2.openreview.net/notes'
const NOTE_ID = /^[A-Za-z0-9_-]{6,64}$/

const valueOf = <T extends z.ZodType>(schema: T) => z.object({ value: schema }).nullish()

const noteSchema = z.object({
  id: z.string(),
  forum: z.string().nullish(),
  cdate: z.number().nullish(),
  pdate: z.number().nullish(),
  content: z.object({
    title: valueOf(z.string()),
    authors: valueOf(z.array(z.string())),
    abstract: valueOf(z.string()),
    venue: valueOf(z.string()),
    pdf: valueOf(z.string()),
  }).default({}),
})

const notesSchema = z.object({ notes: z.array(noteSchema) })

function toPaper(note: z.infer<typeof noteSchema>): ScholarPaper | undefined {
  const title = optionalText(note.content.title?.value)
  if (title === undefined) return undefined
  const stamp = absent(note.pdate ?? note.cdate)
  return {
    source: 'openreview',
    id: note.id,
    title,
    authors: names(note.content.authors?.value ?? []),
    publishedAt: stamp === undefined ? undefined : normalizeDate(new Date(stamp).toISOString()),
    venue: optionalText(note.content.venue?.value),
    abstract: optionalText(note.content.abstract?.value),
    url: `https://openreview.net/forum?id=${note.forum ?? note.id}`,
    openAccessUrl: note.content.pdf?.value === undefined ? undefined : `https://openreview.net/pdf?id=${note.id}`,
  }
}

/** OpenReview adapter; notes without a title (reviews, comments) are skipped. */
export const openreview: SourceAdapter = {
  source: 'openreview',
  hosts: ['api2.openreview.net'],
  async search(context, query, limit) {
    const text = await context.getText(buildUrl(`${BASE}/search`, { term: query, content: 'all', source: 'all', limit }))
    return parseJson(notesSchema, text, 'openreview').notes.flatMap(note => toPaper(note) ?? [])
  },
  async lookup(context, id) {
    if (!NOTE_ID.test(id)) throw invalidIdentifier('openreview', 'a note id such as 8e5XbH2rUw')
    const text = await context.getText(buildUrl(BASE, { id }))
    const [first] = parseJson(notesSchema, text, 'openreview').notes
    const paper = first === undefined ? undefined : toPaper(first)
    if (paper === undefined) throw noRecord('openreview')
    return paper
  },
}
