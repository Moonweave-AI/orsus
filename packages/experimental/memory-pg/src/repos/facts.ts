/** Stage 4 transactional fact commit, concurrent NEW serialization, bitemporal history, and as-of queries. */

import type { PoolClient } from 'pg'
import {
  appendNamespaceChangeLog,
  asPgDatabaseError,
  lockAdvisoryKeys,
  lockScopeStates,
  parseNullablePgInt,
  parsePgInt,
  PgConnectionManager,
  registerMemoryObjectVersion,
  sortUniqueIds,
  toUtcDate,
} from '../connection.ts'
import {
  ConflictError,
  DeletionEpochConflictError,
  NotFoundError,
  ValidationError,
} from '../errors.ts'
import { computePropositionKey, computeSlotKey, mintId, sha256Hex } from '../hashing.ts'
import type {
  AppliedFactActionResult,
  ConsolidationCommitRequest,
  ConsolidationCommitResult,
  ConsolidationFactAction,
  EpistemicKind,
  EpistemicStatus,
  FactCardinality,
  FactEvidenceLink,
  FactVersionRecord,
  MemoryObjectType,
  NewFactAction,
  Polarity,
  RetentionStatus,
  SourceOffsetRef,
  TenantContext,
  UpdateFactAction,
} from '../types.ts'
import { lockAndAssertJobLeaseInTx, markJobSucceededInTx } from './jobs.ts'

interface FactVersionRow {
  tenant_id: string
  namespace: string
  fact_id: string
  revision: string
  slot_key: string
  proposition_key: string
  cardinality: FactCardinality
  subject_id: string
  predicate: string
  value: unknown
  qualifiers: Readonly<Record<string, unknown>>
  polarity: Polarity
  modality: string
  category: string
  epistemic_kind: EpistemicKind
  epistemic_status: EpistemicStatus
  retention_status: RetentionStatus
  statement: string
  valid_from: Date
  valid_to: Date | null
  time_precision: string
  time_basis: string
  recorded_from: Date
  recorded_to: Date | null
  source_refs: readonly SourceOffsetRef[]
  confidence: number | null
  confidence_kind: string
  judge_confidence: number | null
  supersedes_fact_id: string | null
  supersedes_revision: string | null
  relation_to_prior: string | null
  mandatory_constraint: boolean
  model_run_id: string | null
  fsrs_state: Readonly<Record<string, unknown>> | null
  fsrs_version: string
  is_latest?: boolean
}

function mapFactRow(row: FactVersionRow): FactVersionRecord {
  return {
    tenantId: row.tenant_id,
    namespace: row.namespace,
    factId: row.fact_id,
    revision: parsePgInt(row.revision),
    slotKey: row.slot_key,
    propositionKey: row.proposition_key,
    cardinality: row.cardinality,
    subjectId: row.subject_id,
    predicate: row.predicate,
    value: row.value,
    qualifiers: row.qualifiers,
    polarity: row.polarity,
    modality: row.modality,
    category: row.category,
    epistemicKind: row.epistemic_kind,
    epistemicStatus: row.epistemic_status,
    retentionStatus: row.retention_status,
    statement: row.statement,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    timePrecision: row.time_precision,
    timeBasis: row.time_basis,
    recordedFrom: row.recorded_from,
    recordedTo: row.recorded_to,
    sourceRefs: row.source_refs,
    confidence: row.confidence,
    confidenceKind: row.confidence_kind,
    judgeConfidence: row.judge_confidence,
    supersedesFactId: row.supersedes_fact_id,
    supersedesRevision: parseNullablePgInt(row.supersedes_revision),
    relationToPrior: row.relation_to_prior,
    mandatoryConstraint: row.mandatory_constraint,
    modelRunId: row.model_run_id,
    fsrsState: row.fsrs_state,
    fsrsVersion: parsePgInt(row.fsrs_version),
    isLatest: row.is_latest ?? true,
  }
}

function validIntervalsOverlap(
  aFrom: Date,
  aTo: Date | null,
  bFrom: Date,
  bTo: Date | null,
): boolean {
  const aStart = aFrom.getTime()
  const aEnd = aTo !== null ? aTo.getTime() : Number.POSITIVE_INFINITY
  const bStart = bFrom.getTime()
  const bEnd = bTo !== null ? bTo.getTime() : Number.POSITIVE_INFINITY
  return aStart < bEnd && bStart < aEnd
}

async function addIndependentEvidenceEdgesInTx(
  client: PoolClient,
  tenantId: string,
  scopeId: string,
  factId: string,
  factRevision: number,
  links: readonly FactEvidenceLink[],
): Promise<number> {
  if (links.length === 0) return 0
  const existingSourcesRes = await client.query<{
    original_source_id: string
    evidence_family_id: string
  }>(
    `SELECT original_source_id, evidence_family_id
     FROM memory.evidence_edges
     WHERE tenant_id = $1 AND child_type = 'fact' AND child_id = $2`,
    [tenantId, factId],
  )
  const seenFamilies = new Set(
    existingSourcesRes.rows.map(r => `${r.original_source_id}\u0000${r.evidence_family_id}`),
  )

  let independentAdded = 0
  for (const link of links) {
    const familyKey = `${link.originalSourceId}\u0000${link.evidenceFamilyId}`
    const isIndependent = !seenFamilies.has(familyKey)
    const insertRes = await client.query(
      `INSERT INTO memory.evidence_edges (
         tenant_id, edge_id, scope_id,
         parent_type, parent_id, parent_revision,
         child_type, child_id, child_revision,
         relation, original_source_id, evidence_family_id, source_offsets, weight
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'fact', $7, $8, $9, $10, $11, $12::jsonb, $13)
       ON CONFLICT (
         tenant_id, parent_type, parent_id, parent_revision,
         child_type, child_id, child_revision, relation
       ) DO NOTHING`,
      [
        tenantId,
        mintId('edge'),
        scopeId,
        link.parentType,
        link.parentId,
        link.parentRevision,
        factId,
        factRevision,
        link.relation,
        link.originalSourceId,
        link.evidenceFamilyId,
        link.sourceOffsets !== undefined ? JSON.stringify(link.sourceOffsets) : null,
        link.weight ?? 1.0,
      ],
    )
    if ((insertRes.rowCount ?? 0) > 0 && isIndependent) {
      seenFamilies.add(familyKey)
      independentAdded += 1
    }
  }
  return independentAdded
}

async function assertSourcesNotTombstonedInTx(
  client: PoolClient,
  tenantId: string,
  sources: readonly { readonly objectType: MemoryObjectType; readonly objectId: string }[],
): Promise<void> {
  if (sources.length === 0) return
  const byType = new Map<MemoryObjectType, Set<string>>()
  for (const s of sources) {
    let set = byType.get(s.objectType)
    if (set === undefined) {
      set = new Set<string>()
      byType.set(s.objectType, set)
    }
    set.add(s.objectId)
  }
  for (const [objectType, ids] of byType.entries()) {
    const res = await client.query<{ target_id: string }>(
      `SELECT target_id FROM memory.tombstones
       WHERE tenant_id = $1 AND target_type = $2 AND target_id = ANY($3::text[])`,
      [tenantId, objectType, [...ids]],
    )
    if (res.rows.length > 0) {
      throw new DeletionEpochConflictError(
        `Consolidation aborted: required ${objectType} source(s) were tombstoned`,
        { objectType, tombstonedIds: res.rows.map(r => r.target_id) },
      )
    }
  }
}

/**
 * Repository for Stage 4 transactional consolidation commits, bitemporal fact versioning,
 * concurrent `NEW` slot serialization, and `(valid_time, recorded_time)` as-of queries.
 */
export class FactRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a fact repository bound to a connection manager.
   * @param conn - PostgreSQL connection manager.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Commit a validated consolidation batch in a single short PostgreSQL transaction strictly
   * obeying canonical lock ordering (Sections 19.4, 19.5, 19.8, 25.9):
   * 1. Sorted `scope_state` `FOR SHARE` + verify `deletion_epoch` matches snapshot.
   * 2. Optional `jobs` `FOR UPDATE` + verify `status='running'`, `leased_until > clock_timestamp()`,
   *    `fence`, and `lease_owner`.
   * 3. Sorted `pg_advisory_xact_lock` on every affected `slot_key`.
   * 4. Verify no required or evidence source has been tombstoned.
   * 5. Recheck current slot rows under lock and execute `new` / `update` / `reinforce` / `invalidate`.
   * 6. Append `namespace_change_log`, `outbox`, `audit_log`, completion marker, and job completion.
   * @param ctx - Authenticated tenant context.
   * @param request - Validated consolidation commit request.
   * @returns Applied action summaries, outbox event IDs, and namespace log positions.
   */
  async commitConsolidation(
    ctx: TenantContext,
    request: ConsolidationCommitRequest,
  ): Promise<ConsolidationCommitResult> {
    const scopeIds = new Set<string>(Object.keys(request.expectedScopeEpochs))
    for (const action of request.actions) {
      scopeIds.add(action.namespace)
    }
    if (request.consolidationCompletion !== undefined) {
      scopeIds.add(request.consolidationCompletion.scopeId)
    }
    const sortedScopes = sortUniqueIds([...scopeIds])
    if (sortedScopes.length === 0) {
      throw new ValidationError('commitConsolidation requires at least one scope')
    }

    try {
      return await this.#conn.withTenantTransaction(ctx, async (client) => {
        // Step 1: Lock all scope_state control rows FOR SHARE in sorted order.
        const lockedScopes = await lockScopeStates(client, ctx.tenantId, sortedScopes, 'share')
        for (const scope of lockedScopes) {
          const expectedEpoch = request.expectedScopeEpochs[scope.scopeId]
          if (expectedEpoch !== undefined && scope.deletionEpoch !== expectedEpoch) {
            throw new DeletionEpochConflictError(
              `Scope '${scope.scopeId}' deletion_epoch changed from ${String(expectedEpoch)} to ${String(scope.deletionEpoch)}`,
              {
                scopeId: scope.scopeId,
                expectedEpoch,
                currentEpoch: scope.deletionEpoch,
              },
            )
          }
        }
        await request.hooks?.afterScopeLock?.()

        // Step 2: Lock job row FOR UPDATE and assert active lease + fence + clock_timestamp().
        if (request.jobLease !== undefined) {
          await lockAndAssertJobLeaseInTx(client, ctx.tenantId, request.jobLease)
        }
        await request.hooks?.afterJobLock?.()

        // Precompute slot keys for all actions (including existing target fact slots).
        const slotKeys = new Set<string>()
        const targetFactIds = new Set<string>()
        for (const action of request.actions) {
          if (action.kind === 'new' || action.kind === 'update') {
            slotKeys.add(
              computeSlotKey({
                tenantId: ctx.tenantId,
                namespace: action.namespace,
                subjectId: action.subjectId,
                predicate: action.predicate,
                qualifiers: action.qualifiers ?? {},
              }),
            )
          }
          if (action.kind === 'update' || action.kind === 'reinforce' || action.kind === 'invalidate') {
            targetFactIds.add(action.targetFactId)
          }
        }
        if (targetFactIds.size > 0) {
          const targetSlotRes = await client.query<{ slot_key: string }>(
            `SELECT DISTINCT slot_key FROM memory.fact_versions
             WHERE tenant_id = $1 AND fact_id = ANY($2::text[])`,
            [ctx.tenantId, [...targetFactIds]],
          )
          for (const row of targetSlotRes.rows) {
            slotKeys.add(row.slot_key)
          }
        }

        // Step 3: Sorted transaction-level advisory locks on all slot keys.
        if (slotKeys.size > 0) {
          await lockAdvisoryKeys(client, 'slot', [...slotKeys])
        }
        await request.hooks?.afterAdvisoryLock?.()

        // Step 4: Verify no required source or evidence parent was tombstoned.
        const sourcesToVerify: { readonly objectType: MemoryObjectType; readonly objectId: string }[] = [
          ...(request.requiredSources ?? []),
        ]
        for (const action of request.actions) {
          const links = action.kind === 'invalidate' ? (action.evidenceLinks ?? []) : action.evidenceLinks
          for (const link of links) {
            sourcesToVerify.push({ objectType: link.parentType, objectId: link.parentId })
          }
        }
        await assertSourcesNotTombstonedInTx(client, ctx.tenantId, sourcesToVerify)

        // Step 5: Execute each action after re-reading authoritative slot state under lock.
        const results: AppliedFactActionResult[] = []
        const outboxEventIds: string[] = []
        const namespaceLogPositions: Record<string, number> = {}
        const pendingLogEvents: {
          readonly scopeId: string
          readonly eventType: string
          readonly factId: string
          readonly revision: number
          readonly payload: Readonly<Record<string, unknown>>
        }[] = []

        for (const action of request.actions) {
          const applied = await this.#applyActionInTx(client, ctx.tenantId, action)
          results.push(applied)
          pendingLogEvents.push({
            scopeId: action.namespace,
            eventType: `fact_${applied.appliedKind}`,
            factId: applied.factId,
            revision: applied.revision,
            payload: {
              requestedKind: applied.requestedKind,
              appliedKind: applied.appliedKind,
              supersededFactId: applied.supersededFactId ?? null,
            },
          })
        }

        // Append namespace_change_log and outbox in sorted scope order to prevent counter deadlocks.
        pendingLogEvents.sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0))
        for (const evt of pendingLogEvents) {
          const pos = await appendNamespaceChangeLog(client, {
            tenantId: ctx.tenantId,
            scopeId: evt.scopeId,
            eventType: evt.eventType,
            objectType: 'fact',
            objectId: evt.factId,
            objectRevision: evt.revision,
            payload: evt.payload,
          })
          namespaceLogPositions[evt.scopeId] = pos
          const outboxId = mintId('out')
          await client.query(
            `INSERT INTO memory.outbox (
               tenant_id, event_id, scope_id, object_type, object_id, object_revision,
               event_type, payload, namespace_position
             )
             VALUES ($1, $2, $3, 'fact', $4, $5, $6, $7::jsonb, $8)`,
            [
              ctx.tenantId,
              outboxId,
              evt.scopeId,
              evt.factId,
              evt.revision,
              evt.eventType,
              JSON.stringify(evt.payload),
              pos,
            ],
          )
          outboxEventIds.push(outboxId)
        }

        // Record audit entry for the batch.
        await client.query(
          `INSERT INTO memory.audit_log (
             tenant_id, audit_id, scope_id, actor_id, action_type,
             target_type, target_id, input_ref, candidates_ref, commit_diff
           )
           VALUES ($1, $2, $3, $4, 'consolidation_commit', 'batch', $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
          [
            ctx.tenantId,
            mintId('aud'),
            sortedScopes[0] ?? null,
            request.actorId,
            request.jobLease?.jobId ?? mintId('batch'),
            JSON.stringify({ expectedScopeEpochs: request.expectedScopeEpochs }),
            JSON.stringify({ actionCount: request.actions.length }),
            JSON.stringify({ results }),
          ],
        )

        if (request.consolidationCompletion !== undefined) {
          const comp = request.consolidationCompletion
          await client.query(
            `INSERT INTO memory.consolidation_completions (
               tenant_id, episode_id, episode_revision, pipeline_version, scope_id, job_id, result_summary
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
             ON CONFLICT (tenant_id, episode_id, episode_revision, pipeline_version) DO NOTHING`,
            [
              ctx.tenantId,
              comp.episodeId,
              comp.episodeRevision,
              comp.pipelineVersion,
              comp.scopeId,
              request.jobLease?.jobId ?? null,
              JSON.stringify({ results }),
            ],
          )
        }

        if (request.jobLease !== undefined) {
          await markJobSucceededInTx(client, ctx.tenantId, request.jobLease, {
            results,
            outboxEventIds,
            namespaceLogPositions,
          })
        }

        await request.hooks?.beforeCommit?.()

        return { results, outboxEventIds, namespaceLogPositions }
      })
    } catch (error) {
      const pgErr = asPgDatabaseError(error)
      if (pgErr?.code === '23P01' && pgErr.constraint === 'fact_versions_single_slot_valid_excl') {
        throw new ConflictError(
          'Overlapping supported single-value fact rejected by btree_gist exclusion constraint',
          { constraint: pgErr.constraint, detail: pgErr.detail },
        )
      }
      throw error
    }
  }

  async #applyActionInTx(
    client: PoolClient,
    tenantId: string,
    action: ConsolidationFactAction,
  ): Promise<AppliedFactActionResult> {
    switch (action.kind) {
      case 'new':
        return this.#applyNewInTx(client, tenantId, action)
      case 'update':
        return this.#applyUpdateInTx(client, tenantId, action)
      case 'reinforce':
        return this.#applyReinforceInTx(client, tenantId, action)
      case 'invalidate':
        return this.#applyInvalidateInTx(client, tenantId, action)
    }
  }

  async #applyNewInTx(
    client: PoolClient,
    tenantId: string,
    action: NewFactAction,
  ): Promise<AppliedFactActionResult> {
    const qualifiers = action.qualifiers ?? {}
    const polarity: Polarity = action.polarity ?? 'positive'
    const modality = action.modality ?? 'asserted'
    const slotKey = computeSlotKey({
      tenantId,
      namespace: action.namespace,
      subjectId: action.subjectId,
      predicate: action.predicate,
      qualifiers,
    })
    const propositionKey = computePropositionKey({
      slotKey,
      value: action.value,
      polarity,
      modality,
    })
    const validFrom = toUtcDate(action.validFrom, 'validFrom')
    const validTo = action.validTo !== undefined && action.validTo !== null
      ? toUtcDate(action.validTo, 'validTo')
      : null
    const recordedFrom = action.recordedAt !== undefined
      ? toUtcDate(action.recordedAt, 'recordedAt')
      : new Date()
    let desiredStatus: EpistemicStatus = action.epistemicStatus ?? 'supported'

    // Recheck all current active/archived rows in the slot under advisory lock (Section 19.4).
    const currentRes = await client.query<FactVersionRow>(
      `SELECT * FROM memory.fact_versions
       WHERE tenant_id = $1 AND namespace = $2 AND slot_key = $3
         AND recorded_to IS NULL
         AND retention_status IN ('active', 'archived')
       ORDER BY fact_id ASC, revision DESC`,
      [tenantId, action.namespace, slotKey],
    )

    const overlappingSupported = currentRes.rows.filter(
      r =>
        r.epistemic_status === 'supported'
        && validIntervalsOverlap(validFrom, validTo, r.valid_from, r.valid_to),
    )

    // Equivalent proposition overlapping in same slot -> convert to reinforce (or reject).
    const equivalent = overlappingSupported.find(r => r.proposition_key === propositionKey)
    if (equivalent !== undefined) {
      if (action.onEquivalentExists === 'reject') {
        throw new ConflictError('Equivalent supported proposition already exists in slot', {
          slotKey,
          existingFactId: equivalent.fact_id,
          existingRevision: parsePgInt(equivalent.revision),
        })
      }
      const existingRev = parsePgInt(equivalent.revision)
      const added = await addIndependentEvidenceEdgesInTx(
        client,
        tenantId,
        action.namespace,
        equivalent.fact_id,
        existingRev,
        action.evidenceLinks,
      )
      return {
        requestedKind: 'new',
        appliedKind: 'reinforce',
        factId: equivalent.fact_id,
        revision: existingRev,
        independentEvidenceAdded: added,
      }
    }

    // Conflicting value overlapping in a single-value slot -> reject or store disputed candidate.
    if (
      action.cardinality === 'single'
      && desiredStatus === 'supported'
      && overlappingSupported.length > 0
    ) {
      if (action.onConflictValue === 'record_disputed') {
        desiredStatus = 'disputed'
      } else {
        throw new ConflictError(
          `Conflicting value already supported in single-value slot '${action.predicate}' for subject '${action.subjectId}'`,
          {
            slotKey,
            existingFactIds: overlappingSupported.map(r => r.fact_id),
          },
        )
      }
    }

    const factId = action.factId ?? mintId('fact')
    await registerMemoryObjectVersion(client, {
      tenantId,
      objectType: 'fact',
      objectId: factId,
      objectRevision: 1,
      scopeId: action.namespace,
      contentHash: sha256Hex(action.statement),
      retentionStatus: 'active',
    })

    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
         cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
         category, epistemic_kind, epistemic_status, statement,
         valid_from, valid_to, time_precision, time_basis, recorded_from,
         source_refs, confidence, confidence_kind, judge_confidence,
         mandatory_constraint, model_run_id
       )
       VALUES (
         $1, $2, $3, 1, $4, $5,
         $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12,
         $13, $14, $15, $16,
         $17, $18, $19, $20, $21,
         $22::jsonb, $23, $24, $25,
         $26, $27
       )`,
      [
        tenantId,
        action.namespace,
        factId,
        slotKey,
        propositionKey,
        action.cardinality,
        action.subjectId,
        action.predicate,
        JSON.stringify(action.value),
        JSON.stringify(qualifiers),
        polarity,
        modality,
        action.category ?? 'general',
        action.epistemicKind,
        desiredStatus,
        action.statement,
        validFrom,
        validTo,
        action.timePrecision ?? 'instant',
        action.timeBasis ?? 'utc',
        recordedFrom,
        JSON.stringify(action.sourceRefs),
        action.confidence ?? null,
        action.confidenceKind ?? 'not_calibrated',
        action.judgeConfidence ?? null,
        action.mandatoryConstraint ?? false,
        action.modelRunId ?? null,
      ],
    )

    const added = await addIndependentEvidenceEdgesInTx(
      client,
      tenantId,
      action.namespace,
      factId,
      1,
      action.evidenceLinks,
    )

    return {
      requestedKind: 'new',
      appliedKind: desiredStatus === 'disputed' ? 'disputed' : 'new',
      factId,
      revision: 1,
      independentEvidenceAdded: added,
    }
  }

  async #applyUpdateInTx(
    client: PoolClient,
    tenantId: string,
    action: UpdateFactAction,
  ): Promise<AppliedFactActionResult> {
    const priorRes = await client.query<FactVersionRow>(
      `SELECT * FROM memory.fact_versions
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL
       FOR UPDATE`,
      [tenantId, action.targetFactId, action.expectedRevision],
    )
    const prior = priorRes.rows[0]
    if (prior === undefined) {
      throw new ConflictError(
        `Target fact ${action.targetFactId}:v${String(action.expectedRevision)} is no longer current`,
        { targetFactId: action.targetFactId, expectedRevision: action.expectedRevision },
      )
    }

    const changeValidAt = toUtcDate(action.changeValidAt, 'changeValidAt')
    const newValidTo = action.newValidTo !== undefined && action.newValidTo !== null
      ? toUtcDate(action.newValidTo, 'newValidTo')
      : null
    const recordedAt = action.recordedAt !== undefined
      ? toUtcDate(action.recordedAt, 'recordedAt')
      : new Date(Math.max(Date.now(), prior.recorded_from.getTime() + 1))

    if (recordedAt.getTime() <= prior.recorded_from.getTime()) {
      throw new ValidationError('Update recordedAt must be strictly greater than prior recorded_from', {
        priorRecordedFrom: prior.recorded_from.toISOString(),
        recordedAt: recordedAt.toISOString(),
      })
    }

    // Bitemporal update protocol (Section 14.5 & 24.3):
    // 1. Close the old transaction-time row (F1-r1 recorded_to = recordedAt).
    const closeRes = await client.query(
      `UPDATE memory.fact_versions
       SET recorded_to = $4, is_latest = false
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL`,
      [tenantId, action.targetFactId, action.expectedRevision, recordedAt],
    )
    if (closeRes.rowCount !== 1) {
      throw new ConflictError('Concurrent update closed target fact version first', {
        targetFactId: action.targetFactId,
      })
    }

    // 2. Insert revised knowledge row (F1-r2) recording when old validity ended as of recordedAt.
    const revisedPriorRevision = action.expectedRevision + 1
    const priorRemainsHistoricallyValid =
      action.relationToPrior === 'supersedes'
      && changeValidAt.getTime() > prior.valid_from.getTime()
    const revisedPriorValidTo = priorRemainsHistoricallyValid ? changeValidAt : prior.valid_to
    const revisedPriorStatus: EpistemicStatus = priorRemainsHistoricallyValid
      ? 'supported'
      : 'invalidated'

    await registerMemoryObjectVersion(client, {
      tenantId,
      objectType: 'fact',
      objectId: prior.fact_id,
      objectRevision: revisedPriorRevision,
      scopeId: prior.namespace,
      contentHash: sha256Hex(prior.statement),
      retentionStatus: prior.retention_status,
    })

    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
         cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
         category, epistemic_kind, epistemic_status, retention_status, statement,
         valid_from, valid_to, time_precision, time_basis, recorded_from, recorded_to,
         source_refs, confidence, confidence_kind, judge_confidence,
         supersedes_fact_id, supersedes_revision, relation_to_prior,
         mandatory_constraint, model_run_id, fsrs_state, fsrs_version, is_latest
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13,
         $14, $15, $16, $17, $18,
         $19, $20, $21, $22, $23, NULL,
         $24::jsonb, $25, $26, $27,
         $28, $29, $30,
         $31, $32, $33::jsonb, $34, false
       )`,
      [
        tenantId,
        prior.namespace,
        prior.fact_id,
        revisedPriorRevision,
        prior.slot_key,
        prior.proposition_key,
        prior.cardinality,
        prior.subject_id,
        prior.predicate,
        JSON.stringify(prior.value),
        JSON.stringify(prior.qualifiers),
        prior.polarity,
        prior.modality,
        prior.category,
        prior.epistemic_kind,
        revisedPriorStatus,
        prior.retention_status,
        prior.statement,
        prior.valid_from,
        revisedPriorValidTo,
        prior.time_precision,
        prior.time_basis,
        recordedAt,
        JSON.stringify(prior.source_refs),
        prior.confidence,
        prior.confidence_kind,
        prior.judge_confidence,
        prior.supersedes_fact_id,
        parseNullablePgInt(prior.supersedes_revision),
        prior.relation_to_prior,
        prior.mandatory_constraint,
        prior.model_run_id,
        prior.fsrs_state !== null ? JSON.stringify(prior.fsrs_state) : null,
        parsePgInt(prior.fsrs_version),
      ],
    )

    // 3. Insert the replacement fact (F2-r1) valid from changeValidAt, recorded from recordedAt.
    const qualifiers = action.qualifiers ?? {}
    const polarity: Polarity = action.polarity ?? 'positive'
    const modality = action.modality ?? 'asserted'
    const slotKey = computeSlotKey({
      tenantId,
      namespace: action.namespace,
      subjectId: action.subjectId,
      predicate: action.predicate,
      qualifiers,
    })
    const propositionKey = computePropositionKey({
      slotKey,
      value: action.value,
      polarity,
      modality,
    })
    const newFactId = action.newFactId ?? mintId('fact')

    await registerMemoryObjectVersion(client, {
      tenantId,
      objectType: 'fact',
      objectId: newFactId,
      objectRevision: 1,
      scopeId: action.namespace,
      contentHash: sha256Hex(action.statement),
      retentionStatus: 'active',
    })

    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
         cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
         category, epistemic_kind, epistemic_status, statement,
         valid_from, valid_to, recorded_from, recorded_to,
         source_refs, supersedes_fact_id, supersedes_revision, relation_to_prior,
         mandatory_constraint, model_run_id
       )
       VALUES (
         $1, $2, $3, 1, $4, $5,
         $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12,
         $13, $14, 'supported', $15,
         $16, $17, $18, NULL,
         $19::jsonb, $20, $21, $22,
         $23, $24
       )`,
      [
        tenantId,
        action.namespace,
        newFactId,
        slotKey,
        propositionKey,
        action.cardinality,
        action.subjectId,
        action.predicate,
        JSON.stringify(action.value),
        JSON.stringify(qualifiers),
        polarity,
        modality,
        action.category ?? 'general',
        action.epistemicKind,
        action.statement,
        changeValidAt,
        newValidTo,
        recordedAt,
        JSON.stringify(action.sourceRefs),
        prior.fact_id,
        revisedPriorRevision,
        action.relationToPrior,
        action.mandatoryConstraint ?? false,
        action.modelRunId ?? null,
      ],
    )

    const added = await addIndependentEvidenceEdgesInTx(
      client,
      tenantId,
      action.namespace,
      newFactId,
      1,
      action.evidenceLinks,
    )

    return {
      requestedKind: 'update',
      appliedKind: 'update',
      factId: newFactId,
      revision: 1,
      supersededFactId: prior.fact_id,
      supersededRevisedRevision: revisedPriorRevision,
      independentEvidenceAdded: added,
    }
  }

  async #applyReinforceInTx(
    client: PoolClient,
    tenantId: string,
    action: Extract<ConsolidationFactAction, { kind: 'reinforce' }>,
  ): Promise<AppliedFactActionResult> {
    const res = await client.query<FactVersionRow>(
      `SELECT * FROM memory.fact_versions
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL
       FOR UPDATE`,
      [tenantId, action.targetFactId, action.expectedRevision],
    )
    const row = res.rows[0]
    if (row === undefined) {
      throw new ConflictError(
        `Cannot reinforce stale or missing fact ${action.targetFactId}:v${String(action.expectedRevision)}`,
        { targetFactId: action.targetFactId, expectedRevision: action.expectedRevision },
      )
    }
    const added = await addIndependentEvidenceEdgesInTx(
      client,
      tenantId,
      action.namespace,
      action.targetFactId,
      action.expectedRevision,
      action.evidenceLinks,
    )
    return {
      requestedKind: 'reinforce',
      appliedKind: 'reinforce',
      factId: action.targetFactId,
      revision: action.expectedRevision,
      independentEvidenceAdded: added,
    }
  }

  async #applyInvalidateInTx(
    client: PoolClient,
    tenantId: string,
    action: Extract<ConsolidationFactAction, { kind: 'invalidate' }>,
  ): Promise<AppliedFactActionResult> {
    const priorRes = await client.query<FactVersionRow>(
      `SELECT * FROM memory.fact_versions
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL
       FOR UPDATE`,
      [tenantId, action.targetFactId, action.expectedRevision],
    )
    const prior = priorRes.rows[0]
    if (prior === undefined) {
      throw new ConflictError(
        `Cannot invalidate stale or missing fact ${action.targetFactId}:v${String(action.expectedRevision)}`,
        { targetFactId: action.targetFactId, expectedRevision: action.expectedRevision },
      )
    }
    const recordedAt = action.recordedAt !== undefined
      ? toUtcDate(action.recordedAt, 'recordedAt')
      : new Date(Math.max(Date.now(), prior.recorded_from.getTime() + 1))

    await client.query(
      `UPDATE memory.fact_versions
       SET recorded_to = $4, is_latest = false
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL`,
      [tenantId, action.targetFactId, action.expectedRevision, recordedAt],
    )

    const nextRev = action.expectedRevision + 1
    await registerMemoryObjectVersion(client, {
      tenantId,
      objectType: 'fact',
      objectId: prior.fact_id,
      objectRevision: nextRev,
      scopeId: prior.namespace,
      contentHash: sha256Hex(prior.statement),
      retentionStatus: prior.retention_status,
    })

    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
         cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
         category, epistemic_kind, epistemic_status, retention_status, statement,
         valid_from, valid_to, time_precision, time_basis, recorded_from, recorded_to,
         source_refs, relation_to_prior, mandatory_constraint, model_run_id, is_latest
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13,
         $14, $15, 'invalidated', $16, $17,
         $18, $19, $20, $21, $22, NULL,
         $23::jsonb, $24, $25, $26, false
       )`,
      [
        tenantId,
        prior.namespace,
        prior.fact_id,
        nextRev,
        prior.slot_key,
        prior.proposition_key,
        prior.cardinality,
        prior.subject_id,
        prior.predicate,
        JSON.stringify(prior.value),
        JSON.stringify(prior.qualifiers),
        prior.polarity,
        prior.modality,
        prior.category,
        prior.epistemic_kind,
        prior.retention_status,
        prior.statement,
        prior.valid_from,
        prior.valid_to,
        prior.time_precision,
        prior.time_basis,
        recordedAt,
        JSON.stringify(prior.source_refs),
        action.reason,
        prior.mandatory_constraint,
        prior.model_run_id,
      ],
    )

    const added = await addIndependentEvidenceEdgesInTx(
      client,
      tenantId,
      action.namespace,
      prior.fact_id,
      nextRev,
      action.evidenceLinks ?? [],
    )

    return {
      requestedKind: 'invalidate',
      appliedKind: 'invalidate',
      factId: prior.fact_id,
      revision: nextRev,
      independentEvidenceAdded: added,
    }
  }

  /**
   * Execute a bitemporal visibility query implementing `DATA-01`:
   * `Visible(f; tau_v, tau_r) = 1[valid_from <= tau_v < valid_to] * 1[recorded_from <= tau_r < recorded_to]`.
   * @param ctx - Authenticated tenant context.
   * @param query - Bitemporal query parameters.
   * @returns Matching visible fact versions.
   */
  async queryAsOf(
    ctx: TenantContext,
    query: {
      readonly namespace?: string
      readonly subjectId?: string
      readonly predicate?: string
      readonly slotKey?: string
      readonly validAt: Date | string
      readonly recordedAt: Date | string
      readonly epistemicStatuses?: readonly EpistemicStatus[]
    },
  ): Promise<FactVersionRecord[]> {
    const validAt = toUtcDate(query.validAt, 'validAt')
    const recordedAt = toUtcDate(query.recordedAt, 'recordedAt')
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const clauses = [
        'tenant_id = $1',
        'valid_from <= $2',
        '(valid_to IS NULL OR $2 < valid_to)',
        'recorded_from <= $3',
        '(recorded_to IS NULL OR $3 < recorded_to)',
        'retention_status IN (\'active\', \'archived\')',
      ]
      const params: unknown[] = [ctx.tenantId, validAt, recordedAt]

      if (query.namespace !== undefined) {
        params.push(query.namespace)
        clauses.push(`namespace = $${String(params.length)}`)
      }
      if (query.subjectId !== undefined) {
        params.push(query.subjectId)
        clauses.push(`subject_id = $${String(params.length)}`)
      }
      if (query.predicate !== undefined) {
        params.push(query.predicate)
        clauses.push(`predicate = $${String(params.length)}`)
      }
      if (query.slotKey !== undefined) {
        params.push(query.slotKey)
        clauses.push(`slot_key = $${String(params.length)}`)
      }
      if (query.epistemicStatuses !== undefined && query.epistemicStatuses.length > 0) {
        params.push([...query.epistemicStatuses])
        clauses.push(`epistemic_status = ANY($${String(params.length)}::text[])`)
      }

      const res = await client.query<FactVersionRow>(
        `SELECT * FROM memory.fact_versions
         WHERE ${clauses.join(' AND ')}
         ORDER BY fact_id ASC, revision ASC`,
        params,
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Fetch exact latest visible fact versions by `fact_id` in authorized namespaces without any recency cap.
   * Strictly tenant and namespace scoped (plus PostgreSQL RLS), excludes non-active retention rows,
   * closed `recorded_to` revisions, and tombstoned facts, optionally restricts to active current-state
   * rows (`activeOnly`), and preserves the caller's requested `factIds` order.
   * @param ctx - Authenticated tenant context.
   * @param params - Authorized namespaces, target `factIds`, and optional `activeOnly` filter.
   * @returns Matching latest fact version records ordered by requested `factIds`.
   */
  async getFactsByIds(
    ctx: TenantContext,
    params: {
      readonly namespaces: readonly string[]
      readonly factIds: readonly string[]
      readonly activeOnly?: boolean
    },
  ): Promise<FactVersionRecord[]> {
    if (params.factIds.length === 0 || params.namespaces.length === 0) return []
    const uniqueIds: string[] = []
    const seen = new Set<string>()
    for (const id of params.factIds) {
      if (id.length > 0 && !seen.has(id)) {
        seen.add(id)
        uniqueIds.push(id)
      }
    }
    if (uniqueIds.length === 0) return []

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const activePredicate = params.activeOnly === true
        ? `WHERE latest.valid_to IS NULL
             AND latest.is_latest = true
             AND latest.epistemic_status NOT IN ('superseded', 'invalidated')`
        : ''
      const res = await client.query<FactVersionRow>(
        `SELECT latest.*
         FROM (
           SELECT DISTINCT ON (f.fact_id) f.*
           FROM memory.fact_versions f
           WHERE f.tenant_id = $1
             AND f.namespace = ANY($2::text[])
             AND f.fact_id = ANY($3::text[])
             AND f.retention_status = 'active'
             AND f.recorded_to IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM memory.tombstones t
               WHERE t.tenant_id = f.tenant_id
                 AND t.target_type = 'fact'
                 AND t.target_id = f.fact_id
             )
           ORDER BY f.fact_id ASC, f.revision DESC
         ) latest
         ${activePredicate}`,
        [ctx.tenantId, [...params.namespaces], uniqueIds],
      )
      const byId = new Map<string, FactVersionRecord>()
      for (const row of res.rows) {
        byId.set(row.fact_id, mapFactRow(row))
      }
      const ordered: FactVersionRecord[] = []
      for (const id of uniqueIds) {
        const hit = byId.get(id)
        if (hit !== undefined) ordered.push(hit)
      }
      return ordered
    })
  }

  /**
   * Fetch all bitemporal revisions of a single fact ordered by revision ascending.
   * @param ctx - Authenticated tenant context.
   * @param factId - Fact identifier.
   * @returns Ordered revisions of the fact.
   */
  async getFactHistory(ctx: TenantContext, factId: string): Promise<FactVersionRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<FactVersionRow>(
        `SELECT * FROM memory.fact_versions
         WHERE tenant_id = $1 AND fact_id = $2
         ORDER BY revision ASC`,
        [ctx.tenantId, factId],
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Retrieve all facts in a slot (including historical revisions and disputed candidates).
   * @param ctx - Authenticated tenant context.
   * @param namespace - Scope identifier.
   * @param slotKey - Canonical DB-01 slot key.
   * @returns All fact rows for the slot.
   */
  async listSlotFacts(
    ctx: TenantContext,
    namespace: string,
    slotKey: string,
  ): Promise<FactVersionRecord[]> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<FactVersionRow>(
        `SELECT * FROM memory.fact_versions
         WHERE tenant_id = $1 AND namespace = $2 AND slot_key = $3
         ORDER BY fact_id ASC, revision ASC`,
        [ctx.tenantId, namespace, slotKey],
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Count distinct independent evidence families supporting a fact (Section 14.5).
   * @param ctx - Authenticated tenant context.
   * @param factId - Fact identifier.
   * @returns Number of distinct `(original_source_id, evidence_family_id)` supporting pairs.
   */
  async countIndependentEvidence(ctx: TenantContext, factId: string): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ cnt: string }>(
        `SELECT COUNT(DISTINCT (original_source_id, evidence_family_id)) AS cnt
         FROM memory.evidence_edges
         WHERE tenant_id = $1 AND child_type = 'fact' AND child_id = $2
           AND relation IN ('supports', 'derived_from')`,
        [ctx.tenantId, factId],
      )
      const row = res.rows[0]
      return row !== undefined ? parsePgInt(row.cnt) : 0
    })
  }

  /**
   * Optimistically update a fact's FSRS state with exact `version = expected_version` CAS check (Section 19.7).
   * @param ctx - Authenticated tenant context.
   * @param params - Fact revision, expected FSRS version, and replacement FSRS state.
   * @returns New FSRS version number.
   */
  async updateFsrsStateCas(
    ctx: TenantContext,
    params: {
      readonly factId: string
      readonly revision: number
      readonly expectedFsrsVersion: number
      readonly newFsrsState: Readonly<Record<string, unknown>>
    },
  ): Promise<number> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<{ fsrs_version: string }>(
        `UPDATE memory.fact_versions
         SET fsrs_state = $4::jsonb, fsrs_version = fsrs_version + 1
         WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND fsrs_version = $5
         RETURNING fsrs_version`,
        [
          ctx.tenantId,
          params.factId,
          params.revision,
          JSON.stringify(params.newFsrsState),
          params.expectedFsrsVersion,
        ],
      )
      const row = res.rows[0]
      if (row === undefined) {
        throw new ConflictError('Optimistic CAS check failed updating fact FSRS state', {
          factId: params.factId,
          revision: params.revision,
          expectedFsrsVersion: params.expectedFsrsVersion,
        })
      }
      return parsePgInt(row.fsrs_version)
    })
  }
}

/**
 * Helper to look up a single current fact version or throw `NotFoundError`.
 * @param client - Active transactional client.
 * @param tenantId - Tenant identifier.
 * @param factId - Fact identifier.
 * @returns Current fact version record.
 */
export async function requireCurrentFactInTx(
  client: PoolClient,
  tenantId: string,
  factId: string,
): Promise<FactVersionRecord> {
  const res = await client.query<FactVersionRow>(
    `SELECT * FROM memory.fact_versions
     WHERE tenant_id = $1 AND fact_id = $2 AND recorded_to IS NULL
     ORDER BY revision DESC
     LIMIT 1`,
    [tenantId, factId],
  )
  const row = res.rows[0]
  if (row === undefined) {
    throw new NotFoundError(`Current fact version not found for ${factId}`, { factId })
  }
  return mapFactRow(row)
}
