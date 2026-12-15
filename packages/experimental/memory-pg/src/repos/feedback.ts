/** Stage 7 feedback attribution, locked idempotency, utility CAS ledger, and review revision replay (Sections 17 & 25.10). */

import {
  lockAdvisoryKeys,
  lockScopeStates,
  parsePgInt,
  PgConnectionManager,
  toUtcDate,
} from '../connection.ts'
import { ConflictError, DeletionEpochConflictError, ValidationError } from '../errors.ts'
import type { TenantContext, TransactionBarrierHooks } from '../types.ts'
import { sha256Hex } from '../hashing.ts'
import type { PoolClient } from 'pg'
import { enqueueJobInTx } from './jobs.ts'

/** Observed utility contribution for a single memory inside a feedback event. */
export interface UtilityFeedbackItem {
  readonly scopeId?: string | undefined
  readonly memoryType: 'episode' | 'fact' | 'procedure'
  readonly memoryId: string
  readonly taskFamily: string
  readonly environmentVersion: string
  /** Observed attributed reward in `[-1, 1]`. Omit or set `null` when unobserved (never coerced to 0). */
  readonly reward: number | null
  /** Learning rate `eta in (0, 1]` for EMA update `FB-02`. */
  readonly learningRate?: number
  readonly policyVersion?: string
}

/** FSRS review candidate generated from a feedback event (Section 17.3). */
export interface ReviewFeedbackItem {
  readonly reviewId: string
  readonly scopeId?: string | undefined
  readonly memoryType: 'episode' | 'fact' | 'procedure'
  readonly memoryId: string
  readonly rating: 1 | 2 | 3 | 4
  readonly reviewedAt: Date | string
  readonly algorithmFingerprint: string
}

interface ReaderFeedbackTarget {
  readonly memoryType: UtilityFeedbackItem['memoryType']
  readonly memoryId: string
  readonly versionId: string
  readonly revision: number
  readonly scopeId: string
  readonly reward: number | null
  readonly rating?: ReviewFeedbackItem['rating'] | undefined
}

/** Input payload for Stage 7 locked feedback application (Section 25.10). */
export interface ApplyFeedbackInput {
  readonly feedbackId: string
  readonly revision: number
  readonly scopeId: string
  readonly expectedScopeEpoch?: number
  readonly taskRunId: string
  readonly queryId?: string | null
  /** Exact Context Pack for reader feedback. Omit for service-managed feedback without a pack. */
  readonly contextPackId?: string | null
  readonly supersedesFeedbackId?: string | null
  readonly supersedesRevision?: number | null
  readonly sourceType: string
  readonly taskOutcome: 'success' | 'partial' | 'failure' | 'unknown'
  readonly occurredAt: Date | string
  readonly explicitCorrection?: {
    readonly targetFactId: string
    readonly correctionEvidence: Readonly<Record<string, unknown>>
  } | null
  /** Targets from an authenticated reader receipt that must be checked inside this transaction. */
  readonly readerEffects?: {
    readonly scopeEpochs: Readonly<Record<string, number>>
    readonly writableScopes: readonly string[]
    readonly targets: readonly ReaderFeedbackTarget[]
    readonly taskFamily: string
    readonly environmentVersion: string
  } | undefined
  readonly utilityItems?: readonly UtilityFeedbackItem[]
  readonly reviewItems?: readonly ReviewFeedbackItem[]
  /** Deterministic state transition invoked during review insert or checkpoint replay. */
  readonly computeNextReviewState?: (
    previousState: Readonly<Record<string, unknown>> | null,
    review: {
      readonly reviewId: string
      readonly rating: 1 | 2 | 3 | 4
      readonly reviewedAt: Date
      readonly algorithmFingerprint: string
    },
  ) => Readonly<Record<string, unknown>>
  readonly hooks?: TransactionBarrierHooks
}

/** Result returned by `applyFeedback`. */
export interface ApplyFeedbackResult {
  readonly feedbackId: string
  readonly revision: number
  readonly alreadyProcessed: boolean
  readonly revalidationJobId: string | null
  readonly utilityUpdatesApplied: number
  readonly reviewsReplayed: number
}

/** Stored review history record from `memory.review_history`. */
export interface ReviewHistoryRecord {
  readonly tenantId: string
  readonly reviewId: string
  readonly revision: number
  readonly scopeId: string
  readonly memoryType: 'episode' | 'fact' | 'procedure'
  readonly memoryId: string
  readonly stateVersionBefore: number
  readonly stateVersionAfter: number
  readonly rating: 1 | 2 | 3 | 4
  readonly reviewedAt: Date
  readonly feedbackRef: string
  readonly feedbackRevision: number
  readonly algorithmFingerprint: string
  readonly stateBefore: Readonly<Record<string, unknown>>
  readonly stateAfter: Readonly<Record<string, unknown>>
  readonly isActive: boolean
  readonly supersededByRevision: number | null
}

/** Stored memory utility record from `memory.memory_utility`. */
export interface MemoryUtilityRecord {
  readonly tenantId: string
  readonly memoryType: 'episode' | 'fact' | 'procedure'
  readonly memoryId: string
  readonly taskFamily: string
  readonly environmentVersion: string
  readonly scopeId: string
  readonly observedFeedbackCount: number
  readonly utilityEstimate: number | null
  readonly policyVersion: string
  readonly version: number
}

async function liveReaderTargets(
  client: PoolClient, tenantId: string, queryId: string | null, packId: string | null, targets: readonly ReaderFeedbackTarget[],
): Promise<readonly ReaderFeedbackTarget[]> {
  if (targets.length === 0 || queryId === null || packId === null) return []
  const { rows } = await client.query<{ version_id: string }>(
    `SELECT submitted."versionId" AS version_id
     FROM jsonb_to_recordset($4::jsonb) AS submitted(
       "versionId" text, "memoryType" text, "memoryId" text, revision bigint, "scopeId" text
     ) JOIN memory.context_pack_receipts c ON c.tenant_id = $1 AND c.query_id = $2 AND c.context_pack_id = $3
     JOIN memory.memory_exposures e ON e.tenant_id = c.tenant_id AND e.query_id = c.query_id
       AND e.context_pack_id = c.context_pack_id AND e.object_type = submitted."memoryType" AND e.object_id = submitted."memoryId"
       AND e.object_revision = submitted.revision AND e.scope_id = submitted."scopeId"
     JOIN memory.memory_object_versions v ON v.tenant_id = e.tenant_id AND v.object_type = e.object_type
       AND v.object_id = e.object_id AND v.object_revision = e.object_revision AND v.scope_id = e.scope_id
     WHERE e.presented AND submitted."versionId" = ANY(c.reader_presented_ids)
       AND v.retention_status = 'active'
       AND NOT EXISTS (SELECT 1 FROM memory.memory_object_versions newer
         WHERE newer.tenant_id = v.tenant_id AND newer.object_type = v.object_type AND newer.object_id = v.object_id
           AND newer.scope_id = v.scope_id AND newer.object_revision > v.object_revision)`,
    [tenantId, queryId, packId, JSON.stringify(targets)],
  )
  const valid = new Set(rows.map(row => row.version_id))
  return targets.filter(target => valid.has(target.versionId))
}

function priorReaderTargets(value: unknown): ReaderFeedbackTarget[] {
  if (typeof value !== 'object' || value === null || !('readerTargets' in value) || !Array.isArray(value.readerTargets)) return []
  return value.readerTargets.filter((target: unknown): target is ReaderFeedbackTarget =>
    typeof target === 'object' && target !== null && 'memoryType' in target
    && (target.memoryType === 'fact' || target.memoryType === 'episode' || target.memoryType === 'procedure')
    && 'memoryId' in target && typeof target.memoryId === 'string' && 'scopeId' in target && typeof target.scopeId === 'string'
    && 'versionId' in target && typeof target.versionId === 'string' && 'revision' in target && typeof target.revision === 'number'
    && 'reward' in target && (target.reward === null || typeof target.reward === 'number')
    && (!('rating' in target) || target.rating === 1 || target.rating === 2 || target.rating === 3 || target.rating === 4))
}

function defaultReviewTransition(
  prev: Readonly<Record<string, unknown>> | null,
  review: {
    readonly reviewId: string
    readonly rating: 1 | 2 | 3 | 4
    readonly reviewedAt: Date
    readonly algorithmFingerprint: string
  },
): Readonly<Record<string, unknown>> {
  const prevReviews = typeof prev?.reviewCount === 'number' ? prev.reviewCount : 0
  const prevStability = typeof prev?.stability === 'number' ? prev.stability : 1.0
  const mult = review.rating === 1 ? 0.5 : review.rating === 2 ? 1.1 : review.rating === 3 ? 1.5 : 2.0
  return {
    reviewCount: prevReviews + 1,
    stability: Number((prevStability * mult).toFixed(6)),
    lastRating: review.rating,
    lastReviewedAt: review.reviewedAt.toISOString(),
    lastReviewId: review.reviewId,
    algorithmFingerprint: review.algorithmFingerprint,
  }
}

/**
 * Repository implementing Stage 7 feedback idempotency lock, revision checks, factual
 * correction revalidation queueing, task-family utility EMA ledger, and logical `review_id`
 * revision replacement with deterministic checkpoint replay (Sections 17.3 & 25.10).
/** Validated configuration for {@link FeedbackRepository} (MATH-015 / Section 17.3). */
export interface FeedbackRepositoryConfig {
  /** Default EMA learning rate `eta` in `(0, 1]` when omitted on a feedback item (default `0.2`, MATH-015). */
  readonly defaultLearningRate?: number
  /** Default policy version stamped on utility rows (default `'utility.v1'`). */
  readonly defaultPolicyVersion?: string
}

/** Resolved immutable specification for {@link FeedbackRepository}. */
export interface ResolvedFeedbackRepositorySpec {
  readonly defaultLearningRate: number
  readonly defaultPolicyVersion: string
}

/**
 * Resolve and validate {@link FeedbackRepositoryConfig} into an immutable specification.
 * @param config - Optional caller configuration.
 * @returns Validated feedback repository specification.
 */
export function resolveFeedbackRepositoryConfig(
  config: FeedbackRepositoryConfig = {},
): ResolvedFeedbackRepositorySpec {
  const defaultLearningRate = config.defaultLearningRate ?? 0.2
  if (!Number.isFinite(defaultLearningRate) || defaultLearningRate <= 0 || defaultLearningRate > 1) {
    throw new ValidationError('FeedbackRepositoryConfig.defaultLearningRate must lie in (0, 1]', {
      defaultLearningRate,
    })
  }
  const defaultPolicyVersion = (config.defaultPolicyVersion ?? 'utility.v1').trim()
  if (defaultPolicyVersion.length === 0) {
    throw new ValidationError('FeedbackRepositoryConfig.defaultPolicyVersion cannot be empty')
  }
  return { defaultLearningRate, defaultPolicyVersion }
}

/**
 * Repository owning feedback events, utility EMA updates, and review-history replay.
 */
export class FeedbackRepository {
  readonly #conn: PgConnectionManager
  readonly #spec: ResolvedFeedbackRepositorySpec

  /**
   * Create a feedback repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   * @param config - Optional validated utility EMA defaults (MATH-015 / Section 17.3).
   */
  constructor(conn: PgConnectionManager, config: FeedbackRepositoryConfig = {}) {
    this.#conn = conn
    this.#spec = resolveFeedbackRepositoryConfig(config)
  }

  /**
   * Apply a feedback event inside the Section 25.10 transaction protocol:
   * 1. Lock `scope_state` `FOR SHARE` and verify `deletion_epoch`.
   * 2. Acquire transaction-level advisory lock on `feedbackId` (and any targeted `reviewId`s).
   * 3. Re-check inside lock whether `(feedbackId, revision)` is already processed.
   * 4. Reject stale revisions (`revision <= current active revision`).
   * 5. Route factual corrections to unique revalidation jobs.
   * 6. Apply deduplicated observed utility EMA updates (unobserved stays NULL).
   * 7. For FSRS reviews, replace active revision of the SAME logical `review_id` and replay
   *    from checkpoint in `(reviewed_at, review_id)` order without double-reinforcing!
   * @param ctx - Authenticated tenant context.
   * @param input - Feedback payload and optional transition function.
   * @returns Structured processing summary.
   */
  async applyFeedback(
    ctx: TenantContext,
    input: ApplyFeedbackInput,
  ): Promise<ApplyFeedbackResult> {
    if (input.revision < 1 || !Number.isSafeInteger(input.revision)) {
      throw new ValidationError('feedback revision must be a positive integer', {
        revision: input.revision,
      })
    }
    const contextPackId = input.contextPackId ?? null
    const queryId = input.queryId ?? null
    if (contextPackId !== null && queryId === null) {
      throw new ValidationError('Context Pack feedback requires the corresponding query ID')
    }
    const occurredAt = toUtcDate(input.occurredAt, 'occurredAt')
    const transition = input.computeNextReviewState ?? defaultReviewTransition

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      // Step 1: Lock scope_state FOR SHARE and verify deletion_epoch.
      const expectedEpochs = input.readerEffects?.scopeEpochs
      const locked = await lockScopeStates(client, ctx.tenantId, [...new Set([input.scopeId, ...Object.keys(expectedEpochs ?? {})])], 'share')
      const scope = locked.find(row => row.scopeId === input.scopeId)
      const writable = new Set(input.readerEffects?.writableScopes ?? [])
      const eligible = new Set(locked
        .filter(row => writable.has(row.scopeId) && expectedEpochs?.[row.scopeId] === row.deletionEpoch).map(row => row.scopeId))
      if (
        scope !== undefined
        && input.expectedScopeEpoch !== undefined
        && scope.deletionEpoch !== input.expectedScopeEpoch
      ) {
        throw new DeletionEpochConflictError('Scope deletion_epoch advanced before feedback commit', {
          scopeId: input.scopeId,
          expected: input.expectedScopeEpoch,
          actual: scope.deletionEpoch,
        })
      }
      await input.hooks?.afterScopeLock?.()

      const effects = input.readerEffects
      const targets = effects === undefined ? [] : await liveReaderTargets(
        client, ctx.tenantId, queryId, contextPackId, effects.targets.filter(target => eligible.has(target.scopeId)),
      )
      const readerReviews = targets.flatMap((item): ReviewFeedbackItem[] => item.rating === undefined ? [] : [{
        reviewId: sha256Hex(JSON.stringify([ctx.tenantId, input.feedbackId, item.memoryType, item.memoryId])),
        memoryType: item.memoryType, memoryId: item.memoryId, scopeId: item.scopeId,
        rating: item.rating, reviewedAt: occurredAt, algorithmFingerprint: 'fsrs6-default',
      }])
      const reviewItems = [...(input.reviewItems ?? []), ...readerReviews]
      // Step 2: Acquire sorted advisory locks on feedbackId and touched memory review timelines.
      const lockKeys = [input.feedbackId]
      for (const r of reviewItems) {
        lockKeys.push(`review:${r.memoryType}:${r.memoryId}`)
      }
      for (const target of effects?.targets ?? []) {
        lockKeys.push(JSON.stringify(['utility', target.memoryType, target.memoryId, effects?.taskFamily, effects?.environmentVersion]))
      }
      await lockAdvisoryKeys(client, 'feedback', lockKeys)
      await input.hooks?.afterAdvisoryLock?.()

      // Step 3: Re-check inside lock whether this exact (feedbackId, revision) is already processed.
      const exactRes = await client.query<{ processed_at: Date | null; query_id: string | null; context_pack_id: string | null }>(
        `SELECT processed_at, query_id, context_pack_id FROM memory.feedback_events
         WHERE tenant_id = $1 AND feedback_id = $2 AND revision = $3`,
        [ctx.tenantId, input.feedbackId, input.revision],
      )
      const exact = exactRes.rows[0]
      if (exact !== undefined && (exact.context_pack_id !== contextPackId
        || (contextPackId !== null && exact.query_id !== queryId))) {
        throw new ConflictError('Feedback ID is already in use')
      }
      if (exact !== undefined && exact.processed_at !== null) {
        return {
          feedbackId: input.feedbackId,
          revision: input.revision,
          alreadyProcessed: true,
          revalidationJobId: null,
          utilityUpdatesApplied: 0,
          reviewsReplayed: 0,
        }
      }

      // Step 4: Verify incoming revision is strictly newer than any existing active revision.
      const activeRes = await client.query<{
        revision: string
        query_id: string | null
        context_pack_id: string | null
        attribution: unknown
        occurred_at: Date
      }>(
        `SELECT revision, query_id, context_pack_id, attribution, occurred_at FROM memory.feedback_events
         WHERE tenant_id = $1 AND feedback_id = $2 AND is_active = true`,
        [ctx.tenantId, input.feedbackId],
      )
      const active = activeRes.rows[0]
      if (active !== undefined && (active.context_pack_id !== contextPackId
        || (contextPackId !== null && active.query_id !== queryId))) {
        throw new ConflictError('Feedback ID is already in use')
      }
      if (active !== undefined && effects !== undefined && typeof active.attribution === 'object' && active.attribution !== null
        && 'taskFamily' in active.attribution && 'environmentVersion' in active.attribution
        && (active.attribution.taskFamily !== effects.taskFamily || active.attribution.environmentVersion !== effects.environmentVersion)) {
        throw new ConflictError('Feedback ID is already in use')
      }
      const activeRev = active === undefined ? 0 : parsePgInt(active.revision)
      if (input.revision <= activeRev) {
        throw new ConflictError(
          `Feedback revision ${String(input.revision)} is not newer than active revision ${String(activeRev)}`,
          { feedbackId: input.feedbackId, activeRevision: activeRev, incomingRevision: input.revision },
        )
      }
      if (activeRev > 0) {
        await client.query(
          `UPDATE memory.feedback_events
           SET is_active = false
           WHERE tenant_id = $1 AND feedback_id = $2 AND is_active = true`,
          [ctx.tenantId, input.feedbackId],
        )
      }

      const priorTargets = priorReaderTargets(active?.attribution)
      const byObject = (item: ReaderFeedbackTarget) => JSON.stringify([item.memoryType, item.memoryId])
      const latestTargets = new Map(targets.map(item => [byObject(item), item]))
      const oldRewards = priorTargets.filter(item => item.reward !== null && eligible.has(item.scopeId)
        && (latestTargets.get(byObject(item))?.reward ?? null) === null)
      const utilityItems = effects === undefined ? input.utilityItems ?? [] : [
        ...targets.filter(item => item.reward !== null), ...oldRewards.map(item => ({ ...item, reward: null })),
      ].map((item): UtilityFeedbackItem => ({
        ...item,
        taskFamily: effects.taskFamily,
        environmentVersion: effects.environmentVersion,
      }))

      await client.query(
        `INSERT INTO memory.feedback_events (
           tenant_id, feedback_id, revision, scope_id, task_run_id, query_id, context_pack_id,
           supersedes_feedback_id, supersedes_revision, source_type, task_outcome,
           explicit_correction, attribution, is_active, occurred_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, true, $14)`,
        [
          ctx.tenantId,
          input.feedbackId,
          input.revision,
          input.scopeId,
          input.taskRunId,
          queryId,
          contextPackId,
          input.supersedesFeedbackId ?? null,
          input.supersedesRevision ?? null,
          input.sourceType,
          input.taskOutcome,
          input.explicitCorrection !== undefined && input.explicitCorrection !== null
            ? JSON.stringify(input.explicitCorrection)
            : null,
          JSON.stringify({
            utilityItemCount: utilityItems.length,
            reviewItemCount: reviewItems.length,
            readerTargets: targets,
            ...(effects === undefined ? {} : { taskFamily: effects.taskFamily, environmentVersion: effects.environmentVersion }),

          }),
          occurredAt,
        ],
      )

      // Step 5: Route explicit factual corrections to unique knowledge revalidation jobs.
      let revalidationJobId: string | null = null
      if (input.explicitCorrection !== undefined && input.explicitCorrection !== null) {
        const job = await enqueueJobInTx(client, ctx.tenantId, {
          scopeId: input.scopeId,
          jobType: 'fact_revalidation',
          idempotencyKey: `revalidate:${input.explicitCorrection.targetFactId}:${input.feedbackId}:v${String(input.revision)}`,
          payload: {
            targetFactId: input.explicitCorrection.targetFactId,
            feedbackId: input.feedbackId,
            feedbackRevision: input.revision,
            correctionEvidence: input.explicitCorrection.correctionEvidence,
          },
          priority: 20,
        })
        revalidationJobId = job.job.jobId
      }

      // Step 6: Deduplicated observed utility updates (Section 17.4 & 17.5).
      let utilityUpdatesApplied = 0
      const seenUtilityKeys = new Set<string>()
      for (const item of utilityItems) {
        if (item.reward === null ? effects === undefined : !Number.isFinite(item.reward)) continue
        const effectScope = item.scopeId ?? input.scopeId
        const dedupKey = `${item.memoryType}:${item.memoryId}:${item.taskFamily}:${item.environmentVersion}`
        if (seenUtilityKeys.has(dedupKey)) continue
        seenUtilityKeys.add(dedupKey)

        const eta = item.learningRate ?? this.#spec.defaultLearningRate
        if (eta <= 0 || eta > 1) {
          throw new ValidationError('Utility learningRate eta must lie in (0, 1]', { eta })
        }

        const utilRes = await client.query<{
          observed_feedback_count: string
          utility_estimate: number | null
          version: string
          checkpoint_state: Readonly<Record<string, unknown>>
        }>(
          `SELECT observed_feedback_count, utility_estimate, version, checkpoint_state
           FROM memory.memory_utility
           WHERE tenant_id = $1 AND memory_type = $2 AND memory_id = $3
             AND task_family = $4 AND environment_version = $5 AND scope_id = $6
           FOR UPDATE`,
          [ctx.tenantId, item.memoryType, item.memoryId, item.taskFamily, item.environmentVersion, effectScope],
        )

        const existing = utilRes.rows[0]
        if (existing === undefined) {
          if (item.reward === null) continue
          const appliedRewards: Record<string, number> = { [input.feedbackId]: item.reward }
          await client.query(
            `INSERT INTO memory.memory_utility (
               tenant_id, memory_type, memory_id, task_family, environment_version, scope_id,
               observed_feedback_count, utility_estimate, policy_version, version, checkpoint_state
             )
             VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, 1, $9::jsonb)`,
            [
              ctx.tenantId,
              item.memoryType,
              item.memoryId,
              item.taskFamily,
              item.environmentVersion,
              effectScope,
              item.reward,
              item.policyVersion ?? this.#spec.defaultPolicyVersion,
              JSON.stringify({ appliedRewards, eta }),
            ],
          )
        } else {
          // Replay EMA deterministically from stored reward ledger so correcting a feedback
          // event replaces its prior reward instead of double-counting (Section 17.3).
          const prevRewardsRaw = existing.checkpoint_state.appliedRewards
          const appliedRewards = new Map<string, number>()
          if (typeof prevRewardsRaw === 'object' && prevRewardsRaw !== null && !Array.isArray(prevRewardsRaw)) {
            for (const [k, v] of Object.entries(prevRewardsRaw)) {
              if (typeof v === 'number' && Number.isFinite(v)) appliedRewards.set(k, v)
            }
          }
          if (item.reward === null) appliedRewards.delete(input.feedbackId)
          else appliedRewards.set(input.feedbackId, item.reward)
          const orderedIds = [...appliedRewards.keys()].sort()
          let estimate: number | null = null
          for (const fid of orderedIds) {
            const r = appliedRewards.get(fid)
            if (r === undefined) continue
            estimate = estimate === null ? r : (1 - eta) * estimate + eta * r
          }
          const expectedVersion = parsePgInt(existing.version)
          const updateRes = await client.query(
            `UPDATE memory.memory_utility
             SET observed_feedback_count = $6,
                 utility_estimate = $7,
                 version = version + 1,
                 checkpoint_state = $8::jsonb,
                 updated_at = clock_timestamp()
             WHERE tenant_id = $1 AND memory_type = $2 AND memory_id = $3
               AND task_family = $4 AND environment_version = $5 AND version = $9`,
            [
              ctx.tenantId,
              item.memoryType,
              item.memoryId,
              item.taskFamily,
              item.environmentVersion,
              orderedIds.length,
              estimate,
              JSON.stringify({ appliedRewards: Object.fromEntries(appliedRewards), eta }),
              expectedVersion,
            ],
          )
          if (updateRes.rowCount !== 1) {
            throw new ConflictError('CAS conflict updating memory_utility', {
              memoryId: item.memoryId,
            })
          }
        }
        utilityUpdatesApplied += 1
      }

      // Step 7: Logical review_id revision replacement & chronological checkpoint replay (Section 17.3).
      let reviewsReplayed = 0
      const touchedMemories = new Set<string>()
      const logicalReviewId = (item: ReaderFeedbackTarget) =>
        sha256Hex(JSON.stringify([ctx.tenantId, input.feedbackId, item.memoryType, item.memoryId]))
      for (const previous of priorTargets) {
        if (
          previous.rating === undefined || !eligible.has(previous.scopeId) || latestTargets.get(byObject(previous))?.rating !== undefined
        ) {
          continue
        }
        await client.query(
          `UPDATE memory.review_history SET is_active = false
           WHERE tenant_id = $1 AND scope_id = $2 AND review_id = $3 AND is_active`,
          [ctx.tenantId, previous.scopeId, logicalReviewId(previous)],
        )
        touchedMemories.add(`${previous.memoryType}\u0000${previous.memoryId}`)
      }
      for (const item of reviewItems) {
        const reviewedAt = toUtcDate(item.reviewedAt, 'reviewedAt')
        const existingRevRes = await client.query<{ revision: string; reviewed_at: Date | null }>(
          `SELECT COALESCE(MAX(revision), 0) AS revision, MIN(reviewed_at) AS reviewed_at
           FROM memory.review_history
           WHERE tenant_id = $1 AND review_id = $2`,
          [ctx.tenantId, item.reviewId],
        )
        const nextRevision = parsePgInt(existingRevRes.rows[0]?.revision ?? '0') + 1

        if (nextRevision > 1) {
          await client.query(
            `UPDATE memory.review_history
             SET is_active = false, superseded_by_revision = $3
             WHERE tenant_id = $1 AND review_id = $2 AND is_active = true`,
            [ctx.tenantId, item.reviewId, nextRevision],
          )
        }

        // Insert active review revision; exact state_before/state_after computed during chronological replay below.
        await client.query(
          `INSERT INTO memory.review_history (
             tenant_id, review_id, revision, scope_id, memory_type, memory_id,
             state_version_before, state_version_after, rating, reviewed_at,
             feedback_ref, feedback_revision, algorithm_fingerprint,
             state_before, state_after, is_active
           )
           VALUES ($1, $2, $3, $4, $5, $6, 0, 1, $7, $8, $9, $10, $11, '{}'::jsonb, '{}'::jsonb, true)`,
          [
            ctx.tenantId,
            item.reviewId,
            nextRevision,
            item.scopeId ?? input.scopeId,
            item.memoryType,
            item.memoryId,
            item.rating,
            effects === undefined ? reviewedAt : existingRevRes.rows[0]?.reviewed_at ?? reviewedAt,
            input.feedbackId,
            input.revision,
            item.algorithmFingerprint,
          ],
        )
        touchedMemories.add(`${item.memoryType}\u0000${item.memoryId}`)
      }

      // Replay all active reviews for each touched memory from initial checkpoint in
      // strict chronological order `(reviewed_at ASC, review_id ASC)` so late or corrected
      // reviews produce the exact single-pass state with zero double-reinforcement!
      for (const memKey of touchedMemories) {
        const [memoryType, memoryId] = memKey.split('\u0000') as ['episode' | 'fact' | 'procedure', string]
        const timelineRes = await client.query<{
          review_id: string
          revision: string
          rating: 1 | 2 | 3 | 4
          reviewed_at: Date
          algorithm_fingerprint: string
        }>(
          `SELECT review_id, revision, rating, reviewed_at, algorithm_fingerprint
           FROM memory.review_history
           WHERE tenant_id = $1 AND memory_type = $2 AND memory_id = $3 AND is_active = true
           ORDER BY reviewed_at ASC, review_id ASC`,
          [ctx.tenantId, memoryType, memoryId],
        )

        let state: Readonly<Record<string, unknown>> | null = null
        let stateVersion = 0
        if (effects !== undefined && memoryType === 'fact') {
          const { rows: [checkpoint] } = await client.query<{
            state: Readonly<Record<string, unknown>> | null
            version: string
          }>(
            `SELECT state_before AS state, state_version_before AS version
             FROM memory.review_history
             WHERE tenant_id = $1 AND memory_id = $2 AND memory_type = 'fact' AND state_after ? 'algorithm'
             ORDER BY reviewed_at, review_id, revision LIMIT 1`,
            [ctx.tenantId, memoryId],
          )
          if (checkpoint === undefined) {
            const { rows: [current] } = await client.query<{
              fsrs_state: Readonly<Record<string, unknown>> | null
              fsrs_version: string
            }>(
              `SELECT fsrs_state, fsrs_version FROM memory.fact_versions
               WHERE tenant_id = $1 AND fact_id = $2 AND recorded_to IS NULL ORDER BY revision DESC LIMIT 1`,
              [ctx.tenantId, memoryId],
            )
            state = current?.fsrs_state ?? null
            stateVersion = parsePgInt(current?.fsrs_version ?? '0')
          } else {
            state = checkpoint.state?.['algorithm'] === undefined ? null : checkpoint.state
            stateVersion = parsePgInt(checkpoint.version)
          }
        }
        for (const revRow of timelineRes.rows) {
          const beforeState = state ?? {}
          const nextState = transition(state, {
            reviewId: revRow.review_id,
            rating: revRow.rating,
            reviewedAt: revRow.reviewed_at,
            algorithmFingerprint: revRow.algorithm_fingerprint,
          })
          const beforeVersion = stateVersion
          stateVersion = effects !== undefined && typeof nextState['state_version'] === 'number'
            ? nextState['state_version'] : stateVersion + 1
          await client.query(
            `UPDATE memory.review_history
             SET state_version_before = $4,
                 state_version_after = $5,
                 state_before = $6::jsonb,
                 state_after = $7::jsonb
             WHERE tenant_id = $1 AND review_id = $2 AND revision = $3`,
            [
              ctx.tenantId,
              revRow.review_id,
              parsePgInt(revRow.revision),
              beforeVersion,
              stateVersion,
              JSON.stringify(beforeState),
              JSON.stringify(nextState),
            ],
          )
          state = nextState
          reviewsReplayed += 1
        }

        // Persist replayed final state onto the owning domain table (fact_versions or episodes).
        if ((state !== null || effects !== undefined) && memoryType === 'fact') {
          await client.query(
            `UPDATE memory.fact_versions
             SET fsrs_state = $3::jsonb, fsrs_version = $4
             WHERE tenant_id = $1 AND fact_id = $2 AND recorded_to IS NULL`,
            [ctx.tenantId, memoryId, state === null ? null : JSON.stringify(state), stateVersion],
          )
        } else if (state !== null && memoryType === 'episode') {
          await client.query(
            `UPDATE memory.episodes
             SET fsrs_state = $3::jsonb, fsrs_version = $4
             WHERE tenant_id = $1 AND episode_id = $2 AND recorded_to IS NULL`,
            [ctx.tenantId, memoryId, JSON.stringify(state), stateVersion],
          )
        }
      }

      // Mark feedback revision processed atomically.
      await client.query(
        `UPDATE memory.feedback_events
         SET processed_at = clock_timestamp()
         WHERE tenant_id = $1 AND feedback_id = $2 AND revision = $3`,
        [ctx.tenantId, input.feedbackId, input.revision],
      )

      await input.hooks?.beforeCommit?.()

      return {
        feedbackId: input.feedbackId,
        revision: input.revision,
        alreadyProcessed: false,
        revalidationJobId,
        utilityUpdatesApplied,
        reviewsReplayed,
      }
    })
  }

  /**
   * List review history entries (active only or all revisions) for a memory object.
   * @param ctx - Authenticated tenant context.
   * @param memoryType - Memory entity type.
   * @param memoryId - Memory identifier.
   * @param activeOnly - When true, returns only currently active review revisions.
   * @returns Ordered review history rows.
   */
  async listReviewHistory(
    ctx: TenantContext,
    memoryType: 'episode' | 'fact' | 'procedure',
    memoryId: string,
    activeOnly = true,
  ): Promise<ReviewHistoryRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const activeClause = activeOnly ? 'AND is_active = true' : ''
      const res = await client.query<{
        tenant_id: string
        review_id: string
        revision: string
        scope_id: string
        memory_type: 'episode' | 'fact' | 'procedure'
        memory_id: string
        state_version_before: string
        state_version_after: string
        rating: 1 | 2 | 3 | 4
        reviewed_at: Date
        feedback_ref: string
        feedback_revision: string
        algorithm_fingerprint: string
        state_before: Readonly<Record<string, unknown>>
        state_after: Readonly<Record<string, unknown>>
        is_active: boolean
        superseded_by_revision: string | null
      }>(
        `SELECT * FROM memory.review_history
         WHERE tenant_id = $1 AND memory_type = $2 AND memory_id = $3 ${activeClause}
         ORDER BY reviewed_at ASC, review_id ASC, revision ASC`,
        [ctx.tenantId, memoryType, memoryId],
      )
      return res.rows.map(r => ({
        tenantId: r.tenant_id,
        reviewId: r.review_id,
        revision: parsePgInt(r.revision),
        scopeId: r.scope_id,
        memoryType: r.memory_type,
        memoryId: r.memory_id,
        stateVersionBefore: parsePgInt(r.state_version_before),
        stateVersionAfter: parsePgInt(r.state_version_after),
        rating: r.rating,
        reviewedAt: r.reviewed_at,
        feedbackRef: r.feedback_ref,
        feedbackRevision: parsePgInt(r.feedback_revision),
        algorithmFingerprint: r.algorithm_fingerprint,
        stateBefore: r.state_before,
        stateAfter: r.state_after,
        isActive: r.is_active,
        supersededByRevision: r.superseded_by_revision !== null ? parsePgInt(r.superseded_by_revision) : null,
      }))
    })
  }

  /**
   * Read task-family utility state for a memory item.
   * @param ctx - Authenticated tenant context.
   * @param key - Composite utility key.
   * @returns Utility record or null when no feedback has been observed.
   */
  async getMemoryUtility(
    ctx: TenantContext,
    key: {
      readonly memoryType: 'episode' | 'fact' | 'procedure'
      readonly memoryId: string
      readonly taskFamily: string
      readonly environmentVersion: string
    },
  ): Promise<MemoryUtilityRecord | null> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{
        tenant_id: string
        memory_type: 'episode' | 'fact' | 'procedure'
        memory_id: string
        task_family: string
        environment_version: string
        scope_id: string
        observed_feedback_count: string
        utility_estimate: number | null
        policy_version: string
        version: string
      }>(
        `SELECT * FROM memory.memory_utility
         WHERE tenant_id = $1 AND memory_type = $2 AND memory_id = $3
           AND task_family = $4 AND environment_version = $5`,
        [ctx.tenantId, key.memoryType, key.memoryId, key.taskFamily, key.environmentVersion],
      )
      const row = res.rows[0]
      if (row === undefined) return null
      return {
        tenantId: row.tenant_id,
        memoryType: row.memory_type,
        memoryId: row.memory_id,
        taskFamily: row.task_family,
        environmentVersion: row.environment_version,
        scopeId: row.scope_id,
        observedFeedbackCount: parsePgInt(row.observed_feedback_count),
        utilityEstimate: row.utility_estimate,
        policyVersion: row.policy_version,
        version: parsePgInt(row.version),
      }
    })
  }
}
