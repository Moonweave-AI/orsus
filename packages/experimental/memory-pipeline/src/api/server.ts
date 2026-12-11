/**
 * HTTP REST API Server implementing all 12 Section 20.1 endpoints with strict principal authentication,
 * Section 20.2 error status codes (400/422/401/403/404/409/429/503/504/202), strict JSON boundary parsers,
 * and OpenTelemetry tracing. Uses Node.js built-in `node:http` with zero native dependencies across all 6 OS×Arch targets.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/api/server
 */

import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { BuildContextPackRequest } from '../compose.ts'
import { MemoryPipelineError, toPipelineError } from '../errors.ts'
import type { CorrectMemoryRequest, MemoryPipeline } from '../pipeline.ts'
import type { MemorySearchRequest } from '../recall.ts'
import type {
  BatchIngestRequest,
  DeletionRequest,
  FeedbackEvent,
  FeedbackItemVector,
  IngestObservationRequest,
  MentalModelKind,
  MultimodalEvidenceRef,
  PrincipalContext,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  QueryIntent,
  RetrievalBudget,
  RetrievalResult,
  SearchChannel,
  SourceKind,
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
  /** Optional in-memory cache of recent search results so `POST /v1/context:build` can accept `query_id`. */
  readonly maxCachedQueries?: number | undefined
  /**
   * Optional post-ingest hook (used by live server mode to index newly ingested observations
   * into BM25 + pgvector immediately when no separate async worker daemon is attached).
   */
  readonly onObservationIngested?: ((principal: PrincipalContext, observationId: string) => Promise<void>) | undefined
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

function isRetrievalResult(val: unknown): val is RetrievalResult {
  if (!isRecord(val)) return false
  return typeof val['query_id'] === 'string'
    && isRecord(val['plan'])
    && Array.isArray(val['candidates'])
    && Array.isArray(val['counter_evidence'])
    && isRecord(val['evidence_state'])
    && Array.isArray(val['watermarks'])
}

const DEFAULT_MAX_CACHED_QUERIES = 256

const VALID_SOURCE_KINDS: readonly SourceKind[] = [
  'direct_statement',
  'quote',
  'tool_result',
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

const VALID_SEARCH_CHANNELS: readonly SearchChannel[] = [
  'semantic_current',
  'semantic_history',
  'episodic',
  'procedural',
  'raw_evidence',
  'raw_passages',
  'trajectory',
  'graph_ppr',
]

const VALID_QUERY_INTENTS: readonly QueryIntent[] = [
  'current_fact',
  'historical_decision',
  'procedural',
  'preference',
  'exact_quote',
  'multi_hop',
]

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

function parseProposedKnowledgeAction(raw: unknown, idx: number): ProposedKnowledgeAction {
  if (!isRecord(raw) || !isRecord(raw['proposition'])) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Action at index ${idx} must be an object with a proposition field`,
    })
  }
  const prop = raw['proposition']
  const kindRaw = optString(raw, 'kind')
  const kind: ProposedKnowledgeAction['kind'] = kindRaw === 'new'
    || kindRaw === 'reinforce'
    || kindRaw === 'update'
    || kindRaw === 'invalidate'
    || kindRaw === 'noop'
    || kindRaw === 'defer'
    ? kindRaw
    : 'defer'
  const relationRaw = optString(raw, 'relation_to_prior')
  const relation: ProposedKnowledgeAction['relation_to_prior'] = relationRaw === 'equivalent'
    || relationRaw === 'refines'
    || relationRaw === 'contradicts'
    || relationRaw === 'temporally_supersedes'
    || relationRaw === 'independent'
    || relationRaw === 'unknown'
    ? relationRaw
    : 'independent'
  const reasonRaw = optString(raw, 'reason_code')
  const reasonCode: ProposedKnowledgeAction['reason_code'] = reasonRaw === 'new_evidence'
    || reasonRaw === 'confirmation'
    || reasonRaw === 'state_change'
    || reasonRaw === 'correction'
    || reasonRaw === 'insufficient_evidence'
    ? reasonRaw
    : 'new_evidence'
  const uncertaintyRaw = optString(raw, 'uncertainty')
  const uncertainty: ProposedKnowledgeAction['uncertainty'] = uncertaintyRaw === 'low'
    || uncertaintyRaw === 'medium'
    || uncertaintyRaw === 'high'
    ? uncertaintyRaw
    : 'medium'
  const epistemicRaw = optString(prop, 'epistemic_kind')
  const epistemicKind: ProposedKnowledgeAction['proposition']['epistemic_kind'] = epistemicRaw === 'reported_fact'
    || epistemicRaw === 'observed_fact'
    || epistemicRaw === 'inference'
    || epistemicRaw === 'opinion'
    || epistemicRaw === 'plan'
    || epistemicRaw === 'prediction'
    || epistemicRaw === 'declared_policy'
    ? epistemicRaw
    : 'reported_fact'
  const polarityRaw = optString(prop, 'polarity')
  const polarity: 'positive' | 'negative' = polarityRaw === 'negative' ? 'negative' : 'positive'
  const cardinalityRaw = optString(prop, 'cardinality')
  const cardinality: 'single' | 'multiple' = cardinalityRaw === 'single' ? 'single' : 'multiple'
  const changeTypeRaw = optString(raw, 'change_type')
  const changeType: 'supersedes' | 'corrects' | undefined = changeTypeRaw === 'supersedes' || changeTypeRaw === 'corrects'
    ? changeTypeRaw
    : undefined

  const sourceRefsRaw = Array.isArray(raw['source_refs']) ? raw['source_refs'] : []
  const sourceRefs = sourceRefsRaw
    .filter(isRecord)
    .map(r => ({
      observation_id: optString(r, 'observation_id') ?? '',
      start: typeof r['start'] === 'number' ? r['start'] : 0,
      end: typeof r['end'] === 'number' ? r['end'] : 0,
      source_content_hash: optString(r, 'source_content_hash') ?? '',
      ...(optString(r, 'original_source_id') === undefined ? {} : { original_source_id: optString(r, 'original_source_id') }),
      ...(optString(r, 'evidence_family_id') === undefined ? {} : { evidence_family_id: optString(r, 'evidence_family_id') }),
      ...(optString(r, 'tool_result_path') === undefined ? {} : { tool_result_path: optString(r, 'tool_result_path') }),
      ...(optString(r, 'passage_id') === undefined ? {} : { passage_id: optString(r, 'passage_id') }),
    }))

  return {
    kind,
    target_fact_id: optNullableString(raw, 'target_fact_id') ?? null,
    ...(typeof raw['expected_target_revision'] === 'number' ? { expected_target_revision: raw['expected_target_revision'] } : {}),
    proposition: {
      subject_id: optString(prop, 'subject_id') ?? '',
      predicate: optString(prop, 'predicate') ?? '',
      value: prop['value'],
      statement: optString(prop, 'statement') ?? '',
      polarity,
      modality: optString(prop, 'modality') ?? epistemicKind,
      qualifiers: isRecord(prop['qualifiers']) ? prop['qualifiers'] : {},
      category: optString(prop, 'category') ?? 'project',
      cardinality,
      epistemic_kind: epistemicKind,
    },
    relation_to_prior: relation,
    valid_from: optNullableString(raw, 'valid_from') ?? null,
    valid_to: optNullableString(raw, 'valid_to') ?? null,
    time_precision: parseEnumOrUndefined(optString(raw, 'time_precision'), VALID_TIME_PRECISIONS) ?? 'instant',
    time_basis: parseEnumOrUndefined(optString(raw, 'time_basis'), VALID_TIME_BASES) ?? 'event_timestamp',
    source_refs: sourceRefs,
    reason_code: reasonCode,
    ...(changeType === undefined ? {} : { change_type: changeType }),
    brief_justification: optString(raw, 'brief_justification') ?? '',
    uncertainty,
    ...(typeof raw['mandatory_constraint'] === 'boolean' ? { mandatory_constraint: raw['mandatory_constraint'] } : {}),
  }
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
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: `${fieldName} must be a qualified namespace (<kind>:<id>)`,
  })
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

function parseSearchRequest(body: Record<string, unknown>): MemorySearchRequest {
  const namespace = assertQualifiedNamespace(body['namespace'])
  const query = reqString(body, 'query')
  const additionalRaw = optStringArray(body, 'additional_namespaces')
  const additionalNamespaces = additionalRaw?.map(ns => assertQualifiedNamespace(ns, 'additional_namespaces'))
  const budgetObj = isRecord(body['budget']) ? body['budget'] : undefined
  const budget: Partial<RetrievalBudget> | undefined = budgetObj === undefined
    ? undefined
    : {
      ...(typeof budgetObj['max_rounds'] === 'number' ? { max_rounds: budgetObj['max_rounds'] } : {}),
      ...(typeof budgetObj['memory_tokens'] === 'number' ? { memory_tokens: budgetObj['memory_tokens'] } : {}),
      ...(typeof budgetObj['deadline_ms'] === 'number' ? { deadline_ms: budgetObj['deadline_ms'] } : {}),
      ...(typeof budgetObj['max_calls'] === 'number' ? { max_calls: budgetObj['max_calls'] } : {}),
      ...(typeof budgetObj['stall_limit'] === 'number' ? { stall_limit: budgetObj['stall_limit'] } : {}),
    }
  const validTimeObj = isRecord(body['valid_time']) ? body['valid_time'] : undefined
  const rawRelation = validTimeObj === undefined ? undefined : reqString(validTimeObj, 'relation')
  const mappedRelation = rawRelation === 'as_of'
    ? 'at'
    : parseEnumOrUndefined(rawRelation, VALID_RELATIONS)
  const validTime: ValidTimeFilter | undefined = validTimeObj === undefined || mappedRelation === undefined
    ? undefined
    : {
      relation: mappedRelation,
      at_utc: optString(validTimeObj, 'at_utc'),
      from_utc: optString(validTimeObj, 'from_utc'),
      to_utc: optString(validTimeObj, 'to_utc'),
      anchor_fact_id: optString(validTimeObj, 'anchor_fact_id'),
    }

  const rawChannels = optStringArray(body, 'channels')
  const retrievalMode: MemorySearchRequest['retrieval_mode'] = rawChannels !== undefined
    && rawChannels.length === 1
    && rawChannels[0] === 'bm25'
    ? 'bm25_only'
    : rawChannels !== undefined && rawChannels.length === 1 && rawChannels[0] === 'dense'
      ? 'dense_only'
      : undefined
  const filteredChannels: SearchChannel[] = []
  if (rawChannels !== undefined) {
    for (const ch of rawChannels) {
      if (ch === 'bm25' || ch === 'dense') continue
      const parsedCh = parseEnumOrUndefined(ch, VALID_SEARCH_CHANNELS)
      if (parsedCh !== undefined) filteredChannels.push(parsedCh)
    }
  }

  return {
    tenant_id: optString(body, 'tenant_id'),
    namespace,
    additional_namespaces: additionalNamespaces,
    query,
    intent: parseEnumOrUndefined(optString(body, 'intent'), VALID_QUERY_INTENTS),
    entities: optStringArray(body, 'entities'),
    required_evidence: optStringArray(body, 'required_evidence'),
    valid_time: validTime,
    recorded_time_cutoff: optString(body, 'recorded_time_cutoff'),
    channels: filteredChannels.length > 0 ? filteredChannels : undefined,
    budget,
    task_family: optString(body, 'task_family'),
    graph_expansion: typeof body['graph_expansion'] === 'boolean' ? body['graph_expansion'] : undefined,
    environment_id: optString(body, 'environment_id'),
    preconditions: optStringArray(body, 'preconditions'),
    ...(retrievalMode === undefined ? {} : { retrieval_mode: retrievalMode }),
    ...(typeof body['disable_reranker'] === 'boolean' ? { disable_reranker: body['disable_reranker'] } : {}),
    ...(typeof body['include_mental_models'] === 'boolean' ? { include_mental_models: body['include_mental_models'] } : {}),
  }
}

function parseBudgetInput(raw: Record<string, unknown>): BuildContextPackRequest['budget'] {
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
    revision: typeof body['revision'] === 'number' && Number.isInteger(body['revision']) && body['revision'] >= 1
      ? body['revision']
      : 1,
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
  const polarityRaw = optString(body, 'corrected_polarity')
  const correctedPolarity = polarityRaw === 'positive' || polarityRaw === 'negative' ? polarityRaw : undefined
  const changeTypeRaw = optString(body, 'change_type')
  const changeType = changeTypeRaw === 'supersedes' || changeTypeRaw === 'corrects' ? changeTypeRaw : undefined
  return {
    tenant_id: optString(body, 'tenant_id'),
    namespace: assertQualifiedNamespace(body['namespace']),
    target_fact_id: reqString(body, 'target_fact_id'),
    expected_revision: typeof body['expected_revision'] === 'number' ? body['expected_revision'] : undefined,
    corrected_statement: reqString(body, 'corrected_statement'),
    corrected_value: body['corrected_value'],
    corrected_polarity: correctedPolarity,
    valid_from: optNullableString(body, 'valid_from'),
    ...(changeType === undefined ? {} : { change_type: changeType }),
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
 * Create the complete Ch. 20.1 REST API HTTP server exposing all 12 memory endpoints.
 * All authentication is resolved server-side via {@link MemoryHttpServerOptions.authenticate};
 * client payloads can never override `tenant_id` or bypass ACLs.
 * @param options - pipeline instance, authenticator, optional rate limiter, and limits.
 * @returns lifecycle-managed {@link MemoryHttpServerHandle}.
 */
export function createMemoryHttpServer(options: MemoryHttpServerOptions): MemoryHttpServerHandle {
  const { pipeline, authenticate, rateLimiter } = options
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const maxCachedQueries = options.maxCachedQueries ?? DEFAULT_MAX_CACHED_QUERIES
  const queryCache = new Map<string, { readonly tenant_id: string; readonly retrieval: RetrievalResult }>()

  const cacheRetrieval = (tenantId: string, retrieval: RetrievalResult): void => {
    queryCache.set(retrieval.query_id, { tenant_id: tenantId, retrieval })
    if (queryCache.size > maxCachedQueries) {
      const oldest = queryCache.keys().next().value
      if (oldest !== undefined) queryCache.delete(oldest)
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
            sendJson(res, status, report, { 'x-request-id': requestId })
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

          if (rateLimiter !== undefined) {
            const limit = rateLimiter(principal, pathname)
            if (!limit.allowed) {
              throw new MemoryPipelineError({
                code: 'RATE_LIMITED',
                message: 'Request quota exceeded; obey Retry-After header',
                retryAfterMs: limit.retryAfterMs,
              })
            }
          }

          // Endpoint 1: POST /v1/observations
          if (method === 'POST' && pathname === '/v1/observations') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseIngestRequest(body)
            const receipt = await pipeline.ingest(principal, parsed)
            if (!receipt.dedup_hit && options.onObservationIngested !== undefined) {
              await options.onObservationIngested(principal, receipt.observation_id)
            }
            const status = receipt.dedup_hit ? 200 : 202
            sendJson(res, status, receipt, { 'x-request-id': requestId })
            return
          }

          // Endpoint 2: POST /v1/observations:batch
          if (method === 'POST' && pathname === '/v1/observations:batch') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseBatchIngestRequest(body)
            const receipt = await pipeline.ingestBatch(principal, parsed)
            if (options.onObservationIngested !== undefined) {
              for (const item of receipt.results) {
                if (item.status === 'ok' && item.receipt !== undefined) {
                  await options.onObservationIngested(principal, item.receipt.observation_id)
                }
              }
            }
            const status = receipt.succeeded > 0 ? 202 : 200
            sendJson(res, status, receipt, { 'x-request-id': requestId })
            return
          }

          // Endpoint 3: POST /v1/memory:search
          if (method === 'POST' && pathname === '/v1/memory:search') {
            const body = await readJsonBody(req, maxBodyBytes)
            const parsed = parseSearchRequest(body)
            const result = await pipeline.search(principal, parsed)
            cacheRetrieval(principal.tenant_id, result)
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
            let retrieval: RetrievalResult | undefined
            if (queryId !== undefined) {
              const cached = queryCache.get(queryId)
              if (cached !== undefined && cached.tenant_id === principal.tenant_id) {
                retrieval = cached.retrieval
              }
            } else if (isRetrievalResult(body['retrieval'])) {
              retrieval = body['retrieval']
            }
            if (retrieval === undefined) {
              throw new MemoryPipelineError({
                code: 'NOT_FOUND',
                message: 'Referenced query_id was not found; run POST /v1/memory:search first or pass retrieval payload',
              })
            }
            const pack = await pipeline.buildContext(principal, {
              tenant_id: optString(body, 'tenant_id'),
              namespace,
              session_id: optString(body, 'session_id'),
              retrieval,
              budget,
            })
            const presentedSet = new Set(pack.exposure_receipt.presented_ids)
            const sourceObsIds = [...new Set(
              retrieval.candidates
                .filter(c => presentedSet.has(c.memory_version_id))
                .flatMap(c => c.source_refs.flatMap(r => [
                  r.observation_id,
                  ...(r.original_source_id === undefined ? [] : [r.original_source_id]),
                ])),
            )]
            sendJson(
              res,
              200,
              {
                ...pack,
                rendered_text: pack.rendered_untrusted_section,
                retrieved_ids: pack.exposure_receipt.presented_ids,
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
            sendJson(res, 200, flushed, { 'x-request-id': requestId })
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
              rawKind === 'profile' || rawKind === 'entity' || rawKind === 'topic' ? rawKind : undefined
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
            const duplicate = await pipeline.storage.isFeedbackProcessed(principal.tenant_id, event.feedback_event_id, event.revision)
            if (!duplicate) {
              await pipeline.storage.recordFeedbackEvent(event)
            }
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
            const namespace = assertQualifiedNamespace(body['namespace'])
            const actionsRaw = body['actions']
            if (!Array.isArray(actionsRaw)) {
              throw new MemoryPipelineError({
                code: 'VALIDATION_FAILED',
                message: 'actions array is required for POST /v1/facts:propose',
              })
            }
            const parsedActions = actionsRaw.map((item, idx) => parseProposedKnowledgeAction(item, idx))
            const result = await pipeline.proposeFacts(principal, {
              tenant_id: optString(body, 'tenant_id'),
              namespace,
              actions: parsedActions,
            })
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
          const rawAddr = server.address()
          const actualPort = rawAddr !== null && typeof rawAddr === 'object' ? rawAddr.port : port
          const actualHost = rawAddr !== null && typeof rawAddr === 'object' ? rawAddr.address : host
          resolve({ host: actualHost, port: actualPort, url: `http://${actualHost}:${actualPort}` })
        })
      })
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined) reject(err)
          else resolve()
        })
      })
    },
  }
}
