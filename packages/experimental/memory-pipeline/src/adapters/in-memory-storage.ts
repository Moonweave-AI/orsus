/* oxlint-disable typescript/require-await -- deterministic in-memory storage adapter satisfies async MemoryStoragePort synchronously. */
/**
 * Deterministic spec-faithful in-memory implementation of {@link MemoryStoragePort} for fast isolated unit
 * testing, fault-injection testing, and local dry-runs. Enforces source-identity idempotency, bitemporal update
 * row closure, single-value slot conflict detection, BM25 + dense vector space isolation, read linearization,
 * FSRS CAS version checks, and recursive deletion closure with survivor revalidation.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/in-memory-storage
 */

import { randomUUID } from 'node:crypto'
import { MemoryPipelineError } from '../errors.ts'
import type {
  AtomicConsolidationCommitInput,
  AtomicIngestCommitInput,
  AtomicIngestCommitResult,
  CommitMemCellResult,
  CommitRawPassagesInput,
  CommitRawPassagesResult,
  FetchPassageWindowInput,
  InvalidateGraphEdgesInput,
  Layer0AndTrajectoryStoragePort,
  ListMentalModelsInput,
  MarkMentalModelsDirtyInput,
  MemCellBm25SearchInput,
  MemCellDenseSearchInput,
  MemCellSearchHit,
  MemoryStoragePort,
  MentalModelBm25SearchInput,
  MentalModelDenseSearchInput,
  MentalModelSearchHit,
  PassageBm25SearchInput,
  PassageDenseSearchInput,
  PassageSearchHit,
  StorageSearchHit,
  TrajectorySearchInput,
  UpsertMemCellEmbeddingsInput,
  UpsertPassageEmbeddingsInput,
  V3MemCellAndMentalModelStoragePort,
} from '../ports.ts'
import type {
  DeletionClosure,
  EpisodeChunk,
  EpisodeRecord,
  EpisodeSpan,
  ExposureReceipt,
  FactVersionRecord,
  FeedbackEvent,
  FsrsMemoryState,
  GraphProjectionResult,
  GraphRelationEdge,
  MemCellRecord,
  MemoryJobRecord,
  MemoryUtilityRecord,
  MentalModelRecord,
  ModelRunRecord,
  ObservationRecord,
  ProceduralMemoryRecord,
  QualifiedNamespace,
  RawPassageRecord,
  RetrievalCandidate,
  ReviewHistoryEntry,
  TrajectoryRecord,
  ValidTimeFilter,
  WatermarkSnapshot,
  WorkingState,
  WritePolicyRecord,
} from '../types.ts'
import { isFactBitemporallyVisible, tokenizeLexical } from '../utils.ts'

interface ScopeStateRow {
  deletion_epoch: number
  acl_version: number
  read_barrier_until: string | null
  log_position: number
}

function dotCosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return -1
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    const va = a[i] ?? 0
    const vb = b[i] ?? 0
    dot += va * vb
    na += va * va
    nb += vb * vb
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  return denom <= 1e-12 ? -1 : dot / denom
}

function computeBm25Score(
  queryTerms: readonly string[],
  docTerms: readonly string[],
  avgDocLen: number,
  docCount: number,
  dfMap: ReadonlyMap<string, number>,
  k1 = 1.5,
  b = 0.75,
): number {
  if (queryTerms.length === 0 || docTerms.length === 0) return 0
  const tfMap = new Map<string, number>()
  for (const t of docTerms) tfMap.set(t, (tfMap.get(t) ?? 0) + 1)
  const seen = new Set<string>()
  let score = 0
  for (const term of queryTerms) {
    if (seen.has(term)) continue
    seen.add(term)
    const tf = tfMap.get(term) ?? 0
    if (tf === 0) continue
    const df = dfMap.get(term) ?? 1
    const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5))
    const denom = tf + k1 * (1 - b + b * (docTerms.length / Math.max(1, avgDocLen)))
    score += idf * ((tf * (k1 + 1)) / denom)
  }
  return score
}

function isPassageTimeVisible(passage: RawPassageRecord, validTime: ValidTimeFilter, recordedCutoffIso: string): boolean {
  const recMs = Date.parse(passage.recorded_at)
  const cutMs = Date.parse(recordedCutoffIso)
  if (Number.isFinite(recMs) && Number.isFinite(cutMs) && recMs > cutMs) return false
  if (validTime.relation === 'any') return true
  const evIso = passage.event_time ?? passage.recorded_at
  const evMs = Date.parse(evIso)
  if (!Number.isFinite(evMs)) return true
  switch (validTime.relation) {
    case 'at': {
      const target = validTime.at_utc !== undefined ? Date.parse(validTime.at_utc) : Number.POSITIVE_INFINITY
      return Number.isFinite(target) ? evMs <= target : true
    }
    case 'before': {
      const target = validTime.to_utc !== undefined
        ? Date.parse(validTime.to_utc)
        : validTime.at_utc !== undefined
          ? Date.parse(validTime.at_utc)
          : Number.POSITIVE_INFINITY
      return Number.isFinite(target) ? evMs <= target : true
    }
    case 'after': {
      const target = validTime.from_utc !== undefined
        ? Date.parse(validTime.from_utc)
        : validTime.at_utc !== undefined
          ? Date.parse(validTime.at_utc)
          : Number.NEGATIVE_INFINITY
      return Number.isFinite(target) ? evMs >= target : true
    }
    case 'between': {
      const from = validTime.from_utc !== undefined ? Date.parse(validTime.from_utc) : Number.NEGATIVE_INFINITY
      const to = validTime.to_utc !== undefined ? Date.parse(validTime.to_utc) : Number.POSITIVE_INFINITY
      return (!Number.isFinite(from) || evMs >= from) && (!Number.isFinite(to) || evMs <= to)
    }
  }
}

function isMemCellTimeVisible(cell: MemCellRecord, validTime: ValidTimeFilter, recordedCutoffIso: string): boolean {
  const recMs = Date.parse(cell.created_at)
  const cutMs = Date.parse(recordedCutoffIso)
  if (Number.isFinite(recMs) && Number.isFinite(cutMs) && recMs > cutMs) return false
  if (validTime.relation === 'any') return true
  const evIso = cell.time_end ?? cell.time_start ?? cell.created_at
  const evMs = Date.parse(evIso)
  if (!Number.isFinite(evMs)) return true
  switch (validTime.relation) {
    case 'at': {
      const target = validTime.at_utc !== undefined ? Date.parse(validTime.at_utc) : Number.POSITIVE_INFINITY
      return Number.isFinite(target) ? evMs <= target : true
    }
    case 'before': {
      const target = validTime.to_utc !== undefined
        ? Date.parse(validTime.to_utc)
        : validTime.at_utc !== undefined
          ? Date.parse(validTime.at_utc)
          : Number.POSITIVE_INFINITY
      return Number.isFinite(target) ? evMs <= target : true
    }
    case 'after': {
      const target = validTime.from_utc !== undefined
        ? Date.parse(validTime.from_utc)
        : validTime.at_utc !== undefined
          ? Date.parse(validTime.at_utc)
          : Number.NEGATIVE_INFINITY
      return Number.isFinite(target) ? evMs >= target : true
    }
    case 'between': {
      const from = validTime.from_utc !== undefined ? Date.parse(validTime.from_utc) : Number.NEGATIVE_INFINITY
      const to = validTime.to_utc !== undefined ? Date.parse(validTime.to_utc) : Number.POSITIVE_INFINITY
      return (!Number.isFinite(from) || evMs >= from) && (!Number.isFinite(to) || evMs <= to)
    }
  }
}

/**
 * In-memory authoritative store implementing every contract of {@link MemoryStoragePort},
 * {@link Layer0AndTrajectoryStoragePort}, and {@link V3MemCellAndMentalModelStoragePort}.
 * Strictly instance-scoped (no module-level singletons).
 */
export class InMemoryStorageAdapter implements
  MemoryStoragePort,
  Layer0AndTrajectoryStoragePort,
  V3MemCellAndMentalModelStoragePort {
  readonly #scopes = new Map<string, ScopeStateRow>()
  readonly #sessionSeq = new Map<string, number>()
  readonly #observationsById = new Map<string, ObservationRecord>()
  readonly #observationsByDedup = new Map<string, ObservationRecord>()
  readonly #passages = new Map<string, RawPassageRecord>()
  readonly #passageByOrdinal = new Map<string, string>()
  readonly #passageByHash = new Map<string, string>()
  readonly #trajectories = new Map<string, TrajectoryRecord>()
  readonly #trajectoryByHash = new Map<string, string>()
  readonly #memcells = new Map<string, MemCellRecord>()
  readonly #memcellByHash = new Map<string, string>()
  readonly #mentalModels = new Map<string, MentalModelRecord>()
  readonly #mentalModelByKey = new Map<string, string>()
  readonly #workingStates = new Map<string, WorkingState>()
  readonly #writePolicies = new Map<string, WritePolicyRecord>()
  readonly #segCursors = new Map<string, { next_segment_start_seq: number; provisional_span: EpisodeSpan | null }>()
  readonly #finalizedSpans = new Map<string, EpisodeSpan[]>()
  readonly #episodes = new Map<string, EpisodeRecord>()
  readonly #chunks = new Map<string, EpisodeChunk>()
  readonly #factRows: FactVersionRecord[] = []
  readonly #procedures = new Map<string, ProceduralMemoryRecord>()
  readonly #edges = new Map<string, GraphRelationEdge>()
  readonly #exposures = new Map<string, ExposureReceipt>()
  readonly #feedbackProcessed = new Set<string>()
  readonly #feedbackEvents: FeedbackEvent[] = []
  readonly #utilities = new Map<string, MemoryUtilityRecord>()
  readonly #fsrsStates = new Map<string, FsrsMemoryState>()
  readonly #reviewHistory = new Map<string, ReviewHistoryEntry[]>()
  readonly #jobs = new Map<string, MemoryJobRecord>()
  readonly #jobByIdemKey = new Map<string, string>()
  readonly #tombstones = new Set<string>()
  readonly #modelRuns: ModelRunRecord[] = []

  #scopeKey(tenantId: string, namespace: QualifiedNamespace): string {
    return `${tenantId}|${namespace}`
  }

  #ensureScope(tenantId: string, namespace: QualifiedNamespace): ScopeStateRow {
    const key = this.#scopeKey(tenantId, namespace)
    const existing = this.#scopes.get(key)
    if (existing !== undefined) return existing
    const row: ScopeStateRow = { deletion_epoch: 0, acl_version: 1, read_barrier_until: null, log_position: 0 }
    this.#scopes.set(key, row)
    return row
  }

  /** @inheritdoc */
  async getScopeState(tenantId: string, namespace: QualifiedNamespace): Promise<{
    readonly deletion_epoch: number
    readonly acl_version: number
    readonly read_barrier_until: string | null
  }> {
    const row = this.#ensureScope(tenantId, namespace)
    return {
      deletion_epoch: row.deletion_epoch,
      acl_version: row.acl_version,
      read_barrier_until: row.read_barrier_until,
    }
  }

  /** @inheritdoc */
  async commitObservation(input: AtomicIngestCommitInput): Promise<AtomicIngestCommitResult> {
    const { observation } = input
    const scope = this.#ensureScope(observation.tenant_id, observation.namespace)
    const existing = this.#observationsByDedup.get(observation.dedup_key)
    if (existing !== undefined) {
      if (existing.content_sha256 !== observation.content_sha256) {
        throw new MemoryPipelineError({
          code: 'IDEMPOTENCY_CONTENT_CONFLICT',
          message: `Duplicate source identity (${observation.source_id}/${observation.source_event_id}) with differing content_sha256`,
          details: { source_id: observation.source_id, source_event_id: observation.source_event_id },
        })
      }
      const wsKey = `${observation.tenant_id}|${observation.namespace}|${observation.session_id}`
      const ws = this.#workingStates.get(wsKey)
      return {
        observation: existing,
        dedup_hit: true,
        watermarks: {
          namespace: observation.namespace,
          committed_sequence: existing.sequence,
          namespace_log_position: scope.log_position,
          knowledge_watermark: scope.log_position,
          index_watermark: scope.log_position,
        },
        segmentation_job_id: null,
        fast_path_job_id: null,
        working_state_version: ws?.version ?? input.working_state.version,
      }
    }

    const seqKey = `${observation.tenant_id}|${observation.namespace}|${observation.session_id}`
    const nextSeq = (this.#sessionSeq.get(seqKey) ?? 0) + 1
    this.#sessionSeq.set(seqKey, nextSeq)
    scope.log_position += 1

    const committedObs: ObservationRecord = { ...observation, sequence: nextSeq }
    this.#observationsById.set(committedObs.observation_id, committedObs)
    this.#observationsByDedup.set(committedObs.dedup_key, committedObs)

    const wsUpdated: WorkingState = {
      ...input.working_state,
      recent_observations: input.working_state.recent_observations.map(o =>
        o.observation_id === committedObs.observation_id ? committedObs : o,
      ),
    }
    this.#workingStates.set(seqKey, wsUpdated)

    let segJobId: string | null = null
    if (input.enqueue_segmentation_job) {
      const job = await this.enqueueJob({
        tenant_id: committedObs.tenant_id,
        job_type: 'segment',
        idempotency_key: `seg:${committedObs.namespace}:${committedObs.session_id}:seq:${nextSeq}`,
        payload: { namespace: committedObs.namespace, session_id: committedObs.session_id, target_seq: nextSeq },
        status: 'pending',
        available_at: committedObs.received_at,
      })
      segJobId = job.job_id
    }

    let fastPathJobId: string | null = null
    if (input.fast_path_instruction !== undefined) {
      const fpJob = await this.enqueueJob({
        tenant_id: committedObs.tenant_id,
        job_type: 'fast_path_extract',
        idempotency_key: `fast:${committedObs.observation_id}:${input.fast_path_instruction}`,
        payload: {
          namespace: committedObs.namespace,
          observation_id: committedObs.observation_id,
          instruction: input.fast_path_instruction,
        },
        status: 'pending',
        available_at: committedObs.received_at,
      })
      fastPathJobId = fpJob.job_id
    }

    return {
      observation: committedObs,
      dedup_hit: false,
      watermarks: {
        namespace: committedObs.namespace,
        committed_sequence: nextSeq,
        namespace_log_position: scope.log_position,
        knowledge_watermark: scope.log_position,
        index_watermark: scope.log_position,
      },
      segmentation_job_id: segJobId,
      fast_path_job_id: fastPathJobId,
      working_state_version: wsUpdated.version,
    }
  }

  /** @inheritdoc */
  async getWorkingState(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<WorkingState | null> {
    return this.#workingStates.get(`${tenantId}|${namespace}|${sessionId}`) ?? null
  }

  /** @inheritdoc */
  async saveWorkingState(state: WorkingState): Promise<WorkingState> {
    this.#workingStates.set(`${state.tenant_id}|${state.namespace}|${state.session_id}`, state)
    return state
  }

  /** @inheritdoc */
  async getWritePolicy(tenantId: string, namespace: QualifiedNamespace): Promise<WritePolicyRecord | null> {
    return this.#writePolicies.get(this.#scopeKey(tenantId, namespace)) ?? null
  }

  /** @inheritdoc */
  async saveWritePolicy(policy: WritePolicyRecord): Promise<void> {
    this.#writePolicies.set(this.#scopeKey(policy.scope.tenant_id, policy.scope.namespace), policy)
  }

  /** @inheritdoc */
  async getObservationsByIds(tenantId: string, observationIds: readonly string[]): Promise<readonly ObservationRecord[]> {
    const out: ObservationRecord[] = []
    for (const id of observationIds) {
      if (this.#tombstones.has(`${tenantId}|${id}`)) continue
      const obs = this.#observationsById.get(id)
      if (obs !== undefined && obs.tenant_id === tenantId) out.push(obs)
    }
    return out
  }

  /** @inheritdoc */
  async listSessionObservations(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
    fromSeq: number,
    limit: number,
  ): Promise<readonly ObservationRecord[]> {
    return [...this.#observationsById.values()]
      .filter(
        o =>
          o.tenant_id === tenantId
          && o.namespace === namespace
          && o.session_id === sessionId
          && o.sequence >= fromSeq
          && !this.#tombstones.has(`${tenantId}|${o.observation_id}`),
      )
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit)
  }

  /** @inheritdoc */
  async expandObservationWindow(
    tenantId: string,
    namespace: QualifiedNamespace,
    observationId: string,
    windowRadius: number,
  ): Promise<readonly ObservationRecord[]> {
    if (this.#tombstones.has(`${tenantId}|${observationId}`)) return []
    const anchor = this.#observationsById.get(observationId)
    if (anchor === undefined || anchor.tenant_id !== tenantId || anchor.namespace !== namespace) return []
    return [...this.#observationsById.values()]
      .filter(
        o =>
          o.tenant_id === tenantId
          && o.namespace === namespace
          && o.session_id === anchor.session_id
          && Math.abs(o.sequence - anchor.sequence) <= windowRadius
          && !this.#tombstones.has(`${tenantId}|${o.observation_id}`),
      )
      .sort((a, b) => a.sequence - b.sequence)
  }

  /** @inheritdoc */
  async getSegmentationCursor(
    tenantId: string,
    namespace: QualifiedNamespace,
    sessionId: string,
  ): Promise<{ readonly next_segment_start_seq: number; readonly provisional_span: EpisodeSpan | null }> {
    return this.#segCursors.get(`${tenantId}|${namespace}|${sessionId}`) ?? {
      next_segment_start_seq: 1,
      provisional_span: null,
    }
  }

  /** @inheritdoc */
  async commitSegmentation(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly session_id: string
    readonly finalized_spans: readonly EpisodeSpan[]
    readonly provisional_span: EpisodeSpan | null
    readonly next_segment_start_seq: number
    readonly late_revisions: readonly EpisodeSpan[]
  }): Promise<{ readonly encode_job_ids: readonly string[] }> {
    const key = `${input.tenant_id}|${input.namespace}|${input.session_id}`
    this.#segCursors.set(key, {
      next_segment_start_seq: input.next_segment_start_seq,
      provisional_span: input.provisional_span,
    })
    const list = this.#finalizedSpans.get(key) ?? []
    list.push(...input.finalized_spans, ...input.late_revisions)
    this.#finalizedSpans.set(key, list)

    const encodeJobIds: string[] = []
    for (const span of [...input.finalized_spans, ...input.late_revisions]) {
      const job = await this.enqueueJob({
        tenant_id: input.tenant_id,
        job_type: 'encode',
        idempotency_key: `encode:${span.span_id}:r${span.revision}`,
        payload: { span_id: span.span_id, namespace: span.namespace },
        status: 'pending',
        available_at: span.created_at,
      })
      encodeJobIds.push(job.job_id)
    }
    return { encode_job_ids: encodeJobIds }
  }

  /** @inheritdoc */
  async listFinalizedSpans(tenantId: string, namespace: QualifiedNamespace, sessionId: string): Promise<readonly EpisodeSpan[]> {
    return [...(this.#finalizedSpans.get(`${tenantId}|${namespace}|${sessionId}`) ?? [])]
  }

  /** @inheritdoc */
  async commitEpisode(episode: EpisodeRecord, chunks: readonly EpisodeChunk[]): Promise<void> {
    const scope = this.#ensureScope(episode.tenant_id, episode.namespace)
    scope.log_position += 1
    this.#episodes.set(episode.episode_id, episode)
    for (const chunk of chunks) this.#chunks.set(chunk.chunk_id, chunk)
    if (episode.fsrs_state !== null) {
      this.#fsrsStates.set(`${episode.tenant_id}|${episode.episode_id}`, episode.fsrs_state)
    }
  }

  /** @inheritdoc */
  async getEpisode(tenantId: string, episodeId: string): Promise<EpisodeRecord | null> {
    if (this.#tombstones.has(`${tenantId}|${episodeId}`)) return null
    const ep = this.#episodes.get(episodeId)
    return ep !== undefined && ep.tenant_id === tenantId ? ep : null
  }

  /** @inheritdoc */
  async listEpisodes(tenantId: string, namespaces: readonly QualifiedNamespace[], limit: number): Promise<readonly EpisodeRecord[]> {
    const nsSet = new Set(namespaces)
    return [...this.#episodes.values()]
      .filter(
        ep =>
          ep.tenant_id === tenantId
          && nsSet.has(ep.namespace)
          && ep.retention_status !== 'tombstoned'
          && ep.retention_status !== 'purged'
          && !this.#tombstones.has(`${tenantId}|${ep.episode_id}`),
      )
      .slice(0, limit)
  }

  /** @inheritdoc */
  async listFacts(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time?: ValidTimeFilter | undefined
    readonly recorded_time_cutoff?: string | undefined
    readonly include_superseded?: boolean | undefined
    readonly include_tombstoned?: boolean | undefined
    readonly activeOnly?: boolean | undefined
    readonly subject_id?: string | undefined
    readonly slot_key?: string | undefined
    readonly fact_id?: string | undefined
    readonly limit?: number | undefined
  }): Promise<readonly FactVersionRecord[]> {
    const nsSet = new Set(input.namespaces)
    const validFilter = input.valid_time ?? { relation: 'any' }
    const out = this.#factRows.filter((row) => {
      if (row.tenant_id !== input.tenant_id || !nsSet.has(row.namespace)) return false
      if (input.include_tombstoned !== true && (row.retention_status === 'tombstoned' || row.retention_status === 'purged')) {
        return false
      }
      if (input.activeOnly === true) {
        if (
          row.recorded_to !== null
          || row.valid_to !== null
          || row.is_latest === false
          || row.epistemic_status === 'superseded'
          || row.epistemic_status === 'invalidated'
        ) {
          return false
        }
      } else if (input.include_superseded !== true && row.recorded_to !== null) {
        return false
      }
      if (input.subject_id !== undefined && row.subject_id !== input.subject_id) return false
      if (input.slot_key !== undefined && row.slot_key !== input.slot_key) return false
      if (input.fact_id !== undefined && row.fact_id !== input.fact_id) return false
      if (input.recorded_time_cutoff !== undefined) {
        if (!isFactBitemporallyVisible(row, validFilter, input.recorded_time_cutoff)) return false
      }
      return true
    })
    return input.limit === undefined ? out : out.slice(0, input.limit)
  }

  /** @inheritdoc */
  async getMemoryHistory(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memoryId: string,
    asOfUtc?: string,
  ): Promise<{
    readonly object_kind: 'fact' | 'episode' | 'procedure'
    readonly versions: readonly (FactVersionRecord | EpisodeRecord | ProceduralMemoryRecord)[]
    readonly source_observations: readonly ObservationRecord[]
  } | null> {
    const nsSet = new Set(namespaces)
    const factVersions = this.#factRows.filter(
      r =>
        r.tenant_id === tenantId
        && nsSet.has(r.namespace)
        && (r.fact_id === memoryId || r.supersedes_fact_id === memoryId)
        && r.retention_status !== 'purged'
        && (asOfUtc === undefined || isFactBitemporallyVisible(r, { relation: 'at', at_utc: asOfUtc }, asOfUtc)),
    )
    if (factVersions.length > 0) {
      const obsIds = [...new Set(factVersions.flatMap(v => v.source_refs.map(r => r.observation_id)))]
      const sources = await this.getObservationsByIds(tenantId, obsIds)
      return { object_kind: 'fact', versions: factVersions, source_observations: sources }
    }
    const ep = this.#episodes.get(memoryId)
    if (ep !== undefined && ep.tenant_id === tenantId && nsSet.has(ep.namespace) && ep.retention_status !== 'purged') {
      const sources = await this.getObservationsByIds(tenantId, ep.observation_ids)
      return { object_kind: 'episode', versions: [ep], source_observations: sources }
    }
    const proc = this.#procedures.get(memoryId)
    if (proc !== undefined && proc.tenant_id === tenantId && nsSet.has(proc.namespace) && proc.retention_status !== 'purged') {
      return { object_kind: 'procedure', versions: [proc], source_observations: [] }
    }
    return null
  }

  /** @inheritdoc */
  async commitConsolidation(input: AtomicConsolidationCommitInput): Promise<readonly FactVersionRecord[]> {
    const scope = this.#ensureScope(input.tenant_id, input.namespace)
    if (scope.deletion_epoch !== input.expected_scope_epoch) {
      throw new MemoryPipelineError({
        code: 'SOURCE_REVOKED',
        message: `Scope deletion_epoch advanced (${input.expected_scope_epoch} -> ${scope.deletion_epoch}); aborting stale consolidation`,
      })
    }
    for (const obsId of input.source_observation_ids) {
      if (this.#tombstones.has(`${input.tenant_id}|${obsId}`)) {
        throw new MemoryPipelineError({
          code: 'SOURCE_REVOKED',
          message: `Source observation "${obsId}" was tombstoned before consolidation commit`,
        })
      }
    }

    const committed: FactVersionRecord[] = []
    for (const entry of input.actions) {
      const { action } = entry
      const nowIso = input.now_iso
      const validFrom = action.valid_from ?? nowIso

      if (action.kind === 'new') {
        if (action.proposition.cardinality === 'single') {
          const conflictingCurrent = this.#factRows.find(
            r =>
              r.tenant_id === input.tenant_id
              && r.namespace === input.namespace
              && r.slot_key === entry.slot_key
              && r.recorded_to === null
              && r.epistemic_status === 'supported'
              && r.retention_status === 'active'
              && r.valid_to === null,
          )
          if (conflictingCurrent !== undefined && conflictingCurrent.proposition_key !== entry.proposition_key) {
            throw new MemoryPipelineError({
              code: 'SLOT_CONFLICT',
              message: `Single-value slot already holds active fact "${conflictingCurrent.fact_id}"; use update or defer`,
              details: { slot_key: entry.slot_key, existing_fact_id: conflictingCurrent.fact_id },
            })
          }
        }
        const factId = `fact_${randomUUID().replaceAll('-', '').slice(0, 18)}`
        const row: FactVersionRecord = {
          fact_id: factId,
          revision: 1,
          tenant_id: input.tenant_id,
          namespace: input.namespace,
          slot_key: entry.slot_key,
          proposition_key: entry.proposition_key,
          cardinality: action.proposition.cardinality,
          subject_id: action.proposition.subject_id,
          predicate: action.proposition.predicate,
          value: action.proposition.value,
          qualifiers: action.proposition.qualifiers,
          polarity: action.proposition.polarity,
          modality: action.proposition.modality,
          category: action.proposition.category,
          epistemic_kind: action.proposition.epistemic_kind,
          epistemic_status: action.proposition.epistemic_kind === 'inference' || action.proposition.epistemic_kind === 'prediction'
            ? 'hypothesis'
            : 'supported',
          retention_status: 'active',
          statement: action.proposition.statement,
          valid_from: validFrom,
          valid_to: action.valid_to,
          time_precision: action.time_precision,
          time_basis: action.time_basis,
          recorded_from: nowIso,
          recorded_to: null,
          source_refs: action.source_refs,
          independent_evidence_families: entry.independent_families,
          fact_confidence: null,
          confidence_kind: 'not_calibrated',
          supersedes_fact_id: null,
          mandatory_constraint: action.mandatory_constraint === true,
          model_run_id: entry.model_run_id,
          embedding_space_id: entry.embedding_space_id ?? null,
          ...(entry.embedding_vector === undefined ? {} : { embedding_vector: entry.embedding_vector }),
          is_latest: true,
          ...(entry.source_memcell_id === undefined ? {} : { source_memcell_id: entry.source_memcell_id }),
          ...(entry.memory_kind === undefined ? {} : { memory_kind: entry.memory_kind }),
          ...(entry.relation_kind === undefined ? {} : { relation_kind: entry.relation_kind }),
        }
        this.#factRows.push(row)
        committed.push(row)
      } else if (action.kind === 'reinforce' && action.target_fact_id !== null) {
        const idx = this.#factRows.findIndex(
          r => r.tenant_id === input.tenant_id && r.fact_id === action.target_fact_id && r.recorded_to === null,
        )
        const existing = idx >= 0 ? this.#factRows[idx] : undefined
        if (existing === undefined) {
          throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: `Target fact "${action.target_fact_id}" not current` })
        }
        const mergedFamilies = [...new Set([...existing.independent_evidence_families, ...entry.independent_families])].sort()
        const existingRefKeys = new Set(existing.source_refs.map(r => `${r.observation_id}:${r.start}:${r.end}`))
        const addedRefs = action.source_refs.filter(r => !existingRefKeys.has(`${r.observation_id}:${r.start}:${r.end}`))
        // Close old row recorded_to, write reinforced revision preserving history!
        this.#factRows[idx] = { ...existing, recorded_to: nowIso }
        const reinforced: FactVersionRecord = {
          ...existing,
          revision: existing.revision + 1,
          recorded_from: nowIso,
          recorded_to: null,
          source_refs: [...existing.source_refs, ...addedRefs],
          independent_evidence_families: mergedFamilies,
          model_run_id: entry.model_run_id,
        }
        this.#factRows.push(reinforced)
        committed.push(reinforced)
      } else if (action.kind === 'update' && action.target_fact_id !== null) {
        // Exact bitemporal update per Ch. 14.5 & Ch. 24.3!
        // 1) Close old row's recorded_to = nowIso (preserving what the system believed before nowIso!)
        // 2) Insert revised historical row with [old.valid_from, new.valid_from) at recorded_from = nowIso
        // 3) Insert new version row with [new.valid_from, new.valid_to) at recorded_from = nowIso
        const idx = this.#factRows.findIndex(
          r => r.tenant_id === input.tenant_id && r.fact_id === action.target_fact_id && r.recorded_to === null,
        )
        const oldRow = idx >= 0 ? this.#factRows[idx] : undefined
        if (oldRow === undefined) {
          throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: `Target fact "${action.target_fact_id}" not current` })
        }
        if (action.expected_target_revision !== undefined && oldRow.revision !== action.expected_target_revision) {
          throw new MemoryPipelineError({
            code: 'VERSION_CONFLICT',
            message: `Revision mismatch on "${oldRow.fact_id}": expected ${action.expected_target_revision}, got ${oldRow.revision}`,
          })
        }
        this.#factRows[idx] = { ...oldRow, recorded_to: nowIso, is_latest: false }

        const oldValidEnd = Date.parse(validFrom) > Date.parse(oldRow.valid_from) ? validFrom : nowIso
        const closedHistoricalRow: FactVersionRecord = {
          ...oldRow,
          revision: oldRow.revision + 1,
          valid_to: oldValidEnd,
          recorded_from: nowIso,
          recorded_to: null,
          epistemic_status: 'superseded',
          is_latest: false,
          model_run_id: entry.model_run_id,
        }
        this.#factRows.push(closedHistoricalRow)

        const newFactId = `fact_${randomUUID().replaceAll('-', '').slice(0, 18)}`
        const newRow: FactVersionRecord = {
          fact_id: newFactId,
          revision: 1,
          tenant_id: input.tenant_id,
          namespace: input.namespace,
          slot_key: entry.slot_key,
          proposition_key: entry.proposition_key,
          cardinality: action.proposition.cardinality,
          subject_id: action.proposition.subject_id,
          predicate: action.proposition.predicate,
          value: action.proposition.value,
          qualifiers: action.proposition.qualifiers,
          polarity: action.proposition.polarity,
          modality: action.proposition.modality,
          category: action.proposition.category,
          epistemic_kind: action.proposition.epistemic_kind,
          epistemic_status: 'supported',
          retention_status: 'active',
          statement: action.proposition.statement,
          valid_from: validFrom,
          valid_to: action.valid_to,
          time_precision: action.time_precision,
          time_basis: action.time_basis,
          recorded_from: nowIso,
          recorded_to: null,
          source_refs: action.source_refs,
          independent_evidence_families: entry.independent_families,
          fact_confidence: null,
          confidence_kind: 'not_calibrated',
          supersedes_fact_id: oldRow.fact_id,
          change_type: action.change_type ?? 'supersedes',
          mandatory_constraint: action.mandatory_constraint ?? oldRow.mandatory_constraint,
          model_run_id: entry.model_run_id,
          embedding_space_id: entry.embedding_space_id ?? null,
          ...(entry.embedding_vector === undefined ? {} : { embedding_vector: entry.embedding_vector }),
          is_latest: true,
          ...(entry.source_memcell_id === undefined ? {} : { source_memcell_id: entry.source_memcell_id }),
          ...(entry.memory_kind === undefined ? {} : { memory_kind: entry.memory_kind }),
          ...(entry.relation_kind === undefined ? {} : { relation_kind: entry.relation_kind }),
        }
        this.#factRows.push(newRow)
        committed.push(newRow)
      } else if (action.kind === 'invalidate' && action.target_fact_id !== null) {
        const idx = this.#factRows.findIndex(
          r => r.tenant_id === input.tenant_id && r.fact_id === action.target_fact_id && r.recorded_to === null,
        )
        const oldRow = idx >= 0 ? this.#factRows[idx] : undefined
        if (oldRow === undefined) {
          throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: `Target fact "${action.target_fact_id}" not current` })
        }
        this.#factRows[idx] = { ...oldRow, recorded_to: nowIso }
        const invalidated: FactVersionRecord = {
          ...oldRow,
          revision: oldRow.revision + 1,
          valid_to: validFrom,
          recorded_from: nowIso,
          recorded_to: null,
          epistemic_status: 'invalidated',
          model_run_id: entry.model_run_id,
        }
        this.#factRows.push(invalidated)
        committed.push(invalidated)
      }
      scope.log_position += 1
    }

    return committed
  }

  /** @inheritdoc */
  async searchBm25(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    const queryTerms = tokenizeLexical(input.query)
    if (queryTerms.length === 0) return []

    const docs: {
      readonly memory_version_id: string
      readonly object_id: string
      readonly revision: number
      readonly object_kind: 'fact' | 'episode' | 'procedure'
      readonly namespace: QualifiedNamespace
      readonly terms: readonly string[]
      readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
    }[] = []

    const visibleFacts = await this.listFacts({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      valid_time: input.valid_time,
      recorded_time_cutoff: input.recorded_time_cutoff,
      include_superseded: input.activeOnly !== true,
      activeOnly: input.activeOnly,
    })
    for (const f of visibleFacts) {
      if (f.retention_status !== 'active') continue
      docs.push({
        memory_version_id: `F:${f.fact_id}:v${f.revision}`,
        object_id: f.fact_id,
        revision: f.revision,
        object_kind: 'fact',
        namespace: f.namespace,
        terms: tokenizeLexical(`${f.subject_id} ${f.predicate} ${f.statement}`),
      })
    }

    const episodes = await this.listEpisodes(input.tenant_id, input.namespaces, 1000)
    for (const ep of episodes) {
      if (ep.retention_status !== 'active') continue
      if (Date.parse(ep.created_at) > Date.parse(input.recorded_time_cutoff)) continue
      docs.push({
        memory_version_id: `E:${ep.episode_id}:v${ep.revision}`,
        object_id: ep.episode_id,
        revision: ep.revision,
        object_kind: 'episode',
        namespace: ep.namespace,
        terms: tokenizeLexical(ep.search_text),
      })
      for (const ch of ep.chunks) {
        docs.push({
          memory_version_id: `E:${ep.episode_id}:v${ep.revision}`,
          object_id: ep.episode_id,
          revision: ep.revision,
          object_kind: 'episode',
          namespace: ep.namespace,
          terms: tokenizeLexical(ch.text),
          chunk_offset: { start: ch.start_code_point, end: ch.end_code_point },
        })
      }
    }

    const procs = await this.listProcedures({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      include_unvalidated: true,
    })
    for (const p of procs) {
      if (p.retention_status !== 'active') continue
      docs.push({
        memory_version_id: `P:${p.procedure_id}:v${p.revision}`,
        object_id: p.procedure_id,
        revision: p.revision,
        object_kind: 'procedure',
        namespace: p.namespace,
        terms: tokenizeLexical(`${p.goal_type} ${p.steps.join(' ')} ${p.preconditions.join(' ')}`),
      })
    }

    if (docs.length === 0) return []
    const dfMap = new Map<string, number>()
    let totalLen = 0
    for (const doc of docs) {
      totalLen += doc.terms.length
      const uniq = new Set(doc.terms)
      for (const t of uniq) dfMap.set(t, (dfMap.get(t) ?? 0) + 1)
    }
    const avgLen = totalLen / docs.length

    const scored = docs
      .map(doc => ({
        doc,
        score: computeBm25Score(queryTerms, doc.terms, avgLen, docs.length, dfMap),
      }))
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score || a.doc.memory_version_id.localeCompare(b.doc.memory_version_id))
      .slice(0, input.limit)

    return scored.map((entry, idx) => ({
      memory_version_id: entry.doc.memory_version_id,
      object_id: entry.doc.object_id,
      revision: entry.doc.revision,
      object_kind: entry.doc.object_kind,
      namespace: entry.doc.namespace,
      raw_score: entry.score,
      rank: idx + 1,
      ...(entry.doc.chunk_offset === undefined ? {} : { chunk_offset: entry.doc.chunk_offset }),
    }))
  }

  /** @inheritdoc */
  async searchDense(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_vector: readonly number[]
    readonly embedding_space_id: string
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly limit: number
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly StorageSearchHit[]> {
    const scored: {
      readonly memory_version_id: string
      readonly object_id: string
      readonly revision: number
      readonly object_kind: 'fact' | 'episode' | 'procedure'
      readonly namespace: QualifiedNamespace
      readonly score: number
      readonly chunk_offset?: { readonly start: number; readonly end: number } | undefined
    }[] = []

    const visibleFacts = await this.listFacts({
      tenant_id: input.tenant_id,
      namespaces: input.namespaces,
      valid_time: input.valid_time,
      recorded_time_cutoff: input.recorded_time_cutoff,
      include_superseded: input.activeOnly !== true,
      activeOnly: input.activeOnly,
    })
    for (const f of visibleFacts) {
      if (f.retention_status !== 'active') continue
      if (f.embedding_space_id !== input.embedding_space_id || f.embedding_vector === undefined) continue
      const sim = dotCosine(input.query_vector, f.embedding_vector)
      if (sim > -1) {
        scored.push({
          memory_version_id: `F:${f.fact_id}:v${f.revision}`,
          object_id: f.fact_id,
          revision: f.revision,
          object_kind: 'fact',
          namespace: f.namespace,
          score: sim,
        })
      }
    }

    const episodes = await this.listEpisodes(input.tenant_id, input.namespaces, 1000)
    for (const ep of episodes) {
      if (ep.retention_status !== 'active') continue
      if (Date.parse(ep.created_at) > Date.parse(input.recorded_time_cutoff)) continue
      if (ep.embedding_space_id === input.embedding_space_id && ep.embedding_vector !== undefined) {
        const sim = dotCosine(input.query_vector, ep.embedding_vector)
        if (sim > -1) {
          scored.push({
            memory_version_id: `E:${ep.episode_id}:v${ep.revision}`,
            object_id: ep.episode_id,
            revision: ep.revision,
            object_kind: 'episode',
            namespace: ep.namespace,
            score: sim,
          })
        }
      }
      for (const ch of ep.chunks) {
        if (ch.embedding_space_id !== input.embedding_space_id || ch.embedding_vector === undefined) continue
        const sim = dotCosine(input.query_vector, ch.embedding_vector)
        if (sim > -1) {
          scored.push({
            memory_version_id: `E:${ep.episode_id}:v${ep.revision}`,
            object_id: ep.episode_id,
            revision: ep.revision,
            object_kind: 'episode',
            namespace: ep.namespace,
            score: sim,
            chunk_offset: { start: ch.start_code_point, end: ch.end_code_point },
          })
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.memory_version_id.localeCompare(b.memory_version_id))
    return scored.slice(0, input.limit).map((entry, idx) => ({
      memory_version_id: entry.memory_version_id,
      object_id: entry.object_id,
      revision: entry.revision,
      object_kind: entry.object_kind,
      namespace: entry.namespace,
      raw_score: entry.score,
      rank: idx + 1,
      ...(entry.chunk_offset === undefined ? {} : { chunk_offset: entry.chunk_offset }),
    }))
  }

  /** @inheritdoc */
  async verifyLiveCandidates(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    candidateVersionIds: readonly string[],
    validTime: ValidTimeFilter,
    recordedCutoffIso: string,
  ): Promise<ReadonlyMap<string, RetrievalCandidate>> {
    const nsSet = new Set(namespaces)
    const wanted = new Set(candidateVersionIds)
    const out = new Map<string, RetrievalCandidate>()

    for (const f of this.#factRows) {
      const vid = `F:${f.fact_id}:v${f.revision}`
      if (!wanted.has(vid) && !wanted.has(f.fact_id)) continue
      if (f.tenant_id !== tenantId || !nsSet.has(f.namespace)) continue
      if (f.retention_status !== 'active' || this.#tombstones.has(`${tenantId}|${f.fact_id}`)) continue
      if (!isFactBitemporallyVisible(f, validTime, recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: f.fact_id,
        revision: f.revision,
        object_kind: 'fact',
        namespace: f.namespace,
        text: f.statement,
        epistemic_kind: f.epistemic_kind,
        epistemic_status: f.epistemic_status,
        valid_from: f.valid_from,
        valid_to: f.valid_to,
        recorded_from: f.recorded_from,
        source_refs: f.source_refs,
        mandatory_constraint: f.mandatory_constraint,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
      })
    }

    for (const ep of this.#episodes.values()) {
      const vid = `E:${ep.episode_id}:v${ep.revision}`
      if (!wanted.has(vid) && !wanted.has(ep.episode_id)) continue
      if (ep.tenant_id !== tenantId || !nsSet.has(ep.namespace)) continue
      if (ep.retention_status !== 'active' || this.#tombstones.has(`${tenantId}|${ep.episode_id}`)) continue
      if (Date.parse(ep.created_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: ep.episode_id,
        revision: ep.revision,
        object_kind: 'episode',
        namespace: ep.namespace,
        text: `${ep.title}: ${ep.summary}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: ep.event_start_time,
        valid_to: ep.event_end_time,
        recorded_from: ep.created_at,
        source_refs: ep.summary_claims.flatMap(c => c.source_refs),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
      })
    }

    for (const p of this.#procedures.values()) {
      const vid = `P:${p.procedure_id}:v${p.revision}`
      if (!wanted.has(vid) && !wanted.has(p.procedure_id)) continue
      if (p.tenant_id !== tenantId || !nsSet.has(p.namespace)) continue
      if (p.retention_status !== 'active' || this.#tombstones.has(`${tenantId}|${p.procedure_id}`)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: p.procedure_id,
        revision: p.revision,
        object_kind: 'procedure',
        namespace: p.namespace,
        text: `[procedure:${p.goal_type}] steps: ${p.steps.join(' -> ')}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: p.created_at,
        valid_to: null,
        recorded_from: p.updated_at,
        source_refs: [],
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        environment_fingerprint: p.environment_fingerprint,
        preconditions: p.preconditions,
        validation_status: p.validation_status,
      })
    }

    for (const psg of this.#passages.values()) {
      const vid = `L0:${psg.passage_id}:v1`
      if (!wanted.has(vid) && !wanted.has(psg.passage_id)) continue
      if (psg.tenant_id !== tenantId || !nsSet.has(psg.namespace)) continue
      if (
        psg.retention_status !== 'active'
        || this.#tombstones.has(`${tenantId}|${psg.passage_id}`)
        || this.#tombstones.has(`${tenantId}|${vid}`)
        || this.#tombstones.has(`${tenantId}|${psg.observation_id}`)
      ) {
        continue
      }
      if (!isPassageTimeVisible(psg, validTime, recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: psg.passage_id,
        revision: 1,
        object_kind: 'raw_passage',
        layer: 0,
        namespace: psg.namespace,
        text: psg.indexed_text,
        epistemic_kind: psg.source_kind === 'tool_result' ? 'observed_fact' : 'reported_fact',
        epistemic_status: 'supported',
        valid_from: psg.event_time ?? psg.recorded_at,
        valid_to: null,
        recorded_from: psg.recorded_at,
        source_refs: [{
          observation_id: psg.observation_id,
          start: psg.start_code_point,
          end: psg.end_code_point,
          source_content_hash: psg.content_hash,
          passage_id: psg.passage_id,
        }],
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        passage_id: psg.passage_id,
        session_id: psg.session_id,
        sequence: psg.sequence,
        speaker_role: psg.speaker_role,
        epistemic_role: psg.epistemic_role,
      })
    }

    for (const tr of this.#trajectories.values()) {
      const vid = `T:${tr.trajectory_id}:v1`
      if (!wanted.has(vid) && !wanted.has(tr.trajectory_id)) continue
      if (tr.tenant_id !== tenantId || !nsSet.has(tr.namespace)) continue
      if (
        tr.retention_status !== 'active'
        || this.#tombstones.has(`${tenantId}|${tr.trajectory_id}`)
        || this.#tombstones.has(`${tenantId}|${vid}`)
        || this.#tombstones.has(`${tenantId}|${tr.observation_id}`)
      ) {
        continue
      }
      if (Date.parse(tr.recorded_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: tr.trajectory_id,
        revision: 1,
        object_kind: 'trajectory',
        layer: 1,
        namespace: tr.namespace,
        text: `[env:${tr.environment_id}] [goal:${tr.goal}] [action:${tr.action_taken}] [outcome:${tr.outcome}]${tr.pitfall_or_constraint !== null ? ` [constraint:${tr.pitfall_or_constraint}]` : ''}`,
        epistemic_kind: 'observed_fact',
        epistemic_status: 'supported',
        valid_from: tr.event_time ?? tr.recorded_at,
        valid_to: null,
        recorded_from: tr.recorded_at,
        source_refs: tr.source_refs,
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        environment_fingerprint: tr.environment_id,
        preconditions: tr.preconditions,
        session_id: tr.session_id,
        sequence: tr.sequence,
      })
    }

    for (const mc of this.#memcells.values()) {
      const vid = `MC:${mc.memcell_id}:v1`
      if (!wanted.has(vid) && !wanted.has(mc.memcell_id)) continue
      if (mc.tenant_id !== tenantId || !nsSet.has(mc.namespace)) continue
      if (
        mc.retention_status !== 'active'
        || this.#tombstones.has(`${tenantId}|${mc.memcell_id}`)
        || this.#tombstones.has(`${tenantId}|${vid}`)
        || mc.observation_ids.some(oid => this.#tombstones.has(`${tenantId}|${oid}`))
      ) {
        continue
      }
      if (!isMemCellTimeVisible(mc, validTime, recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: mc.memcell_id,
        revision: 1,
        object_kind: 'memcell',
        layer: 0,
        namespace: mc.namespace,
        text: mc.text,
        epistemic_kind: 'reported_fact',
        epistemic_status: 'supported',
        valid_from: mc.time_start ?? mc.created_at,
        valid_to: mc.time_end,
        recorded_from: mc.created_at,
        source_refs: mc.observation_ids.map(oid => ({
          observation_id: oid,
          start: 0,
          end: 0,
          source_content_hash: mc.content_hash,
        })),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        memcell_id: mc.memcell_id,
        session_id: mc.session_id,
        sequence: mc.seq_start,
      })
    }

    for (const mm of this.#mentalModels.values()) {
      const vid = `MM:${mm.model_id}:v1`
      if (!wanted.has(vid) && !wanted.has(mm.model_id)) continue
      if (mm.tenant_id !== tenantId || !nsSet.has(mm.namespace)) continue
      if (
        this.#tombstones.has(`${tenantId}|${mm.model_id}`)
        || this.#tombstones.has(`${tenantId}|${vid}`)
        || mm.source_observation_ids.some(oid => this.#tombstones.has(`${tenantId}|${oid}`))
        || mm.source_fact_ids.some(fid => this.#tombstones.has(`${tenantId}|${fid}`))
      ) {
        continue
      }
      if (Date.parse(mm.updated_at) > Date.parse(recordedCutoffIso)) continue
      out.set(vid, {
        memory_version_id: vid,
        object_id: mm.model_id,
        revision: mm.version,
        object_kind: 'mental_model',
        layer: 2,
        namespace: mm.namespace,
        text: mm.content,
        title: mm.title,
        epistemic_kind: 'reported_fact',
        epistemic_status: 'supported',
        valid_from: mm.updated_at,
        valid_to: null,
        recorded_from: mm.updated_at,
        source_refs: mm.source_observation_ids.map(oid => ({
          observation_id: oid,
          start: 0,
          end: 0,
          source_content_hash: mm.content_hash,
        })),
        mandatory_constraint: false,
        channel_ranks: {},
        rrf_score: 0,
        retrieval_relevance_score: 0,
        rerank_degraded: false,
        activation_weight: 1,
        utility_estimate: null,
        final_rank_score: 0,
        mental_model_key: mm.model_key,
        mental_model_kind: mm.model_kind,
      })
    }

    return out
  }

  /** @inheritdoc */
  async finalizeReadLinearization(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly query_id: string
    readonly context_pack_id: string
    readonly retrieved_ids: readonly string[]
    readonly presented_ids: readonly string[]
    readonly now_iso: string
  }): Promise<ExposureReceipt> {
    const scopeEpochs: Record<string, number> = {}
    for (const ns of input.namespaces) {
      scopeEpochs[ns] = this.#ensureScope(input.tenant_id, ns).deletion_epoch
    }
    const removed: string[] = []
    const kept: string[] = []
    for (const pid of input.presented_ids) {
      const rawId = pid.includes(':') ? (pid.split(':')[1] ?? pid) : pid
      const passageObsId = pid.startsWith('L0:') ? this.#passages.get(rawId)?.observation_id : undefined
      const trajObsId = pid.startsWith('T:') ? this.#trajectories.get(rawId)?.observation_id : undefined
      const memcell = pid.startsWith('MC:') ? this.#memcells.get(rawId) : undefined
      const mentalModel = pid.startsWith('MM:') ? this.#mentalModels.get(rawId) : undefined
      const memcellRevoked = memcell !== undefined && (
        memcell.retention_status !== 'active'
        || memcell.observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
      )
      const mentalModelRevoked = mentalModel !== undefined && (
        mentalModel.source_observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
        || mentalModel.source_fact_ids.some(fid => this.#tombstones.has(`${input.tenant_id}|${fid}`))
      )
      if (
        this.#tombstones.has(`${input.tenant_id}|${pid}`)
        || this.#tombstones.has(`${input.tenant_id}|${rawId}`)
        || (passageObsId !== undefined && this.#tombstones.has(`${input.tenant_id}|${passageObsId}`))
        || (trajObsId !== undefined && this.#tombstones.has(`${input.tenant_id}|${trajObsId}`))
        || memcellRevoked
        || mentalModelRevoked
      ) {
        removed.push(pid)
      } else {
        kept.push(pid)
      }
    }
    const receipt: ExposureReceipt = {
      exposure_receipt_id: `exp_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
      query_id: input.query_id,
      context_pack_id: input.context_pack_id,
      linearized_at: input.now_iso,
      scope_epochs: scopeEpochs,
      retrieved_ids: [...input.retrieved_ids],
      presented_ids: kept,
      removed_at_gate_ids: removed,
    }
    this.#exposures.set(`${input.tenant_id}|${input.query_id}|${input.context_pack_id}`, receipt)
    return receipt
  }

  /** @inheritdoc */
  async getExposureReceipt(tenantId: string, queryId: string, contextPackId: string): Promise<ExposureReceipt | null> {
    return this.#exposures.get(`${tenantId}|${queryId}|${contextPackId}`) ?? null
  }

  /** @inheritdoc */
  async saveGraphEdge(edge: GraphRelationEdge): Promise<void> {
    this.#edges.set(edge.edge_id, edge)
  }

  /** @inheritdoc */
  async listAuthorizedGraphEdges(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly valid_time: ValidTimeFilter
    readonly recorded_time_cutoff: string
    readonly activeOnly?: boolean | undefined
  }): Promise<readonly GraphRelationEdge[]> {
    const nsSet = new Set(input.namespaces)
    const tauR = Date.parse(input.recorded_time_cutoff)
    return [...this.#edges.values()].filter((edge) => {
      if (edge.tenant_id !== input.tenant_id || !nsSet.has(edge.namespace)) return false
      if (edge.retention_status !== 'active') return false
      if (input.activeOnly === true && edge.valid_to !== null) return false
      if (this.#tombstones.has(`${input.tenant_id}|${edge.source_id}`) || this.#tombstones.has(`${input.tenant_id}|${edge.target_id}`)) {
        return false
      }
      const rStart = Date.parse(edge.recorded_from)
      const rEnd = edge.recorded_to === null ? Number.POSITIVE_INFINITY : Date.parse(edge.recorded_to)
      return Number.isNaN(tauR) || (rStart <= tauR && tauR < rEnd)
    })
  }

  /** @inheritdoc */
  async getGraphProjection(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly center_id: string | null
    readonly max_hops: number
    readonly max_nodes: number
  }): Promise<GraphProjectionResult> {
    const allEdges = [...this.#edges.values()].filter(
      e => e.tenant_id === input.tenant_id && e.namespace === input.namespace && e.retention_status === 'active',
    )
    const includedNodes = new Set<string>()
    let selectedEdges = allEdges

    if (input.center_id !== null) {
      includedNodes.add(input.center_id)
      let frontier = new Set<string>([input.center_id])
      for (let hop = 0; hop < input.max_hops; hop += 1) {
        const nextFrontier = new Set<string>()
        for (const e of allEdges) {
          if (frontier.has(e.source_id) && !includedNodes.has(e.target_id)) {
            nextFrontier.add(e.target_id)
            includedNodes.add(e.target_id)
          }
          if (frontier.has(e.target_id) && !includedNodes.has(e.source_id)) {
            nextFrontier.add(e.source_id)
            includedNodes.add(e.source_id)
          }
          if (includedNodes.size >= input.max_nodes) break
        }
        frontier = nextFrontier
        if (frontier.size === 0 || includedNodes.size >= input.max_nodes) break
      }
      selectedEdges = allEdges.filter(e => includedNodes.has(e.source_id) && includedNodes.has(e.target_id))
    } else {
      for (const e of allEdges) {
        includedNodes.add(e.source_id)
        includedNodes.add(e.target_id)
        if (includedNodes.size >= input.max_nodes) break
      }
    }

    const nodeIds = [...includedNodes].slice(0, input.max_nodes)
    const nodes = nodeIds.map((id) => {
      const fact = this.#factRows.find(f => f.fact_id === id && f.recorded_to === null)
      if (fact !== undefined) {
        return { id, kind: 'fact' as const, label: fact.statement, epistemic_status: fact.epistemic_status }
      }
      const ep = this.#episodes.get(id)
      if (ep !== undefined) return { id, kind: 'episode' as const, label: ep.title }
      const obs = this.#observationsById.get(id)
      if (obs !== undefined) return { id, kind: 'observation' as const, label: (obs.content ?? id).slice(0, 80) }
      return { id, kind: 'entity' as const, label: id }
    })

    return {
      namespace: input.namespace,
      center_id: input.center_id,
      max_hops: input.max_hops,
      nodes,
      edges: selectedEdges,
      truncated: includedNodes.size > input.max_nodes,
    }
  }

  /** @inheritdoc */
  async saveProcedure(procedure: ProceduralMemoryRecord): Promise<void> {
    this.#procedures.set(procedure.procedure_id, procedure)
  }

  /** @inheritdoc */
  async listProcedures(input: {
    readonly tenant_id: string
    readonly namespaces: readonly QualifiedNamespace[]
    readonly goal_type?: string | undefined
    readonly environment_fingerprint?: string | undefined
    readonly include_unvalidated?: boolean | undefined
  }): Promise<readonly ProceduralMemoryRecord[]> {
    const nsSet = new Set(input.namespaces)
    return [...this.#procedures.values()].filter((p) => {
      if (p.tenant_id !== input.tenant_id || !nsSet.has(p.namespace) || p.retention_status !== 'active') return false
      if (input.goal_type !== undefined && p.goal_type !== input.goal_type) return false
      if (input.environment_fingerprint !== undefined && p.environment_fingerprint !== input.environment_fingerprint) return false
      if (input.include_unvalidated !== true && p.validation_status !== 'sandbox_validated' && p.validation_status !== 'in_use') {
        return false
      }
      return true
    })
  }

  /** @inheritdoc */
  async isFeedbackProcessed(tenantId: string, feedbackEventId: string, revision: number): Promise<boolean> {
    return this.#feedbackProcessed.has(`${tenantId}|${feedbackEventId}|${revision}`)
  }

  /** @inheritdoc */
  async recordFeedbackEvent(event: FeedbackEvent): Promise<void> {
    this.#feedbackProcessed.add(`${event.tenant_id}|${event.feedback_event_id}|${event.revision}`)
    this.#feedbackEvents.push(event)
  }

  /** @inheritdoc */
  async getMemoryUtility(
    tenantId: string,
    memoryId: string,
    taskFamily: string,
    environmentVersion: string,
  ): Promise<MemoryUtilityRecord | null> {
    return this.#utilities.get(`${tenantId}|${memoryId}|${taskFamily}|${environmentVersion}`) ?? null
  }

  /** @inheritdoc */
  async saveMemoryUtility(record: MemoryUtilityRecord): Promise<void> {
    this.#utilities.set(
      `${record.tenant_id}|${record.memory_id}|${record.task_family}|${record.environment_version}`,
      record,
    )
  }

  /** @inheritdoc */
  async listReviewHistory(tenantId: string, memoryId: string): Promise<readonly ReviewHistoryEntry[]> {
    return [...(this.#reviewHistory.get(`${tenantId}|${memoryId}`) ?? [])]
  }

  /** @inheritdoc */
  async commitFsrsReview(input: {
    readonly tenant_id: string
    readonly memory_id: string
    readonly expected_state_version: number
    readonly new_state: FsrsMemoryState
    readonly entry: ReviewHistoryEntry
    readonly superseded_revisions?: readonly { readonly review_id: string; readonly revision: number }[] | undefined
  }): Promise<void> {
    const key = `${input.tenant_id}|${input.memory_id}`
    const current = this.#fsrsStates.get(key)
    const curVer = current?.state_version ?? 0
    if (curVer !== input.expected_state_version) {
      throw new MemoryPipelineError({
        code: 'VERSION_CONFLICT',
        message: `FSRS CAS conflict on "${input.memory_id}": expected version ${input.expected_state_version}, got ${curVer}`,
      })
    }
    this.#fsrsStates.set(key, input.new_state)
    const list = this.#reviewHistory.get(key) ?? []
    if (input.superseded_revisions !== undefined && input.superseded_revisions.length > 0) {
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i]
        if (
          item !== undefined
          && input.superseded_revisions.some(s => s.review_id === item.review_id && s.revision === item.revision)
        ) {
          list[i] = { ...item, superseded: true }
        }
      }
    }
    list.push(input.entry)
    this.#reviewHistory.set(key, list)
  }

  /** @inheritdoc */
  async getFsrsState(tenantId: string, memoryId: string): Promise<FsrsMemoryState | null> {
    return this.#fsrsStates.get(`${tenantId}|${memoryId}`) ?? null
  }

  /** @inheritdoc */
  async enqueueJob(
    job: Omit<MemoryJobRecord, 'job_id' | 'attempts' | 'fence' | 'leased_until' | 'lease_owner' | 'result_ref'>,
  ): Promise<MemoryJobRecord> {
    const idem = `${job.tenant_id}|${job.job_type}|${job.idempotency_key}`
    const existingId = this.#jobByIdemKey.get(idem)
    if (existingId !== undefined) {
      const existing = this.#jobs.get(existingId)
      if (existing !== undefined) return existing
    }
    const jobId = `job_${randomUUID().replaceAll('-', '').slice(0, 18)}`
    const record: MemoryJobRecord = {
      ...job,
      job_id: jobId,
      leased_until: null,
      lease_owner: null,
      fence: 0,
      attempts: 0,
      result_ref: null,
    }
    this.#jobs.set(jobId, record)
    this.#jobByIdemKey.set(idem, jobId)
    return record
  }

  /** @inheritdoc */
  async getJob(tenantId: string, jobId: string): Promise<MemoryJobRecord | null> {
    const job = this.#jobs.get(jobId)
    return job !== undefined && job.tenant_id === tenantId ? job : null
  }

  /** @inheritdoc */
  async setRetentionStatus(tenantId: string, memoryId: string, status: 'active' | 'archived'): Promise<void> {
    for (let i = 0; i < this.#factRows.length; i += 1) {
      const row = this.#factRows[i]
      if (row !== undefined && row.tenant_id === tenantId && row.fact_id === memoryId) {
        this.#factRows[i] = { ...row, retention_status: status }
      }
    }
    const ep = this.#episodes.get(memoryId)
    if (ep !== undefined && ep.tenant_id === tenantId) {
      this.#episodes.set(memoryId, { ...ep, retention_status: status })
    }
  }

  /** @inheritdoc */
  async executeDeletionClosure(input: {
    readonly tenant_id: string
    readonly namespace: QualifiedNamespace
    readonly request_id: string
    readonly observation_ids: readonly string[]
    readonly episode_ids: readonly string[]
    readonly fact_ids: readonly string[]
    readonly delete_entire_namespace: boolean
    readonly now_iso: string
  }): Promise<{
    readonly deletion_epoch: number
    readonly closure: DeletionClosure
    readonly cancelled_job_ids: readonly string[]
    readonly revalidated_fact_ids: readonly string[]
  }> {
    const scope = this.#ensureScope(input.tenant_id, input.namespace)
    scope.deletion_epoch += 1
    scope.log_position += 1

    const delObs = new Set<string>(input.observation_ids)
    const delEps = new Set<string>(input.episode_ids)
    const delFacts = new Set<string>(input.fact_ids)
    const delChunks = new Set<string>()
    const delPassages = new Set<string>()
    const delTrajectories = new Set<string>()
    const delMemCells = new Set<string>()
    const delMentalModels = new Set<string>()
    const revalFacts = new Set<string>()
    const delEdges = new Set<string>()

    if (input.delete_entire_namespace) {
      for (const o of this.#observationsById.values()) {
        if (o.tenant_id === input.tenant_id && o.namespace === input.namespace) delObs.add(o.observation_id)
      }
      for (const psg of this.#passages.values()) {
        if (psg.tenant_id === input.tenant_id && psg.namespace === input.namespace) delPassages.add(psg.passage_id)
      }
      for (const tr of this.#trajectories.values()) {
        if (tr.tenant_id === input.tenant_id && tr.namespace === input.namespace) delTrajectories.add(tr.trajectory_id)
      }
      for (const mc of this.#memcells.values()) {
        if (mc.tenant_id === input.tenant_id && mc.namespace === input.namespace) delMemCells.add(mc.memcell_id)
      }
      for (const mm of this.#mentalModels.values()) {
        if (mm.tenant_id === input.tenant_id && mm.namespace === input.namespace) delMentalModels.add(mm.model_id)
      }
      for (const ep of this.#episodes.values()) {
        if (ep.tenant_id === input.tenant_id && ep.namespace === input.namespace) delEps.add(ep.episode_id)
      }
      for (const f of this.#factRows) {
        if (f.tenant_id === input.tenant_id && f.namespace === input.namespace) delFacts.add(f.fact_id)
      }
    }

    // Least fixed point expansion D_closure = mu D (D_0 U Child(D)) (LIFE-02)
    let changed = true
    while (changed) {
      changed = false
      for (const ep of this.#episodes.values()) {
        if (ep.tenant_id !== input.tenant_id || ep.namespace !== input.namespace) continue
        if (!delEps.has(ep.episode_id) && ep.observation_ids.some(oid => delObs.has(oid))) {
          delEps.add(ep.episode_id)
          changed = true
        }
      }
      for (const f of this.#factRows) {
        if (f.tenant_id !== input.tenant_id || f.namespace !== input.namespace) continue
        if (delFacts.has(f.fact_id) || revalFacts.has(f.fact_id)) continue
        const affectedRefs = f.source_refs.filter(r => delObs.has(r.observation_id))
        if (affectedRefs.length === 0) continue
        const survivingRefs = f.source_refs.filter(r => !delObs.has(r.observation_id))
        if (survivingRefs.length === 0) {
          delFacts.add(f.fact_id)
          changed = true
        } else {
          revalFacts.add(f.fact_id)
        }
      }
      for (const psg of this.#passages.values()) {
        if (psg.tenant_id !== input.tenant_id || psg.namespace !== input.namespace) continue
        if (!delPassages.has(psg.passage_id) && delObs.has(psg.observation_id)) {
          delPassages.add(psg.passage_id)
          changed = true
        }
      }
      for (const tr of this.#trajectories.values()) {
        if (tr.tenant_id !== input.tenant_id || tr.namespace !== input.namespace) continue
        if (
          !delTrajectories.has(tr.trajectory_id)
          && (delObs.has(tr.observation_id) || (tr.episode_id !== null && delEps.has(tr.episode_id)))
        ) {
          delTrajectories.add(tr.trajectory_id)
          changed = true
        }
      }
      for (const mc of this.#memcells.values()) {
        if (mc.tenant_id !== input.tenant_id || mc.namespace !== input.namespace) continue
        if (!delMemCells.has(mc.memcell_id) && mc.observation_ids.some(oid => delObs.has(oid))) {
          delMemCells.add(mc.memcell_id)
          changed = true
        }
      }
      for (const mm of this.#mentalModels.values()) {
        if (mm.tenant_id !== input.tenant_id || mm.namespace !== input.namespace) continue
        if (
          !delMentalModels.has(mm.model_id)
          && (
            mm.source_observation_ids.some(oid => delObs.has(oid))
            || mm.source_fact_ids.some(fid => delFacts.has(fid))
            || mm.source_memcell_ids.some(mcid => delMemCells.has(mcid))
          )
        ) {
          delMentalModels.add(mm.model_id)
          changed = true
        }
      }
    }

    // Tombstone & purge observations, passages, trajectories, memcells, mental_models, episodes, chunks, facts, and edges
    for (const mcid of delMemCells) {
      this.#tombstones.add(`${input.tenant_id}|${mcid}`)
      this.#tombstones.add(`${input.tenant_id}|MC:${mcid}:v1`)
      const mc = this.#memcells.get(mcid)
      if (mc !== undefined) {
        this.#memcellByHash.delete(`${mc.tenant_id}|${mc.namespace}|${mc.content_hash}`)
        this.#memcells.set(mcid, { ...mc, retention_status: 'purged', embedding_vector: undefined })
      }
    }
    for (const mmid of delMentalModels) {
      this.#tombstones.add(`${input.tenant_id}|${mmid}`)
      this.#tombstones.add(`${input.tenant_id}|MM:${mmid}:v1`)
      const mm = this.#mentalModels.get(mmid)
      if (mm !== undefined) {
        this.#mentalModelByKey.delete(`${mm.tenant_id}|${mm.namespace}|${mm.model_key}`)
        this.#mentalModels.delete(mmid)
      }
    }
    for (const pid of delPassages) {
      this.#tombstones.add(`${input.tenant_id}|${pid}`)
      this.#tombstones.add(`${input.tenant_id}|L0:${pid}:v1`)
      const psg = this.#passages.get(pid)
      if (psg !== undefined) {
        this.#passageByOrdinal.delete(`${psg.tenant_id}|${psg.namespace}|${psg.observation_id}|${psg.passage_ordinal}`)
        this.#passageByHash.delete(`${psg.tenant_id}|${psg.namespace}|${psg.observation_id}|${psg.content_hash}`)
        this.#passages.set(pid, { ...psg, retention_status: 'purged', embedding_vector: undefined })
      }
    }
    for (const tid of delTrajectories) {
      this.#tombstones.add(`${input.tenant_id}|${tid}`)
      this.#tombstones.add(`${input.tenant_id}|T:${tid}:v1`)
      const tr = this.#trajectories.get(tid)
      if (tr !== undefined) {
        this.#trajectoryByHash.delete(`${tr.tenant_id}|${tr.namespace}|${tr.content_hash}`)
        this.#trajectories.set(tid, { ...tr, retention_status: 'purged' })
      }
    }
    for (const oid of delObs) {
      this.#tombstones.add(`${input.tenant_id}|${oid}`)
      const obs = this.#observationsById.get(oid)
      if (obs !== undefined) {
        this.#observationsById.delete(oid)
        this.#observationsByDedup.delete(obs.dedup_key)
      }
    }
    for (const eid of delEps) {
      this.#tombstones.add(`${input.tenant_id}|${eid}`)
      const ep = this.#episodes.get(eid)
      if (ep !== undefined) {
        for (const ch of ep.chunks) {
          delChunks.add(ch.chunk_id)
          this.#chunks.delete(ch.chunk_id)
        }
        this.#episodes.set(eid, { ...ep, retention_status: 'purged', embedding_vector: undefined })
      }
    }
    for (let i = 0; i < this.#factRows.length; i += 1) {
      const f = this.#factRows[i]
      if (f === undefined || f.tenant_id !== input.tenant_id) continue
      if (delFacts.has(f.fact_id)) {
        this.#tombstones.add(`${input.tenant_id}|${f.fact_id}`)
        this.#tombstones.add(`${input.tenant_id}|F:${f.fact_id}:v${f.revision}`)
        this.#factRows[i] = { ...f, retention_status: 'purged', embedding_vector: undefined }
      } else if (revalFacts.has(f.fact_id) && f.recorded_to === null) {
        const survivingRefs = f.source_refs.filter(r => !delObs.has(r.observation_id))
        const survivingFamilies = [
          ...new Set(survivingRefs.map(r => r.evidence_family_id ?? r.original_source_id ?? r.observation_id)),
        ].sort()
        this.#factRows[i] = {
          ...f,
          source_refs: survivingRefs,
          independent_evidence_families: survivingFamilies,
        }
      }
    }
    for (const [edgeId, edge] of this.#edges.entries()) {
      if (edge.tenant_id !== input.tenant_id) continue
      if (
        delObs.has(edge.source_id)
        || delObs.has(edge.target_id)
        || delEps.has(edge.source_id)
        || delEps.has(edge.target_id)
        || delFacts.has(edge.source_id)
        || delFacts.has(edge.target_id)
      ) {
        delEdges.add(edgeId)
        this.#edges.delete(edgeId)
      }
    }

    // Remove deleted observations from Working States so read-your-writes never leaks deleted content
    for (const [wsKey, ws] of this.#workingStates.entries()) {
      if (ws.tenant_id !== input.tenant_id || ws.namespace !== input.namespace) continue
      this.#workingStates.set(wsKey, {
        ...ws,
        recent_observations: ws.recent_observations.filter(o => !delObs.has(o.observation_id)),
        constraints: ws.constraints.filter(c => !delObs.has(c.observation_id)),
        updated_at: input.now_iso,
        version: ws.version + 1,
      })
    }

    // Cancel in-flight pending/running jobs referencing deleted scope/objects
    const cancelledJobIds: string[] = []
    for (const [jid, job] of this.#jobs.entries()) {
      if (job.tenant_id !== input.tenant_id) continue
      if (job.status !== 'pending' && job.status !== 'running' && job.status !== 'retry') continue
      if (job.payload['namespace'] === input.namespace) {
        this.#jobs.set(jid, { ...job, status: 'cancelled' })
        cancelledJobIds.push(jid)
      }
    }

    return {
      deletion_epoch: scope.deletion_epoch,
      closure: {
        root_ids: [...input.observation_ids, ...input.episode_ids, ...input.fact_ids],
        observation_ids: [...delObs],
        episode_ids: [...delEps],
        chunk_ids: [...delChunks],
        passage_ids: [...delPassages],
        trajectory_ids: [...delTrajectories],
        memcell_ids: [...delMemCells],
        mental_model_ids: [...delMentalModels],
        fact_ids_to_purge: [...delFacts],
        fact_ids_to_revalidate: [...revalFacts],
        relation_edge_ids: [...delEdges],
        cache_keys_invalidated: 0,
      },
      cancelled_job_ids: cancelledJobIds,
      revalidated_fact_ids: [...revalFacts],
    }
  }

  /** @inheritdoc */
  async areAnyTombstoned(tenantId: string, ids: readonly string[]): Promise<boolean> {
    return ids.some(id => this.#tombstones.has(`${tenantId}|${id}`))
  }

  /** @inheritdoc */
  async recordModelRun(run: ModelRunRecord): Promise<void> {
    this.#modelRuns.push(run)
  }

  /** @inheritdoc */
  async listModelRuns(tenantId: string, limit = 500): Promise<readonly ModelRunRecord[]> {
    return this.#modelRuns
      .filter(r => r.tenant_id === tenantId)
      .slice(-Math.max(1, limit))
  }

  /** @inheritdoc */
  async getWatermarks(tenantId: string, namespace: QualifiedNamespace): Promise<WatermarkSnapshot> {
    const scope = this.#ensureScope(tenantId, namespace)
    let maxSeq = 0
    for (const [k, v] of this.#sessionSeq.entries()) {
      if (k.startsWith(`${tenantId}|${namespace}|`)) maxSeq = Math.max(maxSeq, v)
    }
    return {
      namespace,
      committed_sequence: maxSeq,
      namespace_log_position: scope.log_position,
      knowledge_watermark: scope.log_position,
      index_watermark: scope.log_position,
    }
  }

  /** @inheritdoc */
  async checkHealth(): Promise<{
    readonly ready: boolean
    readonly latency_ms: number
    readonly detail: string
    readonly index_ready: boolean
  }> {
    return { ready: true, latency_ms: 0, detail: 'in_memory_storage_ready', index_ready: true }
  }

  /** @inheritdoc */
  async commitRawPassages(input: CommitRawPassagesInput): Promise<CommitRawPassagesResult> {
    const scope = this.#ensureScope(input.tenant_id, input.namespace)
    const committed: RawPassageRecord[] = []
    let inserted = 0
    let dedup = 0

    for (const passage of input.passages) {
      const ordKey = `${input.tenant_id}|${input.namespace}|${input.observation_id}|${passage.passage_ordinal}`
      const hashKey = `${input.tenant_id}|${input.namespace}|${input.observation_id}|${passage.content_hash}`
      const existingId = this.#passageByOrdinal.get(ordKey) ?? this.#passageByHash.get(hashKey)
      if (existingId !== undefined) {
        const existing = this.#passages.get(existingId)
        if (existing !== undefined && existing.retention_status === 'active') {
          committed.push(existing)
          dedup += 1
          continue
        }
      }
      const normalized: RawPassageRecord = {
        ...passage,
        tenant_id: input.tenant_id,
        namespace: input.namespace,
        observation_id: input.observation_id,
      }
      this.#passages.set(normalized.passage_id, normalized)
      this.#passageByOrdinal.set(ordKey, normalized.passage_id)
      this.#passageByHash.set(hashKey, normalized.passage_id)
      committed.push(normalized)
      inserted += 1
    }

    if (inserted > 0) scope.log_position += 1
    return { committed, inserted_count: inserted, dedup_count: dedup }
  }

  /** @inheritdoc */
  async upsertPassageEmbeddings(input: UpsertPassageEmbeddingsInput): Promise<number> {
    let updated = 0
    for (const item of input.embeddings) {
      const existing = this.#passages.get(item.passage_id)
      if (
        existing === undefined
        || existing.tenant_id !== input.tenant_id
        || existing.namespace !== input.namespace
        || existing.retention_status !== 'active'
      ) {
        continue
      }
      this.#passages.set(item.passage_id, {
        ...existing,
        embedding_space_id: input.embedding_space_id,
        embedding_vector: [...item.vector],
        embedding_model_fingerprint: input.model_fingerprint,
      })
      updated += 1
    }
    return updated
  }

  /** @inheritdoc */
  async searchPassagesBm25(input: PassageBm25SearchInput): Promise<readonly PassageSearchHit[]> {
    const queryTerms = tokenizeLexical(input.query)
    if (queryTerms.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const docs: { readonly passage: RawPassageRecord; readonly terms: readonly string[] }[] = []

    for (const psg of this.#passages.values()) {
      if (psg.tenant_id !== input.tenant_id || !nsSet.has(psg.namespace)) continue
      if (input.session_id !== undefined && psg.session_id !== input.session_id) continue
      if (
        psg.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${psg.passage_id}`)
        || this.#tombstones.has(`${input.tenant_id}|${psg.observation_id}`)
      ) {
        continue
      }
      if (!isPassageTimeVisible(psg, input.valid_time, input.recorded_time_cutoff)) continue
      docs.push({ passage: psg, terms: tokenizeLexical(psg.indexed_text) })
    }

    if (docs.length === 0) return []
    const dfMap = new Map<string, number>()
    let totalLen = 0
    for (const doc of docs) {
      totalLen += doc.terms.length
      const uniq = new Set(doc.terms)
      for (const t of uniq) dfMap.set(t, (dfMap.get(t) ?? 0) + 1)
    }
    const avgLen = totalLen / docs.length

    return docs
      .map(doc => ({
        passage: doc.passage,
        score: computeBm25Score(queryTerms, doc.terms, avgLen, docs.length, dfMap),
      }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.passage.passage_id.localeCompare(b.passage.passage_id))
      .slice(0, input.limit)
      .map((entry, idx) => ({
        memory_version_id: `L0:${entry.passage.passage_id}:v1`,
        passage_id: entry.passage.passage_id,
        observation_id: entry.passage.observation_id,
        session_id: entry.passage.session_id,
        sequence: entry.passage.sequence,
        passage_ordinal: entry.passage.passage_ordinal,
        namespace: entry.passage.namespace,
        raw_score: entry.score,
        rank: idx + 1,
        passage: entry.passage,
      }))
  }

  /** @inheritdoc */
  async searchPassagesDense(input: PassageDenseSearchInput): Promise<readonly PassageSearchHit[]> {
    if (input.query_vector.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const scored: { readonly passage: RawPassageRecord; readonly score: number }[] = []

    for (const psg of this.#passages.values()) {
      if (psg.tenant_id !== input.tenant_id || !nsSet.has(psg.namespace)) continue
      if (input.session_id !== undefined && psg.session_id !== input.session_id) continue
      if (
        psg.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${psg.passage_id}`)
        || this.#tombstones.has(`${input.tenant_id}|${psg.observation_id}`)
      ) {
        continue
      }
      if (psg.embedding_space_id !== input.embedding_space_id || psg.embedding_vector === undefined) continue
      if (!isPassageTimeVisible(psg, input.valid_time, input.recorded_time_cutoff)) continue
      const sim = dotCosine(input.query_vector, psg.embedding_vector)
      if (sim > -1) scored.push({ passage: psg, score: sim })
    }

    scored.sort((a, b) => b.score - a.score || a.passage.passage_id.localeCompare(b.passage.passage_id))
    return scored.slice(0, input.limit).map((entry, idx) => ({
      memory_version_id: `L0:${entry.passage.passage_id}:v1`,
      passage_id: entry.passage.passage_id,
      observation_id: entry.passage.observation_id,
      session_id: entry.passage.session_id,
      sequence: entry.passage.sequence,
      passage_ordinal: entry.passage.passage_ordinal,
      namespace: entry.passage.namespace,
      raw_score: entry.score,
      rank: idx + 1,
      passage: entry.passage,
    }))
  }

  /** @inheritdoc */
  async getPassagesByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    passageIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly RawPassageRecord[]> {
    const nsSet = new Set(namespaces)
    const cutoffMs = recordedTimeCutoff !== undefined ? Date.parse(recordedTimeCutoff) : Number.POSITIVE_INFINITY
    const results: RawPassageRecord[] = []
    for (const pid of passageIds) {
      const psg = this.#passages.get(pid)
      if (psg === undefined || psg.tenant_id !== tenantId || !nsSet.has(psg.namespace)) continue
      if (
        psg.retention_status !== 'active'
        || this.#tombstones.has(`${tenantId}|${psg.passage_id}`)
        || this.#tombstones.has(`${tenantId}|${psg.observation_id}`)
      ) {
        continue
      }
      if (Number.isFinite(cutoffMs) && Date.parse(psg.recorded_at) > cutoffMs) continue
      results.push(psg)
    }
    return results
  }

  /** @inheritdoc */
  async fetchPassageNeighborWindow(input: FetchPassageWindowInput): Promise<readonly RawPassageRecord[]> {
    const minSeq = input.center_sequence - Math.max(0, input.window_radius)
    const maxSeq = input.center_sequence + Math.max(0, input.window_radius)
    const cutoffMs = Date.parse(input.recorded_time_cutoff)
    const matched: RawPassageRecord[] = []

    for (const psg of this.#passages.values()) {
      if (
        psg.tenant_id !== input.tenant_id
        || psg.namespace !== input.namespace
        || psg.session_id !== input.session_id
      ) {
        continue
      }
      if (psg.sequence < minSeq || psg.sequence > maxSeq) continue
      if (
        psg.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${psg.passage_id}`)
        || this.#tombstones.has(`${input.tenant_id}|${psg.observation_id}`)
      ) {
        continue
      }
      if (Number.isFinite(cutoffMs) && Date.parse(psg.recorded_at) > cutoffMs) continue
      matched.push(psg)
    }

    matched.sort((a, b) => a.sequence - b.sequence || a.passage_ordinal - b.passage_ordinal || a.passage_id.localeCompare(b.passage_id))
    return input.max_passages > 0 ? matched.slice(0, input.max_passages) : matched
  }

  /** @inheritdoc */
  async saveTrajectory(record: TrajectoryRecord): Promise<{ readonly trajectory_id: string; readonly dedup_hit: boolean }> {
    const hashKey = `${record.tenant_id}|${record.namespace}|${record.content_hash}`
    const existingId = this.#trajectoryByHash.get(hashKey)
    if (existingId !== undefined) {
      const existing = this.#trajectories.get(existingId)
      if (existing !== undefined && existing.retention_status === 'active') {
        return { trajectory_id: existing.trajectory_id, dedup_hit: true }
      }
    }
    this.#trajectories.set(record.trajectory_id, record)
    this.#trajectoryByHash.set(hashKey, record.trajectory_id)
    return { trajectory_id: record.trajectory_id, dedup_hit: false }
  }

  /** @inheritdoc */
  async searchTrajectories(input: TrajectorySearchInput): Promise<readonly TrajectoryRecord[]> {
    if (input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const cutoffMs = Date.parse(input.recorded_time_cutoff)
    const queryTerms = tokenizeLexical(input.query)
    const reqPreconditions = new Set((input.preconditions ?? []).map(p => p.toLowerCase()))

    const candidates: { readonly record: TrajectoryRecord; readonly terms: readonly string[]; readonly preOverlap: number }[] = []
    for (const tr of this.#trajectories.values()) {
      if (tr.tenant_id !== input.tenant_id || !nsSet.has(tr.namespace)) continue
      if (
        tr.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${tr.trajectory_id}`)
        || this.#tombstones.has(`${input.tenant_id}|${tr.observation_id}`)
      ) {
        continue
      }
      if (Number.isFinite(cutoffMs) && Date.parse(tr.recorded_at) > cutoffMs) continue
      if (input.environment_id !== undefined && tr.environment_id !== input.environment_id) continue
      if (input.domain !== undefined && tr.domain !== input.domain) continue
      if (input.outcome !== undefined && tr.outcome !== input.outcome) continue

      let preOverlap = 0
      if (reqPreconditions.size > 0) {
        for (const p of tr.preconditions) {
          if (reqPreconditions.has(p.toLowerCase())) preOverlap += 1
        }
      }
      const searchText = `${tr.environment_id} ${tr.domain} ${tr.goal} ${tr.state_before} ${tr.action_taken} ${tr.state_after} ${tr.pitfall_or_constraint ?? ''} ${tr.preconditions.join(' ')}`
      candidates.push({ record: tr, terms: tokenizeLexical(searchText), preOverlap })
    }

    if (candidates.length === 0) return []
    if (queryTerms.length === 0) {
      return candidates
        .sort((a, b) => b.preOverlap - a.preOverlap || Date.parse(b.record.recorded_at) - Date.parse(a.record.recorded_at))
        .slice(0, input.limit)
        .map(c => c.record)
    }

    const dfMap = new Map<string, number>()
    let totalLen = 0
    for (const c of candidates) {
      totalLen += c.terms.length
      for (const t of new Set(c.terms)) dfMap.set(t, (dfMap.get(t) ?? 0) + 1)
    }
    const avgLen = totalLen / candidates.length

    return candidates
      .map(c => ({
        record: c.record,
        score: computeBm25Score(queryTerms, c.terms, avgLen, candidates.length, dfMap) + c.preOverlap,
      }))
      .filter(c => c.score > 0)
      .sort((a, b) => b.score - a.score || a.record.trajectory_id.localeCompare(b.record.trajectory_id))
      .slice(0, input.limit)
      .map(c => c.record)
  }

  /** @inheritdoc */
  async commitMemCell(record: MemCellRecord): Promise<CommitMemCellResult> {
    const scope = this.#ensureScope(record.tenant_id, record.namespace)
    const hashKey = `${record.tenant_id}|${record.namespace}|${record.content_hash}`
    const existingId = this.#memcellByHash.get(hashKey)
    if (existingId !== undefined) {
      const existing = this.#memcells.get(existingId)
      if (existing !== undefined && existing.retention_status === 'active') {
        return { memcell: existing, dedup_hit: true }
      }
    }
    this.#memcells.set(record.memcell_id, record)
    this.#memcellByHash.set(hashKey, record.memcell_id)
    scope.log_position += 1
    return { memcell: record, dedup_hit: false }
  }

  /** @inheritdoc */
  async upsertMemCellEmbeddings(input: UpsertMemCellEmbeddingsInput): Promise<number> {
    let updated = 0
    for (const item of input.embeddings) {
      const existing = this.#memcells.get(item.memcell_id)
      if (
        existing === undefined
        || existing.tenant_id !== input.tenant_id
        || existing.namespace !== input.namespace
        || existing.retention_status !== 'active'
      ) {
        continue
      }
      this.#memcells.set(item.memcell_id, {
        ...existing,
        embedding_space_id: input.embedding_space_id,
        embedding_vector: [...item.vector],
        embedding_model_fingerprint: input.model_fingerprint,
      })
      updated += 1
    }
    return updated
  }

  /** @inheritdoc */
  async searchMemCellsBm25(input: MemCellBm25SearchInput): Promise<readonly MemCellSearchHit[]> {
    const queryTerms = tokenizeLexical(input.query)
    if (queryTerms.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const docs: { readonly memcell: MemCellRecord; readonly terms: readonly string[] }[] = []

    for (const mc of this.#memcells.values()) {
      if (mc.tenant_id !== input.tenant_id || !nsSet.has(mc.namespace)) continue
      if (input.session_id !== undefined && mc.session_id !== input.session_id) continue
      if (
        mc.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${mc.memcell_id}`)
        || mc.observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
      ) {
        continue
      }
      if (!isMemCellTimeVisible(mc, input.valid_time, input.recorded_time_cutoff)) continue
      docs.push({ memcell: mc, terms: tokenizeLexical(mc.text) })
    }

    if (docs.length === 0) return []
    const dfMap = new Map<string, number>()
    let totalLen = 0
    for (const doc of docs) {
      totalLen += doc.terms.length
      for (const t of new Set(doc.terms)) dfMap.set(t, (dfMap.get(t) ?? 0) + 1)
    }
    const avgLen = totalLen / docs.length

    return docs
      .map(doc => ({
        memcell: doc.memcell,
        score: computeBm25Score(queryTerms, doc.terms, avgLen, docs.length, dfMap),
      }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.memcell.memcell_id.localeCompare(b.memcell.memcell_id))
      .slice(0, input.limit)
      .map((entry, idx) => ({
        memory_version_id: `MC:${entry.memcell.memcell_id}:v1`,
        memcell_id: entry.memcell.memcell_id,
        session_id: entry.memcell.session_id,
        seq_start: entry.memcell.seq_start,
        seq_end: entry.memcell.seq_end,
        namespace: entry.memcell.namespace,
        raw_score: entry.score,
        rank: idx + 1,
        memcell: entry.memcell,
      }))
  }

  /** @inheritdoc */
  async searchMemCellsDense(input: MemCellDenseSearchInput): Promise<readonly MemCellSearchHit[]> {
    if (input.query_vector.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const scored: { readonly memcell: MemCellRecord; readonly score: number }[] = []

    for (const mc of this.#memcells.values()) {
      if (mc.tenant_id !== input.tenant_id || !nsSet.has(mc.namespace)) continue
      if (input.session_id !== undefined && mc.session_id !== input.session_id) continue
      if (
        mc.retention_status !== 'active'
        || this.#tombstones.has(`${input.tenant_id}|${mc.memcell_id}`)
        || mc.observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
      ) {
        continue
      }
      if (mc.embedding_space_id !== input.embedding_space_id || mc.embedding_vector === undefined) continue
      if (!isMemCellTimeVisible(mc, input.valid_time, input.recorded_time_cutoff)) continue
      const sim = dotCosine(input.query_vector, mc.embedding_vector)
      if (sim > -1) scored.push({ memcell: mc, score: sim })
    }

    scored.sort((a, b) => b.score - a.score || a.memcell.memcell_id.localeCompare(b.memcell.memcell_id))
    return scored.slice(0, input.limit).map((entry, idx) => ({
      memory_version_id: `MC:${entry.memcell.memcell_id}:v1`,
      memcell_id: entry.memcell.memcell_id,
      session_id: entry.memcell.session_id,
      seq_start: entry.memcell.seq_start,
      seq_end: entry.memcell.seq_end,
      namespace: entry.memcell.namespace,
      raw_score: entry.score,
      rank: idx + 1,
      memcell: entry.memcell,
    }))
  }

  /** @inheritdoc */
  async getMemCellsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    memcellIds: readonly string[],
    recordedTimeCutoff?: string,
  ): Promise<readonly MemCellRecord[]> {
    const nsSet = new Set(namespaces)
    const cutoffMs = recordedTimeCutoff !== undefined ? Date.parse(recordedTimeCutoff) : Number.POSITIVE_INFINITY
    const out: MemCellRecord[] = []
    for (const id of memcellIds) {
      const mc = this.#memcells.get(id)
      if (mc === undefined || mc.tenant_id !== tenantId || !nsSet.has(mc.namespace)) continue
      if (
        mc.retention_status !== 'active'
        || this.#tombstones.has(`${tenantId}|${mc.memcell_id}`)
        || mc.observation_ids.some(oid => this.#tombstones.has(`${tenantId}|${oid}`))
      ) {
        continue
      }
      if (Number.isFinite(cutoffMs) && Date.parse(mc.created_at) > cutoffMs) continue
      out.push(mc)
    }
    return out
  }

  /** @inheritdoc */
  async upsertMentalModel(record: MentalModelRecord): Promise<MentalModelRecord> {
    const scope = this.#ensureScope(record.tenant_id, record.namespace)
    const lookupKey = `${record.tenant_id}|${record.namespace}|${record.model_key}`
    const existingId = this.#mentalModelByKey.get(lookupKey)
    const existing = existingId !== undefined ? this.#mentalModels.get(existingId) : undefined
    const nextRecord: MentalModelRecord = existing !== undefined
      ? {
        ...record,
        model_id: existing.model_id,
        version: existing.version + 1,
      }
      : {
        ...record,
        version: Math.max(1, record.version),
      }
    this.#mentalModels.set(nextRecord.model_id, nextRecord)
    this.#mentalModelByKey.set(lookupKey, nextRecord.model_id)
    scope.log_position += 1
    return nextRecord
  }

  /** @inheritdoc */
  async listMentalModels(input: ListMentalModelsInput): Promise<readonly MentalModelRecord[]> {
    const nsSet = new Set(input.namespaces)
    const out: MentalModelRecord[] = []
    for (const mm of this.#mentalModels.values()) {
      if (mm.tenant_id !== input.tenant_id || !nsSet.has(mm.namespace)) continue
      if (
        this.#tombstones.has(`${input.tenant_id}|${mm.model_id}`)
        || mm.source_observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
        || mm.source_fact_ids.some(fid => this.#tombstones.has(`${input.tenant_id}|${fid}`))
      ) {
        continue
      }
      if (input.model_kind !== undefined && mm.model_kind !== input.model_kind) continue
      if (input.model_key !== undefined && mm.model_key !== input.model_key) continue
      if (input.dirty_only === true && !mm.dirty) continue
      out.push(mm)
    }
    out.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || a.model_key.localeCompare(b.model_key))
    return input.limit === undefined ? out : out.slice(0, input.limit)
  }

  /** @inheritdoc */
  async searchMentalModelsBm25(input: MentalModelBm25SearchInput): Promise<readonly MentalModelSearchHit[]> {
    const queryTerms = tokenizeLexical(input.query)
    if (queryTerms.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const cutoffMs = Date.parse(input.recorded_time_cutoff)
    const docs: { readonly model: MentalModelRecord; readonly terms: readonly string[] }[] = []

    for (const mm of this.#mentalModels.values()) {
      if (mm.tenant_id !== input.tenant_id || !nsSet.has(mm.namespace)) continue
      if (input.model_kind !== undefined && mm.model_kind !== input.model_kind) continue
      if (
        this.#tombstones.has(`${input.tenant_id}|${mm.model_id}`)
        || mm.source_observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
        || mm.source_fact_ids.some(fid => this.#tombstones.has(`${input.tenant_id}|${fid}`))
      ) {
        continue
      }
      if (Number.isFinite(cutoffMs) && Date.parse(mm.updated_at) > cutoffMs) continue
      docs.push({ model: mm, terms: tokenizeLexical(`${mm.title} ${mm.content}`) })
    }

    if (docs.length === 0) return []
    const dfMap = new Map<string, number>()
    let totalLen = 0
    for (const doc of docs) {
      totalLen += doc.terms.length
      for (const t of new Set(doc.terms)) dfMap.set(t, (dfMap.get(t) ?? 0) + 1)
    }
    const avgLen = totalLen / docs.length

    return docs
      .map(doc => ({
        model: doc.model,
        score: computeBm25Score(queryTerms, doc.terms, avgLen, docs.length, dfMap),
      }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.model.model_id.localeCompare(b.model.model_id))
      .slice(0, input.limit)
      .map((entry, idx) => ({
        memory_version_id: `MM:${entry.model.model_id}:v1`,
        model_id: entry.model.model_id,
        model_key: entry.model.model_key,
        model_kind: entry.model.model_kind,
        namespace: entry.model.namespace,
        raw_score: entry.score,
        rank: idx + 1,
        model: entry.model,
      }))
  }

  /** @inheritdoc */
  async searchMentalModelsDense(input: MentalModelDenseSearchInput): Promise<readonly MentalModelSearchHit[]> {
    if (input.query_vector.length === 0 || input.limit <= 0) return []
    const nsSet = new Set(input.namespaces)
    const cutoffMs = Date.parse(input.recorded_time_cutoff)
    const scored: { readonly model: MentalModelRecord; readonly score: number }[] = []

    for (const mm of this.#mentalModels.values()) {
      if (mm.tenant_id !== input.tenant_id || !nsSet.has(mm.namespace)) continue
      if (input.model_kind !== undefined && mm.model_kind !== input.model_kind) continue
      if (
        this.#tombstones.has(`${input.tenant_id}|${mm.model_id}`)
        || mm.source_observation_ids.some(oid => this.#tombstones.has(`${input.tenant_id}|${oid}`))
        || mm.source_fact_ids.some(fid => this.#tombstones.has(`${input.tenant_id}|${fid}`))
      ) {
        continue
      }
      if (mm.embedding_space_id !== input.embedding_space_id || mm.embedding_vector === undefined) continue
      if (Number.isFinite(cutoffMs) && Date.parse(mm.updated_at) > cutoffMs) continue
      const sim = dotCosine(input.query_vector, mm.embedding_vector)
      if (sim > -1) scored.push({ model: mm, score: sim })
    }

    scored.sort((a, b) => b.score - a.score || a.model.model_id.localeCompare(b.model.model_id))
    return scored.slice(0, input.limit).map((entry, idx) => ({
      memory_version_id: `MM:${entry.model.model_id}:v1`,
      model_id: entry.model.model_id,
      model_key: entry.model.model_key,
      model_kind: entry.model.model_kind,
      namespace: entry.model.namespace,
      raw_score: entry.score,
      rank: idx + 1,
      model: entry.model,
    }))
  }

  /** @inheritdoc */
  async markMentalModelsDirtyForSources(input: MarkMentalModelsDirtyInput): Promise<number> {
    const factSet = new Set(input.fact_ids ?? [])
    const mcSet = new Set(input.memcell_ids ?? [])
    const obsSet = new Set(input.observation_ids ?? [])
    let marked = 0
    for (const [id, mm] of this.#mentalModels.entries()) {
      if (mm.tenant_id !== input.tenant_id || mm.namespace !== input.namespace) continue
      const matches = mm.source_fact_ids.some(f => factSet.has(f))
        || mm.source_memcell_ids.some(m => mcSet.has(m))
        || mm.source_observation_ids.some(o => obsSet.has(o))
      if (matches && !mm.dirty) {
        this.#mentalModels.set(id, { ...mm, dirty: true })
        marked += 1
      }
    }
    return marked
  }

  /** @inheritdoc */
  async getFactsByIds(
    tenantId: string,
    namespaces: readonly QualifiedNamespace[],
    factIds: readonly string[],
    options?: { readonly activeOnly?: boolean | undefined },
  ): Promise<readonly FactVersionRecord[]> {
    if (factIds.length === 0 || namespaces.length === 0) return []
    const nsSet = new Set(namespaces)
    const wanted = new Set(factIds)
    const latestById = new Map<string, FactVersionRecord>()
    for (const row of this.#factRows) {
      if (row.tenant_id !== tenantId || !nsSet.has(row.namespace)) continue
      if (!wanted.has(row.fact_id)) continue
      if (row.retention_status !== 'active' || this.#tombstones.has(`${tenantId}|${row.fact_id}`)) continue
      if (row.recorded_to !== null) continue
      if (
        options?.activeOnly === true
        && (
          row.valid_to !== null
          || row.is_latest === false
          || row.epistemic_status === 'superseded'
          || row.epistemic_status === 'invalidated'
        )
      ) {
        continue
      }
      const prev = latestById.get(row.fact_id)
      if (prev === undefined || row.revision > prev.revision) {
        latestById.set(row.fact_id, row)
      }
    }
    const out: FactVersionRecord[] = []
    for (const fid of factIds) {
      const hit = latestById.get(fid)
      if (hit !== undefined) out.push(hit)
    }
    return out
  }

  /** @inheritdoc */
  async invalidateGraphEdges(input: InvalidateGraphEdgesInput): Promise<number> {
    let closed = 0
    for (const [edgeId, edge] of this.#edges.entries()) {
      if (
        edge.tenant_id !== input.tenant_id
        || edge.namespace !== input.namespace
        || edge.retention_status !== 'active'
        || edge.valid_to !== null
      ) {
        continue
      }
      if (edge.source_id.toLowerCase() !== input.source_id.toLowerCase()) continue
      if (input.relation !== undefined && edge.relation !== input.relation) continue
      this.#edges.set(edgeId, {
        ...edge,
        valid_to: input.valid_to,
        recorded_to: input.now_iso,
        epistemic_status: 'superseded',
      })
      closed += 1
    }
    return closed
  }
}
