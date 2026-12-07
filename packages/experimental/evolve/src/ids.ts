/**
 * Branded opaque identifiers for evolved candidates, runs, and diversity niches.
 * @module @moonweaveai/cantilune-experimental-evolve/ids
 */

import { createHash } from 'node:crypto'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { ContentHash } from '@moonweaveai/cantilune-experimental-evidence'

/** Opaque identifier of one candidate in the population store. */
export type CandidateId = Branded<'CandidateId'>

/**
 * Brand a candidate identifier.
 * @param value - identifier minted by {@link candidateIdOf} or loaded from the population store.
 * @returns the same string carrying the `CandidateId` brand.
 */
export function CandidateId(value: string): CandidateId {
  return brandString<CandidateId>(value)
}

/** Opaque identifier of one evolution run. */
export type EvolutionRunId = Branded<'EvolutionRunId'>

/**
 * Brand an evolution run identifier.
 * @param value - identifier minted by {@link evolutionRunIdOf} or loaded from the population store.
 * @returns the same string carrying the `EvolutionRunId` brand.
 */
export function EvolutionRunId(value: string): EvolutionRunId {
  return brandString<EvolutionRunId>(value)
}

/** Opaque key identifying one island-and-feature niche in the MAP-Elites archive. */
export type NicheKey = Branded<'NicheKey'>

/**
 * Brand a MAP-Elites niche key.
 * @param value - deterministic niche key built by {@link nicheKeyOf} or loaded from storage.
 * @returns the same string carrying the `NicheKey` brand.
 */
export function NicheKey(value: string): NicheKey {
  return brandString<NicheKey>(value)
}

/**
 * Compute a deterministic content-addressed candidate id from its lineage parent, source hash, and slot.
 * @param runId - owning evolution run id.
 * @param parentId - parent candidate id, or `null` for the seed.
 * @param sourceHash - SHA-256 hash of the candidate's materialized source.
 * @param generation - zero-based generation index.
 * @param sequence - zero-based evaluation sequence within the run.
 * @returns branded candidate identifier.
 */
export function candidateIdOf(
  runId: EvolutionRunId,
  parentId: CandidateId | null,
  sourceHash: ContentHash,
  generation: number,
  sequence: number,
): CandidateId {
  const digest = createHash('sha256')
    .update(JSON.stringify([runId, parentId, sourceHash, generation, sequence]))
    .digest('hex')
    .slice(0, 24)
  return CandidateId(`cand-${digest}`)
}

/**
 * Compute a deterministic evolution run id from its target, seed hash, and start timestamp.
 * @param targetPath - relative path of the evolved artifact in the environment.
 * @param seedHash - SHA-256 hash of the seed source.
 * @param startedAt - epoch milliseconds when the run started.
 * @returns branded evolution run identifier.
 */
export function evolutionRunIdOf(targetPath: string, seedHash: ContentHash, startedAt: number): EvolutionRunId {
  const digest = createHash('sha256')
    .update(JSON.stringify([targetPath, seedHash, startedAt]))
    .digest('hex')
    .slice(0, 24)
  return EvolutionRunId(`evolve-${digest}`)
}

/**
 * Format a deterministic MAP-Elites niche key for an island and quantized feature bin labels.
 * @param island - zero-based island index.
 * @param bins - non-empty ordered bin labels describing the behavioral niche.
 * @returns branded niche key.
 */
export function nicheKeyOf(island: number, bins: readonly string[]): NicheKey {
  return NicheKey(`island-${island}:${bins.join(':')}`)
}
