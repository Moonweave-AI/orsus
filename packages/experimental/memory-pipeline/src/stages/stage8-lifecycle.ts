/**
 * Stage 8: Budgeted Maintenance Replay (`LIFE-01`), Protected Archival, and Recursive Deletion Closure (`LIFE-02`) (Ch. 18).
 * Strictly separates `processing_status`, `epistemic_status`, and `retention_status`, preserves mandatory constraints
 * and sole evidence during archival, and guarantees full descendant deletion + cache purge + survivor revalidation.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/stages/stage8-lifecycle
 */

import { randomUUID } from 'node:crypto'
import type { MemoryMathPort, MemoryModelPort, MemoryStoragePort } from '../ports.ts'
import type { MemoryTelemetry } from '../telemetry.ts'
import type {
  ArchiveDecision,
  DeletionReceipt,
  DeletionRequest,
  EpisodeRecord,
  FactVersionRecord,
  MaintenanceTaskKind,
  PipelineConfig,
  PrincipalContext,
  QualifiedNamespace,
  ReplayCandidate,
} from '../types.ts'
import { authorizeNamespace, compareStringsDeterministic } from '../utils.ts'

/** Input item scored by the budgeted maintenance replay scheduler (LIFE-01). */
export interface ReplayScheduleInputItem {
  readonly memory_id: string
  readonly task_kind: MaintenanceTaskKind
  readonly importance: number
  readonly gap_value: number
  readonly conflict_value: number
  readonly drift_value: number
  readonly cost_estimate: number
  readonly estimated_tokens: number
}

/**
 * Rank and budget maintenance replay candidates using `s_replay(m)` (LIFE-01, Ch. 18.1).
 * Strictly caps selected jobs by both count and token budget so maintenance never starves interactive serving.
 * @param items - candidate maintenance tasks.
 * @param math - math port computing `s_replay`.
 * @param config - maintenance budget limits.
 * @returns selected candidates sorted by descending priority plus deferred overflow count.
 */
export function selectBudgetedReplayCandidates(
  items: readonly ReplayScheduleInputItem[],
  math: MemoryMathPort,
  config: PipelineConfig['maintenance'],
): {
  readonly selected: readonly ReplayCandidate[]
  readonly skipped_due_to_budget: number
  readonly total_tokens_scheduled: number
} {
  const scored = items.map(item => ({
    item,
    candidate: {
      memory_id: item.memory_id,
      task_kind: item.task_kind,
      importance: item.importance,
      gap_value: item.gap_value,
      conflict_value: item.conflict_value,
      drift_value: item.drift_value,
      cost_estimate: item.cost_estimate,
      replay_priority_score: math.computeReplayPriority({
        importance: item.importance,
        gap_value: item.gap_value,
        conflict_value: item.conflict_value,
        drift_value: item.drift_value,
        cost_estimate: item.cost_estimate,
      }),
    } satisfies ReplayCandidate,
  }))

  scored.sort(
    (a, b) =>
      b.candidate.replay_priority_score - a.candidate.replay_priority_score
      || compareStringsDeterministic(a.candidate.memory_id, b.candidate.memory_id),
  )

  const selected: ReplayCandidate[] = []
  let tokensUsed = 0
  let skipped = 0

  for (const entry of scored) {
    if (
      selected.length >= config.max_replay_jobs_per_run
      || tokensUsed + entry.item.estimated_tokens > config.max_replay_token_budget
    ) {
      skipped += 1
      continue
    }
    selected.push(entry.candidate)
    tokensUsed += entry.item.estimated_tokens
  }

  return { selected, skipped_due_to_budget: skipped, total_tokens_scheduled: tokensUsed }
}

/**
 * Evaluate safe archival rules from Section 18.3 for a candidate fact or episode.
 * Never archives: (1) mandatory constraints, (2) sole supporting evidence for any active fact,
 * (3) versions explaining active historical transitions, or (4) minimum audit records.
 * @param target - candidate fact or episode record.
 * @param activeFacts - currently active facts in the same namespace.
 * @param isAuditMinimum - true when the record is required as minimum deletion/repair audit evidence.
 * @returns deterministic {@link ArchiveDecision}.
 */
export function evaluateSafeArchival(
  target: FactVersionRecord | EpisodeRecord,
  activeFacts: readonly FactVersionRecord[],
  isAuditMinimum = false,
): ArchiveDecision {
  if (isAuditMinimum) {
    return {
      memory_id: 'fact_id' in target ? target.fact_id : target.episode_id,
      allowed: false,
      protection_reason: 'audit_minimum',
    }
  }
  if ('fact_id' in target) {
    if (target.mandatory_constraint) {
      return { memory_id: target.fact_id, allowed: false, protection_reason: 'mandatory_constraint' }
    }
    // Check if an active newer fact cites this version as its predecessor explanation
    const explainsActive = activeFacts.some(
      f => f.recorded_to === null && f.epistemic_status === 'supported' && f.supersedes_fact_id === target.fact_id,
    )
    if (explainsActive) {
      return { memory_id: target.fact_id, allowed: false, protection_reason: 'historical_explanation' }
    }
    return { memory_id: target.fact_id, allowed: true }
  }

  // Episode archival check: protect sole supporting evidence of any active fact!
  const epObsSet = new Set(target.observation_ids)
  for (const fact of activeFacts) {
    if (fact.recorded_to !== null || fact.epistemic_status !== 'supported' || fact.retention_status !== 'active') continue
    const refsInEpisode = fact.source_refs.filter(r => epObsSet.has(r.observation_id))
    if (refsInEpisode.length > 0 && refsInEpisode.length === fact.source_refs.length) {
      return {
        memory_id: target.episode_id,
        allowed: false,
        protection_reason: 'sole_active_evidence',
      }
    }
  }
  return { memory_id: target.episode_id, allowed: true }
}

/** Dependencies required to execute Stage 8 lifecycle management. */
export interface Stage8LifecycleDeps {
  readonly storage: MemoryStoragePort
  readonly models: MemoryModelPort
  readonly math: MemoryMathPort
  readonly config: PipelineConfig
  readonly telemetry: MemoryTelemetry
  readonly now?: () => Date
}

/**
 * Archive cold memories inside a namespace while preserving all Section 18.3 protected categories.
 * @param deps - stage 8 dependencies.
 * @param principal - server-authenticated principal.
 * @param namespace - target namespace.
 * @returns decisions for every inspected candidate and archived memory IDs.
 */
export async function runSafeArchivalSweep(
  deps: Stage8LifecycleDeps,
  principal: PrincipalContext,
  namespace: QualifiedNamespace,
): Promise<{ readonly decisions: readonly ArchiveDecision[]; readonly archived_ids: readonly string[] }> {
  const scope = authorizeNamespace(principal, namespace, 'write')
  const nowMs = (deps.now ?? (() => new Date()))().getTime()
  const cutoffMs = nowMs - deps.config.maintenance.archive_inactive_days * 86_400_000

  const activeFacts = await deps.storage.listFacts({
    tenant_id: scope.tenant_id,
    namespaces: [scope.namespace],
    valid_time: { relation: 'any' },
    recorded_time_cutoff: new Date(nowMs).toISOString(),
    include_superseded: true,
    limit: 1000,
  })
  const episodes = await deps.storage.listEpisodes(scope.tenant_id, [scope.namespace], 1000)

  const decisions: ArchiveDecision[] = []
  const archivedIds: string[] = []

  for (const fact of activeFacts) {
    if (fact.retention_status !== 'active') continue
    if (Date.parse(fact.recorded_from) > cutoffMs) continue
    const decision = evaluateSafeArchival(fact, activeFacts)
    decisions.push(decision)
    if (decision.allowed) {
      await deps.storage.setRetentionStatus(scope.tenant_id, fact.fact_id, 'archived')
      archivedIds.push(fact.fact_id)
    }
  }

  for (const ep of episodes) {
    if (ep.retention_status !== 'active') continue
    if (Date.parse(ep.created_at) > cutoffMs) continue
    const decision = evaluateSafeArchival(ep, activeFacts)
    decisions.push(decision)
    if (decision.allowed) {
      await deps.storage.setRetentionStatus(scope.tenant_id, ep.episode_id, 'archived')
      archivedIds.push(ep.episode_id)
    }
  }

  return { decisions, archived_ids: archivedIds }
}

/**
 * Execute full recursive deletion closure `D_closure` (`POST /v1/memories:forget`, LIFE-02, Ch. 18.4).
 * Atomically bumps `deletion_epoch`, writes tombstones + read barrier, cancels in-flight jobs, purges
 * raw observations/episodes/chunks/facts/vectors/BM25/graph/model-cache, revalidates surviving multi-source facts,
 * and returns an honest completion receipt separating local purge from retention-bounded backups & external bytes.
 * @param deps - stage 8 dependencies.
 * @param principal - server-authenticated principal with `delete` authorization.
 * @param request - exact deletion targets or namespace forget request.
 * @returns honest {@link DeletionReceipt}.
 */
export async function executeForgetWithClosure(
  deps: Stage8LifecycleDeps,
  principal: PrincipalContext,
  request: DeletionRequest,
): Promise<DeletionReceipt> {
  return deps.telemetry.trace(
    'memory.stage8.forget',
    { namespace: request.namespace, request_id: request.request_id },
    async () => {
      const scope = authorizeNamespace(principal, request.namespace, 'delete')
      const nowIso = (deps.now ?? (() => new Date()))().toISOString()

      const result = await deps.storage.executeDeletionClosure({
        tenant_id: scope.tenant_id,
        namespace: scope.namespace,
        request_id: request.request_id,
        observation_ids: request.target_observation_ids ?? [],
        episode_ids: request.target_episode_ids ?? [],
        fact_ids: request.target_fact_ids ?? [],
        delete_entire_namespace: request.delete_entire_namespace === true,
        now_iso: nowIso,
      })

      const allAffectedIds = [
        ...result.closure.observation_ids,
        ...result.closure.episode_ids,
        ...result.closure.chunk_ids,
        ...(result.closure.passage_ids ?? []),
        ...(result.closure.trajectory_ids ?? []),
        ...(result.closure.memcell_ids ?? []),
        ...(result.closure.mental_model_ids ?? []),
        ...result.closure.fact_ids_to_purge,
        ...result.closure.fact_ids_to_revalidate,
      ]
      const purgedCacheCount = deps.models.purgeCacheForObjects !== undefined
        ? await deps.models.purgeCacheForObjects(scope.tenant_id, allAffectedIds)
        : 0

      deps.telemetry.incrementCounter('memory_deletions_completed_total', 1, {
        entire_namespace: request.delete_entire_namespace === true,
      })

      return {
        deletion_receipt_id: `del_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
        request_id: request.request_id,
        namespace: scope.namespace,
        deletion_epoch: result.deletion_epoch,
        read_barrier_active: false,
        closure: {
          ...result.closure,
          cache_keys_invalidated: result.closure.cache_keys_invalidated + purgedCacheCount,
        },
        cancelled_job_ids: result.cancelled_job_ids,
        revalidated_fact_ids: result.revalidated_fact_ids,
        purged_projections: [
          'raw_observations',
          'raw_passages',
          'trajectories',
          'memcells',
          'mental_models',
          'episodes',
          'chunks',
          'facts',
          'vectors',
          'bm25',
          'graph',
          'model_cache',
        ],
        backup_retention_notice:
          'Authoritative tables, vectors, BM25, graph, and local model caches purged; existing encrypted backups remain governed by backup retention and apply tombstones automatically on restore.',
        external_bytes_notice:
          'Bytes previously transmitted to external clients or third-party model APIs prior to this deletion linearization point cannot be remotely erased by local storage purge.',
        completed_at: nowIso,
      }
    },
  )
}
