/** Recall candidates of retained source records, built alike by both storage engines. */
import type { MemCellRecord, RawPassageRecord, RetrievalCandidate, TrajectoryRecord } from './types.ts'

/** The score fields of a candidate that was read by id and has not been ranked. */
type UnrankedScores = Pick<RetrievalCandidate, 'channel_ranks' | 'rrf_score' | 'retrieval_relevance_score' | 'rerank_degraded'
  | 'activation_weight' | 'utility_estimate' | 'final_rank_score'>

/**
 * Score fields of a candidate read by id.
 * @returns A fresh record with no channel ranks.
 */
export function unrankedScores(): UnrankedScores {
  return {
    channel_ranks: {},
    rrf_score: 0,
    retrieval_relevance_score: 0,
    rerank_degraded: false,
    activation_weight: 1,
    utility_estimate: null,
    final_rank_score: 0,
  }
}

/**
 * Describe one retained passage, without its citations and scores.
 * @param p - Stored passage.
 * @param identity - Speaker identity kind recorded on the source observation.
 * @returns Candidate fields taken from the passage.
 */
export function rawPassageCandidate(
  p: RawPassageRecord, identity: unknown,
): Omit<RetrievalCandidate, 'source_refs' | 'citations' | 'mandatory_constraint' | keyof UnrankedScores> {
  const identityKind: RetrievalCandidate['speaker_identity_kind'] =
    identity === 'declared' || identity === 'role' || identity === 'unavailable' ? identity : undefined
  return {
    memory_version_id: `L0:${p.passage_id}:v1`,
    object_id: p.passage_id,
    revision: 1,
    object_kind: 'raw_passage' as const,
    namespace: p.namespace,
    text: p.text,
    epistemic_kind: 'source_record' as const,
    epistemic_status: 'unassessed' as const,
    valid_from: p.event_time,
    valid_to: null,
    recorded_from: p.recorded_at,
    session_id: p.session_id,
    sequence: p.sequence,
    speaker_id: p.speaker_id,
    speaker_identity_kind: identityKind,
    speaker_role: p.speaker_role,
    epistemic_role: p.epistemic_role,
  }
}

/**
 * Describe one retained trajectory.
 * @param t - Stored trajectory.
 * @param scores - Score fields of an unranked candidate.
 * @returns The candidate.
 */
export function trajectoryCandidate(
  t: Pick<TrajectoryRecord, 'trajectory_id' | 'namespace' | 'environment_id' | 'domain' | 'goal' | 'action_taken' | 'outcome'
    | 'pitfall_or_constraint' | 'preconditions' | 'source_refs' | 'event_time' | 'recorded_at'>,
  scores: UnrankedScores,
): RetrievalCandidate {
  return {
    memory_version_id: `T:${t.trajectory_id}:v1`,
    object_id: t.trajectory_id,
    revision: 1,
    object_kind: 'trajectory',
    namespace: t.namespace,
    text: `[env:${t.environment_id}] [${t.domain}] goal=${t.goal} action=${t.action_taken} outcome=${t.outcome}${t.pitfall_or_constraint === null ? '' : ` pitfall=${t.pitfall_or_constraint}`}`,
    epistemic_kind: 'observed_fact',
    epistemic_status: 'supported',
    valid_from: t.event_time,
    valid_to: null,
    recorded_from: t.recorded_at,
    source_refs: t.source_refs,
    mandatory_constraint: false,
    ...scores,
    environment_fingerprint: t.environment_id,
    preconditions: t.preconditions,
  }
}

/**
 * Describe one memory cell.
 * @param mc - Stored cell.
 * @param citations - Source observations and references that ground it.
 * @param scores - Score fields of an unranked candidate.
 * @returns The candidate.
 */
export function memcellCandidate(
  mc: MemCellRecord,
  citations: Pick<RetrievalCandidate, 'source_observation_ids' | 'source_refs'>,
  scores: UnrankedScores,
): RetrievalCandidate {
  return {
    memory_version_id: `MC:${mc.memcell_id}:v1`,
    object_id: mc.memcell_id,
    revision: 1,
    object_kind: 'memcell',
    namespace: mc.namespace,
    text: mc.text,
    epistemic_kind: 'observed_fact',
    epistemic_status: 'supported',
    valid_from: mc.time_start,
    valid_to: mc.time_end,
    recorded_from: mc.created_at,
    ...citations,
    mandatory_constraint: false,
    ...scores,
    memcell_id: mc.memcell_id,
    ...(mc.superseded_fact_ids !== undefined && mc.superseded_fact_ids.length > 0
      ? { superseded_fact_ids: mc.superseded_fact_ids }
      : {}),
  }
}
