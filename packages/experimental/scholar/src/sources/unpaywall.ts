/**
 * Unpaywall adapter: DOI lookup only; search goes through OpenAlex.
 * @module @moonweaveai/cantilune-experimental-scholar/sources/unpaywall
 */

import { z } from 'zod'
import type { ScholarOpenAccessLocation } from '../types.ts'
import { absent, buildUrl, encodePath, invalidIdentifier, normalizeDoi, parseJson, type SourceAdapter } from './common.ts'

const BASE = 'https://api.unpaywall.org/v2'

const locationSchema = z.object({
  url: z.string().nullish(),
  url_for_pdf: z.string().nullish(),
  license: z.string().nullish(),
  version: z.string().nullish(),
  host_type: z.string().nullish(),
})

const resultSchema = z.object({
  doi: z.string(),
  is_oa: z.boolean(),
  best_oa_location: locationSchema.nullish(),
  oa_locations: z.array(locationSchema).default([]),
})

function toLocations(location: z.infer<typeof locationSchema> | null | undefined): ScholarOpenAccessLocation[] {
  const url = absent(location?.url ?? location?.url_for_pdf)
  if (location === null || location === undefined || url === undefined) return []
  return [{
    url,
    pdfUrl: absent(location.url_for_pdf),
    license: absent(location.license),
    version: absent(location.version),
    hostType: absent(location.host_type),
  }]
}

/** Unpaywall adapter. */
export const unpaywall: SourceAdapter = {
  source: 'unpaywall',
  hosts: ['api.unpaywall.org'],
  async openAccess(context, doi) {
    const normalized = normalizeDoi(doi)
    if (normalized === undefined) throw invalidIdentifier('unpaywall', 'a DOI')
    const text = await context.getText(buildUrl(`${BASE}/${encodePath(normalized)}`, { email: context.contact }))
    const result = parseJson(resultSchema, text, 'unpaywall')
    return {
      doi: normalized,
      isOpenAccess: result.is_oa,
      best: toLocations(result.best_oa_location)[0],
      locations: result.oa_locations.flatMap(toLocations),
    }
  },
}
