/** Construct the raw record shared by journal ingest and structured writes. */

import type { AuthorizedScope, IngestObservationRequest, ObservationRecord } from './types.ts'
import { MemoryPipelineError } from './errors.ts'
import { computeDedupKey, normalizeUtcTimestamp, sha256Hex } from './utils.ts'

/**
 * Derive the storage key used for a new observation and for native-source revision checks.
 * @param uuid - Random UUID or deterministic native-source digest.
 * @returns Journal observation id.
 */
export function observationId(uuid: string): string {
  return `obs_${uuid.replaceAll('-', '').slice(0, 20)}`
}

/**
 * Map an observation payload and the caller's resolved ingest fields to an unsequenced record.
 * @param request - incoming observation payload.
 * @param scope - authorized write scope.
 * @param input - UUID, authenticated owner, receipt time, source kind, and metadata for this write.
 * @returns literal observation ready to give to storage for sequencing.
 */
export function buildObservationRecord(
  request: IngestObservationRequest,
  scope: AuthorizedScope,
  input: {
    readonly uuid: string
    readonly owner_id: string
    readonly received_at: string
    readonly source_kind: ObservationRecord['source_kind']
    readonly metadata: ObservationRecord['metadata']
  },
): ObservationRecord {
  const content = request.content ?? null
  if (content !== null && (!content.isWellFormed() || content.includes('\0'))) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Observation text must contain valid Unicode scalar values and exclude NUL',
    })
  }
  const contentSha256 = sha256Hex(content ?? `object_uri:${request.object_uri ?? ''}`)
  const dedupKey = computeDedupKey(scope.tenant_id, request.source_id, request.source_event_id)
  const normalizedTime = normalizeUtcTimestamp(request.event_time, {
    time_precision: request.time_precision,
    time_basis: request.time_basis,
    time_quality: request.time_quality,
    original_expression: request.original_time_expression,
  })
  const originalSourceId = request.original_source_id ?? `${request.source_id}:${request.source_event_id}`
  const evidenceFamilyId = request.evidence_family_id ?? originalSourceId
  return {
    schema_version: 'observation.v2',
    observation_id: observationId(input.uuid),
    tenant_id: scope.tenant_id,
    owner_id: input.owner_id,
    namespace: scope.namespace,
    session_id: request.session_id,
    sequence: 0,
    source_id: request.source_id,
    source_event_id: request.source_event_id,
    dedup_key: dedupKey,
    event_time: normalizedTime.utc_iso,
    received_at: input.received_at,
    time_precision: normalizedTime.time_precision,
    time_basis: normalizedTime.time_basis,
    time_quality: normalizedTime.time_quality,
    ...(normalizedTime.original_expression === undefined
      ? {}
      : { original_time_expression: normalizedTime.original_expression }),
    speaker_id: request.speaker_id,
    speaker_role: request.speaker_role,
    source_kind: input.source_kind,
    modality: request.modality ?? 'text',
    content,
    object_uri: request.object_uri ?? null,
    content_sha256: contentSha256,
    parent_observation_id: request.parent_observation_id ?? null,
    original_source_id: originalSourceId,
    evidence_family_id: evidenceFamilyId,
    tool_execution_id: request.tool_execution_id ?? null,
    ...(request.tool_call_id === undefined ? {} : { tool_call_id: request.tool_call_id }),
    ...(request.tool_phase === undefined ? {} : { tool_phase: request.tool_phase }),
    ...(request.multimodal_refs === undefined ? {} : { multimodal_refs: request.multimodal_refs }),
    acl_version: scope.acl_version,
    retention_policy_id: request.retention_policy_id ?? 'default',
    idempotency_key: request.idempotency_key,
    metadata: input.metadata,
  }
}
