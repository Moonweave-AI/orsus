/** Common projections for rows already selected or verified by a storage adapter. */

import type { MemCellSearchHit, MentalModelSearchHit, PassageSearchHit } from '../ports.ts'
import type { EpisodeRecord, FactVersionRecord, MemCellRecord, MentalModelRecord, RawPassageRecord, RetrievalCandidate } from '../types.ts'

/**
 * Project a ranked raw passage into the storage search result.
 * @param passage - passage selected by the search.
 * @param score - raw search-channel score.
 * @param rank - one-based position within the channel.
 * @returns Search hit carrying the complete passage and ranking metadata.
 */
export function passageSearchHit(passage: RawPassageRecord, score: number, rank: number): PassageSearchHit {
  return {
    memory_version_id: `L0:${passage.passage_id}:v1`,
    passage_id: passage.passage_id,
    observation_id: passage.observation_id,
    session_id: passage.session_id,
    sequence: passage.sequence,
    passage_ordinal: passage.passage_ordinal,
    namespace: passage.namespace,
    raw_score: score,
    rank,
    passage,
  }
}

/**
 * Project a ranked MemCell into the storage search result.
 * @param memcell - MemCell selected by the search.
 * @param score - raw search-channel score.
 * @param rank - one-based position within the channel.
 * @returns Search hit carrying the complete MemCell and ranking metadata.
 */
export function memcellSearchHit(memcell: MemCellRecord, score: number, rank: number): MemCellSearchHit {
  return {
    memory_version_id: `MC:${memcell.memcell_id}:v1`,
    memcell_id: memcell.memcell_id,
    session_id: memcell.session_id,
    seq_start: memcell.seq_start,
    seq_end: memcell.seq_end,
    namespace: memcell.namespace,
    raw_score: score,
    rank,
    memcell,
  }
}

/**
 * Project a ranked mental model into the storage search result.
 * @param model - mental model selected by the search.
 * @param score - raw search-channel score.
 * @param rank - one-based position within the channel.
 * @returns Search hit carrying the complete model and ranking metadata.
 */
export function mentalModelSearchHit(model: MentalModelRecord, score: number, rank: number): MentalModelSearchHit {
  return {
    memory_version_id: `MM:${model.model_id}:v1`,
    model_id: model.model_id,
    model_key: model.model_key,
    model_kind: model.model_kind,
    namespace: model.namespace,
    raw_score: score,
    rank,
    model,
  }
}

type ScoreFields = Pick<RetrievalCandidate, 'channel_ranks' | 'rrf_score' | 'retrieval_relevance_score'
  | 'rerank_degraded' | 'activation_weight' | 'utility_estimate' | 'final_rank_score'>

/**
 * Initialize scores for a verified candidate before the retrieval engine ranks it.
 * @returns Unranked scores with an independent channel-rank object.
 */
export function unrankedCandidateScores(): ScoreFields {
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
 * Project a verified fact version before ranking.
 * @param versionId - requested memory version identifier.
 * @param fact - authorized fact with its current source references.
 * @returns Unranked fact candidate.
 */
export function factCandidate(versionId: string, fact: FactVersionRecord): RetrievalCandidate {
  return {
    memory_version_id: versionId,
    object_id: fact.fact_id,
    revision: fact.revision,
    object_kind: 'fact',
    namespace: fact.namespace,
    text: fact.statement,
    epistemic_kind: fact.epistemic_kind,
    epistemic_status: fact.epistemic_status,
    valid_from: fact.valid_from,
    valid_to: fact.valid_to,
    recorded_from: fact.recorded_from,
    source_refs: fact.source_refs,
    mandatory_constraint: fact.mandatory_constraint,
    ...unrankedCandidateScores(),
  }
}

/**
 * Project a verified episode and its summarized claims before ranking.
 * @param versionId - requested memory version identifier.
 * @param episode - authorized episode with its current source references.
 * @returns Unranked episode candidate.
 */
export function episodeCandidate(versionId: string, episode: EpisodeRecord): RetrievalCandidate {
  return {
    memory_version_id: versionId,
    object_id: episode.episode_id,
    revision: episode.revision,
    object_kind: 'episode',
    namespace: episode.namespace,
    text: `${episode.title}: ${episode.summary}`,
    epistemic_kind: 'observed_fact',
    epistemic_status: 'supported',
    valid_from: episode.event_start_time,
    valid_to: episode.event_end_time,
    recorded_from: episode.created_at,
    source_refs: episode.summary_claims.flatMap(claim => claim.source_refs),
    mandatory_constraint: false,
    ...unrankedCandidateScores(),
  }
}
