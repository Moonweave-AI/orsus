/**
 * Memory HTTP API with strict principal authentication,
 * Section 20.2 error status codes (400/422/401/403/404/409/429/503/504/202), strict JSON boundary parsers,
 * and OpenTelemetry tracing. Uses Node.js built-in `node:http` with zero native dependencies across all 6 OS×Arch targets.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/api/server
 */

import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { BuildContextPackRequest } from '../compose.ts'
import { MemoryPipelineError, toPipelineError } from '../errors.ts'
import type { CorrectMemoryRequest, MemoryPipeline } from '../pipeline.ts'
import type { MemorySearchRequest, RecallExecutionOptions } from '../recall.ts'
import { describeRetainProjection } from '../retain-projection.ts'
import { startRetainWorker } from '../retain-worker.ts'
import { normalizeUtcTimestamp, parseEvidenceTimestamp } from '../utils.ts'
import type {
  BatchIngestRequest,
  DeletionRequest,
  FeedbackEvent,
  FeedbackItemVector,
  IngestObservationRequest,
  IngestReceipt,
  MentalModelKind,
  NormalizedProposition,
  MultimodalEvidenceRef,
  PrincipalContext,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RecallRetrievalMode,
  RetrievalBudget,
  RetrievalResult,
  SourceKind,
  SourceRef,
  TimeBasis,
  TimePrecision,
  TimeQuality,
  ValidTimeFilter,
} from '../types.ts'

/** Server-side authenticator resolving a trusted {@link PrincipalContext} from HTTP request headers. */
export type HttpPrincipalAuthenticator = (req: IncomingMessage) => Promise<PrincipalContext | null> | PrincipalContext | null

/** Optional rate-limiter callback returning retry-after milliseconds when throttled. */
export type HttpRateLimiter = (
  principal: PrincipalContext,
  endpoint: string,
) => { readonly allowed: true } | { readonly allowed: false; readonly retryAfterMs: number }

/** Configuration options for {@link createMemoryHttpServer}. */
export interface MemoryHttpServerOptions {
  readonly pipeline: MemoryPipeline
  readonly authenticate: HttpPrincipalAuthenticator
  readonly rateLimiter?: HttpRateLimiter | undefined
  readonly maxBodyBytes?: number | undefined
  /** Number of authenticated search results retained for `POST /v1/context:build`. */
  readonly maxCachedQueries?: number | undefined
  /** Trusted service grants for background memory derivation. HTTP callers cannot add grants. */
  readonly retainWorkerPrincipals?: readonly PrincipalContext[] | undefined
}

/** Running handle returned by {@link createMemoryHttpServer}. */
export interface MemoryHttpServerHandle {
  readonly server: Server
  /** Start listening on the requested host and port (pass port `0` for an OS-assigned ephemeral port). */
  listen(port: number, host?: string): Promise<{ readonly host: string; readonly port: number; readonly url: string }>
  /** Gracefully stop accepting connections and await server shutdown. */
  close(): Promise<void>
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reqString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Field "${key}" must be a non-empty string`,
      details: { field: key },
    })
  }
  return val
}

function optString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key]
  if (val === undefined) return undefined
  if (typeof val !== 'string') {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Field "${key}" must be a string`,
      details: { field: key },
    })
  }
  return val
}

function optNullableString(obj: Record<string, unknown>, key: string): string | null | undefined {
  const val = obj[key]
  if (val === undefined || val === null) return val
  if (typeof val !== 'string') {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Field "${key}" must be a string or null`,
      details: { field: key },
    })
  }
  return val
}

function reqNumber(obj: Record<string, unknown>, key: string): number {
  const val = obj[key]
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Field "${key}" must be a finite number`,
      details: { field: key },
    })
  }
  return val
}

function optStringArray(obj: Record<string, unknown>, key: string): readonly string[] | undefined {
  const val = obj[key]
  if (val === undefined) return undefined
  if (!Array.isArray(val) || !val.every(item => typeof item === 'string')) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Field "${key}" must be an array of strings`,
      details: { field: key },
    })
  }
  return val
}

const DEFAULT_MAX_CACHED_QUERIES = 256

const VALID_SOURCE_KINDS: readonly SourceKind[] = [
  'direct_statement',
  'quote',
  'tool_result',
  'tool_output',
  'agent_output',
  'external_doc',
  'imported_record',
  'multimodal_transcript',
]

const VALID_TIME_PRECISIONS: readonly TimePrecision[] = [
  'instant',
  'minute',
  'hour',
  'day',
  'month',
  'year',
  'interval',
  'unknown',
]

const VALID_TIME_BASES: readonly TimeBasis[] = [
  'event_timestamp',
  'received_timestamp',
  'user_local_calendar_day',
  'relative_expression',
  'inferred_interval',
  'unknown',
]

const VALID_TIME_QUALITIES: readonly TimeQuality[] = [
  'verified_clock',
  'client_reported',
  'delayed_import',
  'estimated',
  'missing',
]

const VALID_RELATIONS: readonly ValidTimeFilter['relation'][] = ['at', 'before', 'after', 'between', 'any']

const RECALL_MODES: readonly RecallRetrievalMode[] = ['hybrid', 'bm25_only', 'dense_only']
const SEARCH_BUDGET_KEYS = ['memory_tokens', 'retrieval_model_tokens', 'max_calls', 'deadline_ms'] as const

function parseEnumOrUndefined<T extends string>(raw: string | undefined, allowed: readonly T[]): T | undefined {
  if (raw === undefined) return undefined
  return allowed.find(item => item === raw)
}

function parseMultimodalRefs(raw: unknown): readonly MultimodalEvidenceRef[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const refs: MultimodalEvidenceRef[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const assetId = optString(item, 'asset_id')
    const objectUri = optString(item, 'object_uri')
    const mimeType = optString(item, 'mime_type')
    const checksum = optString(item, 'checksum_sha256')
    if (assetId === undefined || objectUri === undefined || mimeType === undefined || checksum === undefined) {
      continue
    }
    const rawBbox = item['bbox']
    const bbox: readonly [number, number, number, number] | undefined = Array.isArray(rawBbox)
      && rawBbox.length === 4
      && typeof rawBbox[0] === 'number'
      && typeof rawBbox[1] === 'number'
      && typeof rawBbox[2] === 'number'
      && typeof rawBbox[3] === 'number'
      ? [rawBbox[0], rawBbox[1], rawBbox[2], rawBbox[3]]
      : undefined
    refs.push({
      asset_id: assetId,
      object_uri: objectUri,
      mime_type: mimeType,
      checksum_sha256: checksum,
      ...(typeof item['frame_index'] === 'number' ? { frame_index: item['frame_index'] } : {}),
      ...(typeof item['t_start'] === 'number' ? { t_start: item['t_start'] } : {}),
      ...(typeof item['t_end'] === 'number' ? { t_end: item['t_end'] } : {}),
      ...(bbox === undefined ? {} : { bbox }),
      ...(optString(item, 'coordinate_frame') === undefined ? {} : { coordinate_frame: optString(item, 'coordinate_frame') }),
      ...(optString(item, 'units') === undefined ? {} : { units: optString(item, 'units') }),
      ...(optString(item, 'calibration_version') === undefined ? {} : { calibration_version: optString(item, 'calibration_version') }),
      ...(optString(item, 'environment_id') === undefined ? {} : { environment_id: optString(item, 'environment_id') }),
      ...(optString(item, 'episode_run_id') === undefined ? {} : { episode_run_id: optString(item, 'episode_run_id') }),
      ...(optString(item, 'sensor_timebase') === undefined ? {} : { sensor_timebase: optString(item, 'sensor_timebase') }),
    })
  }
  return refs
}

const PROPOSITION_POLARITIES = ['positive', 'negative', 'neutral'] as const
const FACT_CHANGE_TYPES = ['supersedes', 'corrects'] as const

function invalidField(field: string, requirement: string): MemoryPipelineError {
  return new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: `Field "${field}" ${requirement}`,
    details: { field },
  })
}

function oneOf<T extends string>(allowed: readonly T[]): (value: unknown, field: string) => T {
  return (value, field) => {
    const match = allowed.find(item => item === value)
    if (match === undefined) throw invalidField(field, `must be one of ${allowed.join(', ')}`)
    return match
  }
}

function optional<T>(parse: (value: unknown, field: string) => T): (value: unknown, field: string) => T | undefined {
  return (value, field) => value === undefined ? undefined : parse(value, field)
}

function nullable<T>(parse: (value: unknown, field: string) => T): (value: unknown, field: string) => T | null {
  return (value, field) => value === null ? null : parse(value, field)
}

function jsonRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw invalidField(field, 'must be an object')
  return value
}

function jsonValue(value: unknown, field: string): unknown {
  if (value === undefined) throw invalidField(field, 'is required and may be null')
  const remaining: unknown[] = [value]
  while (remaining.length > 0) {
    const item = remaining.pop()
    if (typeof item === 'number' && !Number.isFinite(item)) throw invalidField(field, 'must contain only finite numbers')
    if (typeof item === 'object' && item !== null) {
      for (const child of Object.values(item)) remaining.push(child)
    }
  }
  return value
}

function jsonQualifiers(value: unknown, field: string): Readonly<Record<string, unknown>> {
  const record = jsonRecord(value, field)
  jsonValue(record, field)
  return record
}

function jsonString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw invalidField(field, 'must be a string')
  return value
}

function nonemptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw invalidField(field, 'must be a non-empty string')
  return value
}

function jsonBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw invalidField(field, 'must be a boolean')
  return value
}

function requiredForDerivation(value: unknown, field: string): true {
  if (value !== true) throw invalidField(field, 'must be true when supplied')
  return value
}

function boundedInteger(value: unknown, field: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw invalidField(field, `must be a safe integer greater than or equal to ${minimum}`)
  }
  return value
}

function revision(value: unknown, field: string): number {
  return boundedInteger(value, field, 1)
}

function isoTimestamp(value: unknown, field: string): string {
  const instant = parseEvidenceTimestamp(jsonString(value, field))
  if (instant !== undefined) return instant
  throw invalidField(field, 'must be an ISO-8601 date or a timestamp with an explicit timezone')
}

function jsonArray<T>(value: unknown, field: string, parse: (item: unknown, path: string) => T): readonly T[] {
  if (!Array.isArray(value)) throw invalidField(field, 'must be an array')
  return value.map((item: unknown, index) => parse(item, `${field}[${index}]`))
}

type ReadJsonField = <T>(key: string, parse: (value: unknown, field: string) => T) => T

function strictFields<T extends object>(
  value: unknown,
  path: string,
  parse: (field: ReadJsonField) => T,
): T {
  const record = jsonRecord(value, path)
  const fieldPath = (key: string): string => path.length === 0 ? key : `${path}.${key}`
  const result = parse((key, decode) => decode(record[key], fieldPath(key)))
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(result, key)) throw invalidField(fieldPath(key), 'is unknown')
  }
  return result
}

function parseSourceRef(value: unknown, path: string): SourceRef {
  const ref = strictFields(value, path, field => ({
    observation_id: field('observation_id', nonemptyString),
    start: field('start', (raw, key) => boundedInteger(raw, key, 0)),
    end: field('end', (raw, key) => boundedInteger(raw, key, 1)),
    source_content_hash: field('source_content_hash', (raw, key) => {
      if (typeof raw !== 'string' || !/^[a-f0-9]{64}$/u.test(raw)) throw invalidField(key, 'must be a lowercase SHA-256 hex digest')
      return raw
    }),
    source_coordinate_space: field('source_coordinate_space', optional(oneOf(['canonical_v1', 'literal_v2'] as const))),
    required_for_derivation: field('required_for_derivation', optional(requiredForDerivation)),
    original_source_id: field('original_source_id', optional(nonemptyString)),
    evidence_family_id: field('evidence_family_id', optional(nonemptyString)),
    tool_result_path: field('tool_result_path', optional(jsonString)),
    passage_id: field('passage_id', optional(nonemptyString)),
  }))
  if (ref.end <= ref.start) throw invalidField(`${path}.end`, 'must be greater than start')
  return ref
}

function parseProposition(value: unknown, path: string): NormalizedProposition {
  return strictFields(value, path, field => ({
    subject_id: field('subject_id', nonemptyString),
    predicate: field('predicate', nonemptyString),
    value: field('value', jsonValue),
    statement: field('statement', nonemptyString),
    polarity: field('polarity', oneOf(PROPOSITION_POLARITIES)),
    modality: field('modality', nonemptyString),
    qualifiers: field('qualifiers', jsonQualifiers),
    category: field('category', nonemptyString),
    cardinality: field('cardinality', oneOf(['single', 'multiple'])),
    epistemic_kind: field('epistemic_kind', oneOf([
      'reported_fact', 'observed_fact', 'inference', 'opinion', 'plan', 'prediction', 'declared_policy',
    ])),
  }))
}

function parseProposedKnowledgeAction(value: unknown, path: string): ProposedKnowledgeAction {
  return strictFields(value, path, field => ({
    kind: field('kind', oneOf(['new', 'reinforce', 'update', 'invalidate', 'noop', 'defer'])),
    target_fact_id: field('target_fact_id', nullable(nonemptyString)),
    expected_target_revision: field('expected_target_revision', optional(revision)),
    proposition: field('proposition', parseProposition),
    relation_to_prior: field('relation_to_prior', oneOf([
      'equivalent', 'refines', 'contradicts', 'temporally_supersedes', 'independent', 'unknown',
    ])),
    valid_from: field('valid_from', nullable(isoTimestamp)),
    valid_to: field('valid_to', nullable(isoTimestamp)),
    time_precision: field('time_precision', oneOf(VALID_TIME_PRECISIONS)),
    time_basis: field('time_basis', oneOf(VALID_TIME_BASES)),
    source_refs: field('source_refs', (raw, key) => jsonArray(raw, key, parseSourceRef)),
    reason_code: field('reason_code', oneOf([
      'new_evidence', 'confirmation', 'state_change', 'correction', 'insufficient_evidence',
    ])),
    change_type: field('change_type', optional(oneOf(FACT_CHANGE_TYPES))),
    brief_justification: field('brief_justification', jsonString),
    uncertainty: field('uncertainty', oneOf(['low', 'medium', 'high'])),
    mandatory_constraint: field('mandatory_constraint', optional(jsonBoolean)),
    applicability_qualifiers: field('applicability_qualifiers', optional((raw, key) => jsonArray(raw, key, jsonString))),
  }))
}

function assertQualifiedNamespace(raw: unknown, fieldName = 'namespace'): QualifiedNamespace {
  if (typeof raw === 'string') {
    const colonIdx = raw.indexOf(':')
    if (colonIdx > 0 && colonIdx < raw.length - 1) {
      const prefix = raw.slice(0, colonIdx)
      const suffix = raw.slice(colonIdx + 1)
      switch (prefix) {
        case 'user':
          return `user:${suffix}`
        case 'project':
          return `project:${suffix}`
        case 'session':
          return `session:${suffix}`
        case 'team':
          return `team:${suffix}`
        case 'agent_private':
          return `agent_private:${suffix}`
        case 'environment':
          return `environment:${suffix}`
        default:
          break
      }
    }
  }
  throw invalidField(fieldName, 'must be a qualified namespace (<kind>:<id>)')
}

function parseIngestRequest(body: Record<string, unknown>): IngestObservationRequest {
  const speakerRoleRaw = reqString(body, 'speaker_role')
  if (
    speakerRoleRaw !== 'user'
    && speakerRoleRaw !== 'assistant'
    && speakerRoleRaw !== 'tool'
    && speakerRoleRaw !== 'system'
    && speakerRoleRaw !== 'external'
  ) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Invalid speaker_role "${speakerRoleRaw}"`,
    })
  }
  const explicitRaw = optString(body, 'explicit_instruction')
  const explicitInstruction = explicitRaw === 'remember' || explicitRaw === 'correct' || explicitRaw === 'forget'
    ? explicitRaw
    : undefined
  const toolPhaseRaw = optString(body, 'tool_phase')
  const toolPhase = toolPhaseRaw === 'call' || toolPhaseRaw === 'result' ? toolPhaseRaw : undefined
  const modalityRaw = optString(body, 'modality')
  const modality = modalityRaw === 'text'
    || modalityRaw === 'image'
    || modalityRaw === 'audio'
    || modalityRaw === 'video'
    || modalityRaw === 'document'
    || modalityRaw === 'trajectory'
    || modalityRaw === 'structured'
    ? modalityRaw
    : undefined

  const rawSourceKind = optString(body, 'source_kind')
  const mappedSourceKind: SourceKind | undefined = rawSourceKind === 'agent_handoff'
    ? 'agent_output'
    : rawSourceKind === 'web_page'
      ? 'external_doc'
      : rawSourceKind === 'multimodal_tool_result'
        ? 'tool_result'
        : rawSourceKind === 'asr_transcript'
          ? 'multimodal_transcript'
          : parseEnumOrUndefined(rawSourceKind, VALID_SOURCE_KINDS)

  return {
    schema_version: optString(body, 'schema_version'),
    request_id: optString(body, 'request_id'),
    idempotency_key: reqString(body, 'idempotency_key'),
    tenant_id: optString(body, 'tenant_id'),
    namespace: assertQualifiedNamespace(body['namespace']),
    session_id: reqString(body, 'session_id'),
    source_id: reqString(body, 'source_id'),
    source_event_id: reqString(body, 'source_event_id'),
    event_time: optNullableString(body, 'event_time'),
    time_precision: parseEnumOrUndefined(optString(body, 'time_precision'), VALID_TIME_PRECISIONS),
    time_basis: parseEnumOrUndefined(optString(body, 'time_basis'), VALID_TIME_BASES),
    time_quality: parseEnumOrUndefined(optString(body, 'time_quality'), VALID_TIME_QUALITIES),
    original_time_expression: optString(body, 'original_time_expression'),
    speaker_id: reqString(body, 'speaker_id'),
    speaker_role: speakerRoleRaw,
    source_kind: mappedSourceKind,
    modality,
    content: optNullableString(body, 'content'),
    object_uri: optNullableString(body, 'object_uri'),
    parent_observation_id: optNullableString(body, 'parent_observation_id'),
    original_source_id: optString(body, 'original_source_id'),
    evidence_family_id: optString(body, 'evidence_family_id'),
    tool_execution_id: optNullableString(body, 'tool_execution_id'),
    tool_call_id: optString(body, 'tool_call_id'),
    tool_phase: toolPhase,
    multimodal_refs: parseMultimodalRefs(body['multimodal_refs']),
    retention_policy_id: optString(body, 'retention_policy_id'),
    explicit_instruction: explicitInstruction,
    metadata: isRecord(body['metadata']) ? body['metadata'] : undefined,
  }
}

function parseBatchIngestRequest(body: Record<string, unknown>): BatchIngestRequest {
  const importId = reqString(body, 'import_id')
  const sourceId = reqString(body, 'source_id')
  const itemsRaw = body['items']
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'items must be a non-empty array of observation payloads',
    })
  }
  const items: IngestObservationRequest[] = itemsRaw.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `Batch item at index ${idx} must be an object`,
      })
    }
    return parseIngestRequest(entry)
  })
  return {
    request_id: optString(body, 'request_id'),
    import_id: importId,
    source_id: sourceId,
    items,
  }
}

function parseEvidenceMode(body: Record<string, unknown>): 'source' | 'fact' {
  const mode = optString(body, 'evidence_mode')
  if (mode === undefined) return 'source'
  if (mode === 'source' || mode === 'fact') return mode
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: 'evidence_mode must be source or fact',
    details: { field: 'evidence_mode' },
  })
}

function optionalSearchObject(obj: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = obj[key]
  if (value === undefined || isRecord(value)) return value
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED', message: `Field "${key}" must be an object`, details: { field: key },
  })
}

function parseSearchBudget(body: Record<string, unknown>): Partial<RetrievalBudget> | undefined {
  const budget = optionalSearchObject(body, 'budget')
  if (budget === undefined) return undefined
  const limits: { -readonly [K in keyof RetrievalBudget]?: number } = {}
  for (const key of Object.keys(budget)) {
    const limit = SEARCH_BUDGET_KEYS.find(name => name === key)
    if (limit === undefined) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED', message: 'Unknown Recall budget field', details: { field: `budget.${key}` },
      })
    }
    limits[limit] = reqNumber(budget, limit)
  }
  return limits
}

function parseSearchBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field]
  return value === undefined ? undefined : jsonBoolean(value, field)
}

function parseRetrievalRoutes(body: Record<string, unknown>): Pick<MemorySearchRequest, 'retrieval_mode' | 'graph_expansion'> {
  const mode = optString(body, 'retrieval_mode')
  const parsed = parseEnumOrUndefined(mode, RECALL_MODES)
  if (mode !== undefined && parsed === undefined) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED', message: 'Unknown retrieval mode', details: { field: 'retrieval_mode' },
    })
  }
  const channels = optStringArray(body, 'channels')
  if (channels !== undefined && (channels.length === 0
    || channels.some(lane => lane !== 'bm25' && lane !== 'dense' && lane !== 'graph_ppr'))) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Search channels must select bm25, dense, or graph_ppr; use retrieval_mode for sparse and dense settings',
      details: { field: 'channels' },
    })
  }
  const bm25 = channels?.includes('bm25') === true
  const dense = channels?.includes('dense') === true
  const aliasMode = bm25 ? (dense ? 'hybrid' : 'bm25_only') : dense ? 'dense_only' : undefined
  const aliasGraph = channels?.includes('graph_ppr') === true
  const graph = parseSearchBoolean(body, 'graph_expansion')
  if ((parsed !== undefined && aliasMode !== undefined && parsed !== aliasMode)
    || (aliasGraph && graph === false) || (aliasGraph && (parsed ?? aliasMode) === 'bm25_only')) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED', message: 'Recall route settings conflict', details: { field: 'channels' },
    })
  }
  return { retrieval_mode: parsed ?? aliasMode, graph_expansion: graph ?? (aliasGraph ? true : undefined) }
}

function parseSearchRequest(body: Record<string, unknown>): MemorySearchRequest {
  for (const field of ['intent', 'task_family', 'preconditions', 'environment_id', 'rewrites', 'bypass_fsrs_activation']) {
    if (!Object.hasOwn(body, field)) continue
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED', message: 'Retired Recall request field', details: { field },
    })
  }
  const namespace = assertQualifiedNamespace(body['namespace'])
  const query = reqString(body, 'query')
  const additionalRaw = optStringArray(body, 'additional_namespaces')
  const additionalNamespaces = additionalRaw?.map(ns => assertQualifiedNamespace(ns, 'additional_namespaces'))
  const budget = parseSearchBudget(body)
  const validTimeObj = optionalSearchObject(body, 'valid_time')
  if (validTimeObj?.['anchor_fact_id'] !== undefined) {
    throw invalidField('valid_time.anchor_fact_id', 'is unsupported. Supply an explicit valid-time predicate')
  }
  const rawRelation = validTimeObj === undefined ? undefined : reqString(validTimeObj, 'relation')
  const mappedRelation = rawRelation === 'as_of' ? 'at' : parseEnumOrUndefined(rawRelation, VALID_RELATIONS)
  if (rawRelation !== undefined && mappedRelation === undefined) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED', message: 'Unknown valid-time relation', details: { field: 'valid_time.relation' },
    })
  }
  const validTime: ValidTimeFilter | undefined = validTimeObj === undefined || mappedRelation === undefined
    ? undefined
    : {
      relation: mappedRelation,
      at_utc: optString(validTimeObj, 'at_utc'),
      from_utc: optString(validTimeObj, 'from_utc'),
      to_utc: optString(validTimeObj, 'to_utc'),
    }

  return {
    tenant_id: optString(body, 'tenant_id'),
    namespace, additional_namespaces: additionalNamespaces, query,
    entities: optStringArray(body, 'entities'),
    required_evidence: optStringArray(body, 'required_evidence'),
    valid_time: validTime,
    recorded_time_cutoff: optString(body, 'recorded_time_cutoff'),
    budget, ...parseRetrievalRoutes(body),
    navigate_sources: parseSearchBoolean(body, 'navigate_sources'),
    disable_reranker: parseSearchBoolean(body, 'disable_reranker'),
    include_mental_models: parseSearchBoolean(body, 'include_mental_models'),
  }
}

function parseInlineRecallPlan(
  retrieval: Record<string, unknown>,
  principal: PrincipalContext,
  namespace: QualifiedNamespace,
  tenantId: string | undefined,
): { readonly search: MemorySearchRequest; readonly options: RecallExecutionOptions } {
  const plan = retrieval['plan']
  const scope = isRecord(plan) ? plan['scope'] : undefined
  if (!isRecord(plan) || !isRecord(scope)) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'An inline retrieval requires a search plan with a scope' })
  }
  if (scope['tenant_id'] !== principal.tenant_id || scope['namespace'] !== namespace) {
    throw new MemoryPipelineError({ code: 'FORBIDDEN_SCOPE', message: 'Recall scope does not match the context request' })
  }

  const validTime = plan['valid_time']
  const factTime = plan['fact_valid_time']
  const recordedTime = optString(plan, 'recorded_time_cutoff')
  const legacy = plan['retrieval_mode'] === undefined
  const modernDefault = isRecord(factTime) && factTime['relation'] === 'at'
    && typeof recordedTime === 'string' && factTime['at_utc'] === recordedTime
  const defaultTime = isRecord(validTime) && validTime['relation'] === 'any'
    && (legacy ? plan['intent'] !== 'historical_decision' : modernDefault)
  const referenceTime = defaultTime ? normalizeUtcTimestamp(recordedTime).utc_iso : null
  const archivedChannels = legacy ? optStringArray(plan, 'channels') : undefined
  const aliases = archivedChannels?.filter(lane => lane === 'bm25' || lane === 'dense')
  const budget = optionalSearchObject(plan, 'budget')
  const replayBudget = budget === undefined ? undefined
    : Object.fromEntries(SEARCH_BUDGET_KEYS.filter(key => Object.hasOwn(budget, key)).map(key => [key, budget[key]]))
  return {
    options: {
      evidenceMode: parseEvidenceMode(plan),
      ...(referenceTime === null ? {} : { referenceTime: new Date(referenceTime) }),
    },
    search: parseSearchRequest({
      tenant_id: tenantId, namespace, query: plan['raw_query'], additional_namespaces: plan['authorized_namespaces'],
      entities: plan['entities'], required_evidence: plan['required_evidence'],
      valid_time: defaultTime ? undefined : validTime,
      recorded_time_cutoff: defaultTime ? undefined : recordedTime,
      retrieval_mode: plan['retrieval_mode'],
      ...(aliases === undefined || aliases.length === 0 ? {} : { channels: aliases }),
      graph_expansion: !legacy ? plan['graph_expansion'] : archivedChannels?.includes('graph_ppr'),
      disable_reranker: plan['disable_reranker'],
      include_mental_models: plan['include_mental_models'],
      navigate_sources: plan['navigate_sources'],
      budget: replayBudget,
    }),
  }
}

function queryNotFound(): MemoryPipelineError {
  return new MemoryPipelineError({
    code: 'NOT_FOUND',
    message: 'Query ID is unavailable for this context request. Run POST /v1/memory:search again.',
  })
}

function parseBudgetInput(raw: Record<string, unknown>): BuildContextPackRequest['budget'] {
  if (Object.hasOwn(raw, 'memory_tokens')) {
    if (Object.keys(raw).length !== 1) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Use one context budget representation per request' })
    }
    return { memory_tokens: reqNumber(raw, 'memory_tokens') }
  }
  return {
    c_ctx: reqNumber(raw, 'c_ctx'),
    b_sys: reqNumber(raw, 'b_sys'),
    b_user: reqNumber(raw, 'b_user'),
    b_tools: reqNumber(raw, 'b_tools'),
    b_recent: reqNumber(raw, 'b_recent'),
    b_out: reqNumber(raw, 'b_out'),
    b_margin: reqNumber(raw, 'b_margin'),
  }
}

function parseFeedbackEvent(body: Record<string, unknown>, principalTenant: string): FeedbackEvent {
  const itemsRaw = body['items']
  if (!Array.isArray(itemsRaw)) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'items array is required for POST /v1/feedback',
    })
  }
  const items: FeedbackItemVector[] = itemsRaw.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Feedback item ${idx} must be an object` })
    }
    const utilizedRaw = entry['utilized']
    const utilized: FeedbackItemVector['utilized'] = utilizedRaw === true
      ? true
      : utilizedRaw === false
        ? false
        : 'unknown'
    const validityRaw = optString(entry, 'factual_validity') ?? 'unknown'
    const factualValidity: FeedbackItemVector['factual_validity'] =
      validityRaw === 'supported' || validityRaw === 'contradicted' || validityRaw === 'outdated'
        ? validityRaw
        : 'unknown'
    const ratingRaw = entry['fsrs_probe_rating']
    const fsrsRating = ratingRaw === 1 || ratingRaw === 2 || ratingRaw === 3 || ratingRaw === 4 ? ratingRaw : undefined
    const methodRaw = optString(entry, 'attribution_method') ?? 'unknown'
    const attributionMethod: FeedbackItemVector['attribution_method'] =
      methodRaw === 'citation'
      || methodRaw === 'tool_outcome'
      || methodRaw === 'explicit_user'
      || methodRaw === 'judge'
      || methodRaw === 'counterfactual_loo'
        ? methodRaw
        : 'unknown'
    return {
      memory_version_id: reqString(entry, 'memory_version_id'),
      relevance: typeof entry['relevance'] === 'number' ? entry['relevance'] : null,
      presented: entry['presented'] === true,
      utilized,
      factual_validity: factualValidity,
      attributed_reward: typeof entry['attributed_reward'] === 'number' ? entry['attributed_reward'] : null,
      ...(fsrsRating === undefined ? {} : { fsrs_probe_rating: fsrsRating }),
      attribution_method: attributionMethod,
      evidence_refs: optStringArray(entry, 'evidence_refs') ?? [],
    }
  })

  const outcomeRaw = reqString(body, 'task_outcome')
  if (outcomeRaw !== 'success' && outcomeRaw !== 'partial' && outcomeRaw !== 'failure' && outcomeRaw !== 'unknown') {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Invalid task_outcome "${outcomeRaw}"` })
  }
  const sourceRaw = reqString(body, 'feedback_source')
  if (
    sourceRaw !== 'user_explicit'
    && sourceRaw !== 'environment_verifier'
    && sourceRaw !== 'tool_result'
    && sourceRaw !== 'offline_judge'
  ) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `Invalid feedback_source "${sourceRaw}"` })
  }
  const corrObj = isRecord(body['factual_correction']) ? body['factual_correction'] : undefined
  const factualCorrection = corrObj === undefined
    ? undefined
    : {
      target_fact_id: reqString(corrObj, 'target_fact_id'),
      correction_statement: reqString(corrObj, 'correction_statement'),
      source_observation_ids: optStringArray(corrObj, 'source_observation_ids') ?? [],
    }

  return {
    feedback_event_id: reqString(body, 'feedback_event_id'),
    revision: optional(revision)(body['revision'], 'revision') ?? 1,
    supersedes_feedback_id: optString(body, 'supersedes_feedback_id'),
    tenant_id: optString(body, 'tenant_id') ?? principalTenant,
    namespace: assertQualifiedNamespace(body['namespace']),
    task_run_id: reqString(body, 'task_run_id'),
    task_family: optString(body, 'task_family') ?? 'general',
    environment_version: optString(body, 'environment_version') ?? 'default',
    query_id: reqString(body, 'query_id'),
    context_pack_id: reqString(body, 'context_pack_id'),
    model_version: reqString(body, 'model_version'),
    task_outcome: outcomeRaw,
    feedback_source: sourceRaw,
    judge_version: optString(body, 'judge_version'),
    items,
    ...(factualCorrection === undefined ? {} : { factual_correction: factualCorrection }),
    observed_at: optString(body, 'observed_at') ?? new Date().toISOString(),
  }
}

function parseCorrectRequest(body: Record<string, unknown>): CorrectMemoryRequest {
  return {
    tenant_id: optString(body, 'tenant_id'),
    namespace: assertQualifiedNamespace(body['namespace']),
    target_fact_id: reqString(body, 'target_fact_id'),
    expected_revision: optional(revision)(body['expected_revision'], 'expected_revision'),
    corrected_statement: reqString(body, 'corrected_statement'),
    corrected_value: optional(jsonValue)(body['corrected_value'], 'corrected_value'),
    corrected_polarity: optional(oneOf(PROPOSITION_POLARITIES))(body['corrected_polarity'], 'corrected_polarity'),
    valid_from: optional(nullable(isoTimestamp))(body['valid_from'], 'valid_from'),
    change_type: optional(oneOf(FACT_CHANGE_TYPES))(body['change_type'], 'change_type'),
    source_observation_ids: optStringArray(body, 'source_observation_ids') ?? [],
    reason: optString(body, 'reason') ?? 'explicit_user_correction',
  }
}

function parseDeletionRequest(body: Record<string, unknown>, fallbackRequestId: string): DeletionRequest {
  return {
    request_id: optString(body, 'request_id') ?? fallbackRequestId,
    idempotency_key: reqString(body, 'idempotency_key'),
    namespace: assertQualifiedNamespace(body['namespace']),
    target_observation_ids: optStringArray(body, 'target_observation_ids'),
    target_episode_ids: optStringArray(body, 'target_episode_ids'),
    target_fact_ids: optStringArray(body, 'target_fact_ids'),
    delete_entire_namespace: body['delete_entire_namespace'] === true,
    reason: optString(body, 'reason') ?? 'user_forget_request',
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.byteLength
    if (total > maxBytes) {
      throw new MemoryPipelineError({
        code: 'INVALID_REQUEST',
        message: `Request body exceeds maximum allowed size (${maxBytes} bytes)`,
      })
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw.length === 0) {
    throw new MemoryPipelineError({
      code: 'INVALID_REQUEST',
      message: 'Request body must be a valid JSON object',
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err: unknown) {
    throw new MemoryPipelineError({
      code: 'INVALID_REQUEST',
      message: 'Malformed JSON request body',
      cause: err,
    })
  }
  if (!isRecord(parsed)) {
    throw new MemoryPipelineError({
      code: 'INVALID_REQUEST',
      message: 'JSON request body must be an object',
    })
  }
  return parsed
}

function sendJson(res: ServerResponse, status: number, payload: unknown, headers?: Readonly<Record<string, string>>): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body, 'utf8')),
    'x-content-type-options': 'nosniff',
    ...(headers ?? {}),
  })
  res.end(body)
}

/**
 * Create the HTTP server for memory writes, reads, feedback, and administration.
 * All authentication is resolved server-side via {@link MemoryHttpServerOptions.authenticate};
 * client payloads can never override `tenant_id` or bypass ACLs.
 * Invalid fact proposal fields return HTTP 422 with a field path before the pipeline receives the batch.
 * Job lookup returns HTTP 404 when the job is missing or its namespace is inaccessible.
 * @param options - pipeline instance, authenticator, optional rate limiter, and limits.
 * @returns lifecycle-managed {@link MemoryHttpServerHandle}.
 */
export function createMemoryHttpServer(options: MemoryHttpServerOptions): MemoryHttpServerHandle {
  const { pipeline, authenticate, rateLimiter } = options
  const principals = options.retainWorkerPrincipals ?? []
  let stopWorker: (() => Promise<void>) | undefined
  const reportScheduling = (tenantId: string, namespace: QualifiedNamespace, receipt: IngestReceipt): IngestReceipt => {
    if (receipt.dedup_hit || receipt.segmentation_job_id === null || receipt.derivation_failure?.code === 'DERIVATION_OUTCOME_UNKNOWN') {
      return receipt
    }
    const serviced = principals.some(principal => principal.tenant_id === tenantId
      && principal.allowed_namespaces.includes(namespace) && principal.writable_namespaces.includes(namespace))
    return { ...receipt, derivation_scheduling: serviced ? 'queued' : 'worker_unavailable' }
  }
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const maxCachedQueries = options.maxCachedQueries ?? DEFAULT_MAX_CACHED_QUERIES
  const queryCache = new Map<string, {
    readonly owner: Pick<PrincipalContext, 'tenant_id' | 'principal_id' | 'actor_type'>
    readonly retrieval: RetrievalResult
  }>()

  const cacheRetrieval = (principal: PrincipalContext, retrieval: RetrievalResult): void => {
    const { tenant_id, principal_id, actor_type } = principal
    queryCache.set(retrieval.query_id, { owner: { tenant_id, principal_id, actor_type }, retrieval })
    if (queryCache.size > maxCachedQueries) {
      const oldest = queryCache.keys().next().value
      if (oldest !== undefined) queryCache.delete(oldest)
    }
  }

  const findCachedRetrieval = (
    queryId: string,
    principal: PrincipalContext,
    namespace: QualifiedNamespace,
  ): RetrievalResult | undefined => {
    const cached = queryCache.get(queryId)
    if (cached === undefined) return undefined
    if (
      cached.owner.tenant_id !== principal.tenant_id
      || cached.owner.principal_id !== principal.principal_id
      || cached.owner.actor_type !== principal.actor_type
      || cached.retrieval.plan.scope.namespace !== namespace
    ) {
      throw queryNotFound()
    }
    return cached.retrieval
  }

  const checkRateLimit = (principal: PrincipalContext, endpoint: string): void => {
    const limit = rateLimiter?.(principal, endpoint)
    if (limit?.allowed === false) {
      throw new MemoryPipelineError({
        code: 'RATE_LIMITED',
        message: 'Request quota exceeded; obey Retry-After header',
        retryAfterMs: limit.retryAfterMs,
      })
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res)
  })

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const requestIdHeader = req.headers['x-request-id']
    const requestId = typeof requestIdHeader === 'string' && requestIdHeader.trim().length > 0
      ? requestIdHeader.trim()
      : `req_${randomUUID().replaceAll('-', '').slice(0, 16)}`
    const method = (req.method ?? 'GET').toUpperCase()
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost')
    const pathname = parsedUrl.pathname

    try {
      await pipeline.telemetry.trace(
        'memory.http.request',
        { method, route: pathname, request_id: requestId },
        async () => {
          // Endpoint 12: GET /v1/health/ready (public readiness probe; never leaks credentials!)
          if (method === 'GET' && pathname === '/v1/health/ready') {
            const report = await pipeline.checkHealth()
            const status = report.status === 'not_ready' ? 503 : 200
            const { database, models, indexes } = report.components
            sendJson(res, status, {
              status: report.status,
              pipeline_version: report.pipeline_version,
              checked_at: report.checked_at,
              components: {
                database: { ready: database.ready, latency_ms: database.latency_ms },
                models: { ready: models.ready, degraded: models.degraded },
                indexes: { ready: indexes.ready },
              },
            }, { 'x-request-id': requestId })
            return
          }

          // All other endpoints require authenticated server principal (401 on missing/invalid auth)
          const principal = await authenticate(req)
          if (principal === null) {
            throw new MemoryPipelineError({
              code: 'UNAUTHENTICATED',
              message: 'Valid authentication credentials are required',
            })
          }

          checkRateLimit(principal, pathname)

          if (method === 'GET' && pathname === '/v1/working-state') {
            const namespace = assertQualifiedNamespace(parsedUrl.searchParams.get('namespace'), 'namespace query parameter')
            const sessionId = parsedUrl.searchParams.get('session_id')
            if (sessionId === null || sessionId.trim().length === 0) {
              throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'session_id query parameter is required' })
            }
            const state = await pipeline.getWorkingState(principal, namespace, sessionId)
            sendJson(res, 200, { working_state: state }, { 'x-request-id': requestId })
            return
          }

          // Endpoint 1: POST /v1/observations
          if (method === 'POST' && pathname === '/v1/observations') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseIngestRequest(body)
            const receipt = await pipeline.ingest(principal, parsed)
            const status = receipt.dedup_hit ? 200 : 202
            sendJson(res, status, reportScheduling(principal.tenant_id, parsed.namespace, receipt), { 'x-request-id': requestId })
            return
          }

          // Endpoint 2: POST /v1/observations:batch
          if (method === 'POST' && pathname === '/v1/observations:batch') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseBatchIngestRequest(body)
            const receipt = await pipeline.ingestBatch(principal, parsed)
            const status = receipt.succeeded > 0 ? 202 : 200
            sendJson(res, status, {
              ...receipt,
              results: receipt.results.map(item => item.receipt === undefined ? item : {
                ...item,
                receipt: reportScheduling(principal.tenant_id, item.receipt.watermarks.namespace, item.receipt),
              }),
            }, { 'x-request-id': requestId })
            return
          }

          // Endpoint 3: POST /v1/memory:search
          if (method === 'POST' && pathname === '/v1/memory:search') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseSearchRequest(body)
            const result = await pipeline.search(principal, parsed, { evidenceMode: parseEvidenceMode(body) })
            cacheRetrieval(principal, result)
            sendJson(res, 200, result, { 'x-request-id': requestId })
            return
          }

          // Endpoint 4: POST /v1/context:build
          if (method === 'POST' && pathname === '/v1/context:build') {
            const body = await readJsonBody(req, maxBodyBytes)
            const namespace = assertQualifiedNamespace(body['namespace'])
            const budgetRaw = body['budget']
            if (!isRecord(budgetRaw)) {
              throw new MemoryPipelineError({
                code: 'VALIDATION_FAILED',
                message: 'budget object with exact tokenizer allocations is required',
              })
            }
            const budget = parseBudgetInput(budgetRaw)
            const queryId = optString(body, 'query_id')
            const tenantId = optString(body, 'tenant_id')
            const inlineRetrieval = body['retrieval']
            let retrieval: RetrievalResult | undefined
            if (queryId !== undefined) {
              retrieval = findCachedRetrieval(queryId, principal, namespace)
            } else if (isRecord(inlineRetrieval)) {
              retrieval = findCachedRetrieval(reqString(inlineRetrieval, 'query_id'), principal, namespace)
              if (retrieval === undefined) {
                // Re-run the search under current authorization before accepting any retrieval evidence.
                const { search, options } = parseInlineRecallPlan(inlineRetrieval, principal, namespace, tenantId)
                checkRateLimit(principal, '/v1/memory:search')
                retrieval = await pipeline.search(principal, search, options)
                cacheRetrieval(principal, retrieval)
              }
            }
            if (retrieval === undefined) throw queryNotFound()
            const pack = await pipeline.buildContext(principal, {
              tenant_id: tenantId,
              namespace,
              retrieval,
              budget,
            })
            const sourceObsIds = [...new Set(pack.presented_source_spans?.map(span => span.observation_id) ?? [])]
            sendJson(
              res,
              200,
              {
                ...pack,
                rendered_text: pack.rendered_untrusted_section,
                exposure_receipt: {
                  exposure_receipt_id: pack.exposure_receipt.exposure_receipt_id,
                  query_id: pack.exposure_receipt.query_id,
                  context_pack_id: pack.exposure_receipt.context_pack_id,
                  linearized_at: pack.exposure_receipt.linearized_at,
                  scope_epochs: pack.exposure_receipt.scope_epochs,
                  reader_presented_ids: pack.reader_presented_ids,
                },
                source_observation_ids: sourceObsIds,
                abstention_required: pack.abstention_required === true,
                chronological_chains: pack.chronological_chains ?? [],
              },
              { 'x-request-id': requestId },
            )
            return
          }

          // v3 Endpoint: POST /v1/sessions:flush (flush buffered MemCells + batched LLM Retain)
          if (method === 'POST' && pathname === '/v1/sessions:flush') {
            const body = await readJsonBody(req, maxBodyBytes)
            const namespace = assertQualifiedNamespace(body['namespace'])
            const sessionId = reqString(body, 'session_id')
            const flushed = await pipeline.flushSession(principal, {
              tenant_id: optString(body, 'tenant_id'),
              namespace,
              session_id: sessionId,
            })
            const retainProjection = describeRetainProjection(flushed)
            sendJson(res, flushed.derivation_failure?.code === 'LLM_NOT_CONFIGURED' ? 503 : 200, {
              ...flushed,
              retain_projection: flushed.session_unresolved_transition_count === 0 ? retainProjection : {
                ...retainProjection, unresolved_transition_count: flushed.session_unresolved_transition_count,
              },
            }, { 'x-request-id': requestId })
            return
          }

          // v3 Endpoint: POST /v1/reflect (consolidate scope_profile + recurring entity Mental Models)
          if (method === 'POST' && pathname === '/v1/reflect') {
            const body = await readJsonBody(req, maxBodyBytes)
            const namespace = assertQualifiedNamespace(body['namespace'])
            const reflected = await pipeline.reflect(principal, {
              tenant_id: optString(body, 'tenant_id'),
              namespace,
              force: body['force'] === true,
            })
            sendJson(res, 200, reflected, { 'x-request-id': requestId })
            return
          }

          // v3 Endpoint: GET /v1/mental-models (list active consolidated Mental Models)
          if (method === 'GET' && pathname === '/v1/mental-models') {
            const namespace = assertQualifiedNamespace(parsedUrl.searchParams.get('namespace'), 'namespace query parameter')
            const rawKind = parsedUrl.searchParams.get('model_kind') ?? undefined
            const modelKind: MentalModelKind | undefined =
              rawKind === 'profile'
              || rawKind === 'entity'
              || rawKind === 'topic'
              || rawKind === 'timeline'
              || rawKind === 'environment'
                ? rawKind
                : undefined
            const modelKey = parsedUrl.searchParams.get('model_key') ?? undefined
            const limitRaw = parsedUrl.searchParams.get('limit')
            const limit = limitRaw === null ? undefined : Number(limitRaw)
            const models = await pipeline.listMentalModels(principal, {
              namespace,
              model_kind: modelKind,
              model_key: modelKey,
              limit: limit !== undefined && Number.isInteger(limit) && limit > 0 ? limit : undefined,
            })
            sendJson(res, 200, { items: models }, { 'x-request-id': requestId })
            return
          }

          // Endpoint 5: POST /v1/feedback (records audited feedback event)
          if (method === 'POST' && pathname === '/v1/feedback') {
            const body = await readJsonBody(req, maxBodyBytes)
            const event = parseFeedbackEvent(body, principal.tenant_id)
            const duplicate = await pipeline.recordFeedback(principal, event)
            sendJson(
              res,
              200,
              {
                feedback_event_id: event.feedback_event_id,
                revision: event.revision,
                duplicate,
                merged_item_count: event.items.length,
                revalidation_job_ids: [],
                updated_utilities: [],
                fsrs_results: [],
                replayed_from_checkpoint: false,
              },
              { 'x-request-id': requestId },
            )
            return
          }

          // Endpoint 6: POST /v1/facts:propose
          if (method === 'POST' && pathname === '/v1/facts:propose') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = strictFields(body, '', field => ({
              tenant_id: field('tenant_id', optional(nonemptyString)),
              namespace: field('namespace', assertQualifiedNamespace),
              actions: field('actions', (value, path) => jsonArray(value, path, parseProposedKnowledgeAction)),
            }))
            const result = await pipeline.proposeFacts(principal, parsed)
            sendJson(res, 200, result, { 'x-request-id': requestId })
            return
          }

          // Endpoint 7: GET /v1/memories/{id}/history
          const historyMatch = /^\/v1\/memories\/([^/]+)\/history$/u.exec(pathname)
          if (method === 'GET' && historyMatch !== null && historyMatch[1] !== undefined) {
            const memoryId = decodeURIComponent(historyMatch[1])
            const namespace = assertQualifiedNamespace(parsedUrl.searchParams.get('namespace'), 'namespace query parameter')
            const asOf = parsedUrl.searchParams.get('as_of') ?? undefined
            const history = await pipeline.getMemoryHistory(principal, namespace, memoryId, asOf)
            sendJson(res, 200, history, { 'x-request-id': requestId })
            return
          }

          // Endpoint 8: POST /v1/memories:correct
          if (method === 'POST' && pathname === '/v1/memories:correct') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseCorrectRequest(body)
            const result = await pipeline.correctMemory(principal, parsed)
            sendJson(res, 200, result, { 'x-request-id': requestId })
            return
          }

          // Endpoint 9: POST /v1/memories:forget
          if (method === 'POST' && pathname === '/v1/memories:forget') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseDeletionRequest(body, requestId)
            const receipt = await pipeline.forget(principal, parsed)
            sendJson(res, 202, receipt, { 'x-request-id': requestId })
            return
          }

          // Endpoint 10: GET /v1/jobs/{id}
          const jobMatch = /^\/v1\/jobs\/([^/]+)$/u.exec(pathname)
          if (method === 'GET' && jobMatch !== null && jobMatch[1] !== undefined) {
            const jobId = decodeURIComponent(jobMatch[1])
            const job = await pipeline.getJob(principal, jobId)
            sendJson(res, 200, job, { 'x-request-id': requestId })
            return
          }

          // Endpoint 11: GET /v1/graph
          if (method === 'GET' && pathname === '/v1/graph') {
            const namespace = assertQualifiedNamespace(parsedUrl.searchParams.get('namespace'), 'namespace query parameter')
            const centerId = parsedUrl.searchParams.get('center_id')
            const maxHopsRaw = parsedUrl.searchParams.get('max_hops')
            const maxNodesRaw = parsedUrl.searchParams.get('max_nodes')
            const maxHops = maxHopsRaw === null ? undefined : Number(maxHopsRaw)
            const maxNodes = maxNodesRaw === null ? undefined : Number(maxNodesRaw)
            if (
              (maxHops !== undefined && (!Number.isInteger(maxHops) || maxHops < 1))
              || (maxNodes !== undefined && (!Number.isInteger(maxNodes) || maxNodes < 1))
            ) {
              throw new MemoryPipelineError({
                code: 'VALIDATION_FAILED',
                message: 'max_hops and max_nodes must be positive integers',
              })
            }
            const graph = await pipeline.getGraph(principal, {
              namespace,
              center_id: centerId,
              max_hops: maxHops,
              max_nodes: maxNodes,
            })
            sendJson(res, 200, graph, { 'x-request-id': requestId })
            return
          }

          throw new MemoryPipelineError({
            code: 'NOT_FOUND',
            message: `No route matched ${method} ${pathname}`,
          })
        },
      )
    } catch (error: unknown) {
      const pe = toPipelineError(error)
      const headers: Record<string, string> = { 'x-request-id': requestId }
      if (pe.retryAfterMs !== undefined) {
        headers['retry-after'] = String(Math.max(1, Math.ceil(pe.retryAfterMs / 1000)))
      }
      pipeline.telemetry.incrementCounter('memory_http_errors_total', 1, {
        status: pe.status,
        code: pe.code,
      })
      sendJson(res, pe.status, pe.toApiBody(requestId), headers)
    }
  }

  return {
    server,
    listen(port: number, host = '127.0.0.1'): Promise<{ readonly host: string; readonly port: number; readonly url: string }> {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          stopWorker = startRetainWorker({
            pipeline,
            principals,
            reportFailure: () => {
              pipeline.telemetry.incrementCounter('memory_retain_worker_failure_total', 1)
              console.error('Memory background projection failed to settle a job. The durable lease can be reclaimed.')
            },
          })
          const rawAddr = server.address()
          const actualPort = rawAddr !== null && typeof rawAddr === 'object' ? rawAddr.port : port
          const actualHost = rawAddr !== null && typeof rawAddr === 'object' ? rawAddr.address : host
          resolve({ host: actualHost, port: actualPort, url: `http://${actualHost}:${actualPort}` })
        })
      })
    },
    async close(): Promise<void> {
      await Promise.all([
        stopWorker?.(),
        new Promise<void>((resolve, reject) => {
          server.close((err) => {
            if (err !== undefined) reject(err)
            else resolve()
          })
        }),
      ])
    },
  }
}
