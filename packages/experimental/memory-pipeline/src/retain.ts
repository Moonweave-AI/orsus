/**
 * OrsusMem V9 Retain orchestration: literal UAX #29 observation ingestion, synchronous
 * Working State projection, Phase 1 parallel multi-scale extraction, Phase 2 causal sequential
 * state reconciliation, non-blocking Phase 3 consolidation scheduling, and direct structured
 * fact proposals.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/retain
 */

import { randomUUID } from 'node:crypto'
import {
  EmbeddedMemoryError,
  selectSufficientAssertionRefs,
  type RetainWindowSourceReceipt, claimApplicability, sharesClaimApplicability,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import { DEFAULT_PIPELINE_CONFIG } from './config.ts'
import { reflectScope, type ReflectionScan } from './consolidate.ts'
import { resolveObservationDiscourseSpans } from './discourse.ts'
import {
  embedInSelectedSpace,
  pinEmbeddingOperation,
  type EmbeddingDependencies,
} from './embedding-selection.ts'
import { MemoryPipelineError } from './errors.ts'
import {
  loadExtractionDiscourseUnits,
  partitionExtractionWindows,
  runParallelWindowExtraction,
  type ExtractionDiscourseUnit,
  type ExtractionWindowSlice,
} from './extract.ts'
import { buildObservationRecord } from './observation.ts'
import type {
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CompleteMemoryStoragePort,
} from './ports.ts'
import { LOST_TO_QUALIFIER } from './conflicts.ts'
import { reconcileExtractedWindowsSequentially, type ReconcileSessionWindowsResult } from './reconcile.ts'
import type { MemoryTelemetry } from './telemetry.ts'
import type {
  BatchIngestItemResult,
  BatchIngestReceipt,
  BatchIngestRequest,
  ConsolidationResult,
  FactVersionRecord,
  FlushSessionResult,
  IngestObservationRequest,
  IngestReceipt,
  ObservationRecord,
  PipelineConfig,
  PrincipalContext,
  ProposedKnowledgeAction,
  QualifiedNamespace,
  RawPassageRecord,
  RetainCheckpoint,
  RetainDerivationFailure,
  RetainSessionSourceSummary,
  SourceKind,
  SourceRef,
  UnresolvedTransitionWindow,
  WatermarkSnapshot,
  WorkingConstraint,
  WorkingPendingAction,
  WorkingState,
} from './types.ts'
import {
  authorizeNamespace,
  canonicalJson,
  canonicalizeObservationContent,
  codePointLength,
  compareStringsDeterministic,
  computePropositionKey,
  computeSlotKey,
  sha256Hex,
} from './utils.ts'

/**
 * Validate embedding dimensionality and L2-normalize to unit length so cosine/inner-product
 * vector indexes remain strictly comparable across adapters.
 * @param vector - Raw embedding coordinates returned by the model runtime.
 * @param expectedDim - Configured embedding space dimensionality.
 * @returns Unit-length normalized embedding vector.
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
  let scale = 0
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Embedding vector contains non-finite coordinate' })
    }
    scale = Math.max(scale, Math.abs(value))
  }
  if (scale === 0) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Embedding vector has zero norm' })
  }
  const scaled = vector.map(value => value / scale)
  const norm = Math.sqrt(scaled.reduce((sum, value) => sum + value * value, 0))
  return scaled.map(value => value / norm)
}

/**
 * Classify an observation's {@link SourceKind} strictly from structured schema fields.
 * @param request - Incoming observation payload.
 * @returns Classified {@link SourceKind}.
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
 * @param previous - Existing working state or null.
 * @param observation - Newly committed observation.
 * @param nowIso - Current UTC timestamp.
 * @param limits - Structural ring-buffer bounds from `config.retain`.
 * @param textLimits - Maximum retained length of each working-state text field.
 * @returns Updated immutable working state.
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
  textLimits = DEFAULT_PIPELINE_CONFIG.retain,
): WorkingState {
  const prevConstraints = previous?.constraints ?? []
  const prevPending = previous?.pending_actions ?? []
  const prevUnresolved = previous?.unresolved_questions ?? []
  const prevRecent = previous?.recent_observations ?? []

  let activeGoal = previous?.active_goal ?? null
  let activeGoalId = previous?.active_goal_observation_id ?? null
  const nextConstraints: WorkingConstraint[] = [...prevConstraints]
  const nextPending: WorkingPendingAction[] = [...prevPending]
  const nextUnresolved: string[] = [...prevUnresolved]
  const nextQuestionIds = [...(previous?.unresolved_question_observation_ids ?? [])]
  const content = observation.content?.trim() ?? ''

  if (observation.speaker_role === 'user' && observation.source_kind === 'direct_statement') {
    const metaGoal = observation.metadata['goal']
    if (typeof metaGoal === 'string' && metaGoal.trim().length > 0) {
      activeGoal = metaGoal.trim().slice(0, textLimits.working_goal_max_chars)
      activeGoalId = observation.observation_id
    }

    const isConstraint = observation.metadata['constraint'] === true
      || observation.metadata['mandatory_constraint'] === true
      || observation.metadata['explicit_instruction'] === 'remember'
    if (isConstraint && content.length > 0) {
      nextConstraints.push({
        constraint_id: `cst_${observation.observation_id}`,
        text: content.slice(0, textLimits.working_constraint_max_chars),
        priority: observation.metadata['mandatory_constraint'] === true ? 'project_constraint' : 'current_instruction',
        observation_id: observation.observation_id,
        expires_with_task: observation.metadata['mandatory_constraint'] !== true,
      })
    }

    const question = observation.metadata['question']
    const explicitQuestion = typeof question === 'string' ? question.trim() : question === true ? content : ''
    if (explicitQuestion.length > 0) {
      nextUnresolved.push(explicitQuestion.slice(0, textLimits.working_unresolved_max_chars))
      nextQuestionIds.push(observation.observation_id)
    }
  }

  if (observation.tool_phase === 'call' || (observation.tool_phase === undefined
    && observation.source_kind !== 'tool_result' && observation.tool_call_id !== undefined && observation.speaker_role === 'assistant')) {
    const actionId = observation.tool_call_id ?? observation.tool_execution_id ?? `act_${observation.observation_id}`
    if (!nextPending.some(item => item.action_id === actionId)) {
      nextPending.push({
        action_id: actionId,
        ...(observation.tool_execution_id === null ? {} : { tool_execution_id: observation.tool_execution_id }),
        description: content.slice(0, textLimits.working_action_max_chars) || `tool_call:${actionId}`,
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
          nextPending[i] = {
            ...entry,
            status: failed ? 'failed' : 'completed',
            result_observation_id: observation.observation_id,
          }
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
    active_goal_observation_id: activeGoalId,
    constraints: nextConstraints.slice(-limits.max_constraints),
    pending_actions: nextPending.slice(-limits.max_pending),
    unresolved_questions: nextUnresolved.slice(-limits.max_unresolved),
    unresolved_question_observation_ids: nextQuestionIds.slice(-limits.max_unresolved),
    recent_observations: dedupedRecent,
    updated_at: nowIso,
    version: (previous?.version ?? 0) + 1,
  }
}

/**
 * Bind the configured working-state limits for a storage transaction.
 * @param config - Resolved Retain settings.
 * @returns Pure reducer over the current projection and sequenced observation.
 */
export function workingStateReducer(config: PipelineConfig['retain']): NonNullable<AtomicIngestCommitInput['reduce_working_state']> {
  return (previous, observation) => deriveUpdatedWorkingState(previous, observation, observation.received_at, {
    max_recent: config.working_state_max_recent,
    max_constraints: config.working_state_max_constraints,
    max_pending: config.working_state_max_pending,
    max_unresolved: config.working_state_max_unresolved,
  }, config)
}

interface RetainSessionHint {
  readonly scopeKey: string
  readonly tenantId: string
  readonly namespace: QualifiedNamespace
  readonly sessionId: string
  reportedThrough: number
}

/** Bounds completion report hints and serializes Retain work within each scope. */
export class RetainSessionBuffer {
  readonly #hints = new Map<string, RetainSessionHint>()
  readonly #sessionLocks = new Map<string, Promise<unknown>>()

  constructor(private readonly capacity: number) {}

  #sessionKey(tenantId: string, namespace: QualifiedNamespace, sessionId: string): string {
    return JSON.stringify([tenantId, namespace, sessionId])
  }

  #hint(tenantId: string, namespace: QualifiedNamespace, sessionId: string): RetainSessionHint {
    const key = this.#sessionKey(tenantId, namespace, sessionId)
    const hint = this.#hints.get(key) ?? {
      scopeKey: JSON.stringify([tenantId, namespace]),
      tenantId,
      namespace,
      sessionId,
      reportedThrough: 0,
    }
    this.#hints.delete(key)
    this.#hints.set(key, hint)
    if (this.#hints.size > this.capacity) {
      const oldest = this.#hints.keys().next().value
      if (oldest !== undefined) this.#hints.delete(oldest)
    }
    return hint
  }

  /**
   * Serialize Retain work within one tenant, namespace, and session.
   * @param tenantId - Owning tenant.
   * @param namespace - Authorized namespace.
   * @param sessionId - Session identifier.
   * @param task - Work that must run exclusively within this session.
   * @returns Result of the serialized work.
   */
  async runSerializedForSession<T>(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const key = this.#sessionKey(tenantId, namespace, sessionId)
    const prev = this.#sessionLocks.get(key) ?? Promise.resolve()
    const next = prev.then(task)
    const cleanup = next.then(() => undefined, () => undefined)
    this.#sessionLocks.set(key, cleanup)
    try {
      return await next
    } finally {
      if (this.#sessionLocks.get(key) === cleanup) {
        this.#sessionLocks.delete(key)
      }
    }
  }

  /**
   * Record that conversational observations were ingested for a Session so lifecycle flush can target its namespace.
   * @param tenantId - Owning tenant.
   * @param namespace - Authorized namespace receiving observations.
   * @param sessionId - Session identifier.
   */
  noteObservedSession(tenantId: string, namespace: QualifiedNamespace, sessionId: string): void {
    this.#hint(tenantId, namespace, sessionId)
  }

  /**
   * List namespaces with observed conversational turns for one Session within a tenant.
   * @param tenantId - Owning tenant.
   * @param sessionId - Session identifier.
   * @returns Deduplicated namespaces observed for that Session.
   */
  listObservedNamespacesForSession(tenantId: string, sessionId: string): readonly QualifiedNamespace[] {
    const out: QualifiedNamespace[] = []
    for (const hint of this.#hints.values()) {
      if (hint.tenantId === tenantId && hint.sessionId === sessionId) out.push(hint.namespace)
    }
    return out
  }

  /**
   * Remember which completed intervals this process has already reported.
   * @param checkpoint - Durable completion.
   * @returns Whether this completion has yet to be reported while the session hint is resident.
   */
  acknowledge(checkpoint: RetainCheckpoint): boolean {
    const hint = this.#hint(checkpoint.tenant_id, checkpoint.namespace, checkpoint.session_id)
    if (hint.reportedThrough >= checkpoint.seq_end) return false
    hint.reportedThrough = checkpoint.seq_end
    return true
  }

  /**
   * Discard report hints after removing a complete namespace.
   * @param tenantId - Owning tenant.
   * @param namespace - Affected namespace.
   * @param entireNamespace - Whether to discard completion-report hints as well.
   */
  invalidateScope(tenantId: string, namespace: QualifiedNamespace, entireNamespace: boolean): void {
    if (!entireNamespace) return
    const scopeKey = JSON.stringify([tenantId, namespace])
    for (const [key, hint] of this.#hints) {
      if (hint.scopeKey === scopeKey) this.#hints.delete(key)
    }
  }
}

/** Dependencies required to execute V9 Retain operations. */
export interface RetainDeps extends EmbeddingDependencies {
  readonly storage: CompleteMemoryStoragePort
  readonly telemetry: MemoryTelemetry
  readonly buffer: RetainSessionBuffer
  readonly reflectionScan?: ReflectionScan | undefined
  readonly now?: () => Date
  /** Speaker id under which the local owner writes in chats. */
  readonly localOwnerSpeaker?: ((namespace: QualifiedNamespace) => string | undefined) | undefined
  /** Time until the hourly model limit admits another request; zero when it does now. */
  readonly modelBlockedForMs?: (() => number) | undefined
}

function formatIsoMinute(iso: string | null): string {
  if (iso === null) return 'unknown-date'
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) return iso.slice(0, 16)
  return new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')
}

function formatObservationLineParts(obs: ObservationRecord): { readonly prefix: string; readonly body: string } {
  const stamp = formatIsoMinute(obs.event_time ?? obs.received_at)
  const speaker = obs.speaker_id.trim() || obs.speaker_role
  const body = obs.content?.trim() ?? (obs.object_uri !== null ? `[attachment: ${obs.object_uri}]` : '')
  return { prefix: `[${stamp}] ${speaker}: `, body }
}

/**
 * Format contiguous session observations into natural-language dialogue lines
 * (`[YYYY-MM-DD HH:MM] Speaker: content`) free of internal IDs.
 * @param observations - Ordered session observations in one window.
 * @returns Clean natural-language dialogue block.
 */
export function formatMemCellDialogueText(observations: readonly ObservationRecord[]): string {
  return observations.map((obs) => {
    const { prefix, body } = formatObservationLineParts(obs)
    return prefix + body
  }).join('\n')
}

function countObservationTokens(observation: ObservationRecord, countTokens: (text: string) => number): number {
  const { prefix, body } = formatObservationLineParts(observation)
  return Math.max(1, countTokens(prefix + body))
}

/**
 * Partition ordered session observations into contiguous windows targeting `targetTokens`.
 * @param observations - Ordered session observations.
 * @param targetTokens - Preferred token size per window.
 * @param maxTokens - Upper token bound before forcing a split.
 * @param countTokens - Token counter callback.
 * @returns Contiguous observation windows.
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
    const lineTokens = countObservationTokens(obs, countTokens)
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

/** One retrievable passage with its source observations and optional position within a split turn. */
export interface RetainPassage {
  readonly observations: readonly [ObservationRecord, ...ObservationRecord[]]
  readonly text: string
  readonly fragment_index?: number
}

function findCodePointMidSplit(body: string): number | null {
  const points = Array.from(body)
  if (points.length <= 1) return null
  const mid = Math.floor(points.length / 2)
  return points.slice(0, mid).join('').length
}

function splitOversizedPassage(
  prefix: string,
  body: string,
  maxTokens: number,
  countTokens: (text: string) => number,
  fragments: string[],
): void {
  const text = prefix + body
  if (countTokens(text) <= maxTokens) {
    fragments.push(text)
    return
  }
  const cut = findCodePointMidSplit(body)
  if (cut !== null && cut > 0 && cut < body.length) {
    splitOversizedPassage(prefix, body.slice(0, cut), maxTokens, countTokens, fragments)
    splitOversizedPassage(prefix, body.slice(cut), maxTokens, countTokens, fragments)
    return
  }
  if (prefix.length > 0) {
    splitOversizedPassage('', text, maxTokens, countTokens, fragments)
    return
  }
  throw new MemoryPipelineError({
    code: 'INTERNAL_INVARIANT',
    message: 'The token counter exceeds the passage budget for one Unicode code point',
  })
}

/**
 * Cut one batch of ordered observations into token-bounded passages while preserving source identity.
 * @param observations - Ordered observations of one batch.
 * @param targetTokens - Preferred passage token size.
 * @param maxTokens - Passage token upper bound.
 * @param countTokens - Token counter callback.
 * @returns Passages in sequence order.
 */
export function partitionBatchIntoPassages(
  observations: readonly ObservationRecord[],
  targetTokens: number,
  maxTokens: number,
  countTokens: (text: string) => number,
): readonly RetainPassage[] {
  const passages: RetainPassage[] = []
  let group: [ObservationRecord, ...ObservationRecord[]] | undefined
  let text = ''
  const flush = (): void => {
    if (group === undefined) return
    passages.push({ observations: group, text })
    group = undefined
    text = ''
  }
  for (const observation of observations) {
    const { prefix, body } = formatObservationLineParts(observation)
    const line = prefix + body
    if (countTokens(line) > maxTokens) {
      flush()
      const fragments: string[] = []
      if (countTokens(prefix) < maxTokens) {
        splitOversizedPassage(prefix, body, maxTokens, countTokens, fragments)
      } else {
        splitOversizedPassage('', line, maxTokens, countTokens, fragments)
      }
      fragments.forEach((fragment, index) => passages.push({
        observations: [observation],
        text: fragment,
        fragment_index: index,
      }))
      continue
    }
    const joined = group === undefined ? line : `${text}\n${line}`
    const tokens = countTokens(joined)
    if (tokens > maxTokens) {
      flush()
      group = [observation]
      text = line
      if (countTokens(line) >= targetTokens) flush()
      continue
    }
    if (group === undefined) group = [observation]
    else group.push(observation)
    text = joined
    if (tokens >= targetTokens) flush()
  }
  flush()
  return passages
}

function unresolvedTransitionWindow(checkpoint: RetainCheckpoint | null): UnresolvedTransitionWindow | undefined {
  if (checkpoint === null || checkpoint.completed_memcell_ids === null) return undefined
  const count = checkpoint.window_unresolved_transition_count ?? 0
  return count > 0
    ? { seq_start: checkpoint.seq_start, seq_end: checkpoint.seq_end, unresolved_transition_count: count }
    : undefined
}

/**
 * Report whether the durable Retain cursor has already finalized this sequence.
 * @param checkpoint - Current Retain checkpoint for the session.
 * @param sequence - Authored observation sequence.
 * @returns Whether Retain moved past this sequence.
 */
export function retainCheckpointCovers(checkpoint: RetainCheckpoint | null, sequence: number): boolean {
  return checkpoint !== null && (
    sequence < checkpoint.seq_start || (checkpoint.completed_memcell_ids !== null && sequence <= checkpoint.seq_end)
  )
}

/** Trusted Host inputs for replaying a workspace revision under the native deletion barrier. */
export interface NativeSourceCommit {
  readonly uuid: string
  readonly recordedAt: string | null
  readonly expectedScopeEpoch: number
  readonly authorize: () => void
}

/**
 * Ingest into the durable session journal, materialize lossless ICU UAX #29 discourse units (`L0`),
 * and update Working State. An explicit `remember` or `correct` directive also triggers ordered
 * V9 convergence.
 * @param deps - Retain dependencies.
 * @param principal - Server-authenticated principal.
 * @param request - Incoming observation payload.
 * @param nativeSource - Host-only source identity and withdrawal checks.
 * @returns Durable {@link IngestReceipt} with committed sequence and watermarks.
 */
export async function ingestObservation(
  deps: RetainDeps,
  principal: PrincipalContext,
  request: IngestObservationRequest,
  nativeSource?: NativeSourceCommit,
): Promise<IngestReceipt> {
  return deps.telemetry.trace(
    'memory.v9.ingest',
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
      const sourceKind = classifySourceKind(request)
      const explicitInstruction = request.speaker_role === 'user' && sourceKind === 'direct_statement'
        ? request.explicit_instruction
        : undefined
      const metadata = { ...request.metadata }
      delete metadata['explicit_instruction']
      delete metadata['orsus_write_origin']
      const observation = buildObservationRecord(request, scope, {
        uuid: nativeSource?.uuid ?? randomUUID(),
        owner_id: principal.principal_id,
        received_at: nowIso,
        source_kind: sourceKind,
        metadata: {
          ...metadata,
          ...(explicitInstruction === undefined ? {} : { explicit_instruction: explicitInstruction }),
        },
      })

      const discourseSpans = request.content != null && request.content.length > 0
        ? resolveObservationDiscourseSpans(request.content, deps)
        : undefined

      let committed: AtomicIngestCommitResult
      try {
        nativeSource?.authorize()
        committed = await deps.storage.commitObservation({
          observation,
          ...(nativeSource === undefined ? {} : {
            expected_scope_epoch: nativeSource.expectedScopeEpoch,
            native_source_recorded_at: nativeSource.recordedAt,
          }),
          source_span_max_codepoints: deps.config.retain.source_span_max_codepoints,
          ...(discourseSpans === undefined ? {} : { source_discourse_spans: discourseSpans }),
          reduce_working_state: workingStateReducer(deps.config.retain),
          enqueue_segmentation_job: true,
          retain_projection: true,
        })
      } catch (error) {
        if (error instanceof EmbeddedMemoryError && error.code === 'IDEMPOTENCY_CONTENT_CONFLICT') {
          throw new MemoryPipelineError({ code: error.code, message: error.message, cause: error })
        }
        throw error
      }

      const accepted = committed.observation
      authorizeNamespace(principal, accepted.namespace, 'write', accepted.tenant_id)
      deps.buffer.noteObservedSession(accepted.tenant_id, accepted.namespace, accepted.session_id)
      const session = { tenant_id: accepted.tenant_id, namespace: accepted.namespace, session_id: accepted.session_id }
      const directive = accepted.speaker_role === 'user' && accepted.source_kind === 'direct_statement'
        ? accepted.metadata['explicit_instruction']
        : undefined
      const synchronousRetain = directive === 'remember' || directive === 'correct'
      let fastPathStatus: NonNullable<IngestReceipt['fast_path_status']> = 'not_converged'
      let unresolvedWindows: FlushSessionResult['unresolved_transition_windows'] = []
      let sessionUnresolvedCount = 0
      let sessionSourceSummary: FlushSessionResult['session_source_summary']
      let derivationFailure: IngestReceipt['derivation_failure']
      let revealSourceAvailability = true
      let sourceReceipts: readonly RetainWindowSourceReceipt[] = []

      const readScopeState = () => deps.storage.getScopeState(session.tenant_id, session.namespace)
      const revoked = () => deps.storage.areAnyTombstoned(session.tenant_id, [session.namespace, accepted.observation_id])
      let projectionScope: Awaited<ReturnType<typeof readScopeState>> | undefined
      const readDisposition = () => sourceReceipts
        .find(receipt => receipt.seq_start <= accepted.sequence && receipt.seq_end >= accepted.sequence)
        ?.source_dispositions.find(item => item.sequence === accepted.sequence)
      const readExactSourceReceipt = async (): Promise<void> => {
        if (readDisposition() !== undefined) return
        const exact = await deps.storage.getRetainWindowSourceReceipt(
          session.tenant_id, session.namespace, session.session_id, accepted.sequence,
        )
        if (exact !== null) sourceReceipts = [...sourceReceipts, exact]
      }
      const clearProjection = () => {
        unresolvedWindows = []
        sessionUnresolvedCount = 0
        sessionSourceSummary = undefined
        sourceReceipts = []
        derivationFailure = undefined
      }

      try {
        if (synchronousRetain) {
          projectionScope = await readScopeState()
          const readCheckpoint = () => deps.storage.getRetainCheckpoint(accepted.tenant_id, accepted.namespace, accepted.session_id)
          let checkpoint = await readCheckpoint()
          let flushed: FlushSessionResult | undefined
          if (!retainCheckpointCovers(checkpoint, accepted.sequence) && !(await revoked())) {
            flushed = await flushSessionMemCells(deps, principal, session, { throughSequence: accepted.sequence })
            derivationFailure = flushed.derivation_failure
            checkpoint = await readCheckpoint()
          }
          if (checkpoint !== null && retainCheckpointCovers(checkpoint, accepted.sequence)) {
            unresolvedWindows = flushed?.unresolved_transition_windows ?? []
            sessionUnresolvedCount = checkpoint.unresolved_transition_count ?? 0
            sessionSourceSummary = checkpoint.completed_source_summary
            sourceReceipts = flushed?.source_receipts ?? []
            const partial = unresolvedTransitionWindow(checkpoint)
            if (unresolvedWindows.length === 0 && partial !== undefined) unresolvedWindows = [partial]
            await readExactSourceReceipt()
            const disposition = readDisposition()?.disposition
            if (disposition === 'unsupported' || disposition === 'unresolved' || disposition === 'source_only') {
              fastPathStatus = 'partial'
            } else if (disposition === undefined) {
              fastPathStatus = 'unknown'
            } else {
              fastPathStatus = 'converged'
            }
          }
        } else if (committed.dedup_hit) {
          projectionScope = await readScopeState()
          const checkpoint = await deps.storage.getRetainCheckpoint(session.tenant_id, session.namespace, session.session_id)
          sessionUnresolvedCount = checkpoint?.unresolved_transition_count ?? 0
          sessionSourceSummary = checkpoint?.completed_source_summary
          await readExactSourceReceipt()
          const partial = unresolvedTransitionWindow(checkpoint)
          if (partial !== undefined && accepted.sequence >= partial.seq_start && accepted.sequence <= partial.seq_end) {
            unresolvedWindows = [partial]
          }
        }
        if (projectionScope !== undefined) {
          const sourceRevoked = await revoked()
          const current = await readScopeState()
          const checkedAt = (deps.now?.() ?? new Date()).getTime()
          const barrierActive = [projectionScope.read_barrier_until, current.read_barrier_until]
            .some(until => until !== null && Date.parse(until) > checkedAt)
          if (sourceRevoked || current.deletion_epoch !== projectionScope.deletion_epoch
            || current.acl_version !== projectionScope.acl_version || barrierActive) {
            fastPathStatus = sourceRevoked ? 'not_converged' : 'unknown'
            revealSourceAvailability = false
            clearProjection()
          }
        }
      } catch (error) {
        const storageFailure = error instanceof MemoryPipelineError
          ? error.code === 'DEPENDENCY_UNAVAILABLE' || error.code === 'VERSION_CONFLICT' || error.code === 'LEASE_EXPIRED'
          : error instanceof EmbeddedMemoryError && (error.code === 'VERSION_CONFLICT' || error.code === 'STALE_LEASE')
        if (committed.dedup_hit || !synchronousRetain || !storageFailure) throw error
        revealSourceAvailability = false
        clearProjection()
        fastPathStatus = 'unknown'
        derivationFailure = { code: 'DERIVATION_OUTCOME_UNKNOWN' }
        deps.telemetry.incrementCounter('memory_retain_postcommit_uncertainty_total', 1)
      }
      const unresolvedCount = unresolvedWindows.reduce((sum, window) => sum + window.unresolved_transition_count, 0)
      const sourceDisposition = readDisposition()

      deps.telemetry.incrementCounter('memory_observations_ingested_total', 1, {
        source_kind: sourceKind,
        dedup_hit: committed.dedup_hit,
      })

      return {
        observation_id: committed.observation.observation_id,
        ...(revealSourceAvailability && committed.source_materialization !== undefined
          ? { source_materialization: committed.source_materialization }
          : {}),
        content_sha256: committed.observation.content_sha256,
        source_coordinate_space: committed.observation.schema_version === 'observation.v2' ? 'literal_v2' : 'canonical_v1',
        dedup_hit: committed.dedup_hit,
        write_action: synchronousRetain ? 'propose_fact' : 'encode_episode',
        sequence: committed.observation.sequence,
        watermarks: committed.watermarks,
        segmentation_job_id: committed.segmentation_job_id,
        ...(committed.source_embedding_job_id === undefined ? {} : { source_embedding_job_id: committed.source_embedding_job_id }),
        fast_path_job_id: committed.fast_path_job_id,
        ...(synchronousRetain || directive === 'forget' ? {
          fast_path_converged: fastPathStatus === 'converged',
          fast_path_status: fastPathStatus,
        } : {}),
        ...(unresolvedCount > 0 ? {
          unresolved_transition_count: unresolvedCount,
          unresolved_transition_windows: unresolvedWindows,
        } : {}),
        ...(sessionUnresolvedCount > 0 ? { session_unresolved_transition_count: sessionUnresolvedCount } : {}),
        ...(sourceDisposition === undefined ? {} : { source_disposition: sourceDisposition.disposition }),
        ...(sourceDisposition?.cause === undefined ? {} : { source_disposition_cause: sourceDisposition.cause }),
        ...(sourceReceipts.length === 0 ? {} : { source_receipts: sourceReceipts }),
        ...(sessionSourceSummary === undefined ? {} : { session_source_summary: sessionSourceSummary }),
        ...(derivationFailure === undefined ? {} : { derivation_failure: derivationFailure }),
        working_state_version: committed.working_state_version,
        accepted_at: committed.observation.received_at,
      }
    },
  )
}

/**
 * Execute ordered batch ingestion (`POST /v1/observations:batch`) with per-item partial-failure accounting.
 * @param deps - Retain dependencies.
 * @param principal - Server-authenticated principal.
 * @param batch - Ordered batch payload.
 * @returns Per-item ingestion summary and latest namespace watermarks.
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
  let partial = 0

  for (let i = 0; i < batch.items.length; i += 1) {
    const item = batch.items[i]
    if (item === undefined) continue
    try {
      const receipt = await ingestObservation(deps, principal, {
        ...item,
        source_id: item.source_id || batch.source_id,
      })
      watermarkByNs.set(receipt.watermarks.namespace, receipt.watermarks)
      if (
        receipt.derivation_failure !== undefined
        || (receipt.session_unresolved_transition_count ?? 0) > 0 || receipt.fast_path_status === 'partial'
        || receipt.source_receipts?.some(window =>
          window.source_dispositions.some(entry =>
            entry.disposition === 'unsupported' || entry.disposition === 'unresolved' || entry.disposition === 'source_only'),
        ) === true
      ) partial += 1
      if (receipt.dedup_hit) {
        duplicates += 1
        results.push({ index: i, source_event_id: item.source_event_id, status: 'duplicate', receipt })
      } else {
        succeeded += 1
        results.push({ index: i, source_event_id: item.source_event_id, status: 'ok', receipt })
      }
    } catch (error: unknown) {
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
    partial,
    results,
    watermarks: [...watermarkByNs.values()],
  }
}

async function excludeCancelledRetainObservations(
  storage: CompleteMemoryStoragePort,
  tenantId: string,
  namespace: QualifiedNamespace,
  observations: readonly ObservationRecord[],
): Promise<ObservationRecord[]> {
  if (observations.length === 0) return []
  const cancelledIds = await storage.listCancelledRetainObservationIds(
    tenantId,
    namespace,
    observations.map(obs => obs.observation_id),
  )
  if (cancelledIds.size === 0) return [...observations]
  return observations.filter(obs => !cancelledIds.has(obs.observation_id))
}

/**
 * Partition a session's loaded observations into extraction windows and reserve the first window's checkpoint interval.
 * Up to `recent_context_units` discourse units before `startSeq` supply coreference context. An unfinished
 * checkpoint whose interval is fully loaded pins the first window's end instead of being reserved again.
 * @param deps - Retain dependencies.
 * @param session - Tenant, namespace, session, first unretained sequence, and its current checkpoint.
 * @param loaded - Uncancelled observations from `startSeq`, in sequence order.
 * @param fence - Scope deletion epoch and ACL version the reservation must match.
 * @param nowIso - Read time for discourse units.
 * @param maxWindows - Number of leading windows to keep; all windows when omitted.
 * @returns The kept windows and the stored source passages of the loaded observations.
 * @throws MemoryPipelineError `SOURCE_REVOKED` when an observation of the first window was cancelled before its reservation.
 */
async function prepareSessionWindows(
  deps: RetainDeps,
  session: {
    readonly tenantId: string
    readonly namespace: QualifiedNamespace
    readonly sessionId: string
    readonly startSeq: number
    readonly checkpoint: RetainCheckpoint | null
  },
  loaded: readonly ObservationRecord[],
  fence: { readonly deletion_epoch: number; readonly acl_version: number },
  nowIso: string,
  maxWindows?: number,
): Promise<{
  readonly windows: readonly ExtractionWindowSlice[]
  readonly storedPassagesById: ReadonlyMap<string, RawPassageRecord>
}> {
  const { tenantId, namespace, sessionId, startSeq, checkpoint } = session
  let priorContextUnits: readonly ExtractionDiscourseUnit[] = []
  if (startSeq > 1 && deps.config.retain.recent_context_units > 0) {
    const priorFrom = Math.max(1, startSeq - deps.config.retain.recent_context_units)
    const priorObsRaw = await deps.storage.listSessionObservations(
      tenantId,
      namespace,
      sessionId,
      priorFrom,
      startSeq - priorFrom,
    )
    const priorObs = await excludeCancelledRetainObservations(deps.storage, tenantId, namespace, priorObsRaw)
    if (priorObs.length > 0) {
      const priorLoaded = await loadExtractionDiscourseUnits(deps, tenantId, namespace, priorObs, nowIso)
      priorContextUnits = [...priorLoaded.unitsByObsId.values()].flat().slice(-deps.config.retain.recent_context_units)
    }
  }

  const { unitsByObsId, storedPassagesById } = await loadExtractionDiscourseUnits(
    deps,
    tenantId,
    namespace,
    loaded,
    nowIso,
  )

  const canPinFirstEnd = checkpoint !== null
    && checkpoint.completed_memcell_ids === null
    && loaded[0] !== undefined
    && loaded[0].sequence <= checkpoint.seq_end
    && loaded.filter(o => o.sequence >= checkpoint.seq_start && o.sequence <= checkpoint.seq_end)
      .length === (checkpoint.seq_end - checkpoint.seq_start + 1)
  const pinnedFirstEnd = canPinFirstEnd ? checkpoint.seq_end : undefined
  const allWindows = partitionExtractionWindows(loaded, unitsByObsId, priorContextUnits, {
    window_target_tokens: deps.config.retain.window_target_tokens,
    window_max_tokens: deps.config.retain.window_max_tokens,
    window_max_spans: deps.config.retain.window_max_spans,
    recent_context_units: deps.config.retain.recent_context_units,
    ...(pinnedFirstEnd === undefined ? {} : { pinned_first_window_end_seq: pinnedFirstEnd }),
  })
  const windows = maxWindows !== undefined ? allWindows.slice(0, maxWindows) : allWindows

  // Reserve the first window's checkpoint interval before Phase 1 inference so mid-inference
  // scope ACL or deletion-epoch changes leave an explicit incomplete checkpoint.
  // At most one iteration: the first kept window, if any.
  for (const firstWindow of windows.slice(0, 1)) {
    const observationIds = firstWindow.observations.map(o => o.observation_id)
    const cancelledBeforeReserve = await deps.storage.listCancelledRetainObservationIds(tenantId, namespace, observationIds)
    if (cancelledBeforeReserve.size > 0) {
      throw new MemoryPipelineError({
        code: 'SOURCE_REVOKED',
        message: 'A source observation Retain job was cancelled before window reservation',
      })
    }
    if (pinnedFirstEnd === undefined) {
      await deps.storage.saveRetainCheckpoint(
        {
          tenant_id: tenantId,
          namespace,
          session_id: sessionId,
          seq_start: firstWindow.seq_start,
          seq_end: firstWindow.seq_end,
          passage_target_tokens: deps.config.retain.passage_target_tokens,
          passage_max_tokens: deps.config.retain.passage_max_tokens,
          completed_memcell_ids: null,
        },
        {
          expected_scope_epoch: fence.deletion_epoch,
          expected_acl_version: fence.acl_version,
          observation_ids: observationIds,
        },
      )
    }
  }
  return { windows, storedPassagesById }
}

/**
 * Build a session's flush result from its Phase 2 reconciliation.
 * @param namespace - Flushed namespace.
 * @param sessionId - Flushed session.
 * @param reconciled - Phase 2 result for the session's windows.
 * @param writeParallelWindows - Phase 1 extraction parallelism reported for the flush.
 * @returns The flush result; optional receipts, summary, and derivation failure appear only when present.
 */
function sessionFlushResult(
  namespace: QualifiedNamespace,
  sessionId: string,
  reconciled: ReconcileSessionWindowsResult,
  writeParallelWindows: number,
): FlushSessionResult {
  return {
    namespace,
    session_id: sessionId,
    memcells: [],
    added_facts: reconciled.added_facts,
    updated_facts: reconciled.updated_facts,
    extended_facts: reconciled.extended_facts,
    invalidated_fact_ids: reconciled.invalidated_fact_ids,
    unresolved_transition_count: reconciled.unresolved_transition_count,
    unresolved_transition_windows: reconciled.unresolved_transition_windows,
    session_unresolved_transition_count: reconciled.session_unresolved_transition_count,
    edges_created: reconciled.incidences_created,
    edges_invalidated: reconciled.incidences_closed,
    model_run_ids: reconciled.model_run_ids,
    ...(reconciled.source_receipts.length === 0 ? {} : { source_receipts: reconciled.source_receipts }),
    ...(reconciled.session_source_summary === undefined ? {} : { session_source_summary: reconciled.session_source_summary }),
    ...(reconciled.derivation_failure === undefined ? {} : { derivation_failure: reconciled.derivation_failure }),
    write_parallel_windows: writeParallelWindows,
    episodes_committed: reconciled.episodes_committed,
  }
}

/**
 * Add committed tokens to the namespace's consolidation counter and, when it crosses the trigger, schedule a
 * Phase 3 reflection off the hot path.
 * @param deps - Retain dependencies.
 * @param scan - Reflection scan that counts tokens and runs the scheduled reflection.
 * @param principal - Server-authenticated principal the reflection runs as.
 * @param tenantId - Tenant of the namespace.
 * @param namespace - Namespace whose tokens were committed.
 * @param committedTokens - Tokens committed by this flush.
 */
function scheduleReflectionOnCommittedTokens(
  deps: RetainDeps,
  scan: ReflectionScan,
  principal: PrincipalContext,
  tenantId: string,
  namespace: QualifiedNamespace,
  committedTokens: number,
): void {
  const tokenTriggerHit = scan.recordCommittedTokens(
    tenantId,
    namespace,
    committedTokens,
    deps.config.reflect.consolidation_trigger_tokens,
  )
  if (!tokenTriggerHit) return
  scan.schedule(tenantId, namespace, async () => {
    await reflectScope(
      {
        storage: deps.storage,
        models: deps.models,
        config: deps.config,
        telemetry: deps.telemetry,
        reflectionScan: scan,
        embeddingSelection: deps.embeddingSelection,
        now: deps.now,
      },
      principal,
      { tenant_id: tenantId, namespace, force: false },
    )
  })
}

/**
 * Flush all pending contiguous observations for a session through the OrsusMem V9 three-phase
 * write pipeline: Phase 1 bounded parallel Map extraction, Phase 2 causal sequential state
 * reconciliation and atomic commit, and Phase 3 non-blocking asynchronous community consolidation.
 * @param baseDeps - Retain dependencies.
 * @param principal - Server-authenticated principal.
 * @param input - Target namespace, session_id, and optional tenant_id.
 * @param limits - Optional upper sequence, window count, page size, and scope epoch/ACL fences.
 * @returns Aggregated committed facts, episodic count, receipts, and unresolved windows.
 */
export async function flushSessionMemCells(
  baseDeps: RetainDeps,
  principal: PrincipalContext,
  input: {
    readonly tenant_id?: string | undefined
    readonly namespace: QualifiedNamespace
    readonly session_id: string
  },
  limits: {
    readonly throughSequence?: number
    readonly maxWindows?: number
    readonly pageSize?: number
    readonly expectedScopeEpoch?: number
    readonly expectedAclVersion?: number
  } = {},
): Promise<FlushSessionResult> {
  const scope = authorizeNamespace(principal, input.namespace, 'write', input.tenant_id)
  const deps = await pinEmbeddingOperation(baseDeps, scope.tenant_id)
  return deps.buffer.runSerializedForSession(scope.tenant_id, scope.namespace, input.session_id, async () => {
    const tenantId = scope.tenant_id
    const namespace = scope.namespace
    const sessionId = input.session_id
    const nowIso = (deps.now ?? (() => new Date()))().toISOString()

    const state = await deps.storage.getScopeState(tenantId, namespace)
    if (
      (limits.expectedScopeEpoch !== undefined && state.deletion_epoch !== limits.expectedScopeEpoch)
      || (limits.expectedAclVersion !== undefined && state.acl_version !== limits.expectedAclVersion)
    ) {
      throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'Retain scope changed before derivation.' })
    }

    const checkpoint = await deps.storage.getRetainCheckpoint(tenantId, namespace, sessionId)
    const startSeq = checkpoint === null
      ? 1
      : (checkpoint.completed_memcell_ids === null ? checkpoint.seq_start : checkpoint.seq_end + 1)

    const pageSize = limits.pageSize ?? deps.config.retain.flush_observation_page_size
    const loadedRaw: ObservationRecord[] = []
    let cursorSeq = startSeq
    for (;;) {
      const page = await deps.storage.listSessionObservations(tenantId, namespace, sessionId, cursorSeq, pageSize)
      if (page.length === 0) break
      for (const obs of page) {
        if (limits.throughSequence !== undefined && obs.sequence > limits.throughSequence) break
        loadedRaw.push(obs)
      }
      const last = page[page.length - 1]
      if (last === undefined || page.length < pageSize) break
      if (limits.throughSequence !== undefined && last.sequence >= limits.throughSequence) break
      cursorSeq = last.sequence + 1
    }

    const loaded = await excludeCancelledRetainObservations(deps.storage, tenantId, namespace, loadedRaw)

    if (loaded.length === 0) {
      return {
        namespace,
        session_id: sessionId,
        memcells: [],
        added_facts: [],
        updated_facts: [],
        extended_facts: [],
        invalidated_fact_ids: [],
        unresolved_transition_count: 0,
        unresolved_transition_windows: [],
        session_unresolved_transition_count: checkpoint?.unresolved_transition_count ?? 0,
        edges_created: 0,
        edges_invalidated: 0,
        model_run_ids: [],
        ...(checkpoint?.completed_source_receipt === undefined
          ? {}
          : { source_receipts: [checkpoint.completed_source_receipt] }),
        ...(checkpoint?.completed_source_summary === undefined ? {} : { session_source_summary: checkpoint.completed_source_summary }),
        write_parallel_windows: 0,
        episodes_committed: 0,
      }
    }

    if (!deps.config.retain.synthesis_enabled) {
      const firstObs = loaded[0]
      const lastObs = loaded[loaded.length - 1]
      if (firstObs === undefined || lastObs === undefined) {
        throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'Non-empty loaded session missing endpoints' })
      }
      // When an open reservation exists and contains live observations, complete that exact window first.
      const pendingSlice = checkpoint !== null && checkpoint.completed_memcell_ids === null
        ? loaded.filter(o => o.sequence >= checkpoint.seq_start && o.sequence <= checkpoint.seq_end)
        : []
      const targetLoaded = pendingSlice.length > 0 ? pendingSlice : loaded
      const targetFirst = targetLoaded[0] ?? firstObs
      const targetLast = targetLoaded[targetLoaded.length - 1] ?? lastObs
      const receipt: RetainWindowSourceReceipt = {
        schema_version: 'retain-window-sources.v2',
        seq_start: targetFirst.sequence,
        seq_end: targetLast.sequence,
        source_dispositions: targetLoaded.map(o => ({ sequence: o.sequence, disposition: 'source_only' as const })),
      }
      const prev = checkpoint?.completed_source_summary
      const prevSourceOnly = prev !== undefined && prev.schema_version === 'retain-session-sources.v2'
        ? prev.source_only_source_count
        : 0
      const fallbackSummary: RetainSessionSourceSummary = {
        schema_version: 'retain-session-sources.v2',
        unknown_prefix: prev?.unknown_prefix ?? false,
        completed_through_sequence: Math.max(prev?.completed_through_sequence ?? 0, receipt.seq_end),
        expected_source_count: (prev?.expected_source_count ?? 0) + targetLoaded.length,
        grounded_source_count: prev?.grounded_source_count ?? 0,
        nonassertion_source_count: prev?.nonassertion_source_count ?? 0,
        unsupported_source_count: prev?.unsupported_source_count ?? 0,
        unresolved_source_count: prev?.unresolved_source_count ?? 0,
        source_only_source_count: prevSourceOnly + targetLoaded.length,
      }
      const obsIds = targetLoaded.map(o => o.observation_id)
      const checkpointFence = {
        expected_scope_epoch: state.deletion_epoch,
        expected_acl_version: state.acl_version,
        observation_ids: obsIds,
      }
      const reservationOwner = randomUUID()
      const reservationExpiresAt = new Date(
        (deps.now ?? (() => new Date()))().getTime() + deps.config.retain.worker_lease_ms,
      ).toISOString()
      const reserved = await deps.storage.saveRetainCheckpoint(
        {
          tenant_id: tenantId,
          namespace,
          session_id: sessionId,
          seq_start: targetFirst.sequence,
          seq_end: targetLast.sequence,
          passage_target_tokens: deps.config.retain.passage_target_tokens,
          passage_max_tokens: deps.config.retain.passage_max_tokens,
          reservation_owner: reservationOwner,
          reservation_expires_at: reservationExpiresAt,
          completed_memcell_ids: null,
        },
        checkpointFence,
      )
      if (reserved.completed_memcell_ids !== null
        || reserved.seq_start !== targetFirst.sequence
        || reserved.seq_end !== targetLast.sequence
        || (reserved.reservation_owner !== undefined && reserved.reservation_owner !== reservationOwner)) {
        throw new MemoryPipelineError({
          code: 'VERSION_CONFLICT',
          message: 'Another writer holds a different Retain window reservation for this session',
        })
      }
      let reservationClosed = false
      let completed: RetainCheckpoint
      try {
        completed = await deps.storage.saveRetainCheckpoint(
          {
            tenant_id: tenantId,
            namespace,
            session_id: sessionId,
            seq_start: targetFirst.sequence,
            seq_end: targetLast.sequence,
            passage_target_tokens: deps.config.retain.passage_target_tokens,
            passage_max_tokens: deps.config.retain.passage_max_tokens,
            reservation_owner: reservationOwner,
            completed_memcell_ids: [],
            completed_source_receipt: receipt,
            completed_source_summary: fallbackSummary,
            unresolved_transition_count: checkpoint?.unresolved_transition_count ?? 0,
            window_unresolved_transition_count: 0,
          },
          checkpointFence,
        )
        reservationClosed = true
      } finally {
        if (!reservationClosed) {
          await deps.storage.saveRetainCheckpoint(
            {
              tenant_id: tenantId,
              namespace,
              session_id: sessionId,
              seq_start: targetFirst.sequence,
              seq_end: targetLast.sequence,
              passage_target_tokens: deps.config.retain.passage_target_tokens,
              passage_max_tokens: deps.config.retain.passage_max_tokens,
              reservation_owner: reservationOwner,
              reservation_expires_at: new Date(0).toISOString(),
              completed_memcell_ids: null,
            },
            checkpointFence,
          ).catch(() => {
            // Best-effort release must not mask the original error or disturb a successor owner.
          })
        }
      }
      const authoritativeSummary = completed.completed_source_summary ?? fallbackSummary
      return {
        namespace,
        session_id: sessionId,
        memcells: [],
        added_facts: [],
        updated_facts: [],
        extended_facts: [],
        invalidated_fact_ids: [],
        unresolved_transition_count: 0,
        unresolved_transition_windows: [],
        session_unresolved_transition_count: completed.unresolved_transition_count ?? checkpoint?.unresolved_transition_count ?? 0,
        edges_created: 0,
        edges_invalidated: 0,
        model_run_ids: [],
        source_receipts: [receipt],
        session_source_summary: authoritativeSummary,
        write_parallel_windows: 0,
        episodes_committed: 0,
      }
    }

    const { windows, storedPassagesById } = await prepareSessionWindows(
      deps,
      { tenantId, namespace, sessionId, startSeq, checkpoint },
      loaded,
      state,
      nowIso,
      limits.maxWindows,
    )

    // Read existing `scope_rolling_summary` for Mem0 dual-context extraction (read-only).
    const existingSummaries = await deps.storage.listV9Syntheses(tenantId, [namespace], 'scope_rolling_summary')
    const rollingSummary = existingSummaries[0]?.summary_text ?? ''

    // Phase 1: Bounded parallel Map extraction + L0/L1/L2 batch embedding.
    const outcomes = await runParallelWindowExtraction(deps, {
      tenant_id: tenantId,
      namespace,
      session_id: sessionId,
      windows,
      stored_passages_by_id: storedPassagesById,
      rolling_summary: rollingSummary,
      expected_scope_epoch: state.deletion_epoch,
      expected_acl_version: state.acl_version,
    })

    // Phase 2: Strict causal sequential state reconciliation & atomic commit.
    const reconciled = await reconcileExtractedWindowsSequentially(deps, {
      tenant_id: tenantId,
      namespace,
      session_id: sessionId,
      outcomes,
      initial_checkpoint: checkpoint,
      expected_scope_epoch: state.deletion_epoch,
      expected_acl_version: state.acl_version,
    })

    // Phase 3: Non-blocking sleep-time consolidation trigger off the hot path.
    if (
      deps.reflectionScan !== undefined
      && reconciled.derivation_failure === undefined
    ) {
      scheduleReflectionOnCommittedTokens(deps, deps.reflectionScan, principal, tenantId, namespace, reconciled.committed_tokens)
    }

    return sessionFlushResult(
      namespace,
      sessionId,
      reconciled,
      Math.min(windows.length, deps.config.retain.max_parallel_windows),
    )
  })
}

/**
 * Organise again the intervals whose derivation was given up, oldest first. An interval leaves the list once
 * every part of it is organised or none of its messages remain. The sweep stops at the first interval the
 * model cannot be asked about.
 * @param baseDeps - Retain dependencies.
 * @param principal - Trusted maintenance service with read and write grants for the scopes to retry.
 * @returns How many intervals were organised, how many were rejected again, and why the sweep stopped early.
 */
export async function retryRejectedPieces(
  baseDeps: RetainDeps,
  principal: PrincipalContext,
): Promise<{
  readonly organised: number
  readonly rejected: number
  readonly stopped?: RetainDerivationFailure['code']
}> {
  const { tenant_id: tenantId } = principal
  const { storage } = baseDeps
  const limit = baseDeps.config.maintenance.max_replay_jobs_per_run
  const pieces = (await storage.listRejectedPieces?.(tenantId, limit) ?? [])
    .filter(piece => principal.writable_namespaces.includes(piece.namespace))
  if (pieces.length === 0) return { organised: 0, rejected: 0 }
  const deps = await pinEmbeddingOperation(baseDeps, tenantId)
  let organised = 0
  let rejected = 0
  for (const piece of pieces) {
    const { namespace, session_id: sessionId } = piece
    authorizeNamespace(principal, namespace, 'write')
    const failure = await deps.buffer.runSerializedForSession(tenantId, namespace, sessionId, async () => {
      const state = await storage.getScopeState(tenantId, namespace)
      const loaded = await excludeCancelledRetainObservations(storage, tenantId, namespace, (
        await storage.listSessionObservations(tenantId, namespace, sessionId, piece.seq_start, piece.seq_end - piece.seq_start + 1)
      ).filter(observation => observation.sequence <= piece.seq_end))
      if (loaded.length > 0) {
        const nowIso = (deps.now ?? (() => new Date()))().toISOString()
        const { unitsByObsId, storedPassagesById } = await loadExtractionDiscourseUnits(deps, tenantId, namespace, loaded, nowIso)
        const windows = partitionExtractionWindows(loaded, unitsByObsId, [], deps.config.retain)
        const summaries = await storage.listV9Syntheses(tenantId, [namespace], 'scope_rolling_summary')
        const fence = { expected_scope_epoch: state.deletion_epoch, expected_acl_version: state.acl_version }
        const outcomes = await runParallelWindowExtraction(deps, {
          tenant_id: tenantId, namespace, session_id: sessionId, windows,
          stored_passages_by_id: storedPassagesById, rolling_summary: summaries[0]?.summary_text ?? '', ...fence,
        })
        const reconciled = await reconcileExtractedWindowsSequentially(deps, {
          tenant_id: tenantId, namespace, session_id: sessionId, outcomes, initial_checkpoint: null, replay: true, ...fence,
        })
        if (reconciled.derivation_failure !== undefined) return reconciled.derivation_failure.code
        if (reconciled.unresolved_transition_count > 0) {
          rejected += 1
          return undefined
        }
      }
      await storage.closeRejectedPiece?.(tenantId, piece.job_id)
      organised += 1
      return undefined
    })
    if (failure !== undefined) return { organised, rejected, stopped: failure }
  }
  return { organised, rejected }
}

/**
 * Flush multiple ordered sessions within one namespace using cross-session bounded parallel
 * Phase 1 Map extraction followed by strict causal sequential Phase 2 state reconciliation and
 * a single end-of-batch Phase 3 sleep-time consolidation trigger.
 * @param baseDeps - Retain dependencies.
 * @param principal - Server-authenticated principal.
 * @param input - Target namespace, ordered `session_ids`, and optional `tenant_id`.
 * @returns One {@link FlushSessionResult} per unique session in causal order.
 */
export async function flushSessionsMemCells(
  baseDeps: RetainDeps,
  principal: PrincipalContext,
  input: {
    readonly tenant_id?: string | undefined
    readonly namespace: QualifiedNamespace
    readonly session_ids: readonly string[]
  },
): Promise<readonly FlushSessionResult[]> {
  const uniqueSessions: string[] = []
  const seen = new Set<string>()
  for (const sid of input.session_ids) {
    if (seen.has(sid)) continue
    seen.add(sid)
    uniqueSessions.push(sid)
  }
  if (uniqueSessions.length === 0) return []
  if (uniqueSessions.length === 1 || !baseDeps.config.retain.synthesis_enabled) {
    const out: FlushSessionResult[] = []
    for (const sessionId of uniqueSessions) {
      out.push(await flushSessionMemCells(baseDeps, principal, {
        tenant_id: input.tenant_id,
        namespace: input.namespace,
        session_id: sessionId,
      }))
    }
    return out
  }

  const scope = authorizeNamespace(principal, input.namespace, 'write', input.tenant_id)
  const deps = await pinEmbeddingOperation(baseDeps, scope.tenant_id)
  const tenantId = scope.tenant_id
  const namespace = scope.namespace
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()

  // Acquire per-session locks in deterministic code-unit order to prevent AB-BA deadlocks across concurrent batches.
  const lockOrder = [...uniqueSessions].sort(compareStringsDeterministic)
  const runNestedLocks = async (
    idx: number,
    task: () => Promise<readonly FlushSessionResult[]>,
  ): Promise<readonly FlushSessionResult[]> => {
    const sid = lockOrder[idx]
    if (sid === undefined) return task()
    return deps.buffer.runSerializedForSession(tenantId, namespace, sid, () => runNestedLocks(idx + 1, task))
  }

  return runNestedLocks(0, async () => {
    const state = await deps.storage.getScopeState(tenantId, namespace)
    const pageSize = deps.config.retain.flush_observation_page_size

    interface PreparedSessionPlan {
      readonly sessionId: string
      readonly checkpoint: RetainCheckpoint | null
      readonly windows: readonly ExtractionWindowSlice[]
      readonly windowOffset: number
    }

    const prepared: PreparedSessionPlan[] = []
    const allWindows: ExtractionWindowSlice[] = []
    const allStoredPassages = new Map<string, RawPassageRecord>()

    for (const sessionId of uniqueSessions) {
      const checkpoint = await deps.storage.getRetainCheckpoint(tenantId, namespace, sessionId)
      const startSeq = checkpoint === null
        ? 1
        : (checkpoint.completed_memcell_ids === null ? checkpoint.seq_start : checkpoint.seq_end + 1)

      const loadedRaw: ObservationRecord[] = []
      let cursorSeq = startSeq
      for (;;) {
        const page = await deps.storage.listSessionObservations(tenantId, namespace, sessionId, cursorSeq, pageSize)
        if (page.length === 0) break
        for (const obs of page) loadedRaw.push(obs)
        const last = page[page.length - 1]
        if (last === undefined || page.length < pageSize) break
        cursorSeq = last.sequence + 1
      }
      const loaded = await excludeCancelledRetainObservations(deps.storage, tenantId, namespace, loadedRaw)

      if (loaded.length === 0) {
        prepared.push({ sessionId, checkpoint, windows: [], windowOffset: allWindows.length })
        continue
      }

      const { windows, storedPassagesById } = await prepareSessionWindows(
        deps,
        { tenantId, namespace, sessionId, startSeq, checkpoint },
        loaded,
        state,
        nowIso,
      )
      for (const [pid, passage] of storedPassagesById) allStoredPassages.set(pid, passage)

      const windowOffset = allWindows.length
      for (const w of windows) allWindows.push(w)
      prepared.push({ sessionId, checkpoint, windows, windowOffset })
    }

    const existingSummaries = allWindows.length === 0
      ? []
      : await deps.storage.listV9Syntheses(tenantId, [namespace], 'scope_rolling_summary')
    const rollingSummary = existingSummaries[0]?.summary_text ?? ''

    // Phase 1: Single bounded parallel Map extraction pool across all pending sessions.
    const allOutcomes = await runParallelWindowExtraction(deps, {
      tenant_id: tenantId,
      namespace,
      session_id: uniqueSessions[0] ?? 'batch',
      windows: allWindows,
      stored_passages_by_id: allStoredPassages,
      rolling_summary: rollingSummary,
      expected_scope_epoch: state.deletion_epoch,
      expected_acl_version: state.acl_version,
    })

    const totalParallelWindows = allWindows.length > 0
      ? Math.min(allWindows.length, deps.config.retain.max_parallel_windows)
      : 0

    // Phase 2: Strict causal sequential state reconciliation session by session.
    const results: FlushSessionResult[] = []
    let totalCommittedTokens = 0
    let anyDerivationFailure = false

    for (const plan of prepared) {
      if (plan.windows.length === 0) {
        results.push({
          namespace,
          session_id: plan.sessionId,
          memcells: [],
          added_facts: [],
          updated_facts: [],
          extended_facts: [],
          invalidated_fact_ids: [],
          unresolved_transition_count: 0,
          unresolved_transition_windows: [],
          session_unresolved_transition_count: plan.checkpoint?.unresolved_transition_count ?? 0,
          edges_created: 0,
          edges_invalidated: 0,
          model_run_ids: [],
          ...(plan.checkpoint?.completed_source_receipt === undefined
            ? {}
            : { source_receipts: [plan.checkpoint.completed_source_receipt] }),
          ...(plan.checkpoint?.completed_source_summary === undefined
            ? {}
            : { session_source_summary: plan.checkpoint.completed_source_summary }),
          write_parallel_windows: 0,
          episodes_committed: 0,
        })
        continue
      }

      const sessionOutcomes = allOutcomes.slice(plan.windowOffset, plan.windowOffset + plan.windows.length)
      const reconciled = await reconcileExtractedWindowsSequentially(deps, {
        tenant_id: tenantId,
        namespace,
        session_id: plan.sessionId,
        outcomes: sessionOutcomes,
        initial_checkpoint: plan.checkpoint,
        expected_scope_epoch: state.deletion_epoch,
        expected_acl_version: state.acl_version,
      })
      totalCommittedTokens += reconciled.committed_tokens
      if (reconciled.derivation_failure !== undefined) anyDerivationFailure = true

      results.push(sessionFlushResult(namespace, plan.sessionId, reconciled, totalParallelWindows))
    }

    // Phase 3: Single end-of-batch non-blocking sleep-time consolidation check across the namespace.
    if (
      deps.config.retain.synthesis_enabled
      && deps.reflectionScan !== undefined
      && !anyDerivationFailure
      && totalCommittedTokens > 0
    ) {
      scheduleReflectionOnCommittedTokens(deps, deps.reflectionScan, principal, tenantId, namespace, totalCommittedTokens)
    }

    return results
  })
}

/** Exact authorized revision whose evidence a restoration or a person's decision reuses. */
export interface RestoreEvidence {
  readonly fact: FactVersionRecord
  /** The person confirms the value, so the successor is verified. */
  readonly confirm?: true
  /** The successor conflicts with a current value and waits for a decision. */
  readonly disputed?: true
  /** Cardinality of the successor when the decision changes it, as keeping two values together does. */
  readonly cardinality?: FactVersionRecord['cardinality']
}

/**
 * Drop the record of an earlier decision, which a successor of a decided fact does not carry.
 * @param qualifiers - fact qualifiers.
 * @returns the qualifiers without {@link LOST_TO_QUALIFIER}.
 */
export function withoutDecision(qualifiers: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const { [LOST_TO_QUALIFIER]: _decided, ...rest } = qualifiers
  return rest
}

/**
 * Validate and commit structured fact proposals transactionally (`POST /v1/facts:propose`).
 * Enforces hard engineering invariants (ACL, non-empty accessible `source_refs`, bitemporal slot lock,
 * and tombstone barrier) without arithmetic gate rejection.
 * @param baseDeps - Storage, models, config, telemetry, and clock.
 * @param principal - Server-authenticated principal.
 * @param request - Target namespace and proposed knowledge actions.
 * @param writeIds - Internal caller-assigned fact IDs and available source passages in action order.
 * @param restoreEvidence - Exact authorized revision whose assertion support is reused for restoration or human confirmation.
 * @param decidesDispute - A person's replacement for a disputed value. Without it or `restoreEvidence`, the successor
 * of a disputed value stays disputed.
 * @returns Committed bitemporal facts.
 */
export async function proposeStructuredFacts(
  baseDeps: Pick<RetainDeps, 'storage' | 'models' | 'config' | 'telemetry' | 'now' | 'embeddingSelection'>,
  principal: PrincipalContext,
  request: {
    readonly tenant_id?: string | undefined
    readonly namespace: QualifiedNamespace
    readonly expected_scope_epoch?: number | undefined
    readonly actions: readonly ProposedKnowledgeAction[]
  },
  writeIds: readonly { readonly factId: string; readonly passageId: string | undefined }[] = [],
  restoreEvidence?: RestoreEvidence,
  decidesDispute?: true,
): Promise<ConsolidationResult> {
  const scope = authorizeNamespace(principal, request.namespace, 'write', request.tenant_id)
  const deps = await pinEmbeddingOperation(baseDeps, scope.tenant_id)
  const nowIso = (deps.now ?? (() => new Date()))().toISOString()
  const scopeState = await deps.storage.getScopeState(scope.tenant_id, scope.namespace)
  if (request.expected_scope_epoch !== undefined && request.expected_scope_epoch !== scopeState.deletion_epoch) {
    throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'The source scope changed before the fact proposal.' })
  }

  const writes = request.actions.flatMap((action, index) => action.kind === 'noop' || action.kind === 'defer'
    ? []
    : [{ action, ids: writeIds[index] }])
  if (restoreEvidence !== undefined) {
    const restoredFact = restoreEvidence.fact
    const action = writes.at(-1)?.action
    if (writes.slice(0, -1).some(write => write.action.kind !== 'invalidate' || write.action.target_fact_id === restoredFact.fact_id)
      || action?.kind !== 'update' || action.target_fact_id !== restoredFact.fact_id
      || action.expected_target_revision !== restoredFact.revision
      || restoredFact.tenant_id !== scope.tenant_id || restoredFact.namespace !== scope.namespace
      || canonicalJson(action.proposition) !== canonicalJson({
        subject_id: restoredFact.subject_id, predicate: restoredFact.predicate, value: restoredFact.value,
        statement: restoredFact.statement, polarity: restoredFact.polarity, modality: restoredFact.modality,
        qualifiers: withoutDecision(restoreEvidence.confirm ? { ...restoredFact.qualifiers, trust: 'verified' } : restoredFact.qualifiers),
        category: restoredFact.category, cardinality: restoreEvidence.cardinality ?? restoredFact.cardinality,
        epistemic_kind: restoreEvidence.confirm ? 'observed_fact' : restoredFact.epistemic_kind,
      })) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Restore requires the exact prior assertion and revision' })
    }
  }
  const observationIds = [...new Set(writes.flatMap(({ action }) => action.source_refs.map(ref => ref.observation_id)))]
  const observations = await deps.storage.getObservationsByIds(scope.tenant_id, observationIds, [scope.namespace])
  // A successor about the same claim stays in its target's slot, so the facts competing there stay together.
  const targetIds = writes.flatMap(({ action }) =>
    action.kind === 'update' && action.target_fact_id !== null ? [action.target_fact_id] : [])
  const targets = new Map(targetIds.length === 0 ? [] : (await deps.storage.getFactsByIds(
    scope.tenant_id, [scope.namespace], targetIds, { activeOnly: false },
  )).filter(fact => fact.recorded_to === null).map(fact => [fact.fact_id, fact]))
  const sources = new Map(observations.filter(obs => obs.namespace === scope.namespace).map(obs => [obs.observation_id, obs]))
  // Changing a disputed value does not decide its dispute: the successor stays disputed, and a successor equal to the
  // supported value closes the disputed one and adds its source there.
  const revised: (typeof writes[number] & { readonly staysDisputed?: true })[] = []
  for (const write of writes) {
    const { action } = write
    const target = action.target_fact_id === null ? undefined : targets.get(action.target_fact_id)
    if (restoreEvidence?.disputed === true && action.kind === 'update') {
      revised.push({ ...write, staysDisputed: true })
      continue
    }
    if (action.kind !== 'update' || target?.epistemic_status !== 'disputed' || restoreEvidence !== undefined || decidesDispute) {
      revised.push(write)
      continue
    }
    const { value, polarity, modality } = action.proposition
    const agreed = (await deps.storage.listFacts({
      tenant_id: scope.tenant_id, namespaces: [scope.namespace], slot_key: target.slot_key, activeOnly: true,
      valid_time: { relation: 'at', at_utc: action.valid_from ?? nowIso },
    })).some(fact => fact.epistemic_status === 'supported' && fact.polarity === polarity && fact.modality === modality
      && canonicalJson(fact.value) === canonicalJson(value))
    if (!agreed) {
      revised.push({ ...write, staysDisputed: true })
      continue
    }
    const { expected_target_revision, change_type: _change, ...claim } = action
    revised.push(
      { action: { ...claim, kind: 'new', target_fact_id: null, relation_to_prior: 'equivalent' }, ids: write.ids },
      {
        action: {
          ...claim, kind: 'invalidate', target_fact_id: target.fact_id, relation_to_prior: 'contradicts',
          reason_code: 'correction', ...(expected_target_revision === undefined ? {} : { expected_target_revision }),
        },
        ids: undefined,
      },
    )
  }
  const prepared = revised.map(({ action, ids, staysDisputed }) => {
    const restoredFact = action.kind === 'update' ? restoreEvidence?.fact : undefined
    if ((action.kind === 'new') !== (action.target_fact_id === null)
      || (action.expected_target_revision !== undefined
        && (!Number.isSafeInteger(action.expected_target_revision) || action.expected_target_revision < 1))) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Invalid target or revision for the proposed fact operation' })
    }
    const start = action.valid_from === null ? undefined : Date.parse(action.valid_from)
    const end = action.valid_to === null ? undefined : Date.parse(action.valid_to)
    if ((start !== undefined && !Number.isFinite(start)) || (end !== undefined && !Number.isFinite(end))
      || (start !== undefined && end !== undefined && end <= start)) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Fact validity requires an ordered interval of timestamps' })
    }
    if (action.source_refs.length === 0) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Fact proposals require a source citation' })
    }
    const normalizeRef = (ref: SourceRef): (SourceRef & Pick<ObservationRecord, 'evidence_family_id'>) | undefined => {
      const source = sources.get(ref.observation_id)
      if (source === undefined) {
        if (restoredFact !== undefined) return undefined
        throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'A cited observation is unavailable in this namespace' })
      }
      const length = source.content === null ? 0 : codePointLength(source.content)
      const coordinateSpace = source.schema_version === 'observation.v2' ? 'literal_v2' : 'canonical_v1'
      const digestMatches = ref.source_content_hash === source.content_sha256
        || (source.schema_version === 'observation.v1' && source.content !== null && source.object_uri === null
          && ref.source_content_hash === sha256Hex(canonicalizeObservationContent(source.content)))
      if (!digestMatches || (ref.source_coordinate_space !== undefined && ref.source_coordinate_space !== coordinateSpace)
        || !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end)
        || ref.start < 0 || ref.end < ref.start || ref.end > length
        || (source.content !== null && ref.start === ref.end)) {
        if (restoredFact !== undefined) return undefined
        throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'A citation must match the stored source hash and Unicode offsets' })
      }
      return {
        ...ref,
        source_content_hash: source.content_sha256,
        source_coordinate_space: coordinateSpace,
        original_source_id: source.original_source_id,
        evidence_family_id: source.evidence_family_id,
      }
    }
    const refs = restoredFact === undefined
      ? action.source_refs.flatMap(({ derivation_groups: _callerGroups, ...ref }) => normalizeRef(ref) ?? [])
      : selectSufficientAssertionRefs(restoredFact.source_refs, ref => normalizeRef(ref) === undefined)
        .sourceRefs.flatMap(ref => normalizeRef(ref) ?? [])
    if (refs.length === 0) {
      throw new MemoryPipelineError({ code: 'SOURCE_REVOKED', message: 'No complete support for the prior assertion remains available' })
    }
    const proposition = action.proposition
    const original = restoreEvidence?.confirm ? undefined : restoredFact
    const applicability = claimApplicability(action)
    const target = action.kind === 'update' && action.target_fact_id !== null ? targets.get(action.target_fact_id) : undefined
    const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()
    const kept = applicability !== undefined && target?.cardinality === 'single'
      && sameName(target.subject_id, proposition.subject_id) && sameName(target.predicate, proposition.predicate)
      && sharesClaimApplicability(target.qualifiers, applicability) ? target.slot_key : undefined
    const slot = original?.slot_key ?? kept
      ?? computeSlotKey(scope.tenant_id, scope.namespace, proposition.subject_id, proposition.predicate,
        applicability ?? proposition.qualifiers)
    return {
      action: { ...action, source_refs: refs },
      ...(restoredFact === undefined
        ? (action.kind === 'update' || action.kind === 'invalidate' ? { closure_source_refs: refs } : {})
        : { inherit_canonical_claim_slot: true as const, enforce_successor_slot: true as const }),
      new_fact_id: ids?.factId,
      source_memcell_id: ids?.passageId,
      ...(staysDisputed === true && proposition.epistemic_kind !== 'inference' && proposition.epistemic_kind !== 'prediction'
        ? { new_epistemic_status: 'disputed' as const } : {}),
      slot_key: slot,
      proposition_key: original?.proposition_key
        ?? computePropositionKey(slot, proposition.value, proposition.polarity, proposition.modality),
      independent_families: [...new Set(refs.map(ref => ref.evidence_family_id))].sort(),
      model_run_id: null,
    }
  })

  let vectors: readonly (readonly number[])[] = []
  if (prepared.some(entry => entry.action.kind !== 'invalidate')) {
    try {
      const result = await embedInSelectedSpace(deps, {
        texts: prepared.map(entry => entry.action.proposition.statement),
        role: 'document',
        deadline_ms: deps.config.runtime.rerank_deadline_ms,
      })
      vectors = result.vectors.map(vector => validateAndNormalizeEmbedding(vector, deps.config.runtime.embedding_dim))
    } catch (error) {
      deps.telemetry.incrementCounter('memory_fact_embedding_unavailable_total', prepared.length, {
        code: error instanceof MemoryPipelineError ? error.code : 'model_error',
      })
    }
  }

  const committedFacts = prepared.length === 0 ? [] : await deps.storage.commitConsolidation({
    tenant_id: scope.tenant_id,
    namespace: scope.namespace,
    episode_id: null,
    pipeline_version: deps.config.pipeline_version,
    expected_scope_epoch: scopeState.deletion_epoch,
    source_observation_ids: [...new Set(prepared.flatMap(entry => entry.action.source_refs.map(ref => ref.observation_id)))],
    actions: prepared.map((entry, index) => {
      const vector = vectors[index]
      return vector === undefined ? entry : {
        ...entry,
        embedding_space_id: deps.config.runtime.embedding_space_id,
        embedding_vector: vector,
      }
    }),
    now_iso: nowIso,
  })
  return {
    protocol: 'inductive',
    committed_facts: committedFacts,
    deferred_actions: request.actions.filter(action => action.kind === 'defer').map(action => ({
      action, reason: action.brief_justification,
    })),
    noop_count: request.actions.filter(action => action.kind === 'noop').length,
  }
}
