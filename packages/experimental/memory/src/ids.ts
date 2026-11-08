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
 * The brand name is shared with the resident package's identity: both declarations denote the same values.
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

/**
 * Identifies one human principal, the actor of a manual invalidation.
 * The brand name is shared with the principal identity used by the resident and Space packages.
 */
export type PrincipalId = Branded<'PrincipalId'>

/**
 * Brand a human principal id.
 * @param id - principal identity.
 * @returns the same string branded as a principal identity.
 */
export function PrincipalId(id: string): PrincipalId {
  return brandString<PrincipalId>(id)
}
