/**
 * Orsus Memory v3 Primitive 1 — `Retain`:
 * Accumulates contiguous session turns into coherent multi-turn **MemCells** (`window_target_tokens`),
 * persists each MemCell verbatim with BM25 + dense vectors, and runs ONE batched structured LLM call
 * per MemCell to extract self-contained, coreference-resolved, time-anchored memories and entity relations,
 * reconciling directly via `ADD | UPDATE | EXTENDS | INVALIDATE | NOOP` with Graphiti Edge Invalidation.
 *
 * Enforces hard engineering invariants ONLY:
 * - Tenant/namespace ACL (`authorizeNamespace`)
 * - Source-identity deduplication & 409 conflict on tampered duplicates
 * - Transactional bitemporal writes & Graphiti active edge invalidation
 * - Explicit `LLM_NOT_CONFIGURED` failure when no LLM is configured (zero degraded non-LLM fallback)
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/retain
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from './errors.ts'
import type { MemoryModelPort, MemoryStoragePort } from './ports.ts'
import { buildReconcileFactsPrompt, buildRetainWindowPrompt, PROMPT_VERSIONS } from './prompts.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  BatchIngestItemResult,
  BatchIngestReceipt,
  BatchIngestRequest,
  ConsolidationResult,
  FactVersionRecord,
  FlushSessionResult,
  GraphRelationEdge,
  IngestObservationRequest,
  IngestReceipt,
  MemCellRecord,
  MemoryRelationKind,
  ObservationRecord,
  PipelineConfig,
  PrincipalContext,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  SourceKind,
  SourceRef,
  WatermarkSnapshot,
  WorkingConstraint,
  WorkingPendingAction,
  WorkingState,
} from './types.ts'
import {
  authorizeNamespace,
  canonicalizeObservationContent,
  codePointLength,
  computeDedupKey,
  computePropositionKey,
  computeSlotKey,
  estimateTokensConservative,
  normalizeUtcTimestamp,
  sha256Hex,
} from './utils.ts'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate embedding dimensionality and L2-normalize to unit length so cosine/inner-product
 * vector indexes remain strictly comparable across adapters.
 * @param vector - raw embedding coordinates returned by the model runtime.
 * @param expectedDim - configured embedding space dimensionality.
 * @returns unit-length normalized embedding vector.
 */
export function validateAndNormalizeEmbedding(
  vector: readonly number[],
  expectedDim: number,
): readonly number[] {
  if (vector.length !== expectedDim) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `Embedding dimension mismatch: expected ${String(expectedDim)}, received ${String(vector.length)}`,
    })
  }
  let normSq = 0
  for (const v of vector) {
    if (!Number.isFinite(v)) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: 'Embedding vector contains non-finite coordinate',
      })
    }
    normSq += v * v
  }
  const norm = Math.sqrt(normSq)
  if (norm <= 1e-12) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Embedding vector has near-zero norm and cannot be normalized',
    })
  }
  return vector.map(v => v / norm)
}

/**
 * Classify an observation's {@link SourceKind} strictly from structured schema fields.
 * @param request - incoming observation payload.
 * @returns classified {@link SourceKind}.
 */
export function classifySourceKind(request: IngestObservationRequest): SourceKind {
  if (request.source_kind !== undefined) return request.source_kind
  if (request.speaker_role === 'tool' || request.tool_execution_id != null) return 'tool_result'
  if (request.speaker_role === 'assistant') return 'agent_output'
  if (request.modality === 'audio' || request.modality === 'video' || request.modality === 'image') {
    return 'multimodal_transcript'
  }
  if (request.metadata?.['quoted'] === true || request.metadata?.['is_quote'] === true) return 'quote'
  if (request.speaker_role === 'external') return 'external_doc'
  if (request.time_quality === 'delayed_import') return 'imported_record'
  return 'direct_statement'
}

function isStructuredToolFailure(observation: ObservationRecord): boolean {
  if (observation.metadata['failed'] === true || observation.metadata['is_error'] === true) return true
  if (typeof observation.metadata['exit_code'] === 'number' && observation.metadata['exit_code'] !== 0) return true
  const outcome = observation.metadata['outcome']
  return outcome === 'failed' || outcome === 'error' || outcome === 'timeout'
}

/**
 * Update short-term {@link WorkingState} synchronously on ingest so active sessions get read-your-writes.
 * @param previous - existing working state or null.
 * @param observation - newly committed observation.
 * @param nowIso - current UTC timestamp.
 * @param limits - structural ring-buffer bounds from `config.retain`.
 * @returns updated immutable working state.
 */
export function deriveUpdatedWorkingState(
  previous: WorkingState | null,
  observation: ObservationRecord,
  nowIso: string,
  limits: {
    readonly max_recent: number
    readonly max_constraints: number
    readonly max_pending: number
    readonly max_unresolved: number
  },
): WorkingState {
  const prevConstraints = previous?.constraints ?? []
  const prevPending = previous?.pending_actions ?? []
  const prevUnresolved = previous?.unresolved_questions ?? []
  const prevRecent = previous?.recent_observations ?? []

  let activeGoal = previous?.active_goal ?? null
  const nextConstraints: WorkingConstraint[] = [...prevConstraints]
  const nextPending: WorkingPendingAction[] = [...prevPending]
  const nextUnresolved: string[] = [...prevUnresolved]
  const content = observation.content?.trim() ?? ''

  if (observation.speaker_role === 'user' && observation.source_kind === 'direct_statement' && content.length > 0) {
    const metaGoal = observation.metadata['goal']
    if (typeof metaGoal === 'string' && metaGoal.trim().length > 0) {
      activeGoal = metaGoal.trim().slice(0, 240)
    } else if (activeGoal === null) {
      activeGoal = content.slice(0, 240)
    }

    const isConstraint = observation.metadata['constraint'] === true
      || observation.metadata['mandatory_constraint'] === true
      || observation.metadata['explicit_instruction'] === 'remember'
    if (isConstraint) {
      nextConstraints.push({
        constraint_id: `cst_${observation.observation_id}`,
        text: content.slice(0, 400),
        priority: observation.metadata['mandatory_constraint'] === true ? 'project_constraint' : 'current_instruction',
        observation_id: observation.observation_id,
        expires_with_task: observation.metadata['mandatory_constraint'] !== true,
      })
    }

    if (observation.metadata['question'] === true || content.endsWith('?') || content.endsWith('？')) {
      nextUnresolved.push(content.slice(0, 300))
    }
  }

  if (observation.tool_phase === 'call' || (observation.tool_call_id !== undefined && observation.speaker_role === 'assistant')) {
    const actionId = observation.tool_call_id ?? observation.tool_execution_id ?? `act_${observation.observation_id}`
    if (!nextPending.some(item => item.action_id === actionId)) {
      nextPending.push({
        action_id: actionId,
        ...(observation.tool_execution_id === null ? {} : { tool_execution_id: observation.tool_execution_id }),
        description: content.slice(0, 200) || `tool_call:${actionId}`,
        status: 'pending',
        observation_id: observation.observation_id,
        created_at: nowIso,
      })
    }
  } else if (observation.tool_phase === 'result' || observation.source_kind === 'tool_result') {
    const targetId = observation.tool_call_id ?? observation.tool_execution_id
    if (targetId != null) {
      const failed = isStructuredToolFailure(observation)
      for (let i = 0; i < nextPending.length; i += 1) {
        const entry = nextPending[i]
        if (entry !== undefined && (entry.action_id === targetId || entry.tool_execution_id === targetId)) {
          nextPending[i] = { ...entry, status: failed ? 'failed' : 'completed' }
        }
      }
    }
  }

  const dedupedRecent = [
    ...prevRecent.filter(o => o.observation_id !== observation.observation_id),
    observation,
  ].slice(-limits.max_recent)

  return {
    tenant_id: observation.tenant_id,
    namespace: observation.namespace,
    session_id: observation.session_id,
    active_goal: activeGoal,
    constraints: nextConstraints.slice(-limits.max_constraints),
    pending_actions: nextPending.slice(-limits.max_pending),
    unresolved_questions: nextUnresolved.slice(-limits.max_unresolved),
    recent_observations: dedupedRecent,
    updated_at: nowIso,
    version: (previous?.version ?? 0) + 1,
  }
}

/** Instance-scoped per-session accumulator tracking contiguous observations awaiting MemCell flush. */
export class RetainSessionBuffer {
  readonly #buffers = new Map<string, ObservationRecord[]>()
  readonly #retainedObsIds = new Set<string>()
  readonly #newFactsSinceReflect = new Map<string, number>()

  #sessionKey(tenantId: string, namespace: QualifiedNamespace, sessionId: string): string {
    return `${tenantId}|${namespace}|${sessionId}`
  }

  #scopeKey(tenantId: string, namespace: QualifiedNamespace): string {
    return `${tenantId}|${namespace}`
  }

  /**
   * Append one committed observation to its session's contiguous MemCell buffer.
   * @param obs - committed observation record.
   * @returns currently buffered observations for this session.
   */
  push(obs: ObservationRecord): readonly ObservationRecord[] {
    const key = this.#sessionKey(obs.tenant_id, obs.namespace, obs.session_id)
    const list = this.#buffers.get(key) ?? []
    if (!list.some(item => item.observation_id === obs.observation_id)) {
      list.push(obs)
      this.#buffers.set(key, list)
    }
    return list
  }

  /**
   * Read currently buffered observations for one session without clearing them.
   * @param tenantId - owning tenant identifier.
   * @param namespace - qualified namespace.
   * @param sessionId - session identifier.
   * @returns buffered observations in insertion order.
   */
  peek(tenantId: string, namespace: QualifiedNamespace, sessionId: string): readonly ObservationRecord[] {
    return this.#buffers.get(this.#sessionKey(tenantId, namespace, sessionId)) ?? []
  }

  /**
   * Drain all buffered observations for one session in sequence order.
   * @param tenantId - owning tenant identifier.
   * @param namespace - qualified namespace.
   * @param sessionId - session identifier.
   * @returns sequence-sorted observations removed from the buffer.
   */
  drain(tenantId: string, namespace: QualifiedNamespace, sessionId: string): readonly ObservationRecord[] {
    const key = this.#sessionKey(tenantId, namespace, sessionId)
    const list = this.#buffers.get(key) ?? []
    this.#buffers.delete(key)
    return [...list].sort((a, b) => a.sequence - b.sequence)
  }

  /**
   * Mark observation IDs as retained into a committed MemCell.
   * @param obsIds - observation identifiers included in a flushed MemCell.
   */
  markRetained(obsIds: readonly string[]): void {
    for (const id of obsIds) this.#retainedObsIds.add(id)
  }

  /**
   * Check whether an observation has already been retained into a MemCell in this instance.
   * @param obsId - observation identifier to check.
   * @returns true if already retained into a MemCell.
   */
  isRetained(obsId: string): boolean {
    return this.#retainedObsIds.has(obsId)
  }

  /**
   * Remove deleted observations from any buffered session windows so forget never leaks buffered text.
   * @param obsIds - set of deleted observation identifiers.
   */
  purgeObservations(obsIds: ReadonlySet<string>): void {
    for (const [key, list] of this.#buffers.entries()) {
      const remaining = list.filter(o => !obsIds.has(o.observation_id))
      if (remaining.length === 0) this.#buffers.delete(key)
      else this.#buffers.set(key, remaining)
    }
    for (const id of obsIds) this.#retainedObsIds.delete(id)
  }

  /**
   * Clear all buffered turns for an entire deleted namespace.
   * @param tenantId - owning tenant identifier.
   * @param namespace - deleted qualified namespace.
   */
  purgeNamespace(tenantId: string, namespace: QualifiedNamespace): void {
    const prefix = `${tenantId}|${namespace}|`
    for (const key of this.#buffers.keys()) {
      if (key.startsWith(prefix)) this.#buffers.delete(key)
    }
    this.#newFactsSinceReflect.delete(this.#scopeKey(tenantId, namespace))
  }

  /**
   * Increment new-fact counter for a scope to inform automatic Reflect triggers.
   * @param tenantId - owning tenant identifier.
   * @param namespace - qualified namespace.
   * @param delta - number of newly added/updated/extended facts.
   * @returns updated new-fact count since last Reflect.
   */
  recordNewFacts(tenantId: string, namespace: QualifiedNamespace, delta: number): number {
    const key = this.#scopeKey(tenantId, namespace)
    const next = (this.#newFactsSinceReflect.get(key) ?? 0) + delta
    this.#newFactsSinceReflect.set(key, next)
    return next
  }

  /**
   * Read accumulated new-fact count for a scope since last Reflect.
   * @param tenantId - owning tenant identifier.
   * @param namespace - qualified namespace.
   * @returns accumulated new-fact count.
   */
  getNewFactCount(tenantId: string, namespace: QualifiedNamespace): number {
    return this.#newFactsSinceReflect.get(this.#scopeKey(tenantId, namespace)) ?? 0
  }

  /**
   * Reset accumulated new-fact count for a scope after Reflect completes.
   * @param tenantId - owning tenant identifier.
   * @param namespace - qualified namespace.
   */
  resetNewFactCount(tenantId: string, namespace: QualifiedNamespace): void {
    this.#newFactsSinceReflect.set(this.#scopeKey(tenantId, namespace), 0)
  }
}

/** Dependencies required to execute v3 Retain operations. */
export interface RetainDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly buffer: RetainSessionBuffer
  readonly now?: () => Date
}

function formatIsoMinute(iso: string | null): string {
  if (iso === null) return 'unknown-date'
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso.slice(0, 16)
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')
}

/**
 * Format contiguous session observations into clean, natural-language MemCell dialogue lines
 * (`[YYYY-MM-DD HH:MM] Speaker: content`) free of internal IDs or synthetic metadata noise.
 * @param observations - ordered session observations in one window.
 * @returns clean natural-language dialogue block.
 */
export function formatMemCellDialogueText(observations: readonly ObservationRecord[]): string {
  return observations
    .map((obs) => {
      const stamp = formatIsoMinute(obs.event_time ?? obs.received_at)
      const speaker = obs.speaker_id.trim().length > 0 ? obs.speaker_id.trim() : obs.speaker_role
      const body = obs.content?.trim() ?? (obs.object_uri !== null ? `[attachment: ${obs.object_uri}]` : '')
      return `[${stamp}] ${speaker}: ${body}`
    })
    .join('\n')
}

/**
 * Partition ordered session observations into coherent contiguous MemCell windows targeting
 * `window_target_tokens` and bounded by `window_max_tokens` without shattering turns.
 * @param observations - ordered session observations.
 * @param targetTokens - preferred token size per MemCell window.
 * @param maxTokens - upper token bound before forcing a split.
 * @param countTokens - token counter callback.
 * @returns contiguous observation windows.
 */
export function partitionObservationsIntoMemCellWindows(
  observations: readonly ObservationRecord[],
  targetTokens: number,
  maxTokens: number,
  countTokens: (text: string) => number,
): readonly (readonly ObservationRecord[])[] {
  if (observations.length === 0) return []
  const windows: ObservationRecord[][] = []
  let current: ObservationRecord[] = []
  let currentTokens = 0

  for (const obs of observations) {
    const line = formatMemCellDialogueText([obs])
    const lineTokens = Math.max(1, countTokens(line))
    if (current.length > 0 && currentTokens + lineTokens > maxTokens) {
      windows.push(current)
      current = []
      currentTokens = 0
    }
    current.push(obs)
    currentTokens += lineTokens
    if (currentTokens >= targetTokens) {
      windows.push(current)
      current = []
      currentTokens = 0
    }
  }
  if (current.length > 0) windows.push(current)
  return windows
}

interface ParsedRetainOp {
  readonly op: 'ADD' | 'UPDATE' | 'EXTENDS' | 'INVALIDATE' | 'NOOP'
  readonly target_fact_id: string | null
  readonly memory_kind: 'fact' | 'preference' | 'experience' | 'constraint'
  readonly subject_id: string
  readonly predicate: string
  readonly value: string
  readonly statement: string
  readonly valid_from: string | null
  readonly mandatory_constraint: boolean
  readonly source_observation_ids: readonly string[]
}

interface ParsedRetainRelation {
  readonly subject: string
  readonly predicate: string
  readonly object: string
  readonly valid_from: string | null
  readonly supersedes_existing: boolean
  readonly source_observation_ids: readonly string[]
}

function parseRetainMemoryKind(raw: unknown): ParsedRetainOp['memory_kind'] {
  if (raw === 'preference' || raw === 'experience' || raw === 'constraint' || raw === 'fact') return raw
  return 'fact'
}

function parseRetainOp(raw: unknown): ParsedRetainOp['op'] | null {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (upper === 'ADD' || upper === 'UPDATE' || upper === 'EXTENDS' || upper === 'INVALIDATE' || upper === 'NOOP') {
    return upper
  }
  return null
}

function parseRetainResponse(
  data: unknown,
  fallbackObsIds: readonly string[],
): {
  readonly operations: readonly ParsedRetainOp[]
  readonly relations: readonly ParsedRetainRelation[]
} {
  if (!isPlainRecord(data)) return { operations: [], relations: [] }
  const opsRaw = Array.isArray(data['operations']) ? data['operations'] : []
  const relsRaw = Array.isArray(data['relations']) ? data['relations'] : []
  const validObsSet = new Set(fallbackObsIds)

  const operations: ParsedRetainOp[] = []
  for (const item of opsRaw) {
    if (!isPlainRecord(item)) continue
    const op = parseRetainOp(item['op'])
    if (op === null || op === 'NOOP') continue
    const statement = typeof item['statement'] === 'string' ? item['statement'].trim() : ''
    if (op !== 'INVALIDATE' && statement.length === 0) continue
    const targetFactId = typeof item['target_fact_id'] === 'string' && item['target_fact_id'].trim().length > 0
      ? item['target_fact_id'].trim()
      : null
    const subjectId = typeof item['subject_id'] === 'string' && item['subject_id'].trim().length > 0
      ? item['subject_id'].trim()
      : 'general'
    const predicate = typeof item['predicate'] === 'string' && item['predicate'].trim().length > 0
      ? item['predicate'].trim()
      : 'stated'
    const value = typeof item['value'] === 'string' && item['value'].trim().length > 0
      ? item['value'].trim()
      : statement
    const validFrom = typeof item['valid_from'] === 'string' && item['valid_from'].trim().length > 0
      ? item['valid_from'].trim()
      : null
    const rawObsIds = Array.isArray(item['source_observation_ids'])
      ? item['source_observation_ids'].filter((id): id is string => typeof id === 'string' && validObsSet.has(id))
      : []
    const sourceObsIds = rawObsIds.length > 0 ? rawObsIds : fallbackObsIds
    operations.push({
      op,
      target_fact_id: targetFactId,
      memory_kind: parseRetainMemoryKind(item['memory_kind']),
      subject_id: subjectId,
      predicate,
      value,
      statement,
      valid_from: validFrom,
      mandatory_constraint: item['mandatory_constraint'] === true || item['memory_kind'] === 'constraint',
      source_observation_ids: sourceObsIds,
    })
  }

  const relations: ParsedRetainRelation[] = []
  for (const rel of relsRaw) {
    if (!isPlainRecord(rel)) continue
    const subject = typeof rel['subject'] === 'string' ? rel['subject'].trim() : ''
    const predicate = typeof rel['predicate'] === 'string' ? rel['predicate'].trim() : ''
    const object = typeof rel['object'] === 'string' ? rel['object'].trim() : ''
    if (subject.length === 0 || predicate.length === 0 || object.length === 0) continue
    const validFrom = typeof rel['valid_from'] === 'string' && rel['valid_from'].trim().length > 0
      ? rel['valid_from'].trim()
      : null
    const rawObsIds = Array.isArray(rel['source_observation_ids'])
      ? rel['source_observation_ids'].filter((id): id is string => typeof id === 'string' && validObsSet.has(id))
      : []
    relations.push({
      subject,
      predicate,
      object,
      valid_from: validFrom,
      supersedes_existing: rel['supersedes_existing'] === true,
      source_observation_ids: rawObsIds.length > 0 ? rawObsIds : fallbackObsIds,
    })
  }

  return { operations, relations }
}

const LEADING_ISO_TIMESTAMP_RE = /^(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})?)?)/u

function tryNormalizeUtcIso(raw: string): string | null {
  try {
    return normalizeUtcTimestamp(raw).utc_iso
  } catch {
    // Untrusted LLM-emitted timestamp failed strict ISO-8601 validation; caller falls back cleanly.
    return null
  }
}

const RECOVERABLE_STRUCTURED_OUTPUT_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_OUTPUT',
  'OUTPUT_TRUNCATED',
  'VALIDATION_FAILED',
  'SCHEMA_VALIDATION_FAILED',
  'INVALID_JSON',
])

function isRecoverableStructuredOutputError(err: unknown): boolean {
  if (err instanceof MemoryPipelineError) {
    return err.code === 'VALIDATION_FAILED'
  }
  if (isPlainRecord(err)) {
    const code = err['code']
    return typeof code === 'string' && RECOVERABLE_STRUCTURED_OUTPUT_CODES.has(code)
  }
  return false
}

async function runRetainWindowExtraction(
  deps: RetainDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  sessionId: string,
  subObservations: readonly ObservationRecord[],
  relatedFacts: readonly FactVersionRecord[],
): Promise<{
  readonly operations: readonly ParsedRetainOp[]
  readonly relations: readonly ParsedRetainRelation[]
  readonly modelRunIds: readonly string[]
}> {
  if (subObservations.length === 0) return { operations: [], relations: [], modelRunIds: [] }
  const subFirst = subObservations[0]
  const subLast = subObservations.at(-1)
  if (subFirst === undefined || subLast === undefined) return { operations: [], relations: [], modelRunIds: [] }
  const subObsIds = subObservations.map(o => o.observation_id)
  const subDialogue = formatMemCellDialogueText(subObservations)
  const subTimeStart = subFirst.event_time ?? subFirst.received_at
  const subTimeEnd = subLast.event_time ?? subLast.received_at
  const prompt = buildRetainWindowPrompt(
    JSON.stringify({
      session_id: sessionId,
      time_start: subTimeStart,
      time_end: subTimeEnd,
      dialogue_window: subDialogue,
      observations: subObservations.map(o => ({
        observation_id: o.observation_id,
        event_time: o.event_time ?? o.received_at,
        speaker_id: o.speaker_id,
        speaker_role: o.speaker_role,
        content: o.content ?? '',
      })),
      existing_facts: relatedFacts.map(f => ({
        fact_id: f.fact_id,
        subject_id: f.subject_id,
        predicate: f.predicate,
        statement: f.statement,
        valid_from: f.valid_from,
      })),
    }),
  )

  try {
    const generated = await deps.models.generateJson<unknown>({
      role: 'writer_llm',
      task_type: 'retain_window',
      prompt_version: PROMPT_VERSIONS.retain_window,
      schema_version: 'retain_window.v3',
      system: prompt.system,
      user: prompt.user,
      input_source_ids: subObsIds,
      max_output_tokens: deps.config.runtime.retain_max_output_tokens,
      deadline_ms: deps.config.runtime.llm_deadline_ms,
    })
    await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId })
    const parsed = parseRetainResponse(generated.data, subObsIds)
    return {
      operations: parsed.operations,
      relations: parsed.relations,
      modelRunIds: [generated.model_run.run_id],
    }
  } catch (err: unknown) {
    if (!isRecoverableStructuredOutputError(err)) throw err
    if (subObservations.length > 1) {
      const mid = Math.floor(subObservations.length / 2)
      const left = await runRetainWindowExtraction(
        deps,
        tenantId,
        namespace,
        sessionId,
        subObservations.slice(0, mid),
        relatedFacts,
      )
      const right = await runRetainWindowExtraction(
        deps,
        tenantId,
        namespace,
        sessionId,
        subObservations.slice(mid),
        relatedFacts,
      )
      return {
        operations: [...left.operations, ...right.operations],
        relations: [...left.relations, ...right.relations],
        modelRunIds: [...left.modelRunIds, ...right.modelRunIds],
      }
    }
    // Single-observation structured extraction still truncated/failed; keep persisted verbatim MemCell intact.
    deps.telemetry.incrementCounter('memory_v3_retain_truncation_skipped_total', 1, { namespace })
    return { operations: [], relations: [], modelRunIds: [] }
  }
}

function resolveValidIsoOrFallback(candidate: string | null, fallbackIso: string): string {
  if (candidate === null) return fallbackIso
  const trimmed = candidate.trim()
  if (trimmed.length === 0) return fallbackIso
  const direct = tryNormalizeUtcIso(trimmed)
  if (direct !== null) return direct
  const prefixMatch = LEADING_ISO_TIMESTAMP_RE.exec(trimmed)
  if (prefixMatch?.[1] !== undefined) {
    const recovered = tryNormalizeUtcIso(prefixMatch[1])
    if (recovered !== null) return recovered
  }
  return fallbackIso
}

function buildSourceRefsFromObservations(
  obsIds: readonly string[],
  obsById: ReadonlyMap<string, ObservationRecord>,
): readonly SourceRef[] {
  const refs: SourceRef[] = []
  for (const oid of obsIds) {
    const obs = obsById.get(oid)
    if (obs === undefined) continue
    refs.push({
      observation_id: obs.observation_id,
      start: 0,
      end: obs.content === null ? 0 : codePointLength(obs.content),
      source_content_hash: obs.content_sha256,
      original_source_id: obs.original_source_id,
      evidence_family_id: obs.evidence_family_id,
    })
  }
  return refs
}

async function fetchActiveFactsByIds(
  deps: RetainDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  factIds: readonly string[],
  nowIso: string,
): Promise<readonly FactVersionRecord[]> {
  if (factIds.length === 0) return []
  if (deps.storage.getFactsByIds !== undefined) {
    return deps.storage.getFactsByIds(tenantId, [namespace], factIds, { activeOnly: true })
  }
  const fetched = await Promise.all(
    factIds.map(fid =>
      deps.storage
        .listFacts({
          tenant_id: tenantId,
          namespaces: [namespace],
          fact_id: fid,
          activeOnly: true,
          recorded_time_cutoff: nowIso,
          limit: 1,
        })
        .then(rows => rows[0])
        .catch(() => undefined),
    ),
  )
  return fetched.filter((fact): fact is FactVersionRecord => fact !== undefined)
}

async function fetchRelatedActiveFactsForWindow(
  deps: RetainDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  windowText: string,
  windowVector: readonly number[] | null,
  nowIso: string,
): Promise<readonly FactVersionRecord[]> {
  const topK = deps.config.retain.related_facts_top_k
  if (topK <= 0) return []

  const [bm25Hits, denseHits] = await Promise.all([
    deps.storage.searchBm25({
      tenant_id: tenantId,
      namespaces: [namespace],
      query: windowText.slice(0, 1200),
      valid_time: { relation: 'any' },
      recorded_time_cutoff: nowIso,
      limit: topK,
      activeOnly: true,
    }).catch(() => []),
    windowVector === null
      ? Promise.resolve([])
      : deps.storage.searchDense({
        tenant_id: tenantId,
        namespaces: [namespace],
        query_vector: windowVector,
        embedding_space_id: deps.config.runtime.embedding_space_id,
        valid_time: { relation: 'any' },
        recorded_time_cutoff: nowIso,
        limit: topK,
        activeOnly: true,
      }).catch(() => []),
  ])

  const denseFactHits = denseHits.filter(h => h.object_kind === 'fact')
  const bm25FactHits = bm25Hits.filter(h => h.object_kind === 'fact')
  const rankedFactIds: string[] = []
  const seen = new Set<string>()
  const maxLen = Math.max(denseFactHits.length, bm25FactHits.length)
  for (let i = 0; i < maxLen && rankedFactIds.length < topK; i += 1) {
    for (const hit of [bm25FactHits[i], denseFactHits[i]]) {
      if (hit === undefined || seen.has(hit.object_id)) continue
      seen.add(hit.object_id)
      rankedFactIds.push(hit.object_id)
      if (rankedFactIds.length >= topK) break
    }
  }

  // Fetch every matched fact directly by fact_id via getFactsByIds (zero 60-fact recency cap!)
  const fetched = await fetchActiveFactsByIds(deps, tenantId, namespace, rankedFactIds, nowIso)
  const selected: FactVersionRecord[] = [...fetched]
  if (selected.length < topK) {
    const recentActive = await deps.storage.listFacts({
      tenant_id: tenantId,
      namespaces: [namespace],
      activeOnly: true,
      recorded_time_cutoff: nowIso,
      limit: topK * 2,
    })
    for (const fact of recentActive) {
      if (selected.length >= topK) break
      if (!seen.has(fact.fact_id)) {
        seen.add(fact.fact_id)
        selected.push(fact)
      }
    }
  }
  return selected
}

interface ReconciledCandidatePlan {
  readonly operations: readonly ParsedRetainOp[]
  readonly vectors: readonly (readonly number[] | undefined)[]
  readonly extraInvalidateFactIds: readonly string[]
  readonly extraTargetFacts: ReadonlyMap<string, FactVersionRecord>
  readonly modelRunIds: readonly string[]
}

async function reconcileExtractedCandidatesMem0Style(
  deps: RetainDeps,
  tenantId: string,
  namespace: QualifiedNamespace,
  obsIds: readonly string[],
  candidates: readonly ParsedRetainOp[],
  candidateVectors: readonly (readonly number[] | undefined)[],
  existingKnownById: ReadonlyMap<string, FactVersionRecord>,
  nowIso: string,
): Promise<ReconciledCandidatePlan> {
  if (candidates.length === 0) {
    return {
      operations: [],
      vectors: [],
      extraInvalidateFactIds: [],
      extraTargetFacts: existingKnownById,
      modelRunIds: [],
    }
  }

  // Check if any candidate is an untargeted ADD that could contradict/update an older active fact
  const untargetedIndices: number[] = []
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i]
    if (c !== undefined && (c.op === 'ADD' || c.target_fact_id === null)) {
      untargetedIndices.push(i)
    }
  }
  if (untargetedIndices.length === 0) {
    return {
      operations: candidates,
      vectors: candidateVectors,
      extraInvalidateFactIds: [],
      extraTargetFacts: existingKnownById,
      modelRunIds: [],
    }
  }

  // Step 2 (Mem0/Graphiti targeted per-fact & per-entity active search — zero LLM calls!)
  const perCandidateMatches = await Promise.all(
    untargetedIndices.map(async (idx): Promise<readonly string[]> => {
      const cand = candidates[idx]
      if (cand === undefined) return []
      const vec = candidateVectors[idx]
      const entityQuery = cand.subject_id.trim()
      const hasDistinctEntity = entityQuery.length > 0 && entityQuery.toLowerCase() !== 'general'
      const [stmtBm25, entityBm25, stmtDense] = await Promise.all([
        deps.storage.searchBm25({
          tenant_id: tenantId,
          namespaces: [namespace],
          query: `${cand.subject_id} ${cand.predicate} ${cand.statement}`.slice(0, 400),
          valid_time: { relation: 'any' },
          recorded_time_cutoff: nowIso,
          limit: 6,
          activeOnly: true,
        }).catch(() => []),
        !hasDistinctEntity
          ? Promise.resolve([])
          : deps.storage.searchBm25({
            tenant_id: tenantId,
            namespaces: [namespace],
            query: entityQuery,
            valid_time: { relation: 'any' },
            recorded_time_cutoff: nowIso,
            limit: 6,
            activeOnly: true,
          }).catch(() => []),
        vec === undefined
          ? Promise.resolve([])
          : deps.storage.searchDense({
            tenant_id: tenantId,
            namespaces: [namespace],
            query_vector: vec,
            embedding_space_id: deps.config.runtime.embedding_space_id,
            valid_time: { relation: 'any' },
            recorded_time_cutoff: nowIso,
            limit: 6,
            activeOnly: true,
          }).catch(() => []),
      ])
      const ids: string[] = []
      const localSeen = new Set<string>()
      const maxHitLen = Math.max(entityBm25.length, stmtBm25.length, stmtDense.length)
      for (let h = 0; h < maxHitLen && ids.length < 8; h += 1) {
        for (const hit of [entityBm25[h], stmtBm25[h], stmtDense[h]]) {
          if (hit === undefined || hit.object_kind !== 'fact' || localSeen.has(hit.object_id)) continue
          localSeen.add(hit.object_id)
          ids.push(hit.object_id)
          if (ids.length >= 8) break
        }
      }
      return ids
    }),
  )

  const matchedIdsCap = Math.max(60, untargetedIndices.length * 6)
  const allMatchedIds: string[] = []
  const matchedIdSet = new Set<string>()
  for (const idList of perCandidateMatches) {
    for (const fid of idList) {
      if (matchedIdSet.has(fid)) continue
      matchedIdSet.add(fid)
      allMatchedIds.push(fid)
      if (allMatchedIds.length >= matchedIdsCap) break
    }
    if (allMatchedIds.length >= matchedIdsCap) break
  }

  // Fast path: ZERO matching active facts in storage -> commit all extracted facts directly as ADD (0 extra LLM calls!)
  if (allMatchedIds.length === 0) {
    return {
      operations: candidates,
      vectors: candidateVectors,
      extraInvalidateFactIds: [],
      extraTargetFacts: existingKnownById,
      modelRunIds: [],
    }
  }

  // Load ALL matched active facts directly by ID via getFactsByIds (ZERO 60-fact recency cap!)
  const matchedActiveFacts = await fetchActiveFactsByIds(deps, tenantId, namespace, allMatchedIds, nowIso)
  if (matchedActiveFacts.length === 0) {
    return {
      operations: candidates,
      vectors: candidateVectors,
      extraInvalidateFactIds: [],
      extraTargetFacts: existingKnownById,
      modelRunIds: [],
    }
  }

  const mergedTargetMap = new Map<string, FactVersionRecord>(existingKnownById)
  for (const fact of matchedActiveFacts) {
    mergedTargetMap.set(fact.fact_id, fact)
  }

  // Step 3: ONE batched structured LLM reconcile_facts call mapping untargeted candidates -> ADD/UPDATE/EXTENDS/INVALIDATE/NOOP
  const prompt = buildReconcileFactsPrompt(
    JSON.stringify({
      candidates: untargetedIndices.map((origIdx) => {
        const c = candidates[origIdx]
        return {
          candidate_index: origIdx,
          subject_id: c?.subject_id ?? 'general',
          predicate: c?.predicate ?? 'stated',
          value: c?.value ?? '',
          statement: c?.statement ?? '',
          memory_kind: c?.memory_kind ?? 'fact',
          valid_from: c?.valid_from ?? null,
        }
      }),
      existing_facts: matchedActiveFacts.map(f => ({
        fact_id: f.fact_id,
        subject_id: f.subject_id,
        predicate: f.predicate,
        value: f.value,
        statement: f.statement,
        valid_from: f.valid_from,
        memory_kind: f.memory_kind ?? f.category,
      })),
    }),
  )

  try {
    const generated = await deps.models.generateJson<unknown>({
      role: 'writer_llm',
      task_type: 'reconcile_facts',
      prompt_version: PROMPT_VERSIONS.reconcile_facts,
      schema_version: 'reconcile_facts.v3',
      system: prompt.system,
      user: prompt.user,
      input_source_ids: obsIds,
      max_output_tokens: deps.config.runtime.retain_max_output_tokens,
      deadline_ms: deps.config.runtime.llm_deadline_ms,
    })
    await deps.storage.recordModelRun({ ...generated.model_run, tenant_id: tenantId })

    if (!isPlainRecord(generated.data) || !Array.isArray(generated.data['decisions'])) {
      return {
        operations: candidates,
        vectors: candidateVectors,
        extraInvalidateFactIds: [],
        extraTargetFacts: mergedTargetMap,
        modelRunIds: [generated.model_run.run_id],
      }
    }

    const decisionByIdx = new Map<
      number,
      {
        readonly op: ParsedRetainOp['op']
        readonly target_fact_id: string | null
        readonly additional_invalidate_fact_ids: readonly string[]
      }
    >()
    for (const raw of generated.data['decisions']) {
      if (!isPlainRecord(raw)) continue
      const idx = raw['candidate_index']
      if (typeof idx !== 'number' || !Number.isInteger(idx)) continue
      const op = parseRetainOp(raw['op'])
      if (op === null) continue
      const targetId = typeof raw['target_fact_id'] === 'string' && mergedTargetMap.has(raw['target_fact_id'].trim())
        ? raw['target_fact_id'].trim()
        : null
      const extraInv = Array.isArray(raw['additional_invalidate_fact_ids'])
        ? raw['additional_invalidate_fact_ids'].filter(
          (id): id is string => typeof id === 'string' && mergedTargetMap.has(id.trim()),
        ).map(id => id.trim())
        : []
      decisionByIdx.set(idx, { op, target_fact_id: targetId, additional_invalidate_fact_ids: extraInv })
    }

    const reconciledOps: ParsedRetainOp[] = []
    const reconciledVecs: (readonly number[] | undefined)[] = []
    const extraInvalidateFactIds: string[] = []
    const targetedPrimarySet = new Set<string>()

    for (let i = 0; i < candidates.length; i += 1) {
      const orig = candidates[i]
      if (orig === undefined) continue
      const dec = decisionByIdx.get(i)
      if (dec === undefined) {
        reconciledOps.push(orig)
        reconciledVecs.push(candidateVectors[i])
        continue
      }
      if (dec.op === 'NOOP') {
        continue
      }
      if ((dec.op === 'UPDATE' || dec.op === 'EXTENDS' || dec.op === 'INVALIDATE') && dec.target_fact_id !== null) {
        targetedPrimarySet.add(dec.target_fact_id)
        reconciledOps.push({
          ...orig,
          op: dec.op,
          target_fact_id: dec.target_fact_id,
        })
        reconciledVecs.push(candidateVectors[i])
        for (const extraId of dec.additional_invalidate_fact_ids) {
          if (extraId !== dec.target_fact_id) extraInvalidateFactIds.push(extraId)
        }
      } else if (dec.op === 'ADD') {
        reconciledOps.push({ ...orig, op: 'ADD', target_fact_id: null })
        reconciledVecs.push(candidateVectors[i])
      }
    }

    const dedupExtraInvalidate = [...new Set(extraInvalidateFactIds)].filter(id => !targetedPrimarySet.has(id))
    return {
      operations: reconciledOps,
      vectors: reconciledVecs,
      extraInvalidateFactIds: dedupExtraInvalidate,
      extraTargetFacts: mergedTargetMap,
      modelRunIds: [generated.model_run.run_id],
    }
  } catch (err: unknown) {
    // V3-P0-B: NEVER swallow 429 / quota / 5xx / network / timeout / auth / LLM_NOT_CONFIGURED!
    if (!isRecoverableStructuredOutputError(err)) throw err
    deps.telemetry.incrementCounter('memory_v3_reconcile_truncation_skipped_total', 1, { namespace })
    return {
      operations: candidates,
      vectors: candidateVectors,
      extraInvalidateFactIds: [],
      extraTargetFacts: mergedTargetMap,
      modelRunIds: [],
    }
  }
}

/**
 * Commit one coherent multi-turn MemCell window and run ONE batched structured LLM `retain_window` call
 * reconciling extracted atomic memories and entity relations (`ADD | UPDATE | EXTENDS | INVALIDATE | NOOP`).
 * Requires a configured LLM (`LLM_NOT_CONFIGURED` fails loudly if absent).
 * @param deps - storage, models, validated v3 config, telemetry, buffer, and clock.
 * @param principal - server-authenticated principal.
 * @param namespace - authorized target namespace.
 * @param observations - ordered contiguous observations belonging to one session window.
 * @returns committed MemCell, reconciled facts, invalidated IDs, graph edge counts, and model run IDs.
 */
export async function retainMemCellWindow(
  deps: RetainDeps,
  principal: PrincipalContext,
  namespace: QualifiedNamespace,
  observations: readonly ObservationRecord[],
): Promise<FlushSessionResult> {
  const scope = authorizeNamespace(principal, namespace, 'write')
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()
  const firstObs = observations[0]
  const lastObs = observations.at(-1)
  if (firstObs === undefined || lastObs === undefined) {
    return {
      namespace: scope.namespace,
      session_id: '',
      memcells: [],
      added_facts: [],
      updated_facts: [],
      extended_facts: [],
      invalidated_fact_ids: [],
      edges_created: 0,
      edges_invalidated: 0,
      model_run_ids: [],
    }
  }

  return deps.telemetry.trace(
    'memory.v3.retain_window',
    { namespace: scope.namespace, session_id: firstObs.session_id, turns: observations.length },
    async () => {
      const obsById = new Map(observations.map(o => [o.observation_id, o]))
      const obsIds = observations.map(o => o.observation_id)
      const sourceEventIds = observations.map(o => o.source_event_id)
      const dialogueText = formatMemCellDialogueText(observations)
      const timeStart = firstObs.event_time ?? firstObs.received_at
      const timeEnd = lastObs.event_time ?? lastObs.received_at
      const contentHash = sha256Hex(`${scope.tenant_id}|${scope.namespace}|${firstObs.session_id}|${dialogueText}`)

      // 1. Embed MemCell text (best-effort if local dense runtime is warming, never skips LLM retain!)
      let windowVector: readonly number[] | null = null
      let modelFingerprint: string | undefined
      try {
        const emb = await deps.models.embed({
          texts: [dialogueText],
          role: 'document',
          embedding_space_id: deps.config.runtime.embedding_space_id,
          deadline_ms: deps.config.runtime.rerank_deadline_ms,
        })
        const firstVec = emb.vectors[0]
        if (firstVec !== undefined) {
          windowVector = validateAndNormalizeEmbedding(firstVec, deps.config.runtime.embedding_dim)
          modelFingerprint = `${emb.model_id}@${emb.model_revision}`
        }
      } catch {
        deps.telemetry.incrementCounter('memory_embedding_degraded_total', 1, { stage: 'retain_memcell' })
      }

      // 2. Persist verbatim MemCell with BM25 + dense vector
      const candidateMemCell: MemCellRecord = {
        memcell_id: `mc_${randomUUID().replaceAll('-', '').slice(0, 20)}`,
        tenant_id: scope.tenant_id,
        namespace: scope.namespace,
        session_id: firstObs.session_id,
        seq_start: firstObs.sequence,
        seq_end: lastObs.sequence,
        observation_ids: obsIds,
        source_event_ids: sourceEventIds,
        time_start: timeStart,
        time_end: timeEnd,
        text: dialogueText,
        content_hash: contentHash,
        retention_status: 'active',
        embedding_space_id: deps.config.runtime.embedding_space_id,
        ...(windowVector === null ? {} : { embedding_vector: windowVector }),
        ...(modelFingerprint === undefined ? {} : { embedding_model_fingerprint: modelFingerprint }),
        created_at: nowIso,
      }

      let committedMemCell = candidateMemCell
      let memcellDedupHit = false
      if (deps.storage.commitMemCell !== undefined) {
        const mcRes = await deps.storage.commitMemCell(candidateMemCell)
        committedMemCell = mcRes.memcell
        memcellDedupHit = mcRes.dedup_hit
        if (
          !memcellDedupHit
          && windowVector !== null
          && modelFingerprint !== undefined
          && deps.storage.upsertMemCellEmbeddings !== undefined
        ) {
          await deps.storage.upsertMemCellEmbeddings({
            tenant_id: scope.tenant_id,
            namespace: scope.namespace,
            embedding_space_id: deps.config.runtime.embedding_space_id,
            model_fingerprint: modelFingerprint,
            embeddings: [{ memcell_id: committedMemCell.memcell_id, vector: windowVector }],
          })
        }
      }
      if (memcellDedupHit) {
        deps.buffer.markRetained(obsIds)
        return {
          namespace: scope.namespace,
          session_id: firstObs.session_id,
          memcells: [committedMemCell],
          added_facts: [],
          updated_facts: [],
          extended_facts: [],
          invalidated_fact_ids: [],
          edges_created: 0,
          edges_invalidated: 0,
          model_run_ids: [],
        }
      }

      // 3. Retrieve top-K active related facts for direct ADD/UPDATE/EXTENDS/INVALIDATE reconciliation
      const relatedFacts = await fetchRelatedActiveFactsForWindow(
        deps,
        scope.tenant_id,
        scope.namespace,
        dialogueText,
        windowVector,
        nowIso,
      )
      const relatedById = new Map(relatedFacts.map(f => [f.fact_id, f]))

      // 4. ONE batched structured LLM call per MemCell with split recovery on OUTPUT_TRUNCATED
      // (HARD MANDATE: ALWAYS propagates LLM_NOT_CONFIGURED and auth errors!)
      const extracted = await runRetainWindowExtraction(
        deps,
        scope.tenant_id,
        scope.namespace,
        firstObs.session_id,
        observations,
        relatedFacts,
      )
      const { operations: extractedOps, relations, modelRunIds: extractRunIds } = extracted
      deps.buffer.markRetained(obsIds)

      // 5. Batch-embed all extracted candidate statements in one local call
      const statementsToEmbed = extractedOps.map(op => op.statement)
      let rawFactVectors: readonly (readonly number[] | undefined)[] = []
      if (statementsToEmbed.length > 0) {
        try {
          const embRes = await deps.models.embed({
            texts: statementsToEmbed,
            role: 'document',
            embedding_space_id: deps.config.runtime.embedding_space_id,
            deadline_ms: deps.config.runtime.rerank_deadline_ms,
          })
          rawFactVectors = embRes.vectors.map((vec) => {
            try {
              return validateAndNormalizeEmbedding(vec, deps.config.runtime.embedding_dim)
            } catch {
              return undefined
            }
          })
        } catch {
          rawFactVectors = []
        }
      }

      // 5b. Mem0/Graphiti targeted per-fact & per-entity conflict reconciliation via getFactsByIds
      const reconciledPlan = await reconcileExtractedCandidatesMem0Style(
        deps,
        scope.tenant_id,
        scope.namespace,
        obsIds,
        extractedOps,
        rawFactVectors,
        relatedById,
        nowIso,
      )
      const operations = reconciledPlan.operations
      const factVectors = reconciledPlan.vectors
      const targetFactsById = reconciledPlan.extraTargetFacts
      const modelRunIds = [...extractRunIds, ...reconciledPlan.modelRunIds]
      const primaryModelRunId = modelRunIds[0] ?? null

      // 6. Commit reconciled operations transactionally (ADD / UPDATE / EXTENDS / INVALIDATE)
      const scopeState = await deps.storage.getScopeState(scope.tenant_id, scope.namespace)
      const addedFacts: FactVersionRecord[] = []
      const updatedFacts: FactVersionRecord[] = []
      const extendedFacts: FactVersionRecord[] = []
      const invalidatedFactIds: string[] = []
      let edgesCreated = 0
      let edgesInvalidated = 0

      for (let i = 0; i < operations.length; i += 1) {
        const op = operations[i]
        if (op === undefined) continue
        const sourceRefs = buildSourceRefsFromObservations(op.source_observation_ids, obsById)
        if (sourceRefs.length === 0) continue
        const targetFact = op.target_fact_id !== null ? targetFactsById.get(op.target_fact_id) : undefined
        const effectiveValidFrom = resolveValidIsoOrFallback(op.valid_from, timeEnd)
        const independentFamilies = [
          ...new Set(sourceRefs.map(r => r.evidence_family_id ?? r.original_source_id ?? r.observation_id)),
        ].sort()
        const factVec = factVectors[i]

        if (op.op === 'INVALIDATE') {
          if (targetFact === undefined) continue
          const slotKey = targetFact.slot_key
          const propKey = targetFact.proposition_key
          const action: ProposedKnowledgeAction = {
            kind: 'invalidate',
            target_fact_id: targetFact.fact_id,
            expected_target_revision: targetFact.revision,
            proposition: {
              subject_id: targetFact.subject_id,
              predicate: targetFact.predicate,
              value: targetFact.value,
              statement: targetFact.statement,
              polarity: targetFact.polarity,
              modality: targetFact.modality,
              qualifiers: targetFact.qualifiers,
              category: targetFact.category,
              cardinality: targetFact.cardinality,
              epistemic_kind: targetFact.epistemic_kind,
            },
            relation_to_prior: 'contradicts',
            valid_from: effectiveValidFrom,
            valid_to: effectiveValidFrom,
            time_precision: 'instant',
            time_basis: 'event_timestamp',
            source_refs: sourceRefs,
            reason_code: 'correction',
            brief_justification: 'LLM retain_window invalidated prior fact',
            uncertainty: 'low',
          }
          try {
            await deps.storage.commitConsolidation({
              tenant_id: scope.tenant_id,
              namespace: scope.namespace,
              episode_id: null,
              pipeline_version: deps.config.pipeline_version,
              expected_scope_epoch: scopeState.deletion_epoch,
              source_observation_ids: op.source_observation_ids,
              actions: [{
                action,
                slot_key: slotKey,
                proposition_key: propKey,
                independent_families: independentFamilies,
                model_run_id: primaryModelRunId,
              }],
              now_iso: nowIso,
            })
            invalidatedFactIds.push(targetFact.fact_id)
            if (deps.storage.invalidateGraphEdges !== undefined) {
              edgesInvalidated += await deps.storage.invalidateGraphEdges({
                tenant_id: scope.tenant_id,
                namespace: scope.namespace,
                source_id: targetFact.subject_id,
                valid_to: effectiveValidFrom,
                now_iso: nowIso,
              })
            }
          } catch {
            // Concurrent revision conflict on stale target skips cleanly without aborting remaining facts.
          }
          continue
        }

        const isUpdate = op.op === 'UPDATE' && targetFact !== undefined
        const isExtends = op.op === 'EXTENDS' && targetFact !== undefined
        const resolvedSubject = isUpdate ? targetFact.subject_id : op.subject_id
        const resolvedPredicate = isUpdate ? targetFact.predicate : op.predicate
        const slotKey = isUpdate
          ? targetFact.slot_key
          : computeSlotKey(scope.tenant_id, scope.namespace, resolvedSubject, resolvedPredicate, {})
        const propKey = computePropositionKey(slotKey, op.value, 'positive', op.memory_kind)
        const epistemicKind = op.memory_kind === 'constraint'
          ? 'declared_policy'
          : op.memory_kind === 'experience'
            ? 'observed_fact'
            : 'reported_fact'
        const relationKind: MemoryRelationKind | undefined = isUpdate
          ? 'updates'
          : isExtends
            ? 'extends'
            : undefined

        const action: ProposedKnowledgeAction = {
          kind: isUpdate ? 'update' : 'new',
          target_fact_id: isUpdate ? targetFact.fact_id : null,
          ...(isUpdate ? { expected_target_revision: targetFact.revision } : {}),
          proposition: {
            subject_id: resolvedSubject,
            predicate: resolvedPredicate,
            value: op.value,
            statement: op.statement,
            polarity: 'positive',
            modality: op.memory_kind,
            qualifiers: {},
            category: op.memory_kind,
            cardinality: isUpdate ? 'single' : 'multiple',
            epistemic_kind: epistemicKind,
          },
          relation_to_prior: isUpdate ? 'temporally_supersedes' : isExtends ? 'refines' : 'independent',
          valid_from: effectiveValidFrom,
          valid_to: null,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: sourceRefs,
          reason_code: isUpdate ? 'state_change' : 'new_evidence',
          ...(isUpdate ? { change_type: 'supersedes' as const } : {}),
          brief_justification: `LLM retain_window ${op.op}`,
          uncertainty: 'low',
          mandatory_constraint: op.mandatory_constraint,
        }

        try {
          const committedRows = await deps.storage.commitConsolidation({
            tenant_id: scope.tenant_id,
            namespace: scope.namespace,
            episode_id: null,
            pipeline_version: deps.config.pipeline_version,
            expected_scope_epoch: scopeState.deletion_epoch,
            source_observation_ids: op.source_observation_ids,
            actions: [{
              action,
              slot_key: slotKey,
              proposition_key: propKey,
              independent_families: independentFamilies,
              embedding_space_id: factVec === undefined ? null : deps.config.runtime.embedding_space_id,
              ...(factVec === undefined ? {} : { embedding_vector: factVec }),
              model_run_id: primaryModelRunId,
              source_memcell_id: committedMemCell.memcell_id,
              memory_kind: op.memory_kind,
              ...(relationKind === undefined ? {} : { relation_kind: relationKind }),
            }],
            now_iso: nowIso,
          })

          for (const row of committedRows) {
            const enriched: FactVersionRecord = {
              ...row,
              ...(relationKind === undefined ? {} : { relation_kind: relationKind }),
              is_latest: true,
              source_memcell_id: committedMemCell.memcell_id,
              memory_kind: op.memory_kind,
            }
            if (isUpdate) {
              updatedFacts.push(enriched)
              if (deps.storage.invalidateGraphEdges !== undefined) {
                const subjectsToInvalidate = new Set([targetFact.subject_id, op.subject_id])
                for (const subj of subjectsToInvalidate) {
                  edgesInvalidated += await deps.storage.invalidateGraphEdges({
                    tenant_id: scope.tenant_id,
                    namespace: scope.namespace,
                    source_id: subj,
                    valid_to: effectiveValidFrom,
                    now_iso: nowIso,
                  })
                }
              }
              const updateEdge: GraphRelationEdge = {
                edge_id: `edge_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
                tenant_id: scope.tenant_id,
                namespace: scope.namespace,
                source_id: row.fact_id,
                target_id: targetFact.fact_id,
                relation: 'updates',
                valid_from: effectiveValidFrom,
                valid_to: null,
                recorded_from: nowIso,
                recorded_to: null,
                epistemic_status: 'supported',
                retention_status: 'active',
                source_refs: sourceRefs,
                weight: 1,
              }
              await deps.storage.saveGraphEdge(updateEdge)
              edgesCreated += 1
            } else if (isExtends) {
              extendedFacts.push(enriched)
              const extEdge: GraphRelationEdge = {
                edge_id: `edge_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
                tenant_id: scope.tenant_id,
                namespace: scope.namespace,
                source_id: row.fact_id,
                target_id: targetFact.fact_id,
                relation: 'extends',
                valid_from: effectiveValidFrom,
                valid_to: null,
                recorded_from: nowIso,
                recorded_to: null,
                epistemic_status: 'supported',
                retention_status: 'active',
                source_refs: sourceRefs,
                weight: 1,
              }
              await deps.storage.saveGraphEdge(extEdge)
              edgesCreated += 1
            } else {
              addedFacts.push(enriched)
            }
          }
        } catch {
          // Skip duplicate/conflicting slot gracefully without losing sibling facts in the window.
        }
      }

      // 6b. Commit any additional_invalidate_fact_ids emitted by reconcile_facts
      for (const extraInvId of reconciledPlan.extraInvalidateFactIds) {
        const extraTarget = targetFactsById.get(extraInvId)
        if (extraTarget === undefined) continue
        const fallbackRefs = buildSourceRefsFromObservations(obsIds, obsById)
        if (fallbackRefs.length === 0) continue
        const invAction: ProposedKnowledgeAction = {
          kind: 'invalidate',
          target_fact_id: extraTarget.fact_id,
          expected_target_revision: extraTarget.revision,
          proposition: {
            subject_id: extraTarget.subject_id,
            predicate: extraTarget.predicate,
            value: extraTarget.value,
            statement: extraTarget.statement,
            polarity: extraTarget.polarity,
            modality: extraTarget.modality,
            qualifiers: extraTarget.qualifiers,
            category: extraTarget.category,
            cardinality: extraTarget.cardinality,
            epistemic_kind: extraTarget.epistemic_kind,
          },
          relation_to_prior: 'contradicts',
          valid_from: timeEnd,
          valid_to: timeEnd,
          time_precision: 'instant',
          time_basis: 'event_timestamp',
          source_refs: fallbackRefs,
          reason_code: 'correction',
          brief_justification: 'LLM reconcile_facts invalidated conflicting active fact',
          uncertainty: 'low',
        }
        try {
          await deps.storage.commitConsolidation({
            tenant_id: scope.tenant_id,
            namespace: scope.namespace,
            episode_id: null,
            pipeline_version: deps.config.pipeline_version,
            expected_scope_epoch: scopeState.deletion_epoch,
            source_observation_ids: obsIds,
            actions: [{
              action: invAction,
              slot_key: extraTarget.slot_key,
              proposition_key: extraTarget.proposition_key,
              independent_families: [...new Set(fallbackRefs.map(r => r.evidence_family_id ?? r.observation_id))].sort(),
              model_run_id: primaryModelRunId,
            }],
            now_iso: nowIso,
          })
          invalidatedFactIds.push(extraTarget.fact_id)
          if (deps.storage.invalidateGraphEdges !== undefined) {
            edgesInvalidated += await deps.storage.invalidateGraphEdges({
              tenant_id: scope.tenant_id,
              namespace: scope.namespace,
              source_id: extraTarget.subject_id,
              valid_to: timeEnd,
              now_iso: nowIso,
            })
          }
        } catch {
          // Concurrent revision conflict skips cleanly without aborting remaining facts.
        }
      }

      // 7. Persist extracted structured entity relations with Graphiti Edge Invalidation
      for (const rel of relations) {
        const relValidFrom = resolveValidIsoOrFallback(rel.valid_from, timeEnd)
        const relSourceRefs = buildSourceRefsFromObservations(rel.source_observation_ids, obsById)
        if (rel.supersedes_existing && deps.storage.invalidateGraphEdges !== undefined) {
          edgesInvalidated += await deps.storage.invalidateGraphEdges({
            tenant_id: scope.tenant_id,
            namespace: scope.namespace,
            source_id: rel.subject,
            valid_to: relValidFrom,
            now_iso: nowIso,
          })
        }
        const edge: GraphRelationEdge = {
          edge_id: `edge_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
          tenant_id: scope.tenant_id,
          namespace: scope.namespace,
          source_id: rel.subject,
          target_id: rel.object,
          relation: 'related_to',
          valid_from: relValidFrom,
          valid_to: null,
          recorded_from: nowIso,
          recorded_to: null,
          epistemic_status: 'supported',
          retention_status: 'active',
          source_refs: relSourceRefs,
          weight: 1,
        }
        await deps.storage.saveGraphEdge(edge)
        edgesCreated += 1
      }

      // 8. Mark any Mental Models citing updated/invalidated facts or observations as dirty
      const changedFactIds = [
        ...addedFacts.map(f => f.fact_id),
        ...updatedFacts.map(f => f.fact_id),
        ...extendedFacts.map(f => f.fact_id),
        ...invalidatedFactIds,
      ]
      if (deps.storage.markMentalModelsDirtyForSources !== undefined && (changedFactIds.length > 0 || obsIds.length > 0)) {
        await deps.storage.markMentalModelsDirtyForSources({
          tenant_id: scope.tenant_id,
          namespace: scope.namespace,
          fact_ids: changedFactIds,
          memcell_ids: [committedMemCell.memcell_id],
          observation_ids: obsIds,
        })
      }
      deps.buffer.recordNewFacts(
        scope.tenant_id,
        scope.namespace,
        addedFacts.length + updatedFacts.length + extendedFacts.length,
      )

      deps.telemetry.incrementCounter('memory_v3_retain_windows_total', 1, {
        namespace: scope.namespace,
      })

      return {
        namespace: scope.namespace,
        session_id: firstObs.session_id,
        memcells: [committedMemCell],
        added_facts: addedFacts,
        updated_facts: updatedFacts,
        extended_facts: extendedFacts,
        invalidated_fact_ids: invalidatedFactIds,
        edges_created: edgesCreated,
        edges_invalidated: edgesInvalidated,
        model_run_ids: modelRunIds,
      }
    },
  )
}

/**
 * Ingest one observation atomically into durable storage, update Working State, buffer it in its
 * session's contiguous MemCell window, and automatically flush when the window reaches
 * `config.retain.window_target_tokens` or on an explicit user directive.
 * @param deps - retain dependencies.
 * @param principal - server-authenticated principal.
 * @param request - incoming observation payload.
 * @returns durable {@link IngestReceipt} with committed sequence and watermarks.
 */
export async function ingestObservation(
  deps: RetainDeps,
  principal: PrincipalContext,
  request: IngestObservationRequest,
): Promise<IngestReceipt> {
  return deps.telemetry.trace(
    'memory.v3.ingest',
    { namespace: request.namespace, session_id: request.session_id },
    async () => {
      const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
      if (
        request.session_id.trim().length === 0
        || request.source_id.trim().length === 0
        || request.source_event_id.trim().length === 0
      ) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: 'session_id, source_id, and source_event_id must be non-empty strings',
        })
      }
      const hasContent = request.content !== undefined && request.content !== null
      const hasObjectUri = request.object_uri !== undefined && request.object_uri !== null
      if (!hasContent && !hasObjectUri) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: 'Observation must provide either content or object_uri',
        })
      }
      const maxBytes = deps.config.retain.max_observation_bytes
      if (request.content != null && Buffer.byteLength(request.content, 'utf8') > maxBytes) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: `Observation text content exceeds ${String(maxBytes)} byte single-event limit`,
        })
      }

      const nowIso = (deps.now ?? (() => new Date()))().toISOString()
      const canonicalContent = request.content == null ? null : canonicalizeObservationContent(request.content)
      const contentSha256 = sha256Hex(canonicalContent ?? `object_uri:${request.object_uri ?? ''}`)
      const dedupKey = computeDedupKey(scope.tenant_id, request.source_id, request.source_event_id)
      const normalizedTime = normalizeUtcTimestamp(request.event_time, {
        time_precision: request.time_precision,
        time_basis: request.time_basis,
        time_quality: request.time_quality,
        original_expression: request.original_time_expression,
      })

      const sourceKind = classifySourceKind(request)
      const explicitInstruction = request.speaker_role === 'user' && sourceKind === 'direct_statement'
        ? request.explicit_instruction
        : undefined
      const observationId = `obs_${randomUUID().replaceAll('-', '').slice(0, 20)}`
      const originalSourceId = request.original_source_id ?? `${request.source_id}:${request.source_event_id}`
      const evidenceFamilyId = request.evidence_family_id ?? originalSourceId

      const observation: ObservationRecord = {
        schema_version: 'observation.v1',
        observation_id: observationId,
        tenant_id: scope.tenant_id,
        owner_id: principal.principal_id,
        namespace: scope.namespace,
        session_id: request.session_id,
        sequence: 0,
        source_id: request.source_id,
        source_event_id: request.source_event_id,
        dedup_key: dedupKey,
        event_time: normalizedTime.utc_iso,
        received_at: nowIso,
        time_precision: normalizedTime.time_precision,
        time_basis: normalizedTime.time_basis,
        time_quality: normalizedTime.time_quality,
        ...(normalizedTime.original_expression === undefined
          ? {}
          : { original_time_expression: normalizedTime.original_expression }),
        speaker_id: request.speaker_id,
        speaker_role: request.speaker_role,
        source_kind: sourceKind,
        modality: request.modality ?? 'text',
        content: canonicalContent,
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
        metadata: {
          ...(request.metadata ?? {}),
          ...(explicitInstruction === undefined ? {} : { explicit_instruction: explicitInstruction }),
        },
      }

      const prevWorkingState = await deps.storage.getWorkingState(scope.tenant_id, scope.namespace, request.session_id)
      const nextWorkingState = deriveUpdatedWorkingState(prevWorkingState, observation, nowIso, {
        max_recent: deps.config.retain.working_state_max_recent,
        max_constraints: deps.config.retain.working_state_max_constraints,
        max_pending: deps.config.retain.working_state_max_pending,
        max_unresolved: deps.config.retain.working_state_max_unresolved,
      })

      const committed = await deps.storage.commitObservation({
        observation,
        working_state: nextWorkingState,
        enqueue_segmentation_job: false,
        fast_path_instruction: explicitInstruction,
      })

      if (!committed.dedup_hit) {
        const buffered = deps.buffer.push(committed.observation)
        const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
        const bufferedTokens = countTokens(formatMemCellDialogueText(buffered))
        if (
          bufferedTokens >= deps.config.retain.window_target_tokens
          || explicitInstruction === 'remember'
          || explicitInstruction === 'correct'
        ) {
          await flushSessionMemCells(deps, principal, {
            tenant_id: scope.tenant_id,
            namespace: scope.namespace,
            session_id: request.session_id,
          })
        }
      }

      deps.telemetry.incrementCounter('memory_observations_ingested_total', 1, {
        source_kind: sourceKind,
        dedup_hit: committed.dedup_hit,
      })

      return {
        observation_id: committed.observation.observation_id,
        dedup_hit: committed.dedup_hit,
        write_action: explicitInstruction === 'remember' || explicitInstruction === 'correct' ? 'propose_fact' : 'encode_episode',
        sequence: committed.observation.sequence,
        watermarks: committed.watermarks,
        segmentation_job_id: committed.segmentation_job_id,
        fast_path_job_id: committed.fast_path_job_id,
        ...(explicitInstruction !== undefined ? { fast_path_converged: committed.dedup_hit } : {}),
        working_state_version: committed.working_state_version,
        accepted_at: committed.observation.received_at,
      }
    },
  )
}

/**
 * Execute ordered batch ingestion (`POST /v1/observations:batch`) with per-item partial-failure accounting.
 * @param deps - retain dependencies.
 * @param principal - server-authenticated principal.
 * @param batch - ordered batch payload.
 * @returns per-item ingestion summary and latest namespace watermarks.
 */
export async function ingestObservationBatch(
  deps: RetainDeps,
  principal: PrincipalContext,
  batch: BatchIngestRequest,
): Promise<BatchIngestReceipt> {
  if (batch.items.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Batch ingestion requires at least one observation item',
    })
  }
  const results: BatchIngestItemResult[] = []
  const watermarkByNs = new Map<string, WatermarkSnapshot>()
  let succeeded = 0
  let duplicates = 0
  let failed = 0

  for (let i = 0; i < batch.items.length; i += 1) {
    const item = batch.items[i]
    if (item === undefined) continue
    try {
      const receipt = await ingestObservation(deps, principal, {
        ...item,
        source_id: item.source_id || batch.source_id,
      })
      watermarkByNs.set(receipt.watermarks.namespace, receipt.watermarks)
      if (receipt.dedup_hit) {
        duplicates += 1
        results.push({ index: i, source_event_id: item.source_event_id, status: 'duplicate', receipt })
      } else {
        succeeded += 1
        results.push({ index: i, source_event_id: item.source_event_id, status: 'ok', receipt })
      }
    } catch (error: unknown) {
      if (error instanceof MemoryPipelineError && error.code === 'LLM_NOT_CONFIGURED') {
        throw error
      }
      failed += 1
      const pe = error instanceof MemoryPipelineError
        ? error
        : new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: String(error) })
      results.push({
        index: i,
        source_event_id: item.source_event_id,
        status: pe.code === 'IDEMPOTENCY_CONTENT_CONFLICT' ? 'conflict' : 'error',
        error: { code: pe.code, message: pe.message },
      })
    }
  }

  return {
    import_id: batch.import_id,
    total: batch.items.length,
    succeeded,
    duplicates,
    failed,
    results,
    watermarks: [...watermarkByNs.values()],
  }
}

/**
 * Flush all pending contiguous observations for a session into coherent MemCells and run batched LLM Retain.
 * Preserves chronological window order within the session so later turns cleanly `UPDATE` earlier facts.
 * @param deps - retain dependencies.
 * @param principal - server-authenticated principal.
 * @param input - target namespace, session_id, and optional tenant_id.
 * @returns aggregated MemCells, committed facts, invalidated fact IDs, edge counts, and model run IDs.
 */
export async function flushSessionMemCells(
  deps: RetainDeps,
  principal: PrincipalContext,
  input: {
    readonly tenant_id?: string | undefined
    readonly namespace: QualifiedNamespace
    readonly session_id: string
  },
): Promise<FlushSessionResult> {
  const scope = authorizeNamespace(principal, input.namespace, 'write', input.tenant_id)
  let pending = deps.buffer.drain(scope.tenant_id, scope.namespace, input.session_id)

  if (pending.length === 0) {
    const stored = await deps.storage.listSessionObservations(
      scope.tenant_id,
      scope.namespace,
      input.session_id,
      1,
      5000,
    )
    pending = stored.filter(o => !deps.buffer.isRetained(o.observation_id))
  }

  const countTokens = (text: string): number => deps.models.countTokens?.(text) ?? estimateTokensConservative(text)
  const windows = partitionObservationsIntoMemCellWindows(
    pending,
    deps.config.retain.window_target_tokens,
    deps.config.retain.window_max_tokens,
    countTokens,
  )

  const memcells: MemCellRecord[] = []
  const addedFacts: FactVersionRecord[] = []
  const updatedFacts: FactVersionRecord[] = []
  const extendedFacts: FactVersionRecord[] = []
  const invalidatedFactIds: string[] = []
  let edgesCreated = 0
  let edgesInvalidated = 0
  const modelRunIds: string[] = []

  for (const win of windows) {
    const res = await retainMemCellWindow(deps, principal, scope.namespace, win)
    memcells.push(...res.memcells)
    addedFacts.push(...res.added_facts)
    updatedFacts.push(...res.updated_facts)
    extendedFacts.push(...res.extended_facts)
    invalidatedFactIds.push(...res.invalidated_fact_ids)
    edgesCreated += res.edges_created
    edgesInvalidated += res.edges_invalidated
    modelRunIds.push(...res.model_run_ids)
  }

  return {
    namespace: scope.namespace,
    session_id: input.session_id,
    memcells,
    added_facts: addedFacts,
    updated_facts: updatedFacts,
    extended_facts: extendedFacts,
    invalidated_fact_ids: invalidatedFactIds,
    edges_created: edgesCreated,
    edges_invalidated: edgesInvalidated,
    model_run_ids: modelRunIds,
  }
}

/**
 * Transactional structured fact commit helper (`POST /v1/facts:propose` and `correctMemory`).
 * Enforces hard engineering invariants (ACL, non-empty accessible `source_refs`, bitemporal slot lock,
 * and tombstone barrier) without arithmetic gate rejection.
 * @param deps - storage, models, config, telemetry, and clock.
 * @param principal - server-authenticated principal.
 * @param request - target namespace and proposed knowledge actions.
 * @returns committed bitemporal facts.
 */
export async function proposeStructuredFacts(
  deps: Pick<RetainDeps, 'storage' | 'models' | 'config' | 'telemetry' | 'now'>,
  principal: PrincipalContext,
  request: {
    readonly tenant_id?: string | undefined
    readonly namespace: QualifiedNamespace
    readonly actions: readonly ProposedKnowledgeAction[]
  },
): Promise<ConsolidationResult> {
  const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()
  const scopeState = await deps.storage.getScopeState(scope.tenant_id, scope.namespace)

  const committedFacts: FactVersionRecord[] = []
  let noopCount = 0

  for (const action of request.actions) {
    if (action.kind === 'noop') {
      noopCount += 1
      continue
    }
    const obsIds = action.source_refs.map(r => r.observation_id)
    if (obsIds.length > 0 && await deps.storage.areAnyTombstoned(scope.tenant_id, obsIds)) {
      throw new MemoryPipelineError({
        code: 'SOURCE_REVOKED',
        message: 'Cannot commit fact referencing tombstoned source observation',
      })
    }
    const slotKey = computeSlotKey(
      scope.tenant_id,
      scope.namespace,
      action.proposition.subject_id,
      action.proposition.predicate,
      action.proposition.qualifiers,
    )
    const propKey = computePropositionKey(
      slotKey,
      action.proposition.value,
      action.proposition.polarity,
      action.proposition.modality,
    )
    const independentFamilies = [
      ...new Set(action.source_refs.map(r => r.evidence_family_id ?? r.original_source_id ?? r.observation_id)),
    ].sort()

    let embeddingVector: readonly number[] | undefined
    try {
      const emb = await deps.models.embed({
        texts: [action.proposition.statement],
        role: 'document',
        embedding_space_id: deps.config.runtime.embedding_space_id,
        deadline_ms: deps.config.runtime.rerank_deadline_ms,
      })
      const first = emb.vectors[0]
      if (first !== undefined) {
        embeddingVector = validateAndNormalizeEmbedding(first, deps.config.runtime.embedding_dim)
      }
    } catch {
      embeddingVector = undefined
    }

    const rows = await deps.storage.commitConsolidation({
      tenant_id: scope.tenant_id,
      namespace: scope.namespace,
      episode_id: null,
      pipeline_version: deps.config.pipeline_version,
      expected_scope_epoch: scopeState.deletion_epoch,
      source_observation_ids: obsIds,
      actions: [{
        action,
        slot_key: slotKey,
        proposition_key: propKey,
        independent_families: independentFamilies,
        embedding_space_id: embeddingVector === undefined ? null : deps.config.runtime.embedding_space_id,
        ...(embeddingVector === undefined ? {} : { embedding_vector: embeddingVector }),
        model_run_id: null,
      }],
      now_iso: nowIso,
    })
    committedFacts.push(...rows)
  }

  return {
    episode_id: null,
    protocol: 'inductive',
    prediction: null,
    committed_facts: committedFacts,
    deferred_actions: [],
    rejected_actions: [],
    noop_count: noopCount,
    model_run_ids: [],
  }
}
