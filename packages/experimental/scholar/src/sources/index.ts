/**
 * Registry of the per-source adapters.
 * @module @moonweaveai/cantilune-experimental-scholar/sources
 */

import type { ScholarSource } from '../ids.ts'
import { arxiv } from './arxiv.ts'
import type { SourceAdapter } from './common.ts'
import { crossref } from './crossref.ts'
import { dblp } from './dblp.ts'
import { europePmc } from './europe-pmc.ts'
import { huggingface } from './huggingface.ts'
import { openalex } from './openalex.ts'
import { openreview } from './openreview.ts'
import { pubmed } from './pubmed.ts'
import { semanticScholar } from './semantic-scholar.ts'
import { unpaywall } from './unpaywall.ts'

export { arxivArchiveUrl, isArxivId, ARXIV_HOSTS } from './arxiv.ts'
export type { AdapterContext, SearchFilters, SourceAdapter } from './common.ts'

/** Adapter of every source, keyed by source id. */
export const ADAPTERS: Readonly<Record<ScholarSource, SourceAdapter>> = {
  openalex,
  'semantic-scholar': semanticScholar,
  crossref,
  arxiv,
  'europe-pmc': europePmc,
  pubmed,
  openreview,
  dblp,
  huggingface,
  unpaywall,
}
