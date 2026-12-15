/** Episode spans, versioned episodes, evidence edges, and consolidation completion repository. */

import {
  appendNamespaceChangeLog,
  asPgDatabaseError,
  lockScopeStates,
  parsePgInt,
  PgConnectionManager,
  registerMemoryObjectVersion,
  toUtcDate,
} from '../connection.ts'
import { ConflictError, DeletionEpochConflictError, ValidationError } from '../errors.ts'
import { mintId, sha256Hex } from '../hashing.ts'
import type { RetentionStatus, TenantContext } from '../types.ts'

/** Input for creating a finalized or provisional episode span (Section 12). */
export interface CreateEpisodeSpanInput {
  readonly spanId?: string
  readonly namespace: string
  readonly sessionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly decisionCutoffSeq: number
  readonly goalLabel?: string | null
  readonly informationClass?: string
  readonly spanStatus: 'provisional' | 'finalized' | 'revised' | 'superseded'
  readonly boundaryEvidenceIds?: readonly string[]
}

/** Stored episode span record from `memory.episode_spans`. */
export interface EpisodeSpanRecord {
  readonly tenantId: string
  readonly spanId: string
  readonly namespace: string
  readonly sessionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly decisionCutoffSeq: number
  readonly goalLabel: string | null
  readonly informationClass: string
  readonly spanStatus: 'provisional' | 'finalized' | 'revised' | 'superseded'
  readonly boundaryEvidenceIds: readonly string[]
  readonly version: number
  readonly createdAt: Date
}

/** Input for committing a new episode revision with observation evidence edges (Section 13). */
export interface CreateEpisodeInput {
  readonly episodeId?: string
  readonly revision?: number
  readonly namespace: string
  readonly spanId?: string | null
  readonly sessionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly observationIds: readonly string[]
  readonly title: string
  readonly summary: string
  readonly summaryClaims?: readonly unknown[]
  readonly entities?: readonly string[]
  readonly timeAnchors?: readonly unknown[]
  readonly unresolved?: readonly unknown[]
  readonly eventStartTime?: Date | string | null
  readonly eventEndTime?: Date | string | null
  readonly pipelineVersion?: string
  readonly modelRunIds?: readonly string[]
  readonly expectedDeletionEpoch?: number
}

/** Stored episode record from `memory.episodes`. */
export interface EpisodeRecord {
  readonly tenantId: string
  readonly episodeId: string
  readonly revision: number
  readonly namespace: string
  readonly spanId: string | null
  readonly sessionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly observationIds: readonly string[]
  readonly title: string
  readonly summary: string
  readonly summaryClaims: readonly unknown[]
  readonly entities: readonly string[]
  readonly contentHash: string
  readonly eventStartTime: Date | null
  readonly eventEndTime: Date | null
  readonly processingStatus: 'finalized' | 'encoded' | 'consolidated' | 'active'
  readonly retentionStatus: RetentionStatus
  readonly pipelineVersion: string
  readonly fsrsState: Readonly<Record<string, unknown>> | null
  readonly fsrsVersion: number
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
}

/**
 * Manage episode spans (enforcing non-overlapping finalized ranges via `btree_gist`),
 * versioned episodes, observation->episode evidence edges, and consolidation completion keys.
 */
export class EpisodeRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create an episode repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Create an episode span. Overlapping finalized spans for the same namespace and session are rejected
   * by the PostgreSQL `btree_gist` exclusion constraint with `ConflictError`.
   * @param ctx - Authenticated tenant context.
   * @param input - Episode span parameters.
   * @returns Created span record.
   */
  async createSpan(ctx: TenantContext, input: CreateEpisodeSpanInput): Promise<EpisodeSpanRecord> {
    if (input.endSeq < input.startSeq || input.decisionCutoffSeq < input.endSeq) {
      throw new ValidationError('Invalid sequence bounds for episode span', {
        startSeq: input.startSeq,
        endSeq: input.endSeq,
        decisionCutoffSeq: input.decisionCutoffSeq,
      })
    }
    const spanId = input.spanId ?? mintId('span')
    try {
      return await this.#conn.withTenantTransaction(ctx, async (client) => {
        await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
        const res = await client.query<{
          tenant_id: string
          span_id: string
          namespace: string
          session_id: string
          start_seq: string
          end_seq: string
          decision_cutoff_seq: string
          goal_label: string | null
          information_class: string
          span_status: EpisodeSpanRecord['spanStatus']
          boundary_evidence_ids: readonly string[]
          version: string
          created_at: Date
        }>(
          `INSERT INTO memory.episode_spans (
             tenant_id, span_id, namespace, session_id, start_seq, end_seq,
             decision_cutoff_seq, goal_label, information_class, span_status, boundary_evidence_ids
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::text[])
           RETURNING *`,
          [
            ctx.tenantId,
            spanId,
            input.namespace,
            input.sessionId,
            input.startSeq,
            input.endSeq,
            input.decisionCutoffSeq,
            input.goalLabel ?? null,
            input.informationClass ?? 'general',
            input.spanStatus,
            [...(input.boundaryEvidenceIds ?? [])],
          ],
        )
        const row = res.rows[0]
        if (row === undefined) {
          throw new ConflictError('Failed to insert episode span', { spanId })
        }
        return {
          tenantId: row.tenant_id,
          spanId: row.span_id,
          namespace: row.namespace,
          sessionId: row.session_id,
          startSeq: parsePgInt(row.start_seq),
          endSeq: parsePgInt(row.end_seq),
          decisionCutoffSeq: parsePgInt(row.decision_cutoff_seq),
          goalLabel: row.goal_label,
          informationClass: row.information_class,
          spanStatus: row.span_status,
          boundaryEvidenceIds: row.boundary_evidence_ids,
          version: parsePgInt(row.version),
          createdAt: row.created_at,
        }
      })
    } catch (error) {
      const pgErr = asPgDatabaseError(error)
      if (pgErr?.code === '23P01' && pgErr.constraint === 'episode_spans_finalized_no_overlap_excl') {
        throw new ConflictError('Overlapping finalized episode span rejected by btree_gist constraint', {
          sessionId: input.sessionId,
          startSeq: input.startSeq,
          endSeq: input.endSeq,
        })
      }
      throw error
    }
  }

  /**
   * Commit an episode revision along with its `memory_object_versions` entry,
   * `observation -> episode` `included_in` evidence edges, `namespace_change_log`, and `outbox`.
   * @param ctx - Authenticated tenant context.
   * @param input - Episode payload.
   * @returns Committed episode record.
   */
  async createEpisode(ctx: TenantContext, input: CreateEpisodeInput): Promise<EpisodeRecord> {
    if (input.observationIds.length === 0) {
      throw new ValidationError('Episode must cite at least one observationId')
    }
    const episodeId = input.episodeId ?? mintId('ep')
    const revision = input.revision ?? 1
    const contentHash = sha256Hex(`${input.title}\n${input.summary}`)
    const eventStart = input.eventStartTime !== undefined && input.eventStartTime !== null
      ? toUtcDate(input.eventStartTime, 'eventStartTime')
      : null
    const eventEnd = input.eventEndTime !== undefined && input.eventEndTime !== null
      ? toUtcDate(input.eventEndTime, 'eventEndTime')
      : null

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const [scope] = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'share')
      if (
        scope !== undefined
        && input.expectedDeletionEpoch !== undefined
        && scope.deletionEpoch !== input.expectedDeletionEpoch
      ) {
        throw new DeletionEpochConflictError('Scope deletion_epoch advanced before episode commit', {
          scopeId: input.namespace,
          expected: input.expectedDeletionEpoch,
          actual: scope.deletionEpoch,
        })
      }

      // Reject if any cited observation is tombstoned or missing.
      const tombRes = await client.query<{ target_id: string }>(
        `SELECT target_id FROM memory.tombstones
         WHERE tenant_id = $1 AND target_type = 'observation' AND target_id = ANY($2::text[])`,
        [ctx.tenantId, [...input.observationIds]],
      )
      if (tombRes.rows.length > 0) {
        throw new DeletionEpochConflictError('Episode cites tombstoned observations', {
          tombstonedObservationIds: tombRes.rows.map(r => r.target_id),
        })
      }

      await registerMemoryObjectVersion(client, {
        tenantId: ctx.tenantId,
        objectType: 'episode',
        objectId: episodeId,
        objectRevision: revision,
        scopeId: input.namespace,
        contentHash,
        retentionStatus: 'active',
      })

      if (revision > 1) {
        await client.query(
          `UPDATE memory.episodes
           SET recorded_to = clock_timestamp()
           WHERE tenant_id = $1 AND episode_id = $2 AND recorded_to IS NULL`,
          [ctx.tenantId, episodeId],
        )
      }

      const res = await client.query<{
        tenant_id: string
        episode_id: string
        revision: string
        namespace: string
        span_id: string | null
        session_id: string
        start_seq: string
        end_seq: string
        observation_ids: readonly string[]
        title: string
        summary: string
        summary_claims: readonly unknown[]
        entities: readonly string[]
        content_hash: string
        event_start_time: Date | null
        event_end_time: Date | null
        processing_status: EpisodeRecord['processingStatus']
        retention_status: RetentionStatus
        pipeline_version: string
        fsrs_state: Readonly<Record<string, unknown>> | null
        fsrs_version: string
        recorded_from: Date
        recorded_to: Date | null
      }>(
        `INSERT INTO memory.episodes (
           tenant_id, episode_id, revision, namespace, span_id, session_id,
           start_seq, end_seq, observation_ids, title, summary, summary_claims,
           entities, time_anchors, unresolved, content_hash,
           event_start_time, event_end_time, pipeline_version, model_run_ids
         )
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9::text[], $10, $11, $12::jsonb,
           $13::text[], $14::jsonb, $15::jsonb, $16,
           $17, $18, $19, $20::text[]
         )
         RETURNING *`,
        [
          ctx.tenantId,
          episodeId,
          revision,
          input.namespace,
          input.spanId ?? null,
          input.sessionId,
          input.startSeq,
          input.endSeq,
          [...input.observationIds],
          input.title,
          input.summary,
          JSON.stringify(input.summaryClaims ?? []),
          [...(input.entities ?? [])],
          JSON.stringify(input.timeAnchors ?? []),
          JSON.stringify(input.unresolved ?? []),
          contentHash,
          eventStart,
          eventEnd,
          input.pipelineVersion ?? 'v1',
          [...(input.modelRunIds ?? [])],
        ],
      )

      // Link observations -> episode in evidence_edges for lineage & D_closure traversal.
      for (const obsId of input.observationIds) {
        await client.query(
          `INSERT INTO memory.evidence_edges (
             tenant_id, edge_id, scope_id,
             parent_type, parent_id, parent_revision,
             child_type, child_id, child_revision,
             relation, original_source_id, evidence_family_id
           )
           VALUES ($1, $2, $3, 'observation', $4, 1, 'episode', $5, $6, 'included_in', $4, $4)
           ON CONFLICT (
             tenant_id, parent_type, parent_id, parent_revision,
             child_type, child_id, child_revision, relation
           ) DO NOTHING`,
          [ctx.tenantId, mintId('edge'), input.namespace, obsId, episodeId, revision],
        )
      }

      const logPos = await appendNamespaceChangeLog(client, {
        tenantId: ctx.tenantId,
        scopeId: input.namespace,
        eventType: 'episode_committed',
        objectType: 'episode',
        objectId: episodeId,
        objectRevision: revision,
        payload: { spanId: input.spanId ?? null, observationIds: input.observationIds },
      })

      await client.query(
        `INSERT INTO memory.outbox (
           tenant_id, event_id, scope_id, object_type, object_id, object_revision,
           event_type, payload, namespace_position
         )
         VALUES ($1, $2, $3, 'episode', $4, $5, 'episode_committed', $6::jsonb, $7)`,
        [
          ctx.tenantId,
          mintId('out'),
          input.namespace,
          episodeId,
          revision,
          JSON.stringify({ contentHash }),
          logPos,
        ],
      )

      const row = res.rows[0]
      if (row === undefined) {
        throw new ConflictError('Episode insert returned no row', { episodeId })
      }
      return {
        tenantId: row.tenant_id,
        episodeId: row.episode_id,
        revision: parsePgInt(row.revision),
        namespace: row.namespace,
        spanId: row.span_id,
        sessionId: row.session_id,
        startSeq: parsePgInt(row.start_seq),
        endSeq: parsePgInt(row.end_seq),
        observationIds: row.observation_ids,
        title: row.title,
        summary: row.summary,
        summaryClaims: row.summary_claims,
        entities: row.entities,
        contentHash: row.content_hash,
        eventStartTime: row.event_start_time,
        eventEndTime: row.event_end_time,
        processingStatus: row.processing_status,
        retentionStatus: row.retention_status,
        pipelineVersion: row.pipeline_version,
        fsrsState: row.fsrs_state,
        fsrsVersion: parsePgInt(row.fsrs_version),
        recordedFrom: row.recorded_from,
        recordedTo: row.recorded_to,
      }
    })
  }

  /**
   * Check whether an episode revision has already been consolidated under a pipeline version (Section 14.7).
   * @param ctx - Authenticated tenant context.
   * @param episodeId - Episode identifier.
   * @param episodeRevision - Episode revision number.
   * @param pipelineVersion - Consolidation pipeline version.
   * @returns True if a durable completion record already exists.
   */
  async isConsolidated(
    ctx: TenantContext,
    episodeId: string,
    episodeRevision: number,
    pipelineVersion: string,
  ): Promise<boolean> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query(
        `SELECT 1 FROM memory.consolidation_completions
         WHERE tenant_id = $1 AND episode_id = $2 AND episode_revision = $3 AND pipeline_version = $4`,
        [ctx.tenantId, episodeId, episodeRevision, pipelineVersion],
      )
      return res.rows.length > 0
    })
  }
}
