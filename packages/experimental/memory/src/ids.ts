/** Branded identities that memory records and requests carry across package edges. */

import { brandString, type Branded } from '@moonweaveai/dsh-brand'

/** Identifies one remembered fact. A fact id is unique across residents and stays valid after the fact is invalidated. */
export type FactId = Branded<'FactId'>

/**
 * Brand a fact id issued by a memory provider.
 * @param id - provider-issued identity.
 * @returns the same string branded as a fact identity.
 */
export function FactId(id: string): FactId {
  return brandString<FactId>(id)
}

/**
 * Identifies one resident, the owner of every memory record.
 * Declared here, not imported from the resident package, because that package depends on memory and an import back
 * would form a package cycle. The brand name `ResidentId` is the same, so values from either declaration are
 * interchangeable.
 */
export type ResidentId = Branded<'ResidentId'>

/**
 * Brand a resident id issued by the resident package.
 * @param id - resident identity.
 * @returns the same string branded as a resident identity.
 */
export function ResidentId(id: string): ResidentId {
  return brandString<ResidentId>(id)
}

/** Identity of one resident extraction and its durable memory receipt. */
export type ExtractionId = Branded<'ExtractionId'>

/**
 * Brand an extraction key derived from the resident and original Session range.
 * @param id - stable extraction key.
 * @returns the branded key.
 */
export function ExtractionId(id: string): ExtractionId {
  return brandString<ExtractionId>(id)
}
