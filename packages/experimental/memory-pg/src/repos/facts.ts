/** Stage 4 transactional fact commit, concurrent NEW serialization, bitemporal history, and as-of queries. */

import { LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import type { FactListingSelectors } from '@moonweaveai/orsus-experimental-memory-math'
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
import { retireDecidedPassagesInTx, reviveDecidedPassagesInTx } from './decided-passages.ts'
import { canonicalJson, computePropositionKey, computeSlotKey, mintId, sha256Hex } from '../hashing.ts'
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
  InvalidateFactAction,
  ReinforceFactAction,
  MemoryObjectType,
  NewFactAction,
  Polarity,
  RetentionStatus,
  SourceOffsetRef,
  TenantContext,
  UpdateFactAction,
} from '../types.ts'
import { lockAndAssertJobLeaseInTx, markJobSucceededInTx } from './jobs.ts'

function appendFactListingSelectors(
  listing: FactListingSelectors, clauses: string[], bind: (value: unknown) => string,
): void {
  if (!listing.include_archived) clauses.push("f.retention_status = 'active'")
  if (listing.after !== undefined) {
    const valid = bind(toUtcDate(listing.after.valid_from, 'listing.after.valid_from'))
    clauses.push(`(f.valid_from < ${valid} OR (f.valid_from = ${valid}
      AND f.fact_id COLLATE "C" > ${bind(listing.after.fact_id)}))`)
  }
  const control = 'FROM memory.fact_controls c WHERE c.tenant_id = f.tenant_id AND c.scope_id = f.namespace AND c.fact_id = f.fact_id'
  if (listing.pinned_only) clauses.push(`COALESCE((SELECT c.pinned ${control}), f.mandatory_constraint)`)
  if (listing.exclude_pinned) clauses.push(`NOT COALESCE((SELECT c.pinned ${control}), f.mandatory_constraint)`)
  if (listing.source_session !== undefined) clauses.push(`f.qualifiers->>'source_session' = ${bind(listing.source_session)}`)
  if (listing.client_id !== undefined) {
    clauses.push(`COALESCE(f.qualifiers->>'client_id', 'orsus') = ${bind(listing.client_id)}`)
  }
  if (listing.paused !== undefined) {
    clauses.push(`COALESCE((SELECT c.paused ${control}), false) = ${bind(listing.paused)}`)
  }
  if (listing.trust !== undefined) {
    const trust = "f.qualifiers->>'trust'"
    clauses.push(`CASE WHEN ${trust} IN ('internal', 'verified', 'untrusted') THEN ${trust}
      WHEN f.epistemic_kind IN ('observed_fact', 'decision') THEN 'verified'
      WHEN f.epistemic_kind IN ('reported_fact', 'hypothesis') THEN 'internal' ELSE 'untrusted' END = ${bind(listing.trust)}`)
  }
  if (listing.kinds?.length) {
    const kind = "COALESCE(f.qualifiers->>'memory_kind', f.memory_kind)"
    clauses.push(`CASE WHEN ${kind} IN ('procedure', 'episode', 'preference') THEN ${kind} ELSE 'fact' END
      = ANY(${bind(listing.kinds)}::text[])`)
  }
  const texts = (key: 'entities' | 'tags'): string =>
    `jsonb_array_elements(CASE WHEN jsonb_typeof(f.qualifiers->'${key}') = 'array'
      THEN f.qualifiers->'${key}' ELSE '[]'::jsonb END) WITH ORDINALITY AS entry(item, ord)`
  if (listing.search) {
    clauses.push(`strpos(lower(f.statement || ' ' || f.subject_id || ' ' || f.predicate || ' ' ||
      COALESCE((SELECT string_agg(item #>> '{}', ' ' ORDER BY ord) FROM ${texts('entities')}
        WHERE jsonb_typeof(item) = 'string'), '')), ${bind(listing.search)}) > 0`)
  }
  if (listing.entity) {
    const entity = bind(listing.entity)
    clauses.push(`(lower(btrim(f.subject_id)) = ${entity} OR EXISTS (
      SELECT 1 FROM ${texts('entities')} WHERE jsonb_typeof(item) = 'string' AND lower(btrim(item #>> '{}')) = ${entity}))`)
  }
  if (listing.tags?.length) {
    clauses.push(`EXISTS (SELECT 1 FROM ${texts('tags')} WHERE jsonb_typeof(item) = 'string'
      AND lower(btrim(item #>> '{}')) = ANY(${bind(listing.tags)}::text[]))`)
  }
}

interface FactVersionRow {
  tenant_id: string
  namespace: string
  fact_id: string
  revision: string
  slot_key: string
  canonical_claim_slot_key: string | null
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
  visible_assertion_refs?: readonly SourceOffsetRef[] | null
  closure_source_refs: readonly SourceOffsetRef[]
  closure_dependency_ids: readonly string[]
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
  source_memcell_id?: string | null
  memory_kind?: 'fact' | 'preference' | 'experience' | 'constraint' | null
  relation_kind?: 'updates' | 'extends' | 'derives' | null
}

function mapFactRow(row: FactVersionRow): FactVersionRecord {
  const unsupported = row.visible_assertion_refs?.length === 0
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
    value: unsupported ? null : row.value,
    qualifiers: row.qualifiers,
    polarity: row.polarity,
    modality: row.modality,
    category: row.category,
    epistemicKind: row.epistemic_kind,
    epistemicStatus: unsupported ? 'invalidated' : row.epistemic_status,
    retentionStatus: unsupported ? 'purged' : row.retention_status,
    statement: unsupported ? '[PURGED]' : row.statement,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    timePrecision: row.time_precision,
    timeBasis: row.time_basis,
    recordedFrom: row.recorded_from,
    recordedTo: row.recorded_to,
    sourceRefs: row.visible_assertion_refs ?? row.source_refs,
    closureSourceRefs: unsupported ? [] : row.closure_source_refs,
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
    sourceMemcellId: row.source_memcell_id ?? null,
    memoryKind: row.memory_kind ?? null,
    relationKind: row.relation_kind ?? null,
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

function reviseFactEnd(prior: FactVersionRow, effectiveEnd: Date | null): {
  readonly validTo: Date | null
  readonly epistemicStatus: EpistemicStatus
} {
  if (effectiveEnd === null || effectiveEnd.getTime() <= prior.valid_from.getTime()) {
    return { validTo: prior.valid_to, epistemicStatus: 'invalidated' }
  }
  const validTo = prior.valid_to !== null && prior.valid_to.getTime() < effectiveEnd.getTime()
    ? prior.valid_to
    : effectiveEnd
  return { validTo, epistemicStatus: prior.epistemic_status }
}

function closureSources(
  prior: FactVersionRow,
  revised: ReturnType<typeof reviseFactEnd>,
  incoming: readonly SourceOffsetRef[] | undefined,
  dependencies: readonly string[],
) {
  const retainPrior = prior.valid_to?.getTime() === revised.validTo?.getTime() || prior.epistemic_status === 'invalidated'
  const refs = [...(retainPrior ? prior.closure_source_refs : []), ...(incoming ?? [])]
  return {
    refs: [...new Map(refs.map(ref => [JSON.stringify(ref), ref])).values()],
    dependencyIds: [...new Set([...(retainPrior ? prior.closure_dependency_ids : []), ...dependencies])],
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReceiptInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isAppliedFactAction(value: unknown): value is AppliedFactActionResult {
  if (!isRecord(value)) return false
  const {
    requestedKind, appliedKind, factId, revision, supersededFactId, supersededRevisedRevision,
    independentEvidenceAdded, corroboratedPreviousRevision,
  } = value
  return (requestedKind === 'new' || requestedKind === 'reinforce' || requestedKind === 'update' || requestedKind === 'invalidate')
    && (appliedKind === 'new' || appliedKind === 'reinforce' || appliedKind === 'update' || appliedKind === 'invalidate'
      || appliedKind === 'disputed')
    && typeof factId === 'string' && isReceiptInteger(revision) && revision > 0
    && (supersededFactId === undefined || typeof supersededFactId === 'string')
    && (supersededRevisedRevision === undefined || isReceiptInteger(supersededRevisedRevision))
    && isReceiptInteger(independentEvidenceAdded)
    && (corroboratedPreviousRevision === undefined || (appliedKind === 'reinforce'
      && isReceiptInteger(corroboratedPreviousRevision) && corroboratedPreviousRevision > 0
      && corroboratedPreviousRevision < revision))
}

function claimSlotKey(tenantId: string, action: NewFactAction | UpdateFactAction): string {
  return computeSlotKey({
    tenantId, namespace: action.namespace,
    subjectId: action.subjectId.trim().toLowerCase(),
    predicate: action.predicate.trim().toLowerCase(),
    qualifiers: action.canonicalClaimQualifiers ?? action.claimApplicability?.qualifiers ?? action.qualifiers ?? {},
  })
}

/** Slot key of the row an action writes, before any join with an earlier fact. */
function factSlotKey(tenantId: string, action: NewFactAction | UpdateFactAction): string {
  const applicability = action.claimApplicability
  return computeSlotKey({
    tenantId,
    namespace: action.namespace,
    subjectId: applicability === undefined ? action.subjectId : action.subjectId.trim().toLowerCase(),
    predicate: applicability === undefined ? action.predicate : action.predicate.trim().toLowerCase(),
    qualifiers: applicability?.qualifiers ?? action.qualifiers ?? {},
  })
}

function sharesClaimApplicability(
  stored: Readonly<Record<string, unknown>>, applicability: NonNullable<NewFactAction['claimApplicability']>,
): boolean {
  const { qualifiers, sourceQualifiers } = applicability
  return Object.keys(stored).every(name => sourceQualifiers.includes(name) || Object.hasOwn(qualifiers, name))
    && Object.entries(qualifiers).every(([name, value]) =>
      Object.hasOwn(stored, name) && canonicalJson(stored[name]) === canonicalJson(value))
}

/**
 * Current facts about the same claim as a new single-valued action, under any slot key, best slot first: a supported
 * value, then a disputed one, preferring the claim's own slot, an equal value and the latest recording.
 */
async function findClaimFacts(client: PoolClient, tenantId: string, action: NewFactAction): Promise<readonly FactVersionRow[]> {
  const applicability = action.claimApplicability
  if (applicability === undefined) return []
  const ownSlot = factSlotKey(tenantId, action)
  const validFrom = toUtcDate(action.validFrom, 'validFrom')
  const validTo = action.validTo == null ? null : toUtcDate(action.validTo, 'validTo')
  const { rows } = await client.query<FactVersionRow>(
    `SELECT * FROM memory.fact_versions
     WHERE tenant_id = $1 AND namespace = $2 AND legacy_claim_subject_key = $3 AND legacy_claim_predicate_key = $4
       AND cardinality = 'single' AND recorded_to IS NULL AND retention_status IN ('active', 'archived')
       AND epistemic_status IN ('supported', 'disputed', 'deferred', 'hypothesis')`,
    [tenantId, action.namespace, action.subjectId.trim().toLowerCase(), action.predicate.trim().toLowerCase()],
  )
  const rank = (row: FactVersionRow): number =>
    row.epistemic_status === 'supported' ? 0 : row.epistemic_status === 'disputed' ? 1 : 2
  return rows
    .filter(row => validIntervalsOverlap(validFrom, validTo, row.valid_from, row.valid_to)
      && (row.slot_key === ownSlot || sharesClaimApplicability(row.qualifiers, applicability)))
    .toSorted((a, b) => rank(a) - rank(b)
      || Number(b.slot_key === ownSlot) - Number(a.slot_key === ownSlot)
      || Number(sameClaimValue(b, action)) - Number(sameClaimValue(a, action))
      || b.recorded_from.getTime() - a.recorded_from.getTime())
}

/** Keep the first writer's qualifiers and take the new claim's trust when it ranks higher. */
function raisedTrustQualifiers(
  stored: Readonly<Record<string, unknown>>, claimed: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const rank = (trust: unknown): number => trust === 'verified' ? 2 : trust === 'internal' ? 1 : 0
  return rank(claimed['trust']) > rank(stored['trust']) ? { ...stored, trust: claimed['trust'] } : stored
}

function sameClaimValue(row: FactVersionRow, action: NewFactAction): boolean {
  return row.polarity === (action.polarity ?? 'positive') && row.modality === (action.modality ?? 'asserted')
    && canonicalJson(row.value) === canonicalJson(action.value)
}

async function findRetainFallbackDeferral(
  client: PoolClient, tenantId: string, action: NewFactAction, ordinaryAssertion: boolean,
): Promise<ConsolidationCommitResult['fallbackDeferral']> {
  const start = toUtcDate(action.validFrom, 'validFrom')
  const end = action.validTo == null ? null : toUtcDate(action.validTo, 'validTo')
  if (end !== null && end <= start) throw new ValidationError('A Retain fallback requires a nonempty validity interval')
  const temporalValues = [tenantId, action.namespace, start, end]
  const currentSlice = `f.tenant_id = $1 AND f.namespace = $2 AND f.recorded_to IS NULL
    AND f.epistemic_status = 'supported' AND f.retention_status IN ('active', 'archived')
    AND (f.valid_to IS NULL OR $3 < f.valid_to) AND ($4::timestamptz IS NULL OR f.valid_from < $4)`
  if (action.cardinality === 'single') {
    const occupied = await client.query(
      `SELECT 1 FROM memory.fact_versions f
       WHERE ${currentSlice} AND ($5::boolean OR f.cardinality = 'single') AND f.slot_key = $6 LIMIT 1`,
      [...temporalValues, ordinaryAssertion, computeSlotKey({
        tenantId, namespace: action.namespace, subjectId: action.subjectId, predicate: action.predicate,
        qualifiers: action.qualifiers ?? {},
      })],
    )
    if (occupied.rows.length > 0) return 'slot_overlap'
  }

  const scopeValues = [...temporalValues, action.cardinality, JSON.stringify(action.value), action.polarity ?? 'positive']
  const incompatible = '($5 = \'single\' OR f.cardinality = \'single\') AND (f.value IS DISTINCT FROM $6::jsonb OR f.polarity <> $7)'
  const current = await client.query(
    `SELECT 1 FROM memory.fact_versions f
     WHERE ${currentSlice} AND ${incompatible} AND f.canonical_claim_slot_key = $8 LIMIT 1`,
    [...scopeValues, claimSlotKey(tenantId, action)],
  )
  if (current.rows.length > 0) return 'slot_overlap'

  const legacy = await client.query<{
    qualifiers: Readonly<Record<string, unknown>>
    first_statement: string | null
    first_valid_from: Date | null
    first_sources: readonly SourceOffsetRef[] | null
  }>(
    `SELECT f.qualifiers, first.statement AS first_statement, first.valid_from AS first_valid_from,
            first.source_refs AS first_sources
     FROM memory.fact_versions f
     LEFT JOIN memory.fact_versions first ON first.tenant_id = f.tenant_id AND first.namespace = f.namespace
       AND first.fact_id = f.fact_id AND first.revision = 1 AND first.retention_status IN ('active', 'archived')
     WHERE ${currentSlice} AND ${incompatible} AND f.canonical_claim_slot_key IS NULL
       AND f.legacy_claim_subject_key = $8 AND f.legacy_claim_predicate_key = $9`,
    [...scopeValues, action.subjectId.trim().toLowerCase(), action.predicate.trim().toLowerCase()],
  )
  const authored = canonicalJson(action.canonicalClaimQualifiers ?? action.qualifiers ?? {})
  let ambiguous = false
  for (const row of legacy.rows) {
    if (authored === canonicalJson(row.qualifiers)) return 'slot_overlap'
    const { occurrence, ...rest } = row.qualifiers
    if (authored !== canonicalJson(rest) || typeof occurrence !== 'string' || !/^[a-f0-9]{64}$/.test(occurrence)) continue
    const sourceIds = [...new Set(row.first_sources?.map(ref => ref.observationId) ?? [])].sort()
    if (row.first_valid_from !== null && row.first_statement !== null && sourceIds.length > 0
      && occurrence === sha256Hex(JSON.stringify([row.first_valid_from.toISOString(), row.first_statement, sourceIds]))) {
      return 'slot_overlap'
    }
    ambiguous = true
  }
  return ambiguous ? 'legacy_occurrence_unknown' : undefined
}

function parseRetainActionReceipt(value: unknown): ConsolidationCommitResult {
  if (!isRecord(value)) throw new ValidationError('Stored Retain action receipt is invalid')
  const { results, outboxEventIds, namespaceLogPositions, fallbackDeferral } = value
  if (!Array.isArray(results) || !results.every(isAppliedFactAction)
    || !Array.isArray(outboxEventIds) || !outboxEventIds.every((id: unknown): id is string => typeof id === 'string')
    || !isRecord(namespaceLogPositions) || !Object.values(namespaceLogPositions).every(isReceiptInteger)
    || (fallbackDeferral !== undefined
      && ((fallbackDeferral !== 'slot_overlap' && fallbackDeferral !== 'legacy_occurrence_unknown') || results.length !== 0))) {
    throw new ValidationError('Stored Retain action receipt is invalid')
  }
  const positions: Record<string, number> = {}
  for (const [scope, position] of Object.entries(namespaceLogPositions)) {
    if (isReceiptInteger(position)) positions[scope] = position
  }
  return {
    results, outboxEventIds, namespaceLogPositions: positions,
    ...(fallbackDeferral === undefined ? {} : { fallbackDeferral }),
  }
}

/** Standing a later revision gives a fact in place of the one it had. */
export interface FactStanding {
  readonly status: EpistemicStatus
  readonly kind: string
  readonly qualifiers: Readonly<Record<string, unknown>>
}

/** A fact revision to be followed by one that differs only in its evidence and, optionally, its standing. */
export interface FactEvidenceRevision {
  readonly tenantId: string
  readonly namespace: string
  readonly factId: string
  readonly priorRevision: number
  readonly recordedAt: Date
  readonly statement: string
  readonly retentionStatus: FactVersionRow['retention_status']
  readonly isLatest: boolean
  /** JSON of the new revision's source references. */
  readonly sourceRefs: string
  readonly modelRunId: string | null
  readonly raised?: FactStanding | undefined
}

/**
 * Close a current fact revision and record revision `priorRevision + 1` with its evidence edges.
 * @param client - connection inside the caller's transaction, holding the fact's lock.
 * @param next - the revision to close and what its successor changes.
 */
export async function insertFactEvidenceRevisionInTx(client: PoolClient, next: FactEvidenceRevision): Promise<void> {
  const { tenantId, namespace, factId, priorRevision, recordedAt, raised } = next
  const revision = priorRevision + 1
  await client.query(
    `UPDATE memory.fact_versions SET recorded_to = $5, is_latest = false
     WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4`,
    [tenantId, namespace, factId, priorRevision, recordedAt],
  )
  await registerMemoryObjectVersion(client, {
    tenantId, objectType: 'fact', objectId: factId, objectRevision: revision,
    scopeId: namespace, contentHash: sha256Hex(next.statement), retentionStatus: next.retentionStatus,
  })
  await client.query(
    `INSERT INTO memory.fact_versions (
       tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
       cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
       category, epistemic_kind, epistemic_status, retention_status, statement,
       valid_from, valid_to, time_precision, time_basis, recorded_from, recorded_to,
       source_refs, confidence, confidence_kind, judge_confidence,
       supersedes_fact_id, supersedes_revision, relation_to_prior,
       mandatory_constraint, model_run_id, fsrs_state, fsrs_version, is_latest, source_memcell_id,
       memory_kind, relation_kind, closure_source_refs, closure_dependency_ids, canonical_claim_slot_key,
       supersedes_fact_ids, extends_fact_ids
     )
     SELECT tenant_id, namespace, fact_id, $5, slot_key, proposition_key,
            cardinality, subject_id, predicate, value, COALESCE($10::jsonb, qualifiers), polarity, modality,
            category, COALESCE($11, epistemic_kind), COALESCE($12, epistemic_status), retention_status, statement,
            valid_from, valid_to, time_precision, time_basis, $6, NULL,
            $7::jsonb, confidence, confidence_kind, judge_confidence,
            supersedes_fact_id, supersedes_revision, relation_to_prior,
            mandatory_constraint, $8, fsrs_state, fsrs_version, $9, source_memcell_id,
            memory_kind, relation_kind, closure_source_refs, closure_dependency_ids, canonical_claim_slot_key,
            supersedes_fact_ids, extends_fact_ids
     FROM memory.fact_versions WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4`,
    [tenantId, namespace, factId, priorRevision, revision, recordedAt, next.sourceRefs, next.modelRunId, next.isLatest,
      raised === undefined ? null : JSON.stringify(raised.qualifiers), raised?.kind ?? null, raised?.status ?? null],
  )
  await client.query(
    `INSERT INTO memory.evidence_edges (
       tenant_id, edge_id, scope_id, parent_type, parent_id, parent_revision,
       child_type, child_id, child_revision, relation, original_source_id, evidence_family_id, source_offsets, weight, created_at
     )
     SELECT tenant_id, 'edge_' || replace(gen_random_uuid()::text, '-', ''), scope_id, parent_type, parent_id, parent_revision,
            child_type, child_id, $5, relation, original_source_id, evidence_family_id, source_offsets, weight, created_at
     FROM memory.evidence_edges
     WHERE tenant_id = $1 AND scope_id = $2 AND child_type = 'fact' AND child_id = $3 AND child_revision = $4`,
    [tenantId, namespace, factId, priorRevision, revision],
  )
}

async function addIndependentEvidenceEdgesInTx(
  client: PoolClient,
  tenantId: string,
  scopeId: string,
  factId: string,
  factRevision: number,
  links: readonly FactEvidenceLink[],
  inheritedMembership = false,
): Promise<number> {
  if (links.length === 0) return 0
  const existingSourcesRes = await client.query<{
    original_source_id: string
    evidence_family_id: string
  }>(
    `SELECT original_source_id, evidence_family_id
     FROM memory.evidence_edges
     WHERE tenant_id = $1 AND child_type = 'fact' AND child_id = $2
       AND ($3::bigint IS NULL OR child_revision = $3)`,
    [tenantId, factId, inheritedMembership ? factRevision : null],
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

async function readFactObservationSources(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  ids: readonly string[],
) {
  const { rows } = await client.query<{
    observation_id: string
    content_sha256: string
    characters: number | null
    original_source_id: string | null
    evidence_family_id: string | null
  }>(`WITH RECURSIVE ancestry(root_id, observation_id) AS (
       SELECT id, id FROM unnest($3::text[]) roots(id)
       UNION
       SELECT a.root_id, o.parent_observation_id
       FROM ancestry a JOIN memory.observations o
         ON o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = a.observation_id
       WHERE o.parent_observation_id IS NOT NULL
     )
     SELECT root.observation_id, root.content_sha256, char_length(root.content) AS characters,
            root.metadata->>'original_source_id' AS original_source_id, root.metadata->>'evidence_family_id' AS evidence_family_id
     FROM memory.observations root
     WHERE root.tenant_id = $1 AND root.namespace = $2 AND root.observation_id = ANY($3::text[])
       AND NOT EXISTS (
         SELECT 1 FROM ancestry a LEFT JOIN memory.observations o
           ON o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = a.observation_id
         WHERE a.root_id = root.observation_id AND (
           o.observation_id IS NULL OR o.retention_status NOT IN ('active', 'archived')
           OR EXISTS (
             SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.scope_id = $2
               AND (t.target_type = 'scope' OR (t.target_type = 'observation'
                 AND t.target_id IN (a.observation_id, o.metadata->>'original_source_id')))
           )
         )
       )`, [tenantId, namespace, ids])
  return new Map(rows.map(row => [row.observation_id, row]))
}

async function resolveReinforcementLinks(
  client: PoolClient,
  fact: FactVersionRow,
  links: readonly FactEvidenceLink[],
): Promise<readonly FactEvidenceLink[]> {
  const ids = [...new Set(links.flatMap(link => link.parentType === 'observation' ? [link.parentId] : []))]
  if (ids.length === 0) return links
  const observations = await readFactObservationSources(client, fact.tenant_id, fact.namespace, ids)
  const grouped = fact.source_refs.some(ref => ref.derivationGroups !== undefined)
    || links.some(link => link.sourceOffsets?.derivationGroups !== undefined)
  return links.map((link) => {
    if (link.parentType !== 'observation') return link
    const source = observations.get(link.parentId)
    if (source === undefined || link.parentRevision !== 1) {
      throw new DeletionEpochConflictError('A reinforcement source is no longer available in the target scope')
    }
    const offset = link.sourceOffsets
    const start = offset?.start ?? 0
    const end = offset?.end ?? source.characters
    if (source.characters === null || end === null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 0 || end <= start || end > source.characters || (offset !== undefined && offset.observationId !== link.parentId)
      || (offset?.sourceContentHash !== undefined && offset.sourceContentHash !== source.content_sha256)) {
      throw new ValidationError('A reinforcement source must match the stored observation and a nonempty Unicode span')
    }
    const originalSourceId = source.original_source_id ?? link.originalSourceId
    const evidenceFamilyId = source.evidence_family_id ?? link.evidenceFamilyId
    return {
      ...link, originalSourceId, evidenceFamilyId,
      sourceOffsets: {
        observationId: link.parentId, start, end, sourceContentHash: source.content_sha256,
        originalSourceId, evidenceFamilyId,
        ...(offset?.toolPath === undefined ? {} : { toolPath: offset.toolPath }),
        ...(offset?.passageId === undefined ? {} : { passageId: offset.passageId }),
        ...(offset?.sourceCoordinateSpace === undefined ? {} : { sourceCoordinateSpace: offset.sourceCoordinateSpace }),
        ...(grouped && offset?.requiredForDerivation === true ? { requiredForDerivation: true as const } : {}),
        ...(offset?.derivationGroups === undefined ? {} : { derivationGroups: offset.derivationGroups }),
      },
    }
  })
}

function reinforcementEdgeKey(link: Pick<FactEvidenceLink, 'parentType' | 'parentId' | 'parentRevision' | 'relation'>): string {
  return JSON.stringify([link.parentType, link.parentId, link.parentRevision, link.relation])
}

function sourceSpanKey(ref: SourceOffsetRef): string {
  if (ref.derivationGroups === undefined) return JSON.stringify([ref.observationId, ref.start, ref.end])
  return JSON.stringify([ref.observationId, ref.passageId, ref.start, ref.end, ref.sourceContentHash])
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

const normalizedSubjectPredicate =
  'lower(btrim(f.subject_id)) = ANY(ARRAY(SELECT lower(btrim(term)) FROM unnest($3::text[]) AS term))'
const exactSubjectPredicate = `${normalizedSubjectPredicate} AND f.subject_id COLLATE "C" = ANY($3::text[])`

const liveAssertionRefs = 'memory.select_fact_assertion_refs(f.tenant_id, f.namespace, f.source_refs, f.recorded_from)'
const visibleAssertionRefs = `CASE WHEN f.assertion_grouped THEN ${liveAssertionRefs} END AS visible_assertion_refs`
const groupedSupportGuard = `(NOT f.assertion_grouped OR ${liveAssertionRefs} <> '[]'::jsonb)`

/** Exclude withdrawn fact sources and closure witnesses for queries with fact alias `f`. */
export const factReadWithdrawalClause = `
  AND NOT EXISTS (
    SELECT 1 FROM memory.tombstones t
    WHERE t.tenant_id = f.tenant_id AND (
      (t.target_type = 'fact' AND t.target_id = f.fact_id)
      OR (t.target_type = 'scope' AND t.scope_id = f.namespace)
    )
  )
  AND CASE WHEN f.assertion_grouped THEN ${liveAssertionRefs} <> '[]'::jsonb
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(f.source_refs) as src(ref)
      JOIN memory.tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'observation'
        AND t.target_id IN (src.ref->>'observationId', src.ref->>'originalSourceId')
    )
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(f.source_refs) as src(ref)
      JOIN memory.layer0_tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'passage'
        AND t.target_id = src.ref->>'passageId'
    ) END
  AND NOT EXISTS (
    SELECT 1 FROM memory.fact_closure_witnesses w
    WHERE w.tenant_id = f.tenant_id AND w.scope_id = f.namespace AND w.fact_id = f.fact_id AND w.revision = f.revision
      AND (EXISTS (
        SELECT 1 FROM memory.tombstones t
        WHERE t.tenant_id = w.tenant_id AND t.scope_id = w.scope_id AND t.target_type = 'observation' AND t.target_id = w.witness_id
      ) OR EXISTS (
        SELECT 1 FROM memory.layer0_tombstones t
        WHERE t.tenant_id = w.tenant_id AND t.scope_id = w.scope_id AND t.target_type = 'passage' AND t.target_id = w.witness_id
      ))
  )`

async function lockConsolidationTarget(
  client: PoolClient,
  tenantId: string,
  action: UpdateFactAction | ReinforceFactAction | InvalidateFactAction,
): Promise<FactVersionRow> {
  const { rows: [target] } = await client.query<FactVersionRow & { readonly target_is_live: boolean }>(
    `SELECT f.*, ${visibleAssertionRefs}, (f.retention_status IN ('active', 'archived') ${factReadWithdrawalClause}) AS target_is_live
     FROM memory.fact_versions f
     WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.fact_id = $3 AND f.recorded_to IS NULL
       AND ($4::bigint IS NULL OR f.revision = $4)
     ORDER BY f.revision DESC LIMIT 1
     FOR UPDATE OF f`,
    [tenantId, action.namespace, action.targetFactId, action.expectedRevision ?? null],
  )
  if (target === undefined) {
    throw new ConflictError('The target fact revision is no longer current', {
      targetFactId: action.targetFactId, expectedRevision: action.expectedRevision,
    })
  }
  if (!target.target_is_live) {
    throw new DeletionEpochConflictError('The target fact or its evidence was withdrawn')
  }
  return { ...target, source_refs: target.visible_assertion_refs ?? target.source_refs }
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
   * 1. Lock sorted `scope_state` rows for control transfer on updates or shared reads and check `deletion_epoch`.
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
    const guarded = request.guardRetainFallback === undefined ? undefined : request.actions[0]
    if (request.guardRetainFallback !== undefined && (request.actions.length !== 1 || guarded?.kind !== 'new'
      || !guarded.factId?.trim() || guarded.sourceRefs.length === 0 || !request.retainActionKey
      || request.consolidationCompletion !== undefined)) {
      throw new ValidationError('A Retain fallback must be one keyed new fact with its sources and reserved ID')
    }
    const rawKey = request.retainActionKey
    const retainScope = rawKey === undefined ? undefined : sortedScopes[0]
    const retainActionKey = guarded?.kind === 'new' && retainScope !== undefined
      ? `retain-fallback.v1:${sha256Hex(JSON.stringify([
        rawKey, request.expectedScopeEpochs[retainScope],
        sortUniqueIds(guarded.sourceRefs.map(ref => ref.observationId)),
        ...(request.guardRetainFallback === 'assertion' ? ['assertion'] : []),
      ]))}`
      : rawKey
    if (retainActionKey !== undefined && (retainActionKey.length === 0 || sortedScopes.length !== 1 || retainScope === undefined
      || !Object.hasOwn(request.expectedScopeEpochs, retainScope) || request.jobLease !== undefined)) {
      throw new ValidationError('A Retain action receipt requires one epoch-fenced scope and a nonempty key')
    }

    try {
      return await this.#conn.withTenantTransaction(ctx, async (client) => {
        // Updates may advance the control epoch. Lock before facts to avoid concurrent lock upgrades.
        const lockMode = request.actions.some(action => action.kind === 'update') ? 'update' : 'share'
        const lockedScopes = await lockScopeStates(client, ctx.tenantId, sortedScopes, lockMode)
        for (const scope of lockedScopes) {
          const expectedAclVersion = request.expectedAclVersions?.[scope.scopeId]
          if (expectedAclVersion !== undefined && scope.aclVersion !== expectedAclVersion) {
            throw new DeletionEpochConflictError('Retain scope authorization changed before consolidation', { scopeId: scope.scopeId })
          }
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

        if (retainScope !== undefined && retainActionKey !== undefined) {
          await lockAdvisoryKeys(client, 'retain_action', [JSON.stringify([ctx.tenantId, retainScope, retainActionKey])])
        }

        // Precompute slot keys for all actions (including existing target fact slots).
        const slotKeys = new Set<string>()
        const targetFactIds = new Set<string>()
        for (const action of request.actions) {
          if (action.kind === 'new' || action.kind === 'update') {
            slotKeys.add(claimSlotKey(ctx.tenantId, action))
            if (action.kind === 'update' && action.inheritCanonicalClaimSlot === true) {
              const { occurrence, ...qualifiers } = action.qualifiers ?? {}
              if (typeof occurrence === 'string' && /^[a-f0-9]{64}$/.test(occurrence)) {
                slotKeys.add(claimSlotKey(ctx.tenantId, { ...action, canonicalClaimQualifiers: qualifiers }))
              }
            }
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
          if (action.kind === 'new') {
            for (const row of await findClaimFacts(client, ctx.tenantId, action)) slotKeys.add(row.slot_key)
          }
          if (action.kind === 'update' || action.kind === 'reinforce' || action.kind === 'invalidate') {
            targetFactIds.add(action.targetFactId)
          }
        }
        if (targetFactIds.size > 0) {
          const targetSlotRes = await client.query<{ slot_key: string; canonical_claim_slot_key: string | null }>(
            `SELECT DISTINCT slot_key, canonical_claim_slot_key FROM memory.fact_versions
             WHERE tenant_id = $1 AND fact_id = ANY($2::text[])`,
            [ctx.tenantId, [...targetFactIds]],
          )
          for (const row of targetSlotRes.rows) {
            slotKeys.add(row.slot_key)
            if (row.canonical_claim_slot_key !== null) slotKeys.add(row.canonical_claim_slot_key)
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
        const closureDependencies = new Map<ConsolidationFactAction, readonly string[]>()
        for (const action of request.actions) {
          if ((action.kind === 'update' || action.kind === 'invalidate') && action.closureSourceRefs !== undefined) {
            const closureIds = [...new Set(action.closureSourceRefs.map(ref => ref.observationId))]
            if (closureIds.length === 0) throw new ValidationError('A witnessed closure requires at least one observation')
            const sources = await client.query<{
              observation_id: string
              ancestor_id: string
              original_id: string | null
              content_sha256: string | null
              characters: number | null
              available: boolean
            }>(
              `WITH RECURSIVE lineage(root_id, ancestor_id) AS (
                 SELECT seed, seed FROM unnest($3::text[]) AS roots(seed)
                 UNION
                 SELECT l.root_id, o.parent_observation_id
                 FROM lineage l
                 JOIN memory.observations o ON o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = l.ancestor_id
                 WHERE o.parent_observation_id IS NOT NULL
               )
               SELECT l.root_id AS observation_id, l.ancestor_id, o.metadata->>'original_source_id' AS original_id,
                      o.content_sha256, char_length(o.content) AS characters,
                      COALESCE(o.retention_status IN ('active', 'archived'), false) AND NOT EXISTS (
                        SELECT 1 FROM memory.tombstones t
                        WHERE t.tenant_id = $1 AND t.scope_id = $2
                          AND (t.target_type = 'scope'
                            OR (t.target_type = 'observation' AND t.target_id IN (l.ancestor_id, o.metadata->>'original_source_id')))
                      ) AS available
               FROM lineage l
               LEFT JOIN memory.observations o ON o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = l.ancestor_id`,
              [ctx.tenantId, action.namespace, closureIds],
            )
            if (sources.rows.some(row => !row.available)) {
              throw new DeletionEpochConflictError('A closure witness or its lineage is no longer available in the target scope')
            }
            const roots = new Map(sources.rows
              .filter(row => row.observation_id === row.ancestor_id)
              .map(row => [row.observation_id, row]))
            for (const ref of action.closureSourceRefs) {
              const row = roots.get(ref.observationId)
              if (row?.characters == null || ref.sourceContentHash !== row.content_sha256
                || ref.start === undefined || ref.end === undefined || !Number.isSafeInteger(ref.start)
                || !Number.isSafeInteger(ref.end) || ref.start < 0 || ref.end <= ref.start || ref.end > row.characters) {
                throw new ValidationError('A closure witness must match the stored source hash and nonempty Unicode offsets')
              }
            }
            closureDependencies.set(action, [...new Set(sources.rows.flatMap(row =>
              row.original_id === null ? [row.ancestor_id] : [row.ancestor_id, row.original_id],
            ))])
            sourcesToVerify.push(...closureIds.map(objectId => ({ objectType: 'observation' as const, objectId })))
          }
          const links = action.kind === 'invalidate' ? (action.evidenceLinks ?? []) : action.evidenceLinks
          for (const link of links) {
            sourcesToVerify.push({ objectType: link.parentType, objectId: link.parentId })
          }
        }
        await assertSourcesNotTombstonedInTx(client, ctx.tenantId, sourcesToVerify)
        if (guarded?.kind === 'new') {
          const sourceIds = sortUniqueIds(guarded.sourceRefs.map(ref => ref.observationId))
          const observations = await readFactObservationSources(client, ctx.tenantId, guarded.namespace, sourceIds)
          for (const ref of guarded.sourceRefs) {
            const source = observations.get(ref.observationId)
            const empty = request.guardRetainFallback === 'assertion' && (source?.characters ?? 0) === 0
              && ref.start === 0 && ref.end === 0
            const textSpan = source?.characters != null && ref.start !== undefined && ref.end !== undefined
              && Number.isSafeInteger(ref.start) && Number.isSafeInteger(ref.end)
              && ref.start >= 0 && ref.end > ref.start && ref.end <= source.characters
            if (source === undefined || ref.sourceContentHash !== source.content_sha256 || (!empty && !textSpan)
              || (ref.originalSourceId !== undefined && ref.originalSourceId !== (source.original_source_id ?? ref.observationId))) {
              throw new DeletionEpochConflictError('Retain fallback evidence is unavailable in the fact namespace')
            }
          }
        }

        if (retainScope !== undefined && retainActionKey !== undefined) {
          const { rows } = await client.query<{ result_json: unknown }>(
            `SELECT result_json FROM memory.retain_action_receipts
             WHERE tenant_id = $1 AND namespace = $2 AND action_key = $3`,
            [ctx.tenantId, retainScope, retainActionKey],
          )
          if (rows[0] !== undefined) {
            const receipt = parseRetainActionReceipt(rows[0].result_json)
            if (guarded !== undefined && receipt.fallbackDeferral === undefined && receipt.results.length !== 1) {
              throw new ValidationError('Stored Retain fallback lacks a committed fact or deferral')
            }
            return receipt
          }
        }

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

        const fallbackDeferral = guarded?.kind === 'new'
          ? await findRetainFallbackDeferral(client, ctx.tenantId, guarded, request.guardRetainFallback === 'assertion')
          : undefined
        for (const action of fallbackDeferral === undefined ? request.actions : []) {
          const applied = await this.#applyActionInTx(
            client, ctx.tenantId, action, closureDependencies.get(action) ?? [], guarded !== undefined,
          )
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

        const result: ConsolidationCommitResult = {
          results, outboxEventIds, namespaceLogPositions,
          ...(fallbackDeferral === undefined ? {} : { fallbackDeferral }),
        }
        if (retainScope !== undefined && retainActionKey !== undefined) {
          await client.query(
            `INSERT INTO memory.retain_action_receipts (tenant_id, namespace, action_key, result_json)
             VALUES ($1, $2, $3, $4::jsonb)`,
            [ctx.tenantId, retainScope, retainActionKey, JSON.stringify(result)],
          )
        }
        await request.hooks?.beforeCommit?.()
        return result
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
    closureDependencies: readonly string[],
    guardedFallback: boolean,
  ): Promise<AppliedFactActionResult> {
    switch (action.kind) {
      case 'new':
        return this.#applyNewInTx(client, tenantId, action, guardedFallback)
      case 'update':
        return this.#applyUpdateInTx(client, tenantId, action, closureDependencies)
      case 'reinforce':
        return this.#applyReinforceInTx(client, tenantId, action)
      case 'invalidate':
        return this.#applyInvalidateInTx(client, tenantId, action, closureDependencies)
    }
  }

  async #applyNewInTx(
    client: PoolClient,
    tenantId: string,
    action: NewFactAction,
    guardedFallback: boolean,
  ): Promise<AppliedFactActionResult> {
    if (action.onEquivalentExists === 'create_distinct'
      && ((action.cardinality !== 'multiple' && action.epistemicStatus !== 'deferred')
        || action.factId === undefined || action.factId.trim().length === 0)) {
      throw new ValidationError('A distinct equivalent fact requires a supplied fact ID and multiple cardinality or deferred status')
    }
    const qualifiers = action.qualifiers ?? {}
    const polarity: Polarity = action.polarity ?? 'positive'
    const modality = action.modality ?? 'asserted'
    const [joined] = guardedFallback ? [] : await findClaimFacts(client, tenantId, action)
    const slotKey = joined?.slot_key ?? factSlotKey(tenantId, action)
    // A claim that names its applicability competes with the current value whatever its trust.
    const competes = action.claimApplicability?.authoredHypothesis === false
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
    let desiredStatus: EpistemicStatus = action.epistemicStatus
      ?? (action.epistemicKind === 'inference' || action.epistemicKind === 'prediction' || action.epistemicKind === 'hypothesis'
        ? 'deferred'
        : 'supported')

    // Recheck all current active/archived rows in the slot under advisory lock (Section 19.4).
    const currentRows = guardedFallback ? [] : (await client.query<FactVersionRow>(
      `SELECT * FROM memory.fact_versions
       WHERE tenant_id = $1 AND namespace = $2 AND slot_key = $3
         AND recorded_to IS NULL
         AND retention_status IN ('active', 'archived')
       ORDER BY fact_id ASC, revision DESC`,
      [tenantId, action.namespace, slotKey],
    )).rows

    const overlappingSupported = currentRows.filter(
      r =>
        r.epistemic_status === 'supported'
        && validIntervalsOverlap(validFrom, validTo, r.valid_from, r.valid_to),
    )

    const findEquivalent = (status: EpistemicStatus): FactVersionRow | undefined =>
      guardedFallback || action.onEquivalentExists === 'create_distinct'
        ? undefined
        : currentRows.find(
          r =>
            r.epistemic_status === status
            && r.proposition_key === propositionKey
            && validIntervalsOverlap(validFrom, validTo, r.valid_from, r.valid_to),
        )

    const reinforce = (
      target: { readonly fact_id: string; readonly revision: string | number },
      raised?: { readonly status: EpistemicStatus; readonly kind: string; readonly qualifiers: Readonly<Record<string, unknown>> },
    ): Promise<AppliedFactActionResult> => this.#applyReinforceInTx(client, tenantId, {
      kind: 'reinforce', namespace: action.namespace, targetFactId: target.fact_id,
      expectedRevision: parsePgInt(target.revision), evidenceLinks: action.evidenceLinks,
      ...(action.recordedAt === undefined ? {} : { recordedAt: action.recordedAt }),
      ...(action.modelRunId === undefined ? {} : { modelRunId: action.modelRunId }),
    }, raised)
    const equivalent = desiredStatus === 'supported' || competes
      ? (findEquivalent('supported') ?? findEquivalent('disputed'))
      : undefined
    if (equivalent !== undefined) {
      if (action.onEquivalentExists === 'reject') {
        throw new ConflictError('Equivalent supported proposition already exists in slot', {
          slotKey,
          existingFactId: equivalent.fact_id,
          existingRevision: parsePgInt(equivalent.revision),
        })
      }
      const applied = await reinforce(equivalent)
      return { ...applied, requestedKind: 'new' }
    }

    // Conflicting value overlapping in a single-value slot -> reject or store disputed candidate.
    // A supported claim equal to a hypothesis of its slot raises that row instead of adding a second one.
    if (desiredStatus === 'supported' && action.cardinality === 'single' && action.onEquivalentExists === undefined) {
      const guess = findEquivalent('deferred')
      const contested = overlappingSupported.length > 0
      if (guess !== undefined && (!contested || action.onConflictValue === 'record_disputed')) {
        const applied = await reinforce(guess, {
          status: contested ? 'disputed' : 'supported',
          kind: action.epistemicKind,
          qualifiers: raisedTrustQualifiers(guess.qualifiers, qualifiers),
        })
        return { ...applied, requestedKind: 'new' }
      }
    }

    if (
      action.cardinality === 'single'
      && (desiredStatus === 'supported' || (competes && action.onConflictValue === 'record_disputed'))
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

    if (desiredStatus === 'disputed' || desiredStatus === 'deferred') {
      const nonSupportedEquivalent = findEquivalent(desiredStatus)
      if (nonSupportedEquivalent !== undefined) {
        if (action.onEquivalentExists === 'reject') {
          throw new ConflictError(`Equivalent ${desiredStatus} proposition already exists in slot`, {
            slotKey,
            existingFactId: nonSupportedEquivalent.fact_id,
            existingRevision: parsePgInt(nonSupportedEquivalent.revision),
          })
        }
        const applied = await reinforce(nonSupportedEquivalent)
        return { ...applied, requestedKind: 'new' }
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
         mandatory_constraint, model_run_id, source_memcell_id, memory_kind, relation_kind, canonical_claim_slot_key
       )
       VALUES (
         $1, $2, $3, 1, $4, $5,
         $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12,
         $13, $14, $15, $16,
         $17, $18, $19, $20, $21,
         $22::jsonb, $23, $24, $25,
         $26, $27, $28, $29, $30, $31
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
        action.sourceMemcellId ?? null,
        action.memoryKind ?? null,
        action.relationKind ?? null,
        claimSlotKey(tenantId, action),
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
    closureDependencies: readonly string[],
  ): Promise<AppliedFactActionResult> {
    const prior = await lockConsolidationTarget(client, tenantId, action)
    const priorRevision = parsePgInt(prior.revision)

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
      [tenantId, action.targetFactId, priorRevision, recordedAt],
    )
    if (closeRes.rowCount !== 1) {
      throw new ConflictError('Concurrent update closed target fact version first', {
        targetFactId: action.targetFactId,
      })
    }

    // 2. Insert revised knowledge row (F1-r2) recording when old validity ended as of recordedAt.
    const revisedPriorRevision = priorRevision + 1
    const revisedPrior = reviseFactEnd(prior, action.relationToPrior === 'supersedes' ? changeValidAt : null)
    const closure = closureSources(prior, revisedPrior, action.closureSourceRefs, closureDependencies)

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
         mandatory_constraint, model_run_id, fsrs_state, fsrs_version, is_latest, source_memcell_id,
         memory_kind, relation_kind, closure_source_refs, closure_dependency_ids, canonical_claim_slot_key
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13,
         $14, $15, $16, $17, $18,
         $19, $20, $21, $22, $23, NULL,
         $24::jsonb, $25, $26, $27,
         $28, $29, $30,
         $31, $32, $33::jsonb, $34, false, $35, $36, $37, $38::jsonb, $39::text[], $40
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
        revisedPrior.epistemicStatus,
        prior.retention_status,
        prior.statement,
        prior.valid_from,
        revisedPrior.validTo,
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
        prior.source_memcell_id ?? null,
        prior.memory_kind ?? null,
        prior.relation_kind ?? null,
        JSON.stringify(closure.refs),
        closure.dependencyIds,
        prior.canonical_claim_slot_key,
      ],
    )

    // 3. Insert the replacement fact (F2-r1) valid from changeValidAt, recorded from recordedAt.
    const qualifiers = action.qualifiers ?? {}
    const polarity: Polarity = action.polarity ?? 'positive'
    const modality = action.modality ?? 'asserted'
    const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()
    // A successor about the same claim stays in its target's slot, so the facts competing there stay together.
    const slotKey = action.inheritCanonicalClaimSlot === true
      || (action.claimApplicability !== undefined && prior.cardinality === 'single'
        && sameName(prior.subject_id, action.subjectId) && sameName(prior.predicate, action.predicate)
        && sharesClaimApplicability(prior.qualifiers, action.claimApplicability))
      ? prior.slot_key : factSlotKey(tenantId, action)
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

    const desiredStatus: EpistemicStatus = action.epistemicStatus
      ?? (action.epistemicKind === 'inference' || action.epistemicKind === 'prediction' || action.epistemicKind === 'hypothesis'
        ? 'deferred'
        : 'supported')

    await client.query(
      `INSERT INTO memory.fact_versions (
         tenant_id, namespace, fact_id, revision, slot_key, proposition_key,
         cardinality, subject_id, predicate, value, qualifiers, polarity, modality,
         category, epistemic_kind, epistemic_status, statement,
         valid_from, valid_to, recorded_from, recorded_to,
         source_refs, supersedes_fact_id, supersedes_revision, relation_to_prior,
         mandatory_constraint, model_run_id, source_memcell_id, memory_kind, relation_kind, time_precision, time_basis,
         canonical_claim_slot_key
       )
       VALUES (
         $1, $2, $3, 1, $4, $5,
         $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12,
         $13, $14, $15, $16,
         $17, $18, $19, NULL,
         $20::jsonb, $21, $22, $23,
         $24, $25, $26, $27, $28, $29, $30, $31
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
        desiredStatus,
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
        action.sourceMemcellId ?? null,
        action.memoryKind ?? null,
        action.relationKind ?? null,
        action.timePrecision ?? 'instant',
        action.timeBasis ?? 'utc',
        action.inheritCanonicalClaimSlot === true && slotKey === prior.slot_key
          ? prior.canonical_claim_slot_key : claimSlotKey(tenantId, action),
      ],
    )

    const copied = await client.query(`
      INSERT INTO memory.fact_controls (tenant_id, scope_id, fact_id, paused, pinned)
      SELECT tenant_id, scope_id, $4, paused, pinned FROM memory.fact_controls
      WHERE tenant_id = $1 AND scope_id = $2 AND fact_id = $3
    `, [tenantId, action.namespace, prior.fact_id, newFactId])
    if (copied.rowCount !== 0) {
      // The same source must become readable again when the person resumes the successor.
      const inherited = new Set(action.sourceRefs.map(ref => ref.observationId))
      if (prior.source_refs.every(ref => inherited.has(ref.observationId))) {
        await client.query(`
          UPDATE memory.fact_controls SET paused = false, updated_at = clock_timestamp()
          WHERE tenant_id = $1 AND scope_id = $2 AND fact_id = $3 AND paused
        `, [tenantId, action.namespace, prior.fact_id])
      }
      await client.query(`
        UPDATE memory.scope_state SET fact_control_epoch = fact_control_epoch + 1 WHERE tenant_id = $1 AND scope_id = $2
      `, [tenantId, action.namespace])
    }

    const added = await addIndependentEvidenceEdgesInTx(
      client,
      tenantId,
      action.namespace,
      newFactId,
      1,
      action.evidenceLinks,
    )

    // Restoring a decided-against fact brings its sources back with it.
    if (prior.qualifiers[LOST_TO_QUALIFIER] !== undefined && qualifiers[LOST_TO_QUALIFIER] === undefined) {
      await reviveDecidedPassagesInTx(client, tenantId, action.namespace, prior.source_refs)
    }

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
    raised?: { readonly status: EpistemicStatus; readonly kind: string; readonly qualifiers: Readonly<Record<string, unknown>> },
  ): Promise<AppliedFactActionResult> {
    const row = await lockConsolidationTarget(client, tenantId, action)
    const priorRevision = parsePgInt(row.revision)
    const links = await resolveReinforcementLinks(client, row, action.evidenceLinks)
    const refs = new Map(row.source_refs.map(ref => [sourceSpanKey(ref), ref]))
    let refsChanged = false
    for (const link of links) {
      const ref = link.sourceOffsets
      if (link.parentType === 'observation' && ref !== undefined && (link.relation === 'supports' || link.relation === 'derived_from')) {
        const key = sourceSpanKey(ref)
        const prior = refs.get(key)
        if (prior === undefined) {
          refs.set(key, ref)
          refsChanged = true
        } else if (ref.derivationGroups !== undefined && prior.derivationGroups !== undefined) {
          const groups = new Map(prior.derivationGroups.map(group => [group.id, group]))
          const additions = ref.derivationGroups.filter(group => !groups.has(group.id))
          if (additions.length > 0) {
            refs.set(key, { ...prior, derivationGroups: [...prior.derivationGroups, ...additions] })
            refsChanged = true
          }
        }
      }
    }
    const existingLinks = await client.query<{
      parent_type: FactEvidenceLink['parentType']
      parent_id: string
      parent_revision: string
      relation: FactEvidenceLink['relation']
    }>(`SELECT parent_type, parent_id, parent_revision, relation FROM memory.evidence_edges
        WHERE tenant_id = $1 AND scope_id = $2 AND child_type = 'fact' AND child_id = $3 AND child_revision = $4`,
    [tenantId, action.namespace, action.targetFactId, priorRevision])
    const membership = new Set(existingLinks.rows.map(link => reinforcementEdgeKey({
      parentType: link.parent_type, parentId: link.parent_id, parentRevision: parsePgInt(link.parent_revision), relation: link.relation,
    })))
    const newLinks = links.filter(link => !membership.has(reinforcementEdgeKey(link)))
    if (raised === undefined && newLinks.length === 0 && !refsChanged) {
      return {
        requestedKind: 'reinforce', appliedKind: 'reinforce', factId: row.fact_id,
        revision: priorRevision, independentEvidenceAdded: 0,
      }
    }

    const revision = priorRevision + 1
    await insertFactEvidenceRevisionInTx(client, {
      tenantId, namespace: action.namespace, factId: row.fact_id, priorRevision,
      recordedAt: new Date(Math.max(row.recorded_from.getTime() + 1,
        action.recordedAt === undefined ? Date.now() : toUtcDate(action.recordedAt, 'recordedAt').getTime())),
      statement: row.statement, retentionStatus: row.retention_status, isLatest: row.is_latest !== false,
      sourceRefs: JSON.stringify([...refs.values()]), modelRunId: action.modelRunId ?? row.model_run_id, raised,
    })
    const added = await addIndependentEvidenceEdgesInTx(client, tenantId, action.namespace, row.fact_id, revision, newLinks, true)
    return {
      requestedKind: 'reinforce',
      appliedKind: 'reinforce',
      factId: action.targetFactId,
      revision,
      corroboratedPreviousRevision: priorRevision,
      independentEvidenceAdded: added,
    }
  }

  async #applyInvalidateInTx(
    client: PoolClient,
    tenantId: string,
    action: Extract<ConsolidationFactAction, { kind: 'invalidate' }>,
    closureDependencies: readonly string[],
  ): Promise<AppliedFactActionResult> {
    const prior = await lockConsolidationTarget(client, tenantId, action)
    if (action.requireUnpinned) {
      const control = await client.query<{ pinned: boolean | null }>(
        'SELECT pinned FROM memory.fact_controls WHERE tenant_id = $1 AND scope_id = $2 AND fact_id = $3',
        [tenantId, action.namespace, prior.fact_id],
      )
      if (control.rows[0]?.pinned ?? prior.mandatory_constraint) {
        throw new ConflictError('The fact was pinned before the archive committed', { factId: prior.fact_id })
      }
    }
    const priorRevision = parsePgInt(prior.revision)
    const recordedAt = action.recordedAt !== undefined
      ? toUtcDate(action.recordedAt, 'recordedAt')
      : new Date(Math.max(Date.now(), prior.recorded_from.getTime() + 1))
    if (recordedAt.getTime() <= prior.recorded_from.getTime()) {
      throw new ValidationError('Invalidation recordedAt must be strictly greater than prior recorded_from', {
        priorRecordedFrom: prior.recorded_from.toISOString(),
        recordedAt: recordedAt.toISOString(),
      })
    }
    const revisedPrior = reviseFactEnd(prior, action.changeValidAt === undefined ? null : toUtcDate(action.changeValidAt, 'changeValidAt'))
    const closure = closureSources(prior, revisedPrior, action.closureSourceRefs, closureDependencies)

    await client.query(
      `UPDATE memory.fact_versions
       SET recorded_to = $4, is_latest = false
       WHERE tenant_id = $1 AND fact_id = $2 AND revision = $3 AND recorded_to IS NULL`,
      [tenantId, action.targetFactId, priorRevision, recordedAt],
    )

    const nextRev = priorRevision + 1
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
         source_refs, relation_to_prior, mandatory_constraint, model_run_id, is_latest, source_memcell_id,
         memory_kind, relation_kind, supersedes_fact_id, supersedes_revision, confidence, confidence_kind,
         judge_confidence, fsrs_state, fsrs_version, closure_source_refs, closure_dependency_ids, canonical_claim_slot_key
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13,
         $14, $15, $16, $17, $18,
         $19, $20, $21, $22, $23, NULL,
         $24::jsonb, $25, $26, $27, false, $28,
         $29, $30, $31, $32, $33, $34, $35, $36::jsonb, $37, $38::jsonb, $39::text[], $40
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
        JSON.stringify(action.lostTo === undefined ? prior.qualifiers : { ...prior.qualifiers, [LOST_TO_QUALIFIER]: action.lostTo }),
        prior.polarity,
        prior.modality,
        prior.category,
        prior.epistemic_kind,
        action.lostTo === undefined ? revisedPrior.epistemicStatus : 'superseded',
        prior.retention_status,
        prior.statement,
        prior.valid_from,
        revisedPrior.validTo,
        prior.time_precision,
        prior.time_basis,
        recordedAt,
        JSON.stringify(prior.source_refs),
        action.reason,
        prior.mandatory_constraint,
        prior.model_run_id,
        prior.source_memcell_id ?? null,
        prior.memory_kind ?? null,
        prior.relation_kind ?? null,
        prior.supersedes_fact_id,
        parseNullablePgInt(prior.supersedes_revision),
        prior.confidence,
        prior.confidence_kind,
        prior.judge_confidence,
        prior.fsrs_state !== null ? JSON.stringify(prior.fsrs_state) : null,
        parsePgInt(prior.fsrs_version),
        JSON.stringify(closure.refs),
        closure.dependencyIds,
        prior.canonical_claim_slot_key,
      ],
    )

    if (action.lostTo !== undefined) {
      await retireDecidedPassagesInTx(client, tenantId, prior.namespace, prior.source_refs, prior.fact_id,
        new Date(revisedPrior.validTo ?? recordedAt).toISOString())
    }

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
        groupedSupportGuard,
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
        `SELECT f.*, ${visibleAssertionRefs} FROM memory.fact_versions f
         WHERE ${clauses.join(' AND ')}
         ORDER BY fact_id ASC, revision ASC`,
        params,
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Page visible fact revisions across authorized scopes.
   * @param ctx - Authenticated tenant context.
   * @param query - Exact selectors, valid- and recorded-time filters, and page bounds.
   * @returns Matching revisions in recording order, or newest validity start then ID for listings.
   */
  async listVisibleFactPage(ctx: TenantContext, query: {
    readonly namespaces: readonly string[]
    readonly validTime?: {
      readonly relation: 'any' | 'at' | 'before' | 'after' | 'between'
      readonly at_utc?: string | undefined
      readonly from_utc?: string | undefined
      readonly to_utc?: string | undefined
    } | undefined
    readonly recordedAt?: string | undefined
    readonly includeSuperseded?: boolean | undefined
    readonly includeTombstoned?: boolean | undefined
    readonly activeOnly?: boolean | undefined
    readonly conflictCandidates?: boolean | undefined
    readonly lineageOf?: string | undefined
    readonly subjectId?: string | undefined
    readonly predicate?: string | undefined
    readonly listing?: FactListingSelectors | undefined
    readonly slotKey?: string | undefined
    readonly factId?: string | undefined
    readonly limit: number | null
    readonly offset: number
  }): Promise<FactVersionRecord[]> {
    if (query.namespaces.length === 0 || (query.limit !== null && query.limit <= 0)) return []
    const namespaces = sortUniqueIds(query.namespaces)
    const namespace = namespaces.length === 1 ? namespaces[0] : undefined
    const values: unknown[] = [ctx.tenantId, namespace ?? namespaces]
    const bind = (value: unknown): string => `$${values.push(value)}`
    const scopePredicate = namespace === undefined ? 'f.namespace = ANY($2::text[])' : 'f.namespace = $2'
    const clauses = ['f.tenant_id = $1', scopePredicate]
    if (query.subjectId !== undefined) {
      const subject = bind(query.subjectId)
      clauses.push(`lower(btrim(f.subject_id)) = lower(btrim(${subject}::text)) AND f.subject_id = ${subject}`)
    }
    if (query.slotKey !== undefined) clauses.push(`f.slot_key = ${bind(query.slotKey)}`)
    if (query.factId !== undefined) clauses.push(`f.fact_id = ${bind(query.factId)}`)

    if (query.lineageOf !== undefined) {
      clauses.push(`f.fact_id IN (
        WITH RECURSIVE root AS (
          SELECT f.tenant_id, f.namespace, f.fact_id, f.supersedes_fact_id FROM memory.fact_versions f
          WHERE f.tenant_id = $1 AND ${scopePredicate} AND f.fact_id = ${bind(query.lineageOf)} AND f.recorded_to IS NULL
            AND f.retention_status IN ('active', 'archived')
        ), ancestors AS (
          SELECT * FROM root UNION
          SELECT p.tenant_id, p.namespace, p.fact_id, p.supersedes_fact_id FROM ancestors a
          JOIN memory.fact_versions p ON p.tenant_id = a.tenant_id AND p.namespace = a.namespace AND p.fact_id = a.supersedes_fact_id
          WHERE p.recorded_to IS NULL AND p.retention_status IN ('active', 'archived')
        ), descendants AS (
          SELECT * FROM root UNION
          SELECT c.tenant_id, c.namespace, c.fact_id, c.supersedes_fact_id FROM descendants d
          JOIN memory.fact_versions c ON c.tenant_id = d.tenant_id AND c.namespace = d.namespace AND c.supersedes_fact_id = d.fact_id
          WHERE c.recorded_to IS NULL AND c.supersedes_fact_id IS NOT NULL AND c.retention_status IN ('active', 'archived')
        ) SELECT fact_id FROM ancestors UNION SELECT fact_id FROM descendants
      )`)
    }
    if (query.conflictCandidates === true) {
      const peer = `SELECT 1 FROM memory.fact_versions peer
          WHERE peer.tenant_id = f.tenant_id AND peer.namespace = f.namespace AND peer.slot_key = f.slot_key
            AND peer.fact_id <> f.fact_id AND peer.cardinality = 'single' AND peer.recorded_to IS NULL
            AND peer.valid_to IS NULL AND peer.retention_status = 'active'`
      // Values a person kept together are `multiple`; they are candidates again only beside a disputed claim.
      clauses.push(`((f.cardinality = 'single' AND f.epistemic_status = 'disputed')
        OR (f.cardinality = 'single' AND f.epistemic_status = 'supported'
          AND EXISTS (${peer} AND peer.epistemic_status IN ('supported', 'disputed')))
        OR (f.cardinality = 'multiple' AND f.epistemic_status = 'supported' AND EXISTS (${peer} AND peer.epistemic_status = 'disputed'))
        OR (f.cardinality = 'single' AND f.epistemic_status IN ('hypothesis', 'deferred')
          AND NOT EXISTS (${peer} AND peer.epistemic_status IN ('supported', 'disputed'))
          AND EXISTS (${peer} AND peer.epistemic_status IN ('hypothesis', 'deferred')
            AND peer.proposition_key <> f.proposition_key)))`)
    }
    if (query.activeOnly === true) {
      clauses.push("f.retention_status = 'active'", 'f.recorded_to IS NULL', 'f.valid_to IS NULL', 'f.is_latest = true',
        "f.epistemic_status NOT IN ('invalidated', 'superseded', 'pending_revalidation')")
    } else if (query.recordedAt === undefined && query.includeSuperseded !== true) {
      clauses.push('f.recorded_to IS NULL')
    }

    if (query.recordedAt !== undefined) {
      const recorded = bind(toUtcDate(query.recordedAt, 'recordedAt'))
      clauses.push(`f.recorded_from <= ${recorded} AND (f.recorded_to IS NULL OR ${recorded} < f.recorded_to)`)
    }
    const time = query.validTime
    if (time !== undefined && time.relation !== 'any') {
      const now = query.recordedAt ?? new Date().toISOString()
      if (time.relation === 'at') {
        const valid = bind(toUtcDate(time.at_utc ?? now, 'validTime.at'))
        clauses.push(`f.valid_from <= ${valid} AND (f.valid_to IS NULL OR ${valid} < f.valid_to)`)
      } else {
        const before = time.relation === 'before' ? time.to_utc ?? time.at_utc ?? now : time.to_utc
        const after = time.relation === 'after' ? time.from_utc ?? time.at_utc ?? now : time.from_utc
        if (before !== undefined && time.relation !== 'after') {
          clauses.push(`f.valid_from < ${bind(toUtcDate(before, 'validTime.to'))}`)
        }
        if (after !== undefined && time.relation !== 'before') {
          clauses.push(`(f.valid_to IS NULL OR ${bind(toUtcDate(after, 'validTime.from'))} < f.valid_to)`)
        }
      }
    }

    if (query.predicate !== undefined) clauses.push(`f.predicate = ${bind(query.predicate)}`)
    if (query.listing !== undefined) {
      appendFactListingSelectors(query.listing, clauses, bind)
      if (time?.relation === 'at') clauses.push("f.epistemic_status <> 'invalidated'")
    }

    if (query.includeTombstoned !== true) {
      if (query.activeOnly !== true) clauses.push("f.retention_status IN ('active', 'archived')")
      clauses.push(
        `NOT EXISTS (
           SELECT 1 FROM memory.tombstones t
           WHERE t.tenant_id = f.tenant_id AND (
             (t.target_type = 'fact' AND t.target_id = f.fact_id)
             OR (t.target_type = 'scope' AND t.scope_id = f.namespace)
           )
         )`,
        groupedSupportGuard,
        `(f.assertion_grouped OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(f.source_refs) src(ref)
           JOIN memory.tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'observation'
             AND t.target_id IN (src.ref->>'observationId', src.ref->>'originalSourceId')
         ))`,
        `(f.assertion_grouped OR NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(f.source_refs) src(ref)
           JOIN memory.layer0_tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'passage'
             AND t.target_id = src.ref->>'passageId'
         ))`,
      )
    }

    const order = query.listing === undefined
      ? 'f.recorded_from ASC, f.fact_id COLLATE "C" ASC, f.revision ASC'
      : 'f.valid_from DESC, f.fact_id COLLATE "C" ASC'
    const limit = bind(query.limit)
    const offset = bind(query.offset)
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const { rows } = await client.query<FactVersionRow>(
        `SELECT f.*, ${visibleAssertionRefs} FROM memory.fact_versions f
         WHERE ${clauses.join(' AND ')}
         ORDER BY ${order}
         LIMIT ${limit} OFFSET ${offset}`,
        values,
      )
      return rows.map(mapFactRow)
    })
  }

  async #queryFactSnapshot(ctx: TenantContext, input: {
    readonly namespaces: readonly string[]
    readonly keys: readonly string[]
    readonly selector: 'fact_id' | 'subject' | 'exact_subject'
    readonly snapshot: { readonly validAt: Date | string; readonly recordedAt: Date | string }
    readonly limit?: number | undefined
  }): Promise<FactVersionRecord[]> {
    const validAt = toUtcDate(input.snapshot.validAt, 'validAt')
    const recordedAt = toUtcDate(input.snapshot.recordedAt, 'recordedAt')
    const predicate = input.selector === 'fact_id'
      ? 'f.fact_id = ANY($3::text[])'
      : input.selector === 'subject'
        ? normalizedSubjectPredicate
        : exactSubjectPredicate
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const result = await client.query<FactVersionRow>(
        `SELECT latest.*
         FROM (
           SELECT DISTINCT ON (f.fact_id) f.*, ${visibleAssertionRefs}
           FROM memory.fact_versions f
           WHERE f.tenant_id = $1
             AND f.namespace = ANY($2::text[])
             AND ${predicate}
             AND f.retention_status = 'active'
             AND f.valid_from <= $4 AND (f.valid_to IS NULL OR $4 < f.valid_to)
             AND f.recorded_from <= $5 AND (f.recorded_to IS NULL OR $5 < f.recorded_to)
             AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
             AND NOT EXISTS (
               SELECT 1 FROM memory.tombstones t
               WHERE t.tenant_id = f.tenant_id AND (
                 (t.target_type = 'fact' AND t.target_id = f.fact_id)
                 OR (t.target_type = 'scope' AND t.scope_id = f.namespace)
                 OR (NOT f.assertion_grouped AND EXISTS (
                   SELECT 1 FROM jsonb_array_elements(f.source_refs) AS src(ref)
                   WHERE t.target_id IN (src.ref->>'observationId', src.ref->>'originalSourceId')
                 ))
               )
             )
             AND ${groupedSupportGuard}
             AND (f.assertion_grouped OR NOT EXISTS (
               SELECT 1 FROM memory.layer0_tombstones t
               JOIN LATERAL jsonb_array_elements(f.source_refs) AS src(ref) ON t.target_id = src.ref->>'passageId'
               WHERE t.tenant_id = f.tenant_id AND t.target_type = 'passage'
             ))
           ORDER BY f.fact_id ASC, f.revision DESC
         ) latest
         ORDER BY latest.valid_from DESC, latest.fact_id ASC
         LIMIT $6`,
        [ctx.tenantId, sortUniqueIds(input.namespaces), input.keys, validAt, recordedAt, input.limit ?? null],
      )
      return result.rows.map(mapFactRow)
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
      readonly snapshot?: { readonly validAt: Date | string; readonly recordedAt: Date | string }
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
    if (params.snapshot !== undefined) {
      const snapshotRows = await this.#queryFactSnapshot(ctx, {
        namespaces: params.namespaces, keys: uniqueIds, selector: 'fact_id', snapshot: params.snapshot,
      })
      const byId = new Map(snapshotRows.map(fact => [fact.factId, fact]))
      return uniqueIds.flatMap((id) => {
        const fact = byId.get(id)
        return fact === undefined ? [] : [fact]
      })
    }

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const activePredicate = params.activeOnly === true
        ? `WHERE latest.valid_to IS NULL
             AND latest.is_latest = true
             AND latest.epistemic_status NOT IN ('superseded', 'invalidated')`
        : ''
      const res = await client.query<FactVersionRow>(
        `SELECT latest.*
         FROM (
           SELECT DISTINCT ON (f.fact_id) f.*, ${visibleAssertionRefs}
           FROM memory.fact_versions f
           WHERE f.tenant_id = $1
             AND f.namespace = ANY($2::text[])
             AND f.fact_id = ANY($3::text[])
             AND f.retention_status = 'active'
             AND f.recorded_to IS NULL
             AND ${groupedSupportGuard}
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
   * List ALL currently active (`is_latest = true`, `valid_to IS NULL`, `recorded_to IS NULL`, non-tombstoned)
   * facts matching subject identifiers in authorized namespaces. PostgreSQL trims spaces and lowercases both sides
   * using the database locale. Exact graph links compare the original identifiers verbatim.
   * @param ctx - Authenticated tenant context.
   * @param params - Authorized namespaces, subject identifiers, optional read time and limit.
   * @returns Matching active fact versions ordered by `valid_from DESC`.
   */
  async listActiveFactsBySubject(
    ctx: TenantContext,
    params: {
      readonly namespaces: readonly string[]
      readonly subjectIds: readonly string[]
      readonly matchExact?: boolean
      readonly readAt?: Date | string
      readonly snapshot?: { readonly validAt: Date | string; readonly recordedAt: Date | string }
      readonly limit?: number
    },
  ): Promise<FactVersionRecord[]> {
    if (params.namespaces.length === 0 || params.subjectIds.length === 0) return []
    const subjects = [...new Set(params.matchExact === true
      ? params.subjectIds
      : params.subjectIds.filter(subject => subject.trim().length > 0))]
    if (subjects.length === 0) return []
    if (params.snapshot !== undefined) {
      return this.#queryFactSnapshot(ctx, {
        namespaces: params.namespaces,
        keys: subjects,
        selector: params.matchExact === true ? 'exact_subject' : 'subject',
        snapshot: params.snapshot,
        limit: params.limit === undefined ? undefined : Math.max(1, Math.floor(params.limit)),
      })
    }
    const subjectPredicate = params.matchExact === true ? exactSubjectPredicate : normalizedSubjectPredicate
    const queryParams: unknown[] = [ctx.tenantId, [...sortUniqueIds(params.namespaces)], subjects]
    let recordedAndValidCutoff = ''
    if (params.readAt !== undefined) {
      queryParams.push(toUtcDate(params.readAt, 'readAt'))
      const cutoff = `$${String(queryParams.length)}`
      recordedAndValidCutoff = `AND f.valid_from <= ${cutoff} AND f.recorded_from <= ${cutoff}`
    }
    let limitClause = ''
    if (params.limit !== undefined) {
      queryParams.push(Math.max(1, Math.floor(params.limit)))
      limitClause = `LIMIT $${String(queryParams.length)}`
    }
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<FactVersionRow>(
        `SELECT f.*, ${visibleAssertionRefs}
         FROM memory.fact_versions f
         WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[]) AND ${subjectPredicate}
           AND f.retention_status = 'active' AND f.recorded_to IS NULL AND f.valid_to IS NULL AND f.is_latest = true
           AND f.epistemic_status NOT IN ('superseded', 'invalidated')
           ${recordedAndValidCutoff}
           ${factReadWithdrawalClause}
         ORDER BY f.valid_from DESC, f.fact_id COLLATE "C" ASC, f.revision DESC
         ${limitClause}`,
        queryParams,
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Query non-tombstoned live facts whose validity span overlaps `[startUtc, endUtc]` within
   * authorized namespaces. Open states continue until closed. Open occurrences use their start as a point.
   * @param ctx - Authenticated tenant context.
   * @param params - Authorized namespaces, inclusive `[startUtc, endUtc]` bounds, optional `activeOnly` and `limit`.
   * @returns Matching fact versions ordered by `valid_from ASC`.
   */
  async searchFactsByTimeRange(
    ctx: TenantContext,
    params: {
      readonly namespaces: readonly string[]
      readonly startUtc: Date | string
      readonly endUtc: Date | string
      readonly recordedAt?: Date | string | undefined
      readonly activeOnly?: boolean
      readonly limit?: number
    },
  ): Promise<FactVersionRecord[]> {
    if (params.namespaces.length === 0) return []
    const startDate = toUtcDate(params.startUtc, 'startUtc')
    const endDate = toUtcDate(params.endUtc, 'endUtc')
    const cutoff = params.recordedAt === undefined ? null : toUtcDate(params.recordedAt, 'recordedAt')
    if (startDate.getTime() > endDate.getTime()) return []
    const limit = Math.max(1, Math.floor(params.limit ?? 50))
    const activeClause = params.activeOnly === true
      ? "AND f.valid_to IS NULL AND f.is_latest = true AND f.epistemic_status NOT IN ('superseded', 'invalidated')"
      : ''
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const res = await client.query<FactVersionRow>(
        `WITH selected AS MATERIALIZED (
           SELECT tenant_id, fact_id, revision, valid_from
           FROM (
             SELECT DISTINCT ON (f.fact_id) f.tenant_id, f.fact_id, f.revision, f.valid_from
             FROM memory.fact_versions f
             WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[]) AND f.retention_status = 'active'
               AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
               AND (($6::timestamptz IS NULL AND f.recorded_to IS NULL)
                 OR (f.recorded_from <= $6 AND (f.recorded_to IS NULL OR $6 < f.recorded_to)))
               AND f.valid_from <= $4
               AND ((f.valid_from < f.valid_to AND f.valid_to > $3) OR (f.valid_to IS NULL
                 AND (f.qualifiers->>'occurrence' IS NULL OR f.valid_from >= $3)))
               ${activeClause}
               ${factReadWithdrawalClause}
             ORDER BY f.fact_id ASC, f.revision DESC
           ) latest
           ORDER BY valid_from ASC, fact_id COLLATE "C" ASC
           LIMIT $5
         )
         SELECT f.*, ${visibleAssertionRefs} FROM selected s
         JOIN memory.fact_versions f ON f.tenant_id = s.tenant_id AND f.fact_id = s.fact_id AND f.revision = s.revision
         ORDER BY s.valid_from ASC, s.fact_id COLLATE "C" ASC`,
        [ctx.tenantId, [...sortUniqueIds(params.namespaces)], startDate, endDate, limit, cutoff],
      )
      return res.rows.map(mapFactRow)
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
        `SELECT f.*, ${visibleAssertionRefs} FROM memory.fact_versions f
         WHERE tenant_id = $1 AND fact_id = $2
         ORDER BY revision ASC`,
        [ctx.tenantId, factId],
      )
      return res.rows.map(mapFactRow)
    })
  }

  /**
   * Fetch exact revisions for typed retrieval candidates without loading each fact's other revisions.
   * @param ctx - Authenticated tenant and allowed scopes.
   * @param keys - Requested fact IDs and revisions.
   * @returns Visible registered revisions from the requested set.
   */
  async getFactVersions(
    ctx: TenantContext,
    keys: readonly { readonly factId: string; readonly revision: number }[],
  ): Promise<FactVersionRecord[]> {
    if (keys.length === 0) return []
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const { rows } = await client.query<FactVersionRow>(
        `SELECT f.*, ${visibleAssertionRefs} FROM memory.fact_versions f
         JOIN (
           SELECT DISTINCT fact_id, revision
           FROM unnest($2::text[], $3::bigint[]) AS input(fact_id, revision)
         ) requested USING (fact_id, revision)
         WHERE f.tenant_id = $1`,
        [ctx.tenantId, keys.map(key => key.factId), keys.map(key => key.revision)],
      )
      return rows.map(mapFactRow)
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
        `SELECT f.*, ${visibleAssertionRefs} FROM memory.fact_versions f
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
