/**
 * Durable Zod schema and storage domain specification for `scholar_cache` (table `entries`).
 * @module @moonweaveai/cantilune-experimental-scholar/schema
 */

import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import { SCHOLAR_SOURCES, type ScholarCacheKey } from './ids.ts'
import type { ScholarCacheEntry, ScholarCacheStore, ScholarOpenAccess, ScholarOpenAccessLocation, ScholarPaper } from './types.ts'

const epochMs = z.number().int().nonnegative()
const source = z.enum(SCHOLAR_SOURCES)

const paperSchema: z.ZodType<ScholarPaper> = z.object({
  source,
  id: z.string().min(1),
  title: z.string(),
  authors: z.array(z.string()),
  publishedAt: z.string().optional(),
  venue: z.string().optional(),
  doi: z.string().optional(),
  arxivId: z.string().optional(),
  pmid: z.string().optional(),
  pmcid: z.string().optional(),
  abstract: z.string().optional(),
  url: z.string().optional(),
  openAccessUrl: z.string().optional(),
  citationCount: z.number().optional(),
})

const locationSchema: z.ZodType<ScholarOpenAccessLocation> = z.object({
  url: z.string(),
  pdfUrl: z.string().optional(),
  license: z.string().optional(),
  version: z.string().optional(),
  hostType: z.string().optional(),
})

const openAccessSchema: z.ZodType<ScholarOpenAccess> = z.object({
  doi: z.string(),
  isOpenAccess: z.boolean(),
  best: locationSchema.optional(),
  locations: z.array(locationSchema),
})

/** Durable schema for one row in `entries`. */
export const cacheEntrySchema: z.ZodType<ScholarCacheEntry> = z.object({
  source,
  operation: z.enum(['search', 'lookup', 'open-access', 'daily']),
  storedAt: epochMs,
  expiresAt: epochMs,
  payload: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('papers'), papers: z.array(paperSchema) }),
    z.object({ kind: z.literal('paper'), paper: paperSchema }),
    z.object({ kind: z.literal('open-access'), openAccess: openAccessSchema }),
  ]),
})

/** Storage domain specification for `scholar_cache`. Version 1. */
export const scholarCacheDomainSpec = defineDomain({
  name: 'scholar_cache',
  version: 1,
  tables: {
    entries: domainTable<ScholarCacheKey, ScholarCacheEntry>(cacheEntrySchema),
  },
})

/** Opened handle of the `scholar_cache` storage domain. */
export type ScholarCacheDomain = Domain<typeof scholarCacheDomainSpec>

/**
 * Open the `scholar_cache` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openScholarCacheDomain(facility: DomainFacility): Promise<ScholarCacheDomain> {
  return facility.open(scholarCacheDomainSpec)
}

/**
 * Adapt an opened domain to the cache store port.
 * @param domain - opened `scholar_cache` domain.
 * @returns a store over the `entries` table.
 */
export function domainCacheStore(domain: ScholarCacheDomain): ScholarCacheStore {
  const table = domain.table('entries')
  return {
    get: key => table.get(key),
    put: (key, entry) => table.put(key, entry),
    delete: async (key) => {
      await table.delete(key)
    },
    stored: () => [...table.entries()].map(([key, entry]) => ({ key, storedAt: entry.storedAt })),
  }
}
