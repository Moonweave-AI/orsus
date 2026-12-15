/** Authenticated observation hydration and citations for read candidates. */

import { isPassageBitemporallyVisible, sha256Hex } from './lexical.ts'
import type {
  EpistemicSpeakerRole, ObservationRecord, QualifiedNamespace, RawPassageRecord, RetrievalCandidate, SourceRef, ValidTimeFilter,
} from './types.ts'

interface ObservationCitations {
  readonly source_observation_ids: readonly string[]
  readonly source_refs: readonly SourceRef[]
}

type CitationObservation = Pick<ObservationRecord,
  'observation_id' | 'tenant_id' | 'namespace' | 'content' | 'object_uri' | 'content_sha256' | 'received_at'
  | 'original_source_id' | 'evidence_family_id' | 'schema_version' | 'metadata' | 'event_time' | 'session_id'
  | 'sequence' | 'speaker_id' | 'speaker_role' | 'source_id' | 'source_kind'
>
type CitationPassage = Pick<RawPassageRecord,
  'namespace' | 'observation_id' | 'start_code_point' | 'end_code_point' | 'text' | 'passage_id'
>

interface LiveSource {
  readonly observation: CitationObservation
  points?: readonly string[] | null | undefined
}

/** Maps the source speaker role to the role of its recorded evidence. */
export const OBSERVATION_EPISTEMIC_ROLE: Readonly<Record<ObservationRecord['speaker_role'], EpistemicSpeakerRole>> = {
  user: 'user_stated',
  assistant: 'assistant_suggested',
  tool: 'tool_observed',
  system: 'system_declared',
  external: 'external_quoted',
}

/**
 * Admit original observations and explicitly marked structured declarations to raw retrieval.
 * @param source - Stored source envelope and attribution.
 * @returns Whether the record can participate in raw source retrieval.
 */
export function isRawSourceObservation(
  source: Pick<CitationObservation, 'source_id' | 'source_kind' | 'speaker_role' | 'metadata'>,
): boolean {
  switch (source.source_id) {
    case 'orsus-bridge':
      return source.metadata['orsus_write_origin'] === 'declared_write'
        && source.speaker_role === 'system' && source.source_kind === 'imported_record'
    case 'orsus-review-queue':
    case 'orsus-extraction-receipt':
    case 'orsus-extraction-intent':
      return false
    default:
      return true
  }
}

type SourceDigest = (content: string, objectUri: string | null) => string

function sourcePoints(source: LiveSource, digestOf: SourceDigest): readonly string[] | null {
  if (source.points === undefined) {
    const { content, content_sha256: digest, object_uri: objectUri, schema_version: version } = source.observation
    const hash = content === null ? null : version === 'observation.v2' ? sha256Hex(content) : digestOf(content, objectUri)
    source.points = content !== null && hash === digest ? Array.from(content) : null
  }
  return source.points
}

function sourceRef(source: LiveSource, start: number, end: number): SourceRef {
  const observation = source.observation
  return {
    observation_id: observation.observation_id,
    start,
    end,
    source_content_hash: observation.content_sha256,
    source_coordinate_space: observation.schema_version === 'observation.v2' ? 'literal_v2' : 'canonical_v1',
    original_source_id: observation.original_source_id,
    evidence_family_id: observation.evidence_family_id,
  }
}

/**
 * Resolve authenticated raw citations without using hashes or offsets from derived text.
 * @param tenantId - authorized source tenant.
 * @param recordedCutoff - last permitted source receipt.
 * @param lookup - lookup over live authorized source observations.
 * @param digestOf - legacy backend digest function. Literal observations always use SHA-256 of the exact text.
 * @returns hydration for explicit observations and citation resolvers for whole sources and stored slices.
 */
export function createObservationCitationResolver(
  tenantId: string,
  recordedCutoff: string,
  lookup: (id: string) => CitationObservation | undefined,
  digestOf: SourceDigest = sha256Hex,
): {
  readonly whole: (namespace: QualifiedNamespace, ids: readonly string[], withSpans: boolean) => ObservationCitations
  readonly passage: (record: CitationPassage) => ObservationCitations
  readonly observation: (namespace: QualifiedNamespace, id: string, validTime: ValidTimeFilter) => RetrievalCandidate | undefined
} {
  const cutoff = Date.parse(recordedCutoff)
  const byId = new Map<string, LiveSource | null>()
  const find = (namespace: QualifiedNamespace, id: string): LiveSource | null => {
    if (!byId.has(id)) {
      const observation = lookup(id)
      const source = observation?.tenant_id === tenantId && Date.parse(observation.received_at) <= cutoff
        ? { observation }
        : null
      byId.set(id, source)
    }
    const source = byId.get(id)
    return source?.observation.namespace === namespace ? source : null
  }
  return {
    observation(namespace, id, validTime) {
      const source = find(namespace, id)
      if (source === null || !isRawSourceObservation(source.observation)) return undefined
      const { content, event_time: event, received_at: received, metadata, speaker_role: speakerRole } = source.observation
      const effective = event ?? received
      if (content === null || !isPassageBitemporallyVisible(effective, effective, received, validTime, recordedCutoff)) return undefined
      const points = sourcePoints(source, digestOf)
      if (points === null || points.length === 0) return undefined
      const identity = metadata['speaker_identity_kind']
      return {
        memory_version_id: `O:${id}:v1`, object_id: id, revision: 1, object_kind: 'raw_observation', namespace, text: content,
        epistemic_kind: 'source_record', epistemic_status: 'unassessed', epistemic_role: OBSERVATION_EPISTEMIC_ROLE[speakerRole],
        valid_from: event, valid_to: null, recorded_from: received,
        session_id: source.observation.session_id, sequence: source.observation.sequence,
        speaker_id: source.observation.speaker_id, speaker_role: speakerRole,
        speaker_identity_kind: identity === 'declared' || identity === 'role' || identity === 'unavailable' ? identity : undefined,
        source_observation_ids: [id], source_refs: [sourceRef(source, 0, points.length)],
        mandatory_constraint: false, channel_ranks: {}, rrf_score: 0, retrieval_relevance_score: 0,
        rerank_degraded: false, activation_weight: 1, utility_estimate: null, final_rank_score: 0,
      }
    },
    whole(namespace, ids, withSpans) {
      const sourceIds: string[] = []
      const sourceRefs: SourceRef[] = []
      for (const id of new Set(ids)) {
        const source = find(namespace, id)
        if (source === null) continue
        sourceIds.push(id)
        const points = withSpans ? sourcePoints(source, digestOf) : null
        if (points !== null && points.length > 0) sourceRefs.push(sourceRef(source, 0, points.length))
      }
      return { source_observation_ids: sourceIds, source_refs: sourceRefs }
    },
    passage(record) {
      const source = find(record.namespace, record.observation_id)
      if (source === null) return { source_observation_ids: [], source_refs: [] }
      const start = record.start_code_point
      const end = record.end_code_point
      const points = sourcePoints(source, digestOf)
      const exact = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start
        && points !== null && end <= points.length && points.slice(start, end).join('') === record.text
      return {
        source_observation_ids: [record.observation_id],
        source_refs: exact ? [{ ...sourceRef(source, start, end), passage_id: record.passage_id }] : [],
      }
    },
  }
}
