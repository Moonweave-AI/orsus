/** Compose and select independently sufficient assertion evidence by exact source span. */

import { EmbeddedMemoryError } from './errors.ts'
import { sha256Hex } from './lexical.ts'
import type { SourceDerivationGroup, SourceRef } from './types.ts'

function memberKey(ref: SourceRef): string {
  return JSON.stringify([ref.observation_id, ref.passage_id ?? null, ref.start, ref.end, ref.source_content_hash])
}

/**
 * Mark one author-certified sufficient set of source spans. Every distinct span is required for this set.
 * @param refs - Immutable source spans which jointly establish the same assertion.
 * @returns Deduplicated members of one deterministic group, in input order.
 */
export function groupAssertionSourceRefs(refs: readonly SourceRef[]): readonly SourceRef[] {
  if (refs.length === 0) return []
  const members = new Map(refs.map(ref => [memberKey(ref), ref]))
  const membership: SourceDerivationGroup = {
    id: sha256Hex(JSON.stringify([...members.keys()].sort())),
    member_count: members.size,
  }
  return Array.from(members.values(), ({ required_for_derivation: _legacyRequired, ...ref }) => ({
    ...ref, derivation_groups: [membership],
  }))
}

/**
 * Combine the source spans of equivalent assertions without losing either assertion's supporting groups.
 * @param existing - Prior revision or prepared operation references.
 * @param added - Additional independently authored groups or legacy references.
 * @returns Stable, deduplicated grouped and legacy references in first-seen order.
 */
export function mergeAssertionSourceRefs(existing: readonly SourceRef[], added: readonly SourceRef[]): readonly SourceRef[] {
  const merged = new Map<string, { ref: SourceRef; readonly groups: Map<string, SourceDerivationGroup> | undefined }>()
  const expectedCounts = new Map<string, number>()
  for (const refs of [existing, added]) {
    for (const ref of refs) {
      const groups = ref.derivation_groups
      const key = (groups === undefined ? 'legacy:' : 'grouped:') + memberKey(ref)
      let current = merged.get(key)
      if (current === undefined) {
        current = { ref, groups: groups === undefined ? undefined : new Map() }
        merged.set(key, current)
      }
      if (groups === undefined) {
        if (ref.required_for_derivation === true && current.ref.required_for_derivation !== true) {
          current.ref = { ...current.ref, required_for_derivation: true }
        }
        continue
      }
      for (const group of groups) {
        const expected = expectedCounts.get(group.id)
        if (expected !== undefined && expected !== group.member_count) {
          throw new EmbeddedMemoryError('VALIDATION_FAILED', 'Assertion support group has conflicting member counts')
        }
        expectedCounts.set(group.id, group.member_count)
        current.groups?.set(group.id, group)
      }
    }
  }
  return Array.from(merged.values(), ({ ref, groups }) =>
    groups === undefined ? ref : { ...ref, derivation_groups: [...groups.values()] })
}

/**
 * Keep only complete support groups whose members are all available. On mixed revisions, ungrouped
 * legacy references can support the assertion only under their existing required-source rule.
 * @param refs - All assertion source references carried by one exact revision.
 * @param isRevoked - Whether the reference fails source authority, deletion, or read-cutoff checks.
 * @returns Whether grouping applies, whether support changed, and the remaining sufficient references.
 */
export function selectSufficientAssertionRefs(
  refs: readonly SourceRef[],
  isRevoked: (ref: SourceRef) => boolean,
): { readonly grouped: boolean; readonly affected: boolean; readonly sourceRefs: readonly SourceRef[] } {
  const groups = new Map<string, { readonly expected: number; readonly members: Set<string>; available: boolean }>()
  const survivors: SourceRef[] = []
  let legacyAvailable = true
  let affected = false
  let grouped = false
  for (const ref of refs) {
    const revoked = isRevoked(ref)
    if (revoked) affected = true
    else survivors.push(ref)
    if (ref.derivation_groups === undefined) {
      if (revoked && ref.required_for_derivation === true) legacyAvailable = false
      continue
    }
    grouped = true
    if (ref.derivation_groups.length === 0) affected = true
    const key = memberKey(ref)
    for (const group of ref.derivation_groups) {
      let state = groups.get(group.id)
      if (state === undefined) {
        state = { expected: group.member_count, members: new Set(), available: true }
        groups.set(group.id, state)
      }
      state.members.add(key)
      if (revoked || state.expected !== group.member_count) state.available = false
    }
  }
  if (!grouped) {
    return { grouped: false, affected, sourceRefs: legacyAvailable ? survivors : [] }
  }

  const complete = new Set<string>()
  for (const [id, state] of groups) {
    if (state.available && state.members.size === state.expected) complete.add(id)
    else affected = true
  }
  const sourceRefs = survivors.flatMap((ref) => {
    if (ref.derivation_groups === undefined) return legacyAvailable ? [ref] : []
    const kept = ref.derivation_groups.filter(group => complete.has(group.id))
    if (kept.length === 0) return []
    return kept.length === ref.derivation_groups.length ? [ref] : [{ ...ref, derivation_groups: kept }]
  })
  return { grouped: true, affected, sourceRefs }
}
