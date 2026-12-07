/** Durable identity of a charter proposal. */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'

/** Identity of one stored charter proposal. */
export type CharterProposalId = Branded<'CharterProposalId'>

/**
 * Brand a charter proposal id.
 * @param id - the proposal id.
 * @returns the branded id.
 */
export function CharterProposalId(id: string): CharterProposalId {
  return brandString<CharterProposalId>(id)
}

/**
 * Return the key of a proposal in the charter revision table.
 * @param id - the proposal id.
 * @returns the proposal key, independent of numbered revision keys.
 */
export function charterProposalKey(id: CharterProposalId): string {
  return `draft:${id}`
}
