/**
 * Open memory conflicts: current facts that disagree about one claim and wait for a person to keep one or both.
 * A conflict is the set of current facts sharing a slot; a decided conflict, or a change the person stated, leaves the
 * earlier fact in history with the {@link LOST_TO_QUALIFIER} qualifier, so the same claim is not asked about again while
 * the kept one is current.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/conflicts
 */

import { LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import { conflictPart } from '@moonweaveai/orsus-experimental-memory'
import type { MemoryStoragePort } from './ports.ts'
import { frameUntrustedDataSection } from './prompts.ts'
import type { FactVersionRecord, QualifiedNamespace } from './types.ts'

export { LOST_TO_QUALIFIER }

/** One undecided pair of statements in a slot. */
export interface OpenConflict {
  /** The earlier statement, or the value that was current first. */
  readonly first: FactVersionRecord
  /** The later statement that disagrees with `first`; absent when a disputed fact has no current counterpart. */
  readonly second: FactVersionRecord | undefined
  /** Every fact of the slot that takes part in the disagreement. */
  readonly group: readonly FactVersionRecord[]
  readonly reason: 'disputed' | 'competing-guesses' | 'multiple-current'
}

/**
 * Group the conflict candidates of one read into one open conflict per slot.
 * @param rows - rows of a `conflict_candidates` fact listing.
 * @returns the conflicts, each with its two statements in the order they are presented to a person.
 */
export function groupOpenConflicts(rows: readonly FactVersionRecord[]): readonly OpenConflict[] {
  const bySlot = new Map<string, FactVersionRecord[]>()
  for (const row of rows) {
    if (row.retention_status !== 'active' || row.recorded_to !== null) continue
    const list = bySlot.get(`${row.namespace}\n${row.slot_key}`) ?? []
    list.push(row)
    bySlot.set(`${row.namespace}\n${row.slot_key}`, list)
  }
  const conflicts: OpenConflict[] = []
  for (const group of bySlot.values()) {
    const disputed = group.filter(f => f.cardinality === 'single' && f.epistemic_status === 'disputed')
    // Values kept together take part only while a newer claim disagrees with them.
    const supported = group.filter(f => f.epistemic_status === 'supported' && f.valid_to === null
      && (disputed.length > 0 || f.cardinality === 'single'))
    // Hypotheses compete only while no value is current.
    const guesses = disputed.length === 0 && supported.length === 0
      ? group.filter(f => f.cardinality === 'single' && f.epistemic_status === 'hypothesis' && f.valid_to === null) : []
    const competingGuesses = new Set(guesses.map(f => f.proposition_key)).size > 1
    const lead = disputed[0] ?? supported[0] ?? guesses[0]
    if (lead === undefined || (disputed.length === 0 && supported.length < 2 && !competingGuesses)) continue
    const other = supported.find(f => f.fact_id !== lead.fact_id)
      ?? group.find(f => f.fact_id !== lead.fact_id && f.proposition_key !== lead.proposition_key)
      ?? group.find(f => f.fact_id !== lead.fact_id)
    // A disputed value is the new claim even when the known one was recorded again after it. Between values of one
    // status the recorded time decides, not the order the store listed them in.
    const otherIsNewer = other !== undefined && other.epistemic_status === lead.epistemic_status
      && Date.parse(other.recorded_from) > Date.parse(lead.recorded_from)
    const second = other === undefined ? undefined : otherIsNewer ? other : lead
    conflicts.push({
      first: other === undefined || otherIsNewer ? lead : other,
      second,
      group,
      reason: disputed.length > 0 ? 'disputed' : competingGuesses ? 'competing-guesses' : 'multiple-current',
    })
  }
  return conflicts
}

/**
 * Read the open conflicts of the given scopes.
 * @param storage - fact store.
 * @param tenantId - tenant.
 * @param namespaces - authorized namespaces.
 * @param at - instant at which the values are current.
 * @returns one open conflict per slot.
 */
export async function readOpenConflicts(
  storage: MemoryStoragePort, tenantId: string, namespaces: readonly QualifiedNamespace[], at: Date,
): Promise<readonly OpenConflict[]> {
  return groupOpenConflicts(await storage.listFacts({
    tenant_id: tenantId,
    namespaces,
    activeOnly: true,
    conflict_candidates: true,
    valid_time: { relation: 'at', at_utc: at.toISOString() },
  }))
}

/**
 * Find the history record of a claim a person already decided against, while the kept statement is still current.
 * @param storage - fact store.
 * @param tenantId - tenant.
 * @param namespace - scope of the claim.
 * @param statement - the claim arriving again.
 * @returns the decided fact, or undefined when this claim has to be treated as new.
 */
export async function findDecidedClaim(
  storage: MemoryStoragePort, tenantId: string, namespace: QualifiedNamespace, statement: string,
): Promise<FactVersionRecord | undefined> {
  const withStatement = async (text: string): Promise<readonly FactVersionRecord[]> => (await storage.listFacts({
    tenant_id: tenantId,
    namespaces: [namespace],
    listing: { search: text.trim().toLowerCase(), include_archived: true },
  })).filter(row => conflictPart(row.statement) === conflictPart(text))
  for (const row of await withStatement(statement)) {
    const kept = row.qualifiers[LOST_TO_QUALIFIER]
    if (row.recorded_to !== null || row.epistemic_status !== 'superseded' || typeof kept !== 'string'
      // The kept statement was forgotten.
      || kept === ''
      // The same words recorded once more did not decide against themselves.
      || conflictPart(kept) === conflictPart(row.statement)) continue
    const current = (await withStatement(kept)).some(winner => winner.recorded_to === null && winner.valid_to === null
      && winner.retention_status === 'active' && winner.epistemic_status === 'supported')
    if (current) return row
  }
  return undefined
}

/** A recalled object, reduced to what decides whether it may restate a disputed value. */
export interface SummaryCandidate {
  readonly object_kind: string
  readonly source_refs: readonly { readonly observation_id: string }[]
}

/**
 * Whether a candidate is a generated summary, which restates its sources in words of its own.
 * @param candidate - recalled object.
 * @returns true for episode and mental-model summaries.
 */
export function isGeneratedSummary(candidate: SummaryCandidate): boolean {
  return candidate.object_kind === 'episode' || candidate.object_kind === 'mental_model'
}

/**
 * Leave out generated summaries that draw on a source of an open conflict, so none states a disputed value as fact.
 * The statements themselves and their verbatim sources stay, where the conflict warning marks them.
 * @param candidates - recalled objects in rank order.
 * @param conflicts - open conflicts of the scopes read.
 * @returns the candidates that may be presented.
 */
export function withoutDisputedSummaries<T extends SummaryCandidate>(
  candidates: readonly T[], conflicts: readonly OpenConflict[],
): readonly T[] {
  const disputed = new Set(conflicts.flatMap(conflict => conflict.group.flatMap(
    fact => fact.source_refs.map(ref => ref.observation_id),
  )))
  return candidates.filter(candidate => !isGeneratedSummary(candidate)
    || !candidate.source_refs.some(ref => disputed.has(ref.observation_id)))
}

/**
 * Render open conflicts for a model, so that neither statement is presented as fact.
 * @param conflicts - conflicts that touch the recalled memory.
 * @returns an instruction followed by both statements as untrusted data; empty without conflicts.
 */
export function renderOpenConflicts(conflicts: readonly OpenConflict[]): string {
  if (conflicts.length === 0) return ''
  const side = (fact: FactVersionRecord): Readonly<Record<string, string>> =>
    ({ fact_id: fact.fact_id, statement: fact.statement, recorded_at: fact.recorded_from })
  return [
    'Open memory conflicts, not yet decided by the person. Do not state either statement of a conflict as fact; '
    + 'say that they disagree, and ask the person when the answer depends on it.',
    frameUntrustedDataSection('open_memory_conflicts', JSON.stringify(conflicts.map(({ first, second }) => ({
      status: 'open_conflict',
      statements: [first, ...second === undefined ? [] : [second]].map(side),
    })))),
  ].join('\n')
}
