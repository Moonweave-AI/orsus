/**
 * Branded ids of the literature funnel and the paper identity rule.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/ids
 */

import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identifies one watch inside a resident; derived from the watch's content so repeating a watch changes nothing. */
export type LiteratureWatchId = Branded<'LiteratureWatchId'>

/** Identifies one paper inside a resident: `arxiv:<id>`, `doi:<doi>`, or `<origin>:<id>`. */
export type PaperKey = Branded<'PaperKey'>

/** Identifies a research campaign as the registered {@link CampaignInterestSource} names it. */
export type CampaignRef = Branded<'CampaignRef'>

/** Key of one `literature_watch` row: `<resident>|<id>`. */
export type LiteratureRowKey = Branded<'LiteratureRowKey'>

/**
 * Brand a campaign id.
 * @param value - campaign id as the campaign owner states it.
 * @returns the branded id.
 */
export function campaignRef(value: string): CampaignRef {
  return brandString<CampaignRef>(value)
}

/**
 * Brand a watch id read from storage.
 * @param value - stored id text.
 * @returns the branded id.
 */
export function literatureWatchId(value: string): LiteratureWatchId {
  return brandString<LiteratureWatchId>(value)
}

/**
 * Brand a paper key.
 * @param value - key text from {@link paperKeyOf}.
 * @returns the branded key.
 */
export function paperKey(value: string): PaperKey {
  return brandString<PaperKey>(value)
}

/** Fields that identify a paper. */
export interface PaperIdentity {
  /** arXiv identifier without a version suffix. */
  readonly arxivId?: string | undefined
  /** Lowercase DOI. */
  readonly doi?: string | undefined
  /** Source or feed the record came from. */
  readonly origin: string
  /** Identifier inside `origin`. */
  readonly id: string
}

/**
 * Derive the key that makes one paper a single row, whichever source reports it.
 * @param paper - identifying fields; an arXiv id wins over a DOI, which wins over the origin's own id.
 * @returns the branded key.
 */
export function paperKeyOf(paper: PaperIdentity): PaperKey {
  if (paper.arxivId !== undefined) return paperKey(`arxiv:${paper.arxivId.toLowerCase()}`)
  if (paper.doi !== undefined) return paperKey(`doi:${paper.doi.toLowerCase()}`)
  return paperKey(`${paper.origin}:${paper.id}`)
}

/**
 * Derive a watch id from its content.
 * @param canonical - canonical JSON of the watch's campaign and spec.
 * @returns the branded id, `w-` plus 16 hex digits.
 */
export function watchIdOf(canonical: string): LiteratureWatchId {
  return brandString<LiteratureWatchId>(`w-${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`)
}

/**
 * Build the row key of a resident-scoped record.
 * @param resident - owning resident id.
 * @param id - watch id or paper key.
 * @returns the branded row key.
 */
export function rowKey(resident: string, id: string): LiteratureRowKey {
  return brandString<LiteratureRowKey>(`${resident}|${id}`)
}
