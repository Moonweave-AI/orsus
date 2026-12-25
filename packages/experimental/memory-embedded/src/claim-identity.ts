/** Identity of a single-valued claim: which stored qualifiers separate one claim from another. */

import { CONTRADICTS_QUALIFIER, LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import { canonicalJson } from './lexical.ts'
import type { ProposedKnowledgeAction } from './types.ts'

/** Qualifiers that record who wrote a claim and how it is shown. They never narrow where the claim applies. */
export const CLAIM_SOURCE_QUALIFIERS: readonly string[] = [
  'trust', 'source_session', 'source_seq', 'client_id', 'entities', 'memory_kind', 'resident_extraction_digest',
  'resident_extraction_ordinal', 'tags', 'metadata', 'migrated_from', 'legacy_schema_version', 'legacy_trust',
  'legacy_archived_at', 'legacy_access_count', 'embedded_reference', LOST_TO_QUALIFIER, CONTRADICTS_QUALIFIER,
]

/**
 * Name the stored qualifiers that narrow where a claim applies.
 * @param qualifiers - qualifiers of a stored fact.
 * @returns every qualifier name that is not the write source.
 */
export function applicabilityQualifierNames(qualifiers: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(qualifiers).filter(name => !CLAIM_SOURCE_QUALIFIERS.includes(name))
}

/**
 * Select the qualifiers that belong to the identity of a single-valued claim.
 * @param action - proposed action.
 * @returns the named qualifiers, or `undefined` when every qualifier belongs to the identity
 * (the action names none, or the claim is multiple-valued).
 */
export function claimApplicability(action: ProposedKnowledgeAction): Readonly<Record<string, unknown>> | undefined {
  const { cardinality, qualifiers } = action.proposition
  const names = action.applicability_qualifiers
  if (names === undefined || cardinality !== 'single') return undefined
  return Object.fromEntries(Object.entries(qualifiers).filter(([name]) => names.includes(name)))
}

/**
 * Whether a stored fact applies where a claim applies, whatever slot key the fact was stored under.
 * @param stored - qualifiers of a stored fact with the same normalized subject and predicate.
 * @param applicability - identity qualifiers of the claim.
 * @returns whether the named qualifiers are equal and every other stored qualifier records the write source.
 */
export function sharesClaimApplicability(
  stored: Readonly<Record<string, unknown>>, applicability: Readonly<Record<string, unknown>>,
): boolean {
  return applicabilityQualifierNames(stored).every(name => Object.hasOwn(applicability, name))
    && Object.entries(applicability).every(([name, value]) =>
      Object.hasOwn(stored, name) && canonicalJson(stored[name]) === canonicalJson(value))
}

/**
 * Qualifiers of a stored hypothesis that a supported claim raises.
 * @param stored - qualifiers of the hypothesis, kept from its first writer.
 * @param claimed - qualifiers of the supported claim.
 * @returns the stored qualifiers, with the claim's trust when it ranks higher.
 */
export function raisedTrustQualifiers(
  stored: Readonly<Record<string, unknown>>, claimed: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const rank = (trust: unknown): number => trust === 'verified' ? 2 : trust === 'internal' ? 1 : 0
  return rank(claimed['trust']) > rank(stored['trust']) ? { ...stored, trust: claimed['trust'] } : stored
}
