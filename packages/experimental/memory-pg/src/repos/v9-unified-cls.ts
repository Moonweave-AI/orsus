/**
 * PostgreSQL 17 + pgvector + ParadeDB BM25 repository for OrsusMem V9 Unified CLS:
 * atomic Phase 1-2 commits with L0 supersession tracking, symmetric `memory_entity_incidences`,
 * L1 `v9_episodes`, L3 `v9_syntheses`, homogeneous 4-scale discovery, disjunctive-conjunctive
 * `D_closure` purge, and read-gate liveness verification under `memory_app NOBYPASSRLS`.
 * @module @moonweaveai/orsus-experimental-memory-pg/src/repos/v9-unified-cls
 */

import { CONTRADICTS_QUALIFIER, LOST_TO_QUALIFIER } from '@moonweaveai/orsus-experimental-memory-math'
import type { PoolClient } from 'pg'
import {
  appendNamespaceChangeLog,
  lockAdvisoryKeys,
  lockScopeStates,
  parsePgInt,
  PgConnectionManager,
  registerMemoryObjectVersion,
  toUtcDate,
} from '../connection.ts'
import {
  ConflictError,
  DeletionEpochConflictError,
  EmbeddingSpaceError,
  ValidationError,
} from '../errors.ts'
import {
  canonicalJson,
  computeVectorL2Norm,
  formatPgVectorLiteral,
  mintId,
  sha256Hex,
} from '../hashing.ts'
import type {
  RetainSessionSourceSummary,
  RetainWindowSourceReceipt,
  TenantContext,
} from '../types.ts'
import { retireDecidedPassagesInTx } from './decided-passages.ts'
import { insertFactEvidenceRevisionInTx } from './facts.ts'
import { readRetainCheckpoint, saveRetainCheckpointInTx } from './v3-memcells.ts'

/**
 * Release the passages a withdrawn claim cited, marking superseded those no other active claim uses.
 * @param client - connection inside the caller's transaction.
 * @param tenantId - tenant.
 * @param namespace - scope of the claim.
 * @param passageIds - passages the withdrawn claim cited.
 * @param retainedPassageIds - passages the successor still cites.
 * @param effectiveAtIso - time the claim ended.
 * @param supersededByFactId - fact recorded as superseding the passages.
 * @returns the number of passages marked superseded.
 */
async function supersedeReleasedPassagesInTx(
  client: PoolClient, tenantId: string, namespace: string, passageIds: readonly string[],
  retainedPassageIds: ReadonlySet<string>, effectiveAtIso: string, supersededByFactId: string,
): Promise<number> {
  const pids = [...new Set(passageIds)]
  if (pids.length === 0) return 0
  const res = await client.query<{ passage_id: string; active_claim_ref_count: number }>(
    `UPDATE memory.raw_passages
     SET active_claim_ref_count = GREATEST(0, active_claim_ref_count - 1)
     WHERE tenant_id = $1 AND namespace = $2 AND passage_id = ANY($3::text[]) AND retention_status = 'active'
     RETURNING passage_id, active_claim_ref_count`,
    [tenantId, namespace, pids],
  )
  const toSupersede = res.rows
    .filter(r => r.active_claim_ref_count === 0 && !retainedPassageIds.has(r.passage_id))
    .map(r => r.passage_id)
  if (toSupersede.length === 0) return 0
  const marked = await client.query(
    `UPDATE memory.raw_passages
     SET superseded_at = $4::timestamptz, superseded_by_fact_id = $5
     WHERE tenant_id = $1 AND namespace = $2 AND passage_id = ANY($3::text[]) AND retention_status = 'active'
     RETURNING passage_id`,
    [tenantId, namespace, toSupersede, effectiveAtIso, supersededByFactId],
  )
  return marked.rows.length
}

/** Memory scale identifier matching `@moonweaveai/orsus-experimental-memory-embedded`. */
export type PgV9Granularity = 'source_unit' | 'episode' | 'assertion' | 'synthesis'

/** Query temporal target interval `T_q = [startUtc, endUtc]`. */
export interface PgV9TemporalWindow {
  readonly startUtc: string | null
  readonly endUtc: string | null
}

/** Normalized source span reference carried in V9 support groups. */
export interface PgV9SourceRef {
  readonly observationId: string
  readonly passageId?: string | undefined
  readonly start: number
  readonly end: number
  readonly sourceContentHash: string
  readonly sourceCoordinateSpace?: 'canonical_v1' | 'literal_v2' | undefined
  readonly originalSourceId?: string | undefined
  readonly evidenceFamilyId?: string | undefined
  readonly derivationGroups?: readonly { readonly id: string; readonly memberCount: number }[] | undefined
}

/** Open-ontology relation triple attached to an L2 assertion. */
export interface PgV9RelationTriple {
  readonly source: string
  readonly relation: string
  readonly target: string
}

/** Persisted L1 episode row from `memory.v9_episodes`. */
export interface PgV9EpisodeRow {
  readonly episodeId: string
  readonly tenantId: string
  readonly namespace: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly narrativeText: string
  readonly supportGroups: readonly (readonly PgV9SourceRef[])[]
  readonly communityKey: string | null
  readonly retentionStatus: 'active' | 'archived' | 'tombstoned' | 'purged'
  readonly contentSha256: string
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
}

/** Persisted entity-assertion incidence row from `memory.memory_entity_incidences`. */
export interface PgV9EntityIncidenceRow {
  readonly tenantId: string
  readonly namespace: string
  readonly entityNorm: string
  readonly entityDisplay: string
  readonly factVersionId: string
  readonly factId: string
  readonly revision: number
  readonly relationLabel: string
  readonly endpointRole: 'source' | 'target'
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly retentionStatus: 'active' | 'archived' | 'tombstoned' | 'purged'
}

/** Persisted L3 synthesis row from `memory.v9_syntheses`. */
export interface PgV9SynthesisRow {
  readonly synthesisId: string
  readonly tenantId: string
  readonly namespace: string
  readonly communityKey: string
  readonly revision: number
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly coveredLogPosition: number
  readonly summaryText: string
  readonly supportGroups: readonly (readonly PgV9SourceRef[])[]
  readonly dirty: boolean
  readonly retentionStatus: 'active' | 'archived' | 'tombstoned' | 'purged'
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
}

/** Scope, time, granularity, exclusion, and size bounds common to unified searches. */
export interface PgV9UnifiedSearchBounds {
  readonly namespaces: readonly string[]
  readonly temporalWindow: PgV9TemporalWindow
  readonly recordedCutoffIso: string
  readonly granularities?: readonly PgV9Granularity[] | undefined
  readonly excludeNodeIds?: readonly string[] | undefined
  readonly limit: number
}

/** Homogeneous multi-scale record returned from PG V9 search and lookup operations. */
export interface PgV9UnifiedHit {
  readonly nodeId: string
  readonly objectId: string
  readonly revision: number
  readonly tenantId: string
  readonly namespace: string
  readonly granularity: PgV9Granularity
  readonly text: string
  readonly validFrom: Date
  readonly validTo: Date | null
  readonly recordedFrom: Date
  readonly recordedTo: Date | null
  readonly sessionId?: string | undefined
  readonly sequence?: number | undefined
  readonly speakerId?: string | undefined
  readonly speakerRole?: string | undefined
  readonly epistemicKind?: string | undefined
  readonly epistemicStatus?: string | undefined
  readonly supersedesIds: readonly string[]
  readonly extendsIds: readonly string[]
  readonly supersededByFactId?: string | null | undefined
  readonly supportGroups: readonly (readonly PgV9SourceRef[])[]
  readonly exactSpan?: PgV9SourceRef | undefined
  readonly embedding?: readonly number[] | undefined
  readonly rawScore: number
  readonly rank: number
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
}

/** One eligible incidence match paired with its L2 assertion and peer entities. */
export interface PgV9IncidenceMatch {
  readonly incidence: PgV9EntityIncidenceRow
  readonly assertion: PgV9UnifiedHit
  readonly peerEntities: readonly { readonly entityNorm: string; readonly entityDisplay: string }[]
}

/** One L1 episode input committed in a V9 Phase 1-2 window transaction. */
export interface PgV9CommitEpisodeInput {
  readonly episodeId: string
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly validFrom: string
  readonly validTo: string | null
  readonly narrativeText: string
  readonly supportGroups: readonly (readonly PgV9SourceRef[])[]
  readonly communityKey?: string | null | undefined
  readonly embeddingVector?: readonly number[] | undefined
}

/** One deterministic L2 reconciliation action committed in a V9 Phase 1-2 transaction. */
export type PgV9ReconcileActionInput =
  | {
    readonly kind: 'ADD'
    readonly factId: string
    readonly statement: string
    readonly validFrom: string
    readonly validTo: string | null
    readonly relations: readonly PgV9RelationTriple[]
    readonly sourceRefs: readonly PgV9SourceRef[]
    readonly embeddingVector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'UPDATE'
    readonly factId: string
    readonly targetFactIds: readonly string[]
    /** The person stated this change: the targets move to history. Otherwise they stay beside a disputed claim. */
    readonly replacesTargets?: true | undefined
    readonly statement: string
    readonly validFrom: string
    readonly validTo: string | null
    readonly relations: readonly PgV9RelationTriple[]
    readonly sourceRefs: readonly PgV9SourceRef[]
    readonly embeddingVector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'EXTEND'
    readonly factId: string
    readonly targetFactId: string
    readonly statement: string
    readonly validFrom: string
    readonly validTo: string | null
    readonly relations: readonly PgV9RelationTriple[]
    readonly sourceRefs: readonly PgV9SourceRef[]
    readonly embeddingVector?: readonly number[] | undefined
  }
  | {
    readonly kind: 'INVALIDATE'
    readonly targetFactIds: readonly string[]
    readonly effectiveAt: string
    readonly closureSourceRefs: readonly PgV9SourceRef[]
  }
  | {
    readonly kind: 'NOOP'
    readonly targetFactId: string
    readonly sourceRefs: readonly PgV9SourceRef[]
  }

/** Atomic Retain checkpoint completion committed in the same PG transaction as V9 extraction and reconciliation. */
export interface PgV9CheckpointCompletionInput {
  readonly sessionId: string
  readonly seqStart: number
  readonly seqEnd: number
  readonly passageTargetTokens: number
  readonly passageMaxTokens: number
  readonly reservationToken?: string | undefined
  readonly sourceReceipt: RetainWindowSourceReceipt
  readonly unresolvedTransitionCount?: number | undefined
  readonly windowUnresolvedTransitionCount?: number | undefined
}

/** Input payload for an atomic V9 Phase 1-2 PG commit. */
export interface PgV9CommitWindowInput {
  readonly namespace: string
  readonly expectedScopeEpoch: number
  readonly expectedAclVersion?: number | undefined
  readonly sourceObservationIds: readonly string[]
  readonly episodes: readonly PgV9CommitEpisodeInput[]
  readonly actions: readonly PgV9ReconcileActionInput[]
  readonly embeddingSpaceId?: string | null | undefined
  readonly modelFingerprint?: string | undefined
  readonly modelRunId?: string | null | undefined
  readonly nowIso: string
  readonly checkpointCompletion?: PgV9CheckpointCompletionInput | undefined
}

/** Result returned after committing a V9 Phase 1-2 PG transaction. */
export interface PgV9CommitWindowResult {
  readonly episodes: readonly PgV9EpisodeRow[]
  readonly addedFactIds: readonly string[]
  readonly updatedFactIds: readonly string[]
  readonly extendedFactIds: readonly string[]
  readonly invalidatedFactIds: readonly string[]
  readonly noopFactIds: readonly string[]
  readonly incidencesCreated: number
  readonly incidencesClosed: number
  readonly passagesSuperseded: number
  readonly synthesesMarkedDirty: number
  readonly completedSourceSummary?: RetainSessionSourceSummary | undefined
}

/** Input for upserting an L3 community synthesis or scope rolling summary in PG. */
export interface PgV9UpsertSynthesisInput {
  readonly namespace: string
  readonly synthesisId: string
  readonly communityKey: string
  readonly validFrom: string
  readonly validTo: string | null
  readonly coveredLogPosition: number
  readonly summaryText: string
  readonly supportGroups: readonly (readonly PgV9SourceRef[])[]
  readonly embeddingSpaceId?: string | null | undefined
  readonly modelFingerprint?: string | undefined
  readonly embeddingVector?: readonly number[] | undefined
  readonly expectedScopeEpoch: number
  readonly expectedAclVersion?: number | undefined
  readonly nowIso: string
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
}

const ALL_GRANULARITIES: readonly PgV9Granularity[] = ['source_unit', 'episode', 'assertion', 'synthesis']

function normalizeEntityKey(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase()
}

function extractCodeTokens(text: string): string {
  const matches = text.normalize('NFKC').match(/[A-Za-z0-9][A-Za-z0-9_./:-]{1,}/gu)
  return matches === null ? '' : [...new Set(matches)].join(' ')
}

function parsePgVectorText(raw: string | null | undefined): readonly number[] | undefined {
  if (raw === null || raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return undefined
  const body = trimmed.slice(1, -1).trim()
  if (body.length === 0) return undefined
  const parts = body.split(',')
  const out: number[] = []
  for (const part of parts) {
    const num = Number(part)
    if (!Number.isFinite(num)) return undefined
    out.push(num)
  }
  return out
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePgSourceRef(raw: unknown): PgV9SourceRef | undefined {
  if (!isPlainRecord(raw)) return undefined
  const obsId = typeof raw['observationId'] === 'string'
    ? raw['observationId']
    : (typeof raw['observation_id'] === 'string' ? raw['observation_id'] : undefined)
  const hash = typeof raw['sourceContentHash'] === 'string'
    ? raw['sourceContentHash']
    : (typeof raw['source_content_hash'] === 'string' ? raw['source_content_hash'] : undefined)
  if (obsId === undefined || hash === undefined || typeof raw['start'] !== 'number' || typeof raw['end'] !== 'number') {
    return undefined
  }
  const passageId = typeof raw['passageId'] === 'string'
    ? raw['passageId']
    : (typeof raw['passage_id'] === 'string' ? raw['passage_id'] : undefined)
  const coordRaw = raw['sourceCoordinateSpace'] ?? raw['source_coordinate_space']
  const coord = coordRaw === 'canonical_v1' || coordRaw === 'literal_v2' ? coordRaw : undefined
  const origId = typeof raw['originalSourceId'] === 'string'
    ? raw['originalSourceId']
    : (typeof raw['original_source_id'] === 'string' ? raw['original_source_id'] : undefined)
  const famId = typeof raw['evidenceFamilyId'] === 'string'
    ? raw['evidenceFamilyId']
    : (typeof raw['evidence_family_id'] === 'string' ? raw['evidence_family_id'] : undefined)
  const groupsRaw = raw['derivationGroups'] ?? raw['derivation_groups']
  const derivationGroups: { readonly id: string; readonly memberCount: number }[] = []
  if (Array.isArray(groupsRaw)) {
    for (const g of groupsRaw) {
      if (!isPlainRecord(g) || typeof g['id'] !== 'string') continue
      const mc = typeof g['memberCount'] === 'number' ? g['memberCount'] : g['member_count']
      if (typeof mc === 'number' && Number.isSafeInteger(mc) && mc > 0) {
        derivationGroups.push({ id: g['id'], memberCount: mc })
      }
    }
  }
  return {
    observationId: obsId,
    ...(passageId === undefined ? {} : { passageId }),
    start: raw['start'],
    end: raw['end'],
    sourceContentHash: hash,
    ...(coord === undefined ? {} : { sourceCoordinateSpace: coord }),
    ...(origId === undefined ? {} : { originalSourceId: origId }),
    ...(famId === undefined ? {} : { evidenceFamilyId: famId }),
    ...(derivationGroups.length === 0 ? {} : { derivationGroups }),
  }
}

function parsePgSupportGroups(raw: unknown): readonly (readonly PgV9SourceRef[])[] {
  if (!Array.isArray(raw)) return []
  const out: (readonly PgV9SourceRef[])[] = []
  for (const group of raw) {
    if (!Array.isArray(group)) continue
    const refs: PgV9SourceRef[] = []
    for (const item of group) {
      const ref = parsePgSourceRef(item)
      if (ref !== undefined) refs.push(ref)
    }
    if (refs.length > 0) out.push(refs)
  }
  return out
}

function groupPgSourceRefs(refs: readonly PgV9SourceRef[]): readonly PgV9SourceRef[] {
  if (refs.length === 0) return []
  const keyOf = (ref: PgV9SourceRef) =>
    JSON.stringify([ref.observationId, ref.passageId ?? null, ref.start, ref.end, ref.sourceContentHash])
  const unique = new Map<string, PgV9SourceRef>()
  for (const ref of refs) unique.set(keyOf(ref), ref)
  const groupId = sha256Hex(JSON.stringify([...unique.keys()].sort()))
  const group = { id: groupId, memberCount: unique.size }
  return [...unique.values()].map(ref => ({ ...ref, derivationGroups: [group] }))
}

function mergePgSourceRefs(
  existing: readonly PgV9SourceRef[],
  added: readonly PgV9SourceRef[],
): readonly PgV9SourceRef[] {
  const keyOf = (ref: PgV9SourceRef) =>
    JSON.stringify([ref.observationId, ref.passageId ?? null, ref.start, ref.end, ref.sourceContentHash])
  const merged = new Map<string, { ref: PgV9SourceRef; groups: Map<string, { readonly id: string; readonly memberCount: number }> }>()
  for (const list of [existing, added]) {
    for (const ref of list) {
      const key = keyOf(ref)
      let entry = merged.get(key)
      if (entry === undefined) {
        entry = { ref, groups: new Map() }
        merged.set(key, entry)
      }
      for (const g of ref.derivationGroups ?? []) {
        entry.groups.set(g.id, g)
      }
    }
  }
  return [...merged.values()].map(({ ref, groups }) =>
    groups.size === 0 ? ref : { ...ref, derivationGroups: [...groups.values()] })
}

function supportGroupsFromFactRefs(raw: unknown): readonly (readonly PgV9SourceRef[])[] {
  if (!Array.isArray(raw)) return []
  const byGroup = new Map<string, PgV9SourceRef[]>()
  const ungrouped: PgV9SourceRef[] = []
  for (const item of raw) {
    const ref = parsePgSourceRef(item)
    if (ref === undefined) continue
    if (ref.derivationGroups === undefined || ref.derivationGroups.length === 0) {
      ungrouped.push(ref)
      continue
    }
    for (const g of ref.derivationGroups) {
      const list = byGroup.get(g.id) ?? []
      list.push(ref)
      byGroup.set(g.id, list)
    }
  }
  const out: (readonly PgV9SourceRef[])[] = [...byGroup.values()]
  if (ungrouped.length > 0) out.push(ungrouped)
  return out
}

function isEligibleInMemory(
  validFrom: Date,
  validTo: Date | null,
  recordedFrom: Date,
  recordedTo: Date | null,
  window: PgV9TemporalWindow,
  recordedCutoff: Date,
): boolean {
  const recCut = recordedCutoff.getTime()
  if (recordedFrom.getTime() > recCut) return false
  if (recordedTo !== null && recCut >= recordedTo.getTime()) return false
  const vStart = validFrom.getTime()
  const vEnd = validTo === null ? Number.POSITIVE_INFINITY : validTo.getTime()
  if (window.endUtc !== null) {
    const qEnd = Date.parse(window.endUtc)
    if (!Number.isFinite(qEnd) || vStart > qEnd) return false
  }
  if (window.startUtc !== null) {
    const qStart = Date.parse(window.startUtc)
    if (!Number.isFinite(qStart) || qStart >= vEnd) return false
  }
  return true
}

async function evaluateSupportGroupsAliveInTx(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  groups: readonly (readonly PgV9SourceRef[])[],
): Promise<{ readonly alive: boolean; readonly survivingGroups: readonly (readonly PgV9SourceRef[])[]; readonly changed: boolean }> {
  if (groups.length === 0) return { alive: true, survivingGroups: [], changed: false }
  const obsIds = [
    ...new Set(groups.flatMap(g => g.flatMap(r => [
      r.observationId,
      ...(r.originalSourceId === undefined ? [] : [r.originalSourceId]),
    ]))),
  ]
  const passageIds = [...new Set(groups.flatMap(g => g.flatMap(r => (r.passageId === undefined ? [] : [r.passageId]))))]

  const liveObsRes = obsIds.length === 0
    ? { rows: [] as { observation_id: string }[] }
    : await client.query<{ observation_id: string }>(
      `SELECT o.observation_id
       FROM memory.observations o
       WHERE o.tenant_id = $1 AND o.namespace = $2 AND o.observation_id = ANY($3::text[])
         AND o.retention_status IN ('active', 'archived')
         AND NOT EXISTS (
           SELECT 1 FROM memory.tombstones t
           WHERE t.tenant_id = $1 AND (
             (t.target_type = 'scope' AND t.scope_id = $2)
             OR (t.target_type = 'observation' AND t.target_id IN (o.observation_id, o.metadata->>'original_source_id'))
           )
         )`,
      [tenantId, namespace, obsIds],
    )
  const liveObs = new Set(liveObsRes.rows.map(r => r.observation_id))

  const emptyPassageRows: readonly { readonly passage_id: string }[] = []
  const livePassageRes = passageIds.length === 0
    ? { rows: emptyPassageRows }
    : await client.query<{ passage_id: string }>(
      `SELECT rp.passage_id
       FROM memory.raw_passages rp
       WHERE rp.tenant_id = $1 AND rp.namespace = $2 AND rp.passage_id = ANY($3::text[])
         AND rp.retention_status = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM memory.layer0_tombstones lt
           WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id
         )`,
      [tenantId, namespace, passageIds],
    )
  const livePassages = new Set(livePassageRes.rows.map(r => r.passage_id))

  const surviving: (readonly PgV9SourceRef[])[] = []
  let changed = false
  for (const group of groups) {
    const ok = group.length > 0 && group.every(ref =>
      liveObs.has(ref.observationId) && (ref.passageId === undefined || livePassages.has(ref.passageId)))
    if (ok) surviving.push(group)
    else changed = true
  }
  return { alive: surviving.length > 0, survivingGroups: surviving, changed }
}

async function isSupportedInScopeInTx(
  client: PoolClient,
  tenantId: string,
  scopeSet: ReadonlySet<string>,
  expectedScopeId: string | undefined,
  row: { readonly namespace: string; readonly support_groups_json: unknown } | undefined,
): Promise<boolean> {
  if (row === undefined || !scopeSet.has(row.namespace)) return false
  if (expectedScopeId !== undefined && expectedScopeId !== row.namespace) return false
  const groups = parsePgSupportGroups(row.support_groups_json)
  return (await evaluateSupportGroupsAliveInTx(client, tenantId, row.namespace, groups)).alive
}

async function purgeSupportStatusInTx(
  client: PoolClient,
  tenantId: string,
  row: { readonly namespace: string; readonly support_groups_json: unknown },
  removed: boolean,
): ReturnType<typeof evaluateSupportGroupsAliveInTx> {
  const groups = parsePgSupportGroups(row.support_groups_json)
  if (removed) return { alive: false, survivingGroups: [], changed: true }
  return evaluateSupportGroupsAliveInTx(client, tenantId, row.namespace, groups)
}

async function assertSpaceDimInTx(
  client: PoolClient,
  tenantId: string,
  spaceId: string,
  actualDim: number,
): Promise<void> {
  const res = await client.query<{ dimensions: number }>(
    'SELECT dimensions FROM memory.embedding_spaces WHERE tenant_id = $1 AND embedding_space_id = $2',
    [tenantId, spaceId],
  )
  const row = res.rows[0]
  if (row !== undefined && row.dimensions !== actualDim) {
    throw new EmbeddingSpaceError(
      `Embedding dimension mismatch for space "${spaceId}": expected ${String(row.dimensions)}, got ${String(actualDim)}`,
    )
  }
}

function parsePgV9Trust(raw: unknown): 'verified' | 'internal' | 'untrusted' {
  if (raw === 'verified' || raw === 'internal' || raw === 'untrusted') return raw
  return 'untrusted'
}

function parsePgFactSourceRefsForTrust(raw: unknown): readonly (readonly PgV9SourceRef[])[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const refs: PgV9SourceRef[] = []
  for (const entry of raw) {
    if (!isPlainRecord(entry)) return []
    const obsId = typeof entry['observationId'] === 'string' && entry['observationId'].length > 0
      ? entry['observationId']
      : typeof entry['observation_id'] === 'string' && entry['observation_id'].length > 0
        ? entry['observation_id']
        : undefined
    if (obsId === undefined) return []
    refs.push({ observationId: obsId, start: 0, end: 0, sourceContentHash: '' })
  }
  return [refs]
}

async function resolvePgObservationTrustInTx(
  client: PoolClient,
  tenantId: string,
  namespace: string,
  groups: readonly (readonly PgV9SourceRef[])[],
): Promise<'verified' | 'internal' | 'untrusted'> {
  const obsIds = [...new Set(groups.flatMap(g => g.map(r => r.observationId)))]
  if (obsIds.length === 0) return 'untrusted'
  const res = await client.query<{ observation_id: string; speaker_role: string; metadata: unknown }>(
    `SELECT observation_id, speaker_role, metadata FROM memory.observations
     WHERE tenant_id = $1 AND namespace = $2 AND observation_id = ANY($3::text[])`,
    [tenantId, namespace, obsIds],
  )
  if (res.rows.length !== obsIds.length) return 'untrusted'
  let hasInternal = false
  for (const row of res.rows) {
    const metaTrust = isPlainRecord(row.metadata) ? row.metadata['trust'] : undefined
    if (metaTrust === 'untrusted') return 'untrusted'
    if (metaTrust === 'internal') {
      hasInternal = true
      continue
    }
    if (metaTrust === 'verified') continue
    if (row.speaker_role === 'external' || row.speaker_role === 'tool') return 'untrusted'
    hasInternal = true
  }
  return hasInternal ? 'internal' : 'verified'
}

interface PgPassageHitDbRow {
  passage_id: string
  namespace: string
  observation_id: string
  session_id: string
  sequence: string | number
  start_code_point: number
  end_code_point: number
  speaker_id: string
  epistemic_role: string
  event_time: Date | null
  recorded_at: Date
  superseded_at: Date | null
  superseded_by_fact_id: string | null
  text: string
  content_sha256: string
  canonical_content_sha256: string | null
  original_source_id: string | null
  evidence_family_id: string | null
  vector_text: string | null
}

function passageRowToHit(tenantId: string, r: PgPassageHitDbRow, rawScore: number): PgV9UnifiedHit {
  const exactSpan: PgV9SourceRef = {
    observationId: r.observation_id,
    passageId: r.passage_id,
    start: r.start_code_point,
    end: r.end_code_point,
    sourceContentHash: r.content_sha256,
    sourceCoordinateSpace: r.canonical_content_sha256 === null ? 'canonical_v1' : 'literal_v2',
    originalSourceId: r.original_source_id ?? r.observation_id,
    evidenceFamilyId: r.evidence_family_id ?? r.observation_id,
  }
  return {
    nodeId: `L0:${r.passage_id}:v1`,
    objectId: r.passage_id,
    revision: 1,
    tenantId,
    namespace: r.namespace,
    granularity: 'source_unit',
    text: r.text,
    validFrom: r.event_time ?? r.recorded_at,
    validTo: r.superseded_at,
    recordedFrom: r.recorded_at,
    recordedTo: null,
    sessionId: r.session_id,
    sequence: parsePgInt(r.sequence),
    speakerId: r.speaker_id,
    speakerRole: r.epistemic_role,
    supersedesIds: [],
    extendsIds: [],
    supersededByFactId: r.superseded_by_fact_id,
    supportGroups: [[exactSpan]],
    exactSpan,
    embedding: parsePgVectorText(r.vector_text),
    rawScore,
    rank: 0,
  }
}

interface PgEpisodeHitDbRow {
  episode_id: string
  namespace: string
  session_id: string
  seq_start: number
  valid_from: Date
  valid_to: Date | null
  recorded_from: Date
  recorded_to: Date | null
  narrative_text: string
  support_groups_json: unknown
  vector_text: string | null
}

function episodeRowToHit(
  tenantId: string,
  r: PgEpisodeHitDbRow,
  supportGroups: readonly (readonly PgV9SourceRef[])[],
  rawScore: number,
): PgV9UnifiedHit {
  return {
    nodeId: `L1:${r.episode_id}:v1`,
    objectId: r.episode_id,
    revision: 1,
    tenantId,
    namespace: r.namespace,
    granularity: 'episode',
    text: r.narrative_text,
    validFrom: r.valid_from,
    validTo: r.valid_to,
    recordedFrom: r.recorded_from,
    recordedTo: r.recorded_to,
    sessionId: r.session_id,
    sequence: r.seq_start,
    supersedesIds: [],
    extendsIds: [],
    supportGroups,
    embedding: parsePgVectorText(r.vector_text),
    rawScore,
    rank: 0,
  }
}

interface PgIncidenceDbRow {
  namespace: string
  entity_norm: string
  entity_display: string
  fact_version_id: string
  fact_id: string
  revision: number
  relation_label: string
  endpoint_role: string
  valid_from: Date
  valid_to: Date | null
  recorded_from: Date
  recorded_to: Date | null
}

function incidenceRowToDomain(
  tenantId: string,
  r: PgIncidenceDbRow,
  retentionStatus: PgV9EntityIncidenceRow['retentionStatus'],
): PgV9EntityIncidenceRow {
  return {
    tenantId,
    namespace: r.namespace,
    entityNorm: r.entity_norm,
    entityDisplay: r.entity_display,
    factVersionId: r.fact_version_id,
    factId: r.fact_id,
    revision: r.revision,
    relationLabel: r.relation_label,
    endpointRole: r.endpoint_role === 'target' ? 'target' : 'source',
    validFrom: r.valid_from,
    validTo: r.valid_to,
    recordedFrom: r.recorded_from,
    recordedTo: r.recorded_to,
    retentionStatus,
  }
}

function finalizeRankedHits(hits: PgV9UnifiedHit[], limit: number): readonly PgV9UnifiedHit[] {
  hits.sort((a, b) => (b.rawScore - a.rawScore) || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0))
  return hits.slice(0, limit).map((hit, idx) => ({ ...hit, rank: idx + 1 }))
}

interface PgFactRawRow {
  readonly fact_id: string
  readonly revision: string | number
  readonly namespace: string
  readonly statement: string
  readonly valid_from: Date
  readonly valid_to: Date | null
  readonly recorded_from: Date
  readonly recorded_to: Date | null
  readonly source_refs: unknown
  readonly supersedes_fact_id: string | null
  readonly supersedes_fact_ids: readonly string[] | null
  readonly extends_fact_ids: readonly string[] | null
  readonly epistemic_kind?: string | undefined
  readonly epistemic_status?: string | undefined
  readonly vector_text?: string | null
  readonly raw_score?: number
}

function mapFactRowToHit(tenantId: string, row: PgFactRawRow, rawScore: number): PgV9UnifiedHit {
  const rev = parsePgInt(row.revision)
  const supersedesIds = row.supersedes_fact_ids !== null && row.supersedes_fact_ids.length > 0
    ? row.supersedes_fact_ids
    : (row.supersedes_fact_id !== null ? [row.supersedes_fact_id] : [])
  const extendsIds = row.extends_fact_ids ?? []
  return {
    nodeId: `F:${row.fact_id}:v${String(rev)}`,
    objectId: row.fact_id,
    revision: rev,
    tenantId,
    namespace: row.namespace,
    granularity: 'assertion',
    text: row.statement,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedFrom: row.recorded_from,
    recordedTo: row.recorded_to,
    ...(row.epistemic_kind === undefined ? {} : { epistemicKind: row.epistemic_kind }),
    ...(row.epistemic_status === undefined ? {} : { epistemicStatus: row.epistemic_status }),
    supersedesIds,
    extendsIds,
    supportGroups: supportGroupsFromFactRefs(row.source_refs),
    embedding: parsePgVectorText(row.vector_text),
    rawScore,
    rank: 0,
  }
}

/**
 * Verify read-gate liveness for V9 version IDs (`L1:`, `L2:`, `L3:`) inside `ReadGateRepository.linearizeRead`.
 * @param client - Active tenant transaction `PoolClient`.
 * @param tenantId - Authenticated tenant identifier.
 * @param keys - Requested V9 version IDs paired with optional expected scopes.
 * @param scopes - Authorized namespaces for the read transaction.
 * @returns Set of candidate keys proven live and authorized.
 */
export async function findLiveV9NodesInTx(
  client: PoolClient,
  tenantId: string,
  keys: readonly { readonly key: string; readonly scopeId?: string | undefined }[],
  scopes: readonly string[],
): Promise<ReadonlySet<string>> {
  const live = new Set<string>()
  if (keys.length === 0 || scopes.length === 0) return live
  const scopeSet = new Set(scopes)

  for (const entry of keys) {
    const match = /^(L1|L2|L3):(.+):v([1-9]\d*)$/u.exec(entry.key)
    if (match === null) continue
    const prefix = match[1]
    const objId = match[2]
    const rev = Number(match[3])
    if (prefix === undefined || objId === undefined || !Number.isSafeInteger(rev)) continue

    if (prefix === 'L1') {
      const res = await client.query<{ namespace: string; support_groups_json: unknown }>(
        `SELECT namespace, support_groups_json FROM memory.v9_episodes
         WHERE tenant_id = $1 AND episode_id = $2 AND retention_status = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM memory.v9_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_episode' AND vt.target_id = $2
           )`,
        [tenantId, objId],
      )
      if (await isSupportedInScopeInTx(client, tenantId, scopeSet, entry.scopeId, res.rows[0])) live.add(entry.key)
    } else if (prefix === 'L2') {
      const res = await client.query<{ namespace: string }>(
        `SELECT f.namespace FROM memory.fact_versions f
         WHERE f.tenant_id = $1 AND f.fact_id = $2 AND f.revision = $3
           AND f.retention_status = 'active' AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
           AND (f.source_refs = '[]'::jsonb OR memory.select_fact_assertion_refs($1, f.namespace, f.source_refs, f.recorded_from) <> '[]'::jsonb)
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = f.namespace) OR (t.target_type = 'fact' AND t.target_id = f.fact_id))
           )`,
        [tenantId, objId, rev],
      )
      const row = res.rows[0]
      if (row === undefined || !scopeSet.has(row.namespace)) continue
      if (entry.scopeId !== undefined && entry.scopeId !== row.namespace) continue
      live.add(entry.key)
    } else {
      const res = await client.query<{ namespace: string; support_groups_json: unknown }>(
        `SELECT namespace, support_groups_json FROM memory.v9_syntheses
         WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3 AND retention_status = 'active' AND NOT dirty
           AND NOT EXISTS (
             SELECT 1 FROM memory.v9_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_synthesis' AND vt.target_id = $2
               AND (vt.target_revision IS NULL OR vt.target_revision = $3)
           )`,
        [tenantId, objId, rev],
      )
      if (await isSupportedInScopeInTx(client, tenantId, scopeSet, entry.scopeId, res.rows[0])) live.add(entry.key)
    }
  }
  return live
}

/**
 * Propagate disjunctive-conjunctive `D_closure` deletion across PostgreSQL V9 tables inside
 * `DeletionRepository`'s active transaction.
 * @param client - Active transactional `PoolClient`.
 * @param tenantId - Tenant identifier.
 * @param scopeIds - Scopes participating in the deletion transaction.
 * @param deletedScopes - Scopes fully tombstoned.
 * @param purgedFacts - Fact IDs purged in the transaction.
 * @param epochByScope - New deletion epoch per scope.
 * @returns Purged counts for V9 episodes, incidences, syntheses, and dirtied surviving syntheses.
 */
export async function purgeV9ClosureInTx(
  client: PoolClient,
  tenantId: string,
  scopeIds: readonly string[],
  deletedScopes: readonly string[],
  purgedFacts: ReadonlySet<string>,
  epochByScope: ReadonlyMap<string, number>,
): Promise<{
  readonly v9Episodes: number
  readonly v9Incidences: number
  readonly v9Syntheses: number
  readonly v9SynthesesDirtied: number
}> {
  let v9Episodes = 0
  let v9Incidences = 0
  let v9Syntheses = 0
  let v9SynthesesDirtied = 0
  const deletedScopeSet = new Set(deletedScopes)
  const purgedFactList = [...purgedFacts]

  const incRes = await client.query(
    `UPDATE memory.memory_entity_incidences mei
     SET retention_status = 'purged', recorded_to = COALESCE(recorded_to, clock_timestamp())
     WHERE mei.tenant_id = $1 AND mei.namespace = ANY($2::text[]) AND mei.retention_status <> 'purged'
       AND (
         mei.namespace = ANY($3::text[])
         OR (cardinality($4::text[]) > 0 AND mei.fact_id = ANY($4::text[]))
         OR NOT EXISTS (
           SELECT 1 FROM memory.fact_versions f
           WHERE f.tenant_id = mei.tenant_id AND f.namespace = mei.namespace
             AND f.fact_id = mei.fact_id AND f.revision = mei.revision
             AND f.retention_status IN ('active', 'archived') AND f.epistemic_status <> 'invalidated'
         )
       )`,
    [tenantId, [...scopeIds], deletedScopes, purgedFactList],
  )
  v9Incidences = incRes.rowCount ?? 0

  const epRows = await client.query<{ episode_id: string; namespace: string; support_groups_json: unknown }>(
    `SELECT episode_id, namespace, support_groups_json
     FROM memory.v9_episodes
     WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status <> 'purged'`,
    [tenantId, [...scopeIds]],
  )
  const epTombRes = epRows.rows.length === 0
    ? { rows: [] as { target_id: string }[] }
    : await client.query<{ target_id: string }>(
      `SELECT target_id FROM memory.v9_tombstones
       WHERE tenant_id = $1 AND target_type = 'v9_episode' AND target_id = ANY($2::text[])`,
      [tenantId, epRows.rows.map(r => r.episode_id)],
    )
  const tombstonedEpisodes = new Set(epTombRes.rows.map(r => r.target_id))
  for (const row of epRows.rows) {
    const alreadyTombstoned = tombstonedEpisodes.has(row.episode_id)
    const status = await purgeSupportStatusInTx(
      client, tenantId, row, deletedScopeSet.has(row.namespace) || alreadyTombstoned,
    )
    if (!status.alive) {
      if (!alreadyTombstoned) {
        const ep = epochByScope.get(row.namespace) ?? 1
        await client.query(
          `INSERT INTO memory.v9_tombstones (tenant_id, tombstone_id, scope_id, target_type, target_id, deletion_epoch)
           VALUES ($1, $2, $3, 'v9_episode', $4, $5) ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
          [tenantId, mintId('tmb'), row.namespace, row.episode_id, ep],
        )
      }
      await client.query(
        'DELETE FROM memory.v9_episode_embeddings WHERE tenant_id = $1 AND episode_id = $2',
        [tenantId, row.episode_id],
      )
      await client.query(
        `UPDATE memory.v9_episodes
         SET narrative_text = '[PURGED]', search_text_code = '', support_groups_json = '[]'::jsonb,
             retention_status = 'purged', recorded_to = COALESCE(recorded_to, clock_timestamp())
         WHERE tenant_id = $1 AND episode_id = $2`,
        [tenantId, row.episode_id],
      )
      v9Episodes += 1
    } else if (status.changed) {
      await client.query(
        'UPDATE memory.v9_episodes SET support_groups_json = $3::jsonb WHERE tenant_id = $1 AND episode_id = $2',
        [tenantId, row.episode_id, canonicalJson(status.survivingGroups)],
      )
    }
  }

  const synRows = await client.query<{ synthesis_id: string; revision: number; namespace: string; support_groups_json: unknown }>(
    `SELECT synthesis_id, revision, namespace, support_groups_json
     FROM memory.v9_syntheses
     WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status <> 'purged'`,
    [tenantId, [...scopeIds]],
  )
  const synTombRes = synRows.rows.length === 0
    ? { rows: [] as { target_id: string; target_revision: string | null }[] }
    : await client.query<{ target_id: string; target_revision: string | null }>(
      `SELECT target_id, target_revision::text AS target_revision FROM memory.v9_tombstones
       WHERE tenant_id = $1 AND target_type = 'v9_synthesis' AND target_id = ANY($2::text[])`,
      [tenantId, [...new Set(synRows.rows.map(r => r.synthesis_id))]],
    )
  const tombstonedSyntheses = new Map<string, { allRevs: boolean; revs: Set<number> }>()
  for (const row of synTombRes.rows) {
    const entry = tombstonedSyntheses.get(row.target_id) ?? { allRevs: false, revs: new Set<number>() }
    if (row.target_revision === null) entry.allRevs = true
    else entry.revs.add(parsePgInt(row.target_revision))
    tombstonedSyntheses.set(row.target_id, entry)
  }
  for (const row of synRows.rows) {
    const tomb = tombstonedSyntheses.get(row.synthesis_id)
    const alreadyTombstoned = tomb !== undefined && (tomb.allRevs || tomb.revs.has(row.revision))
    const status = await purgeSupportStatusInTx(
      client, tenantId, row, deletedScopeSet.has(row.namespace) || alreadyTombstoned,
    )
    if (!status.alive) {
      if (!alreadyTombstoned) {
        const ep = epochByScope.get(row.namespace) ?? 1
        const targetRevision = deletedScopeSet.has(row.namespace) ? null : row.revision
        await client.query(
          `INSERT INTO memory.v9_tombstones (
             tenant_id, tombstone_id, scope_id, target_type, target_id, target_revision, deletion_epoch
           ) VALUES ($1, $2, $3, 'v9_synthesis', $4, $5, $6) ON CONFLICT (tenant_id, tombstone_id) DO NOTHING`,
          [tenantId, mintId('tmb'), row.namespace, row.synthesis_id, targetRevision, ep],
        )
      }
      await client.query(
        'DELETE FROM memory.v9_synthesis_embeddings WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3',
        [tenantId, row.synthesis_id, row.revision],
      )
      await client.query(
        `UPDATE memory.v9_syntheses
         SET summary_text = '[PURGED]', search_text_code = '', support_groups_json = '[]'::jsonb,
             dirty = true, is_latest = false, retention_status = 'purged',
             recorded_to = COALESCE(recorded_to, clock_timestamp())
         WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3`,
        [tenantId, row.synthesis_id, row.revision],
      )
      v9Syntheses += 1
    } else if (status.changed) {
      await client.query(
        'DELETE FROM memory.v9_synthesis_embeddings WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3',
        [tenantId, row.synthesis_id, row.revision],
      )
      await client.query(
        `UPDATE memory.v9_syntheses
         SET summary_text = '', search_text_code = '', support_groups_json = $4::jsonb, dirty = true
         WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3`,
        [tenantId, row.synthesis_id, row.revision, canonicalJson(status.survivingGroups)],
      )
      v9SynthesesDirtied += 1
    }
  }

  if (purgedFactList.length > 0) {
    await client.query(
      `UPDATE memory.raw_passages
       SET superseded_at = NULL, superseded_by_fact_id = NULL
       WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active'
         AND superseded_by_fact_id = ANY($3::text[])`,
      [tenantId, [...scopeIds], purgedFactList],
    )
  }

  return { v9Episodes, v9Incidences, v9Syntheses, v9SynthesesDirtied }
}

/** Move a fact's search text, vectors and entity incidences to its next revision, closing the recorded time of the old rows. */
async function copyFactProjectionsInTx(
  client: PoolClient, tenantId: string, namespace: string, factId: string, priorRevision: number, recordedAt: Date,
): Promise<void> {
  const revision = priorRevision + 1
  const params = [tenantId, namespace, factId, priorRevision, revision, recordedAt]
  await client.query(
    `INSERT INTO memory.search_documents (
       doc_id, tenant_id, scope_id, object_type, object_id, object_revision, chunk_index,
       title, search_text, search_text_code, entity_ids, status, epistemic_status,
       valid_from, valid_to, recorded_from, recorded_to, updated_at
     )
     SELECT tenant_id || ':fact:' || object_id || ':' || $5::text || ':' || chunk_index::text,
       tenant_id, scope_id, object_type, object_id, $5::bigint, chunk_index,
       title, search_text, search_text_code, entity_ids, status, epistemic_status,
       valid_from, valid_to, $6::timestamptz, NULL, clock_timestamp()
     FROM memory.search_documents
     WHERE tenant_id = $1 AND scope_id = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
    params,
  )
  await client.query(
    `INSERT INTO memory.embedding_records (
       tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index,
       namespace, dimensions, vector_1024, halfvec_2048, vector_raw,
       vector_sha256, l2_norm, chunk_text_hash, valid_from, valid_to, recorded_from, recorded_to
     )
     SELECT tenant_id, object_type, object_id, $5::bigint, embedding_space_id, chunk_index,
       namespace, dimensions, vector_1024, halfvec_2048, vector_raw,
       vector_sha256, l2_norm, chunk_text_hash, valid_from, valid_to, $6::timestamptz, NULL
     FROM memory.embedding_records
     WHERE tenant_id = $1 AND namespace = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
    params,
  )
  await client.query(
    `INSERT INTO memory.memory_entity_incidences (
       tenant_id, namespace, entity_norm, entity_display, fact_version_id, fact_id, revision,
       relation_label, endpoint_role, valid_from, valid_to, recorded_from, recorded_to, retention_status
     )
     SELECT tenant_id, namespace, entity_norm, entity_display, 'F:' || fact_id || ':v' || $5::text, fact_id, $5::integer,
       relation_label, endpoint_role, valid_from, valid_to, $6::timestamptz, NULL, retention_status
     FROM memory.memory_entity_incidences
     WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4`,
    params,
  )
  const prior = [tenantId, namespace, factId, priorRevision, recordedAt]
  for (const closing of [
    `UPDATE memory.search_documents SET recorded_to = $5::timestamptz
     WHERE tenant_id = $1 AND scope_id = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
    `UPDATE memory.embedding_records SET recorded_to = $5::timestamptz
     WHERE tenant_id = $1 AND namespace = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
    `UPDATE memory.memory_entity_incidences SET recorded_to = $5::timestamptz
     WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4`,
  ]) await client.query(closing, prior)
}

/**
 * PostgreSQL 17 repository for OrsusMem V9 Unified CLS operations.
 */
export class V9UnifiedClsRepository {
  readonly #conn: PgConnectionManager

  /**
   * Create a V9 Unified CLS repository bound to a PostgreSQL connection manager.
   * @param conn - PostgreSQL connection manager enforcing `memory_app` RLS sessions.
   */
  constructor(conn: PgConnectionManager) {
    this.#conn = conn
  }

  /**
   * Commit one V9 Phase 1-2 extraction and reconciliation window atomically in PostgreSQL.
   * @param ctx - Authenticated tenant context.
   * @param input - Episodes, reconciliation actions, embeddings, and scope epoch fence.
   * @returns Committed episodes, fact mutation IDs, incidence/supersession counts, and dirty syntheses.
   */
  async commitV9ExtractionAndReconciliation(
    ctx: TenantContext,
    input: PgV9CommitWindowInput,
  ): Promise<PgV9CommitWindowResult> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const scopes = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'update')
      const scope = scopes.find(s => s.scopeId === input.namespace)
      if (scope === undefined) {
        throw new ValidationError(`Scope "${input.namespace}" does not exist`)
      }
      if (scope.deletionEpoch !== input.expectedScopeEpoch) {
        throw new DeletionEpochConflictError(
          `Scope "${input.namespace}" deletion epoch changed (${String(input.expectedScopeEpoch)} -> ${String(scope.deletionEpoch)})`,
        )
      }
      if (input.expectedAclVersion !== undefined && scope.aclVersion !== input.expectedAclVersion) {
        throw new DeletionEpochConflictError(`Scope "${input.namespace}" ACL version changed`)
      }

      const deadRes = await client.query<{ target_id: string }>(
        `SELECT target_id FROM memory.tombstones
         WHERE tenant_id = $1 AND (
           (target_type = 'scope' AND scope_id = $2)
           OR (target_type = 'observation' AND target_id = ANY($3::text[]))
         ) LIMIT 1`,
        [ctx.tenantId, input.namespace, [...input.sourceObservationIds]],
      )
      if (deadRes.rows.length > 0) {
        throw new DeletionEpochConflictError('A source observation or scope was tombstoned before commit')
      }
      if (input.sourceObservationIds.length > 0) {
        // Lock Order Step 2: lock matching segment jobs sorted by job_id ASC until COMMIT so concurrent cancel cannot slip in.
        const cancelledKeys = input.sourceObservationIds.map(id => `retain:${id}`)
        const cancelledRes = await client.query<{ status: string }>(
          `SELECT status FROM memory.jobs
           WHERE tenant_id = $1 AND scope_id = $2 AND job_type = 'segment'
             AND idempotency_key = ANY($3::text[])
           ORDER BY job_id ASC
           FOR UPDATE`,
          [ctx.tenantId, input.namespace, cancelledKeys],
        )
        if (cancelledRes.rows.some(r => r.status === 'cancelled')) {
          throw new DeletionEpochConflictError('A source observation Retain job was cancelled before commit')
        }
      }

      if (input.checkpointCompletion !== undefined) {
        // Lock Order Step 3: session advisory lock before reading checkpoint so concurrent completions serialize.
        await lockAdvisoryKeys(client, 'session', [
          JSON.stringify([ctx.tenantId, input.namespace, input.checkpointCompletion.sessionId]),
        ])
        const previous = await readRetainCheckpoint(
          client,
          ctx.tenantId,
          input.namespace,
          input.checkpointCompletion.sessionId,
        )
        if (previous !== null
          && previous.completed_memcell_ids !== null
          && input.checkpointCompletion.seqStart <= previous.seq_end) {
          throw new ConflictError('Retain window was already completed by another writer', {
            sessionId: input.checkpointCompletion.sessionId,
            seqStart: previous.seq_start,
            seqEnd: previous.seq_end,
          })
        }
      }

      const emptyMaxSourceRows: readonly { readonly max_rec: Date | null }[] = []
      const maxSourceTimeRes = input.sourceObservationIds.length === 0
        ? { rows: emptyMaxSourceRows }
        : await client.query<{ max_rec: Date | null }>(
          `SELECT max(received_at) AS max_rec FROM memory.observations
           WHERE tenant_id = $1 AND namespace = $2 AND observation_id = ANY($3::text[])`,
          [ctx.tenantId, input.namespace, [...input.sourceObservationIds]],
        )
      const nowDate = toUtcDate(input.nowIso, 'nowIso')
      const maxSourceDate = maxSourceTimeRes.rows[0]?.max_rec ?? null
      const recordedDate = maxSourceDate !== null && maxSourceDate.getTime() > nowDate.getTime()
        ? maxSourceDate
        : nowDate
      const recordedIso = recordedDate.toISOString()

      const allObsIds = [...new Set([
        ...input.sourceObservationIds,
        ...input.actions.flatMap(action =>
          action.kind === 'INVALIDATE'
            ? action.closureSourceRefs.map(r => r.observationId)
            : action.sourceRefs.map(r => r.observationId)),
      ])]
      const emptyObsMetaRows: readonly { readonly observation_id: string; readonly orig_id: string; readonly fam_id: string }[] = []
      const obsMetaRes = allObsIds.length === 0
        ? { rows: emptyObsMetaRows }
        : await client.query<{ observation_id: string; orig_id: string; fam_id: string }>(
          `SELECT observation_id,
                  COALESCE(metadata->>'original_source_id', observation_id) AS orig_id,
                  COALESCE(metadata->>'evidence_family_id', observation_id) AS fam_id
           FROM memory.observations
           WHERE tenant_id = $1 AND namespace = $2 AND observation_id = ANY($3::text[])`,
          [ctx.tenantId, input.namespace, allObsIds],
        )
      const obsMetaById = new Map(obsMetaRes.rows.map(r => [r.observation_id, r]))
      const normalizeSourceRefs = (refs: readonly PgV9SourceRef[]): readonly PgV9SourceRef[] =>
        refs.map((ref) => {
          const meta = obsMetaById.get(ref.observationId)
          return {
            ...ref,
            originalSourceId: meta?.orig_id ?? ref.observationId,
            evidenceFamilyId: meta?.fam_id ?? ref.observationId,
          }
        })

      const spaceId = input.embeddingSpaceId ?? null
      const modelFingerprint = input.modelFingerprint ?? 'v9-unified-cls'
      const episodes: PgV9EpisodeRow[] = []
      const affectedSourceIds = new Set<string>(input.sourceObservationIds)

      for (const ep of input.episodes) {
        const contentSha = sha256Hex(`${input.namespace}:${ep.sessionId}:${String(ep.seqStart)}:${String(ep.seqEnd)}:${ep.narrativeText}`)
        const docId = `${ctx.tenantId}:L1:${ep.episodeId}`
        const codeText = extractCodeTokens(ep.narrativeText)
        await client.query(
          `INSERT INTO memory.v9_episodes (
             doc_id, episode_id, tenant_id, namespace, session_id, seq_start, seq_end,
             valid_from, valid_to, recorded_from, recorded_to, narrative_text, search_text_code,
             support_groups_json, community_key, retention_status, content_sha256
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10::timestamptz, NULL, $11, $12, $13::jsonb, $14, 'active', $15)
           ON CONFLICT (tenant_id, episode_id)
           DO UPDATE SET
             narrative_text = EXCLUDED.narrative_text,
             search_text_code = EXCLUDED.search_text_code,
             support_groups_json = EXCLUDED.support_groups_json,
             valid_from = EXCLUDED.valid_from,
             valid_to = EXCLUDED.valid_to,
             community_key = EXCLUDED.community_key,
             content_sha256 = EXCLUDED.content_sha256`,
          [
            docId,
            ep.episodeId,
            ctx.tenantId,
            input.namespace,
            ep.sessionId,
            ep.seqStart,
            ep.seqEnd,
            ep.validFrom,
            ep.validTo,
            recordedIso,
            ep.narrativeText,
            codeText,
            canonicalJson(ep.supportGroups),
            ep.communityKey ?? null,
            contentSha,
          ],
        )
        if (spaceId !== null && ep.embeddingVector !== undefined && ep.embeddingVector.length > 0) {
          const norm = computeVectorL2Norm(ep.embeddingVector)
          await assertSpaceDimInTx(client, ctx.tenantId, spaceId, ep.embeddingVector.length)
          const lit = formatPgVectorLiteral(ep.embeddingVector)
          const digest = sha256Hex(`${spaceId}:${ep.episodeId}:${ep.embeddingVector.join(',')}`)
          await client.query(
            `INSERT INTO memory.v9_episode_embeddings (
               tenant_id, episode_id, embedding_space_id, namespace, model_fingerprint,
               dimensions, vector_1024, vector_raw, l2_norm, vector_sha256, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 = 1024 THEN $7::vector(1024) ELSE NULL END, $7::vector, $8, $9, $10::timestamptz)
             ON CONFLICT (tenant_id, episode_id, embedding_space_id)
             DO UPDATE SET
               model_fingerprint = EXCLUDED.model_fingerprint,
               dimensions = EXCLUDED.dimensions,
               vector_1024 = EXCLUDED.vector_1024,
               vector_raw = EXCLUDED.vector_raw,
               l2_norm = EXCLUDED.l2_norm,
               vector_sha256 = EXCLUDED.vector_sha256,
               created_at = EXCLUDED.created_at`,
            [
              ctx.tenantId,
              ep.episodeId,
              spaceId,
              input.namespace,
              modelFingerprint,
              ep.embeddingVector.length,
              lit,
              norm,
              digest,
              recordedIso,
            ],
          )
        }
        episodes.push({
          episodeId: ep.episodeId,
          tenantId: ctx.tenantId,
          namespace: input.namespace,
          sessionId: ep.sessionId,
          seqStart: ep.seqStart,
          seqEnd: ep.seqEnd,
          validFrom: toUtcDate(ep.validFrom, 'ep.validFrom'),
          validTo: ep.validTo === null ? null : toUtcDate(ep.validTo, 'ep.validTo'),
          recordedFrom: recordedDate,
          recordedTo: null,
          narrativeText: ep.narrativeText,
          supportGroups: ep.supportGroups,
          communityKey: ep.communityKey ?? null,
          retentionStatus: 'active',
          contentSha256: contentSha,
        })
      }

      const addedFactIds: string[] = []
      const updatedFactIds: string[] = []
      const extendedFactIds: string[] = []
      const invalidatedFactIds: string[] = []
      const noopFactIds: string[] = []
      let incidencesCreated = 0
      let incidencesClosed = 0
      let passagesSuperseded = 0

      const incrementPassages = async (refs: readonly PgV9SourceRef[]): Promise<void> => {
        const pids = [...new Set(refs.flatMap(r => (r.passageId === undefined ? [] : [r.passageId])))]
        if (pids.length === 0) return
        await client.query(
          `UPDATE memory.raw_passages
           SET active_claim_ref_count = active_claim_ref_count + 1,
               superseded_at = NULL,
               superseded_by_fact_id = NULL
           WHERE tenant_id = $1 AND namespace = $2 AND passage_id = ANY($3::text[]) AND retention_status = 'active'`,
          [ctx.tenantId, input.namespace, pids],
        )
      }

      const decrementPassages = async (
        oldRefs: readonly PgV9SourceRef[],
        retainedPassageIds: ReadonlySet<string>,
        effectiveAtIso: string,
        supersededByFactId: string,
      ): Promise<void> => {
        passagesSuperseded += await supersedeReleasedPassagesInTx(client, ctx.tenantId, input.namespace,
          oldRefs.flatMap(r => (r.passageId === undefined ? [] : [r.passageId])),
          retainedPassageIds, effectiveAtIso, supersededByFactId)
      }

      const insertFact = async (params: {
        readonly factId: string
        readonly statement: string
        readonly validFromIso: string
        readonly validToIso: string | null
        readonly relations: readonly PgV9RelationTriple[]
        readonly sourceRefs: readonly PgV9SourceRef[]
        readonly supersedesIds: readonly string[]
        readonly extendsIds: readonly string[]
        readonly embeddingVector?: readonly number[] | undefined
        /** Slot of the facts this one disagrees with or replaces. */
        readonly targetSlot?: string | undefined
        /** Current facts this one was recorded as contradicting; it is then stored as disputed until a person decides. */
        readonly contradicts?: readonly string[]
        readonly pinned?: boolean
      }): Promise<void> => {
        const validFromMs = Date.parse(params.validFromIso)
        const normalizedValidToIso = params.validToIso === null
          ? null
          : (() => {
            const toMs = Date.parse(params.validToIso)
            if (!Number.isFinite(toMs)) return null
            return toMs > validFromMs ? params.validToIso : new Date(validFromMs + 1).toISOString()
          })()
        const groupedRefs = groupPgSourceRefs(normalizeSourceRefs(params.sourceRefs))
        const primary = params.relations[0]
        const subjectId = primary !== undefined && primary.source.trim().length > 0 ? primary.source.trim() : 'context'
        const predicate = primary !== undefined && primary.relation.trim().length > 0 ? primary.relation.trim() : 'asserts'
        const slotKey = params.targetSlot
          ?? sha256Hex(`${input.namespace}:${normalizeEntityKey(subjectId)}:${normalizeEntityKey(predicate)}:${params.factId}`)
        const cardinality = params.targetSlot === undefined ? 'multiple' : 'single'
        const epistemicStatus = params.targetSlot === undefined || params.contradicts === undefined ? 'supported' : 'disputed'
        const propKey = sha256Hex(`${input.namespace}:${params.statement.trim()}:${params.validFromIso}`)
        const contentHash = sha256Hex(`${params.factId}:${params.statement}:${params.validFromIso}`)
        await registerMemoryObjectVersion(client, {
          tenantId: ctx.tenantId,
          objectType: 'fact',
          objectId: params.factId,
          objectRevision: 1,
          scopeId: input.namespace,
          contentHash,
          retentionStatus: 'active',
        })
        await client.query(
          `INSERT INTO memory.fact_versions (
             tenant_id, namespace, fact_id, revision, slot_key, proposition_key, cardinality,
             subject_id, predicate, value, qualifiers, polarity, modality, category,
             epistemic_kind, epistemic_status, retention_status, statement,
             valid_from, valid_to, time_precision, time_basis, recorded_from, recorded_to,
             source_refs, confidence, confidence_kind, supersedes_fact_id,
             supersedes_fact_ids, extends_fact_ids, relation_to_prior, relation_kind,
             mandatory_constraint, model_run_id, is_latest, memory_kind
           ) VALUES (
             $1, $2, $3, 1, $4, $5, $19,
             $6, $7, to_jsonb($8::text), $21::jsonb, 'positive', 'asserted', 'assertion',
             'reported_fact', $20, 'active', $8,
             $9::timestamptz, $10::timestamptz, 'instant', 'utc', $11::timestamptz, NULL,
             $12::jsonb, NULL, 'not_calibrated', $13,
             $14::text[], $15::text[], $16, $17,
             $22, $18, true, 'fact'
           )
           ON CONFLICT (tenant_id, fact_id, revision) DO NOTHING`,
          [
            ctx.tenantId,
            input.namespace,
            params.factId,
            slotKey,
            propKey,
            subjectId,
            predicate,
            params.statement,
            params.validFromIso,
            normalizedValidToIso,
            recordedIso,
            canonicalJson(groupedRefs),
            params.supersedesIds[0] ?? null,
            params.supersedesIds,
            params.extendsIds,
            params.supersedesIds.length > 0 ? 'temporally_supersedes' : (params.extendsIds.length > 0 ? 'refines' : null),
            params.supersedesIds.length > 0 ? 'updates' : (params.extendsIds.length > 0 ? 'extends' : null),
            input.modelRunId ?? null,
            cardinality,
            epistemicStatus,
            canonicalJson(params.contradicts === undefined ? {} : { [CONTRADICTS_QUALIFIER]: params.contradicts }),
            params.pinned === true,
          ],
        )

        const docId = `${ctx.tenantId}:fact:${params.factId}:1:0`
        const searchText = `${subjectId} ${predicate} ${params.statement}`
        await client.query(
          `INSERT INTO memory.search_documents (
             doc_id, tenant_id, scope_id, object_type, object_id, object_revision, chunk_index,
             title, search_text, search_text_code, entity_ids, status, epistemic_status,
             valid_from, valid_to, recorded_from, recorded_to, updated_at
           ) VALUES ($1, $2, $3, 'fact', $4, 1, 0, $5, $6, $7, $8::text[], 'active', $12, $9::timestamptz, $10::timestamptz, $11::timestamptz, NULL, clock_timestamp())
           ON CONFLICT (doc_id)
           DO UPDATE SET
             title = EXCLUDED.title,
             search_text = EXCLUDED.search_text,
             search_text_code = EXCLUDED.search_text_code,
             entity_ids = EXCLUDED.entity_ids,
             status = EXCLUDED.status,
             epistemic_status = EXCLUDED.epistemic_status,
             valid_from = EXCLUDED.valid_from,
             valid_to = EXCLUDED.valid_to,
             updated_at = clock_timestamp()`,
          [
            docId,
            ctx.tenantId,
            input.namespace,
            params.factId,
            subjectId,
            searchText,
            extractCodeTokens(searchText),
            [
              ...new Set(
                params.relations
                  .flatMap(t => [normalizeEntityKey(t.source), normalizeEntityKey(t.target)])
                  .filter(s => s.length > 0),
              ),
            ],
            params.validFromIso,
            normalizedValidToIso,
            recordedIso,
            epistemicStatus,
          ],
        )

        if (spaceId !== null && params.embeddingVector !== undefined && params.embeddingVector.length > 0) {
          const norm = computeVectorL2Norm(params.embeddingVector)
          await assertSpaceDimInTx(client, ctx.tenantId, spaceId, params.embeddingVector.length)
          const lit = formatPgVectorLiteral(params.embeddingVector)
          const digest = sha256Hex(`${spaceId}:${params.factId}:1:${params.embeddingVector.join(',')}`)
          const chunkTextHash = sha256Hex(params.statement)
          await client.query(
            `INSERT INTO memory.embedding_records (
               tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index,
               namespace, dimensions, vector_1024, halfvec_2048, vector_raw,
               vector_sha256, l2_norm, chunk_text_hash, valid_from, valid_to, recorded_from, recorded_to
             ) VALUES (
               $1, 'fact', $2, 1, $3, 0,
               $4, $5,
               CASE WHEN $5 = 1024 THEN $6::vector(1024) ELSE NULL END,
               CASE WHEN $5 = 2048 THEN $6::halfvec(2048) ELSE NULL END,
               CASE WHEN $5 NOT IN (1024, 2048) THEN $6::vector ELSE NULL END,
               $7, $8, $9, $10::timestamptz, $11::timestamptz, $12::timestamptz, NULL
             )
             ON CONFLICT (tenant_id, object_type, object_id, object_revision, embedding_space_id, chunk_index)
             DO UPDATE SET
               dimensions = EXCLUDED.dimensions,
               vector_1024 = EXCLUDED.vector_1024,
               halfvec_2048 = EXCLUDED.halfvec_2048,
               vector_raw = EXCLUDED.vector_raw,
               vector_sha256 = EXCLUDED.vector_sha256,
               l2_norm = EXCLUDED.l2_norm,
               chunk_text_hash = EXCLUDED.chunk_text_hash,
               valid_from = EXCLUDED.valid_from,
               valid_to = EXCLUDED.valid_to`,
            [
              ctx.tenantId,
              params.factId,
              spaceId,
              input.namespace,
              params.embeddingVector.length,
              lit,
              digest,
              norm,
              chunkTextHash,
              params.validFromIso,
              normalizedValidToIso,
              recordedIso,
            ],
          )
        }

        for (const ref of groupedRefs) {
          affectedSourceIds.add(ref.observationId)
          if (ref.passageId !== undefined) affectedSourceIds.add(ref.passageId)
          await client.query(
            `INSERT INTO memory.evidence_edges (
               tenant_id, edge_id, scope_id, parent_type, parent_id, parent_revision,
               child_type, child_id, child_revision, relation, original_source_id, evidence_family_id, source_offsets
             ) VALUES ($1, $2, $3, 'observation', $4, 1, 'fact', $5, 1, 'supports', $6, $7, $8::jsonb)
             ON CONFLICT (tenant_id, parent_type, parent_id, parent_revision, child_type, child_id, child_revision, relation) DO NOTHING`,
            [
              ctx.tenantId,
              mintId('edge'),
              input.namespace,
              ref.observationId,
              params.factId,
              ref.originalSourceId ?? ref.observationId,
              ref.evidenceFamilyId ?? ref.observationId,
              canonicalJson(ref),
            ],
          )
        }

        const factVersionId = `F:${params.factId}:v1`
        const seenInc = new Set<string>()
        for (const triple of params.relations) {
          const endpoints: readonly (readonly [string, 'source' | 'target'])[] = [
            [triple.source, 'source'],
            [triple.target, 'target'],
          ]
          const rel = triple.relation.trim().length > 0 ? triple.relation.trim() : 'related_to'
          for (const [display, role] of endpoints) {
            const norm = normalizeEntityKey(display)
            if (norm.length === 0) continue
            const key = `${norm}\0${rel}\0${role}`
            if (seenInc.has(key)) continue
            seenInc.add(key)
            await client.query(
              `INSERT INTO memory.memory_entity_incidences (
                 tenant_id, namespace, entity_norm, entity_display, fact_version_id, fact_id, revision,
                 relation_label, endpoint_role, valid_from, valid_to, recorded_from, recorded_to, retention_status
               ) VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9::timestamptz, $10::timestamptz, $11::timestamptz, NULL, 'active')
               ON CONFLICT (tenant_id, namespace, entity_norm, fact_version_id, relation_label, endpoint_role) DO NOTHING`,
              [
                ctx.tenantId,
                input.namespace,
                norm,
                display.trim(),
                factVersionId,
                params.factId,
                rel,
                role,
                params.validFromIso,
                normalizedValidToIso,
                recordedIso,
              ],
            )
            incidencesCreated += 1
          }
        }
        await incrementPassages(groupedRefs)
      }

      const closeTargets = async (
        targetIds: readonly string[],
        basisIso: string,
        retainedPassages: ReadonlySet<string>,
        supersededById: string,
        status: 'invalidated' | 'superseded',
        lostTo?: string,
      ): Promise<{ readonly closedIds: readonly string[]; readonly effectiveIso: string }> => {
        if (targetIds.length === 0) return { closedIds: [], effectiveIso: basisIso }
        const res = await client.query<{ fact_id: string; revision: string | number; valid_from: Date; source_refs: unknown }>(
          `SELECT fact_id, revision, valid_from, source_refs FROM memory.fact_versions
           WHERE tenant_id = $1 AND namespace = $2 AND fact_id = ANY($3::text[])
             AND retention_status = 'active' AND recorded_to IS NULL
           ORDER BY array_position($3::text[], fact_id)`,
          [ctx.tenantId, input.namespace, [...targetIds]],
        )
        if (res.rows.length === 0) return { closedIds: [], effectiveIso: basisIso }
        let effectiveMs = Date.parse(basisIso)
        if (!Number.isFinite(effectiveMs)) effectiveMs = Date.parse(recordedIso)
        for (const r of res.rows) {
          const minCloseMs = r.valid_from.getTime() + 1
          if (minCloseMs > effectiveMs) effectiveMs = minCloseMs
        }
        const effectiveIso = new Date(effectiveMs).toISOString()
        const closedIds: string[] = []
        for (const row of res.rows) {
          const rev = parsePgInt(row.revision)
          await client.query(
            `UPDATE memory.fact_versions
             SET valid_to = $5::timestamptz, epistemic_status = $6, is_latest = false, qualifiers = qualifiers || $7::jsonb
             WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4`,
            [ctx.tenantId, input.namespace, row.fact_id, rev, effectiveIso, status,
              canonicalJson(lostTo === undefined ? {} : { [LOST_TO_QUALIFIER]: lostTo })],
          )
          await client.query(
            `UPDATE memory.search_documents
             SET valid_to = $5::timestamptz, epistemic_status = $6, updated_at = clock_timestamp()
             WHERE tenant_id = $1 AND scope_id = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
            [ctx.tenantId, input.namespace, row.fact_id, rev, effectiveIso, status],
          )
          await client.query(
            `UPDATE memory.embedding_records
             SET valid_to = $5::timestamptz
             WHERE tenant_id = $1 AND namespace = $2 AND object_type = 'fact' AND object_id = $3 AND object_revision = $4`,
            [ctx.tenantId, input.namespace, row.fact_id, rev, effectiveIso],
          )
          const incRes = await client.query(
            `UPDATE memory.memory_entity_incidences
             SET valid_to = $5::timestamptz
             WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND revision = $4 AND valid_to IS NULL`,
            [ctx.tenantId, input.namespace, row.fact_id, rev, effectiveIso],
          )
          incidencesClosed += incRes.rowCount ?? 0
          const oldRefs: PgV9SourceRef[] = Array.isArray(row.source_refs)
            ? row.source_refs.flatMap((item) => {
              const parsed = parsePgSourceRef(item)
              return parsed === undefined ? [] : [parsed]
            })
            : []
          for (const ref of oldRefs) {
            affectedSourceIds.add(ref.observationId)
            if (ref.passageId !== undefined) affectedSourceIds.add(ref.passageId)
          }
          await decrementPassages(oldRefs, retainedPassages, effectiveIso, supersededById)
          closedIds.push(row.fact_id)
        }
        return { closedIds, effectiveIso }
      }

      for (const action of input.actions) {
        switch (action.kind) {
          case 'ADD': {
            await insertFact({
              factId: action.factId,
              statement: action.statement,
              validFromIso: action.validFrom,
              validToIso: action.validTo,
              relations: action.relations,
              sourceRefs: action.sourceRefs,
              supersedesIds: [],
              extendsIds: [],
              embeddingVector: action.embeddingVector,
            })
            addedFactIds.push(action.factId)
            break
          }
          case 'UPDATE': {
            const targets = await client.query<{
              fact_id: string
              slot_key: string
              source_refs: unknown
              pinned: boolean
              is_current: boolean
            }>(
              `SELECT f.fact_id, f.slot_key, f.source_refs, COALESCE(c.pinned, f.mandatory_constraint) AS pinned,
                      f.valid_to IS NULL AND f.epistemic_status NOT IN ('superseded', 'invalidated') AS is_current
               FROM memory.fact_versions f
               LEFT JOIN memory.fact_controls c
                 ON c.tenant_id = f.tenant_id AND c.scope_id = f.namespace AND c.fact_id = f.fact_id
               WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.fact_id = ANY($3::text[])
                 AND f.retention_status = 'active' AND f.recorded_to IS NULL
               ORDER BY array_position($3::text[], f.fact_id)`,
              [ctx.tenantId, input.namespace, [...action.targetFactIds]],
            )
            // A target that ended in the meantime, such as one a person decided about, is not replaced: they are asked.
            const replaces = action.replacesTargets === true && targets.rows.every(row => row.is_current)
            const slot = targets.rows[0]?.slot_key
            // A value from another slot does not compete with the first target, only with the new claim.
            const joinSlot = async (): Promise<void> => {
              if (targets.rows.length < 2) return
              await client.query(
                `UPDATE memory.fact_versions SET slot_key = $4,
                   cardinality = CASE WHEN epistemic_status = 'supported' THEN 'multiple' ELSE cardinality END
                 WHERE tenant_id = $1 AND namespace = $2 AND fact_id = ANY($3::text[]) AND slot_key <> $4
                   AND retention_status = 'active' AND recorded_to IS NULL`,
                [ctx.tenantId, input.namespace, targets.rows.map(row => row.fact_id), slot],
              )
            }
            const claim = {
              factId: action.factId,
              statement: action.statement,
              validToIso: action.validTo,
              relations: action.relations,
              sourceRefs: action.sourceRefs,
              extendsIds: [],
              embeddingVector: action.embeddingVector,
              targetSlot: slot,
            }
            updatedFactIds.push(action.factId)
            if (replaces) {
              const { closedIds, effectiveIso } = await closeTargets(
                targets.rows.map(row => row.fact_id),
                action.validFrom,
                new Set(action.sourceRefs.flatMap(ref => ref.passageId ?? [])),
                action.factId,
                'superseded',
                action.statement,
              )
              await joinSlot()
              await insertFact({
                ...claim, validFromIso: effectiveIso, supersedesIds: closedIds, pinned: targets.rows.some(row => row.pinned),
              })
              for (const row of targets.rows) {
                await retireDecidedPassagesInTx(client, ctx.tenantId, input.namespace, row.source_refs, row.fact_id, effectiveIso)
              }
              break
            }
            // The new claim disagrees with its targets. Both stay, in one slot, until a person decides.
            await joinSlot()
            await insertFact({
              ...claim, validFromIso: action.validFrom, supersedesIds: [], contradicts: targets.rows.map(row => row.fact_id),
            })
            break
          }
          case 'EXTEND': {
            await insertFact({
              factId: action.factId,
              statement: action.statement,
              validFromIso: action.validFrom,
              validToIso: action.validTo,
              relations: action.relations,
              sourceRefs: action.sourceRefs,
              supersedesIds: [],
              extendsIds: [action.targetFactId],
              embeddingVector: action.embeddingVector,
            })
            extendedFactIds.push(action.factId)
            break
          }
          case 'INVALIDATE': {
            const { closedIds } = await closeTargets(
              action.targetFactIds,
              action.effectiveAt,
              new Set<string>(),
              action.targetFactIds[0] ?? 'invalidated',
              'invalidated',
            )
            invalidatedFactIds.push(...closedIds)
            break
          }
          case 'NOOP': {
            const existingRes = await client.query<{
              revision: string | number
              source_refs: unknown
              recorded_from: Date
              statement: string
              retention_status: 'active'
              is_latest: boolean
              model_run_id: string | null
            }>(
              `SELECT revision, source_refs, recorded_from, statement, retention_status, is_latest, model_run_id
               FROM memory.fact_versions
               WHERE tenant_id = $1 AND namespace = $2 AND fact_id = $3 AND retention_status = 'active' AND recorded_to IS NULL
               ORDER BY revision DESC LIMIT 1`,
              [ctx.tenantId, input.namespace, action.targetFactId],
            )
            const target = existingRes.rows[0]
            if (target === undefined) break
            const existingRefs: PgV9SourceRef[] = Array.isArray(target.source_refs)
              ? target.source_refs.flatMap((item) => {
                const parsed = parsePgSourceRef(item)
                return parsed === undefined ? [] : [parsed]
              })
              : []
            const existingPassages = new Set(existingRefs.flatMap(r => (r.passageId === undefined ? [] : [r.passageId])))
            const addedGrouped = groupPgSourceRefs(normalizeSourceRefs(action.sourceRefs))
            const merged = mergePgSourceRefs(existingRefs, addedGrouped)
            noopFactIds.push(action.targetFactId)
            // A repeated claim whose sources add nothing leaves the fact as it is.
            if (canonicalJson(merged) === canonicalJson(existingRefs)) break
            // A later revision, because a revision cannot cite a source received after it was recorded.
            const priorRevision = parsePgInt(target.revision)
            const rev = priorRevision + 1
            const recordedAt = new Date(Math.max(Date.parse(recordedIso), target.recorded_from.getTime() + 1))
            await insertFactEvidenceRevisionInTx(client, {
              tenantId: ctx.tenantId, namespace: input.namespace, factId: action.targetFactId, priorRevision, recordedAt,
              statement: target.statement, retentionStatus: target.retention_status, isLatest: target.is_latest,
              sourceRefs: canonicalJson(merged), modelRunId: target.model_run_id,
            })
            await copyFactProjectionsInTx(client, ctx.tenantId, input.namespace, action.targetFactId, priorRevision, recordedAt)
            const newlyAdded = addedGrouped.filter(r => r.passageId !== undefined && !existingPassages.has(r.passageId))
            await incrementPassages(newlyAdded)
            for (const ref of addedGrouped) {
              await client.query(
                `INSERT INTO memory.evidence_edges (
                   tenant_id, edge_id, scope_id, parent_type, parent_id, parent_revision,
                   child_type, child_id, child_revision, relation, original_source_id, evidence_family_id, source_offsets
                 ) VALUES ($1, $2, $3, 'observation', $4, 1, 'fact', $5, $6, 'supports', $7, $8, $9::jsonb)
                 ON CONFLICT (tenant_id, parent_type, parent_id, parent_revision, child_type, child_id, child_revision, relation) DO NOTHING`,
                [
                  ctx.tenantId,
                  mintId('edge'),
                  input.namespace,
                  ref.observationId,
                  action.targetFactId,
                  rev,
                  ref.originalSourceId ?? ref.observationId,
                  ref.evidenceFamilyId ?? ref.observationId,
                  canonicalJson(ref),
                ],
              )
            }
            break
          }
        }
      }

      let synthesesMarkedDirty = 0
      const hasMutations = episodes.length > 0 || addedFactIds.length > 0 || updatedFactIds.length > 0
        || extendedFactIds.length > 0 || invalidatedFactIds.length > 0
      if (hasMutations) {
        const synRows = await client.query<{ synthesis_id: string; revision: number; community_key: string; support_groups_json: unknown }>(
          `SELECT synthesis_id, revision, community_key, support_groups_json
           FROM memory.v9_syntheses
           WHERE tenant_id = $1 AND namespace = $2 AND retention_status = 'active' AND is_latest AND NOT dirty`,
          [ctx.tenantId, input.namespace],
        )
        for (const row of synRows.rows) {
          let hit = row.community_key === 'scope_rolling_summary'
          if (!hit && affectedSourceIds.size > 0) {
            const groups = parsePgSupportGroups(row.support_groups_json)
            hit = groups.some(g => g.some(r =>
              affectedSourceIds.has(r.observationId) || (r.passageId !== undefined && affectedSourceIds.has(r.passageId))))
          }
          if (hit) {
            await client.query(
              'UPDATE memory.v9_syntheses SET dirty = true WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3',
              [ctx.tenantId, row.synthesis_id, row.revision],
            )
            synthesesMarkedDirty += 1
          }
        }
        await appendNamespaceChangeLog(client, {
          tenantId: ctx.tenantId,
          scopeId: input.namespace,
          eventType: 'v9_window_committed',
          objectType: 'fact',
          objectId: addedFactIds[0] ?? updatedFactIds[0] ?? episodes[0]?.episodeId ?? mintId('v9w'),
          objectRevision: 1,
          payload: {
            episodes: episodes.length,
            added: addedFactIds.length,
            updated: updatedFactIds.length,
            extended: extendedFactIds.length,
            invalidated: invalidatedFactIds.length,
          },
        })
      }

      const completedCheckpoint = input.checkpointCompletion === undefined
        ? undefined
        : await saveRetainCheckpointInTx(
          client,
          ctx.tenantId,
          {
            tenant_id: ctx.tenantId,
            namespace: input.namespace,
            session_id: input.checkpointCompletion.sessionId,
            seq_start: input.checkpointCompletion.seqStart,
            seq_end: input.checkpointCompletion.seqEnd,
            passage_target_tokens: input.checkpointCompletion.passageTargetTokens,
            passage_max_tokens: input.checkpointCompletion.passageMaxTokens,
            completed_memcell_ids: episodes.map(ep => ep.episodeId),
            completed_source_receipt: input.checkpointCompletion.sourceReceipt,
            ...(input.checkpointCompletion.unresolvedTransitionCount === undefined
              ? {}
              : { unresolved_transition_count: input.checkpointCompletion.unresolvedTransitionCount }),
            ...(input.checkpointCompletion.windowUnresolvedTransitionCount === undefined
              ? {}
              : { window_unresolved_transition_count: input.checkpointCompletion.windowUnresolvedTransitionCount }),
          },
          input.expectedScopeEpoch,
          input.sourceObservationIds,
          input.expectedAclVersion,
          { skipScopeLock: true, reservationToken: input.checkpointCompletion.reservationToken },
        )

      return {
        episodes,
        addedFactIds,
        updatedFactIds,
        extendedFactIds,
        invalidatedFactIds,
        noopFactIds,
        incidencesCreated,
        incidencesClosed,
        passagesSuperseded,
        synthesesMarkedDirty,
        ...(completedCheckpoint?.completed_source_summary === undefined
          ? {}
          : { completedSourceSummary: completedCheckpoint.completed_source_summary }),
      }
    })
  }

  /**
   * Execute space-isolated pgvector dense search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param ctx - Authenticated tenant context.
   * @param input - Query vector, space ID, scopes, temporal window, cutoff, and limit.
   * @returns Ranked homogeneous multi-scale hits.
   */
  async searchUnifiedDense(
    ctx: TenantContext,
    input: PgV9UnifiedSearchBounds & {
      readonly queryVector: readonly number[]
      readonly embeddingSpaceId: string
    },
  ): Promise<readonly PgV9UnifiedHit[]> {
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
    const excluded = new Set(input.excludeNodeIds ?? [])
    const dim = input.queryVector.length
    const vecLit = formatPgVectorLiteral(input.queryVector)
    const recCut = toUtcDate(input.recordedCutoffIso, 'recordedCutoffIso')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      await assertSpaceDimInTx(client, ctx.tenantId, input.embeddingSpaceId, dim)
      const hits: PgV9UnifiedHit[] = []

      if (granularities.has('source_unit')) {
        const res = await client.query<PgPassageHitDbRow & { readonly score: number }>(
          `SELECT rp.passage_id, rp.namespace, rp.observation_id, rp.session_id, rp.sequence,
                  rp.start_code_point, rp.end_code_point, rp.speaker_id, rp.epistemic_role,
                  rp.event_time, rp.recorded_at, rp.superseded_at, rp.superseded_by_fact_id, rp.text,
                  o.content_sha256, o.canonical_content_sha256,
                  o.metadata->>'original_source_id' AS original_source_id,
                  o.metadata->>'evidence_family_id' AS evidence_family_id,
                  COALESCE(pe.vector_1024::text, pe.halfvec_2048::text, pe.vector_raw::text) AS vector_text,
                  (1.0 - (COALESCE(pe.vector_1024::vector, pe.halfvec_2048::vector, pe.vector_raw) <=> $4::vector))::double precision AS score
           FROM memory.passage_embeddings pe
           JOIN memory.raw_passages rp ON rp.tenant_id = pe.tenant_id AND rp.namespace = pe.namespace AND rp.passage_id = pe.passage_id
           JOIN memory.observations o ON o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace AND o.observation_id = rp.observation_id
           WHERE pe.tenant_id = $1 AND pe.embedding_space_id = $2 AND pe.namespace = ANY($3::text[])
             AND pe.dimensions = $5 AND rp.source_atom AND rp.retention_status = 'active'
             AND o.retention_status = 'active' AND o.parent_observation_id IS NULL
             AND rp.recorded_at <= $6::timestamptz
             AND ($7::timestamptz IS NULL OR COALESCE(rp.event_time, rp.recorded_at) <= $7::timestamptz)
             AND ($8::timestamptz IS NULL OR rp.superseded_at IS NULL OR $8::timestamptz < rp.superseded_at)
             AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones lt WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id)
             AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = rp.namespace) OR (t.target_type = 'observation' AND t.target_id IN (o.observation_id, o.metadata->>'original_source_id'))))
           ORDER BY score DESC LIMIT $9`,
          [
            ctx.tenantId,
            input.embeddingSpaceId,
            [...input.namespaces],
            vecLit,
            dim,
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            input.limit * 2,
          ],
        )
        for (const r of res.rows) {
          const nodeId = `L0:${r.passage_id}:v1`
          if (excluded.has(nodeId)) continue
          hits.push(passageRowToHit(ctx.tenantId, r, r.score))
        }
      }

      if (granularities.has('episode')) {
        const res = await client.query<PgEpisodeHitDbRow & { readonly score: number }>(
          `SELECT e.episode_id, e.namespace, e.session_id, e.seq_start, e.valid_from, e.valid_to,
                  e.recorded_from, e.recorded_to, e.narrative_text, e.support_groups_json,
                  ee.vector_raw::text AS vector_text,
                  (1.0 - (ee.vector_raw <=> $4::vector))::double precision AS score
           FROM memory.v9_episode_embeddings ee
           JOIN memory.v9_episodes e ON e.tenant_id = ee.tenant_id AND e.episode_id = ee.episode_id
           WHERE ee.tenant_id = $1 AND ee.embedding_space_id = $2 AND ee.namespace = ANY($3::text[])
             AND ee.dimensions = $5 AND e.retention_status = 'active'
             AND e.recorded_from <= $6::timestamptz AND (e.recorded_to IS NULL OR $6::timestamptz < e.recorded_to)
             AND ($7::timestamptz IS NULL OR e.valid_from <= $7::timestamptz)
             AND ($8::timestamptz IS NULL OR e.valid_to IS NULL OR $8::timestamptz < e.valid_to)
             AND NOT EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)
             AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.target_type = 'scope' AND t.scope_id = e.namespace)
           ORDER BY score DESC LIMIT $9`,
          [
            ctx.tenantId,
            input.embeddingSpaceId,
            [...input.namespaces],
            vecLit,
            dim,
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            input.limit * 2,
          ],
        )
        for (const r of res.rows) {
          const nodeId = `L1:${r.episode_id}:v1`
          if (excluded.has(nodeId)) continue
          const groups = parsePgSupportGroups(r.support_groups_json)
          if (!(await evaluateSupportGroupsAliveInTx(client, ctx.tenantId, r.namespace, groups)).alive) continue
          hits.push(episodeRowToHit(ctx.tenantId, r, groups, r.score))
        }
      }

      if (granularities.has('assertion')) {
        const res = await client.query<PgFactRawRow & { readonly score: number }>(
          `WITH top_facts AS MATERIALIZED (
             SELECT f.fact_id, f.revision, f.namespace, f.statement, f.valid_from, f.valid_to,
                    f.recorded_from, f.recorded_to, f.source_refs, f.supersedes_fact_id,
                    f.supersedes_fact_ids, f.extends_fact_ids, f.epistemic_kind, f.epistemic_status,
                    COALESCE(er.vector_1024::text, er.halfvec_2048::text, er.vector_raw::text) AS vector_text,
                    (1.0 - (COALESCE(er.vector_1024::vector, er.halfvec_2048::vector, er.vector_raw) <=> $4::vector))::double precision AS score
             FROM memory.embedding_records er
             JOIN memory.fact_versions f ON f.tenant_id = er.tenant_id AND f.fact_id = er.object_id AND f.revision = er.object_revision
             WHERE er.tenant_id = $1 AND er.object_type = 'fact' AND er.chunk_index = 0
               AND er.embedding_space_id = $2 AND er.namespace = ANY($3::text[]) AND er.dimensions = $5
               AND f.retention_status = 'active' AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
               AND f.recorded_from <= $6::timestamptz AND (f.recorded_to IS NULL OR $6::timestamptz < f.recorded_to)
               AND ($7::timestamptz IS NULL OR f.valid_from <= $7::timestamptz)
               AND ($8::timestamptz IS NULL OR f.valid_to IS NULL OR $8::timestamptz < f.valid_to)
               AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = f.namespace) OR (t.target_type = 'fact' AND t.target_id = f.fact_id)))
             ORDER BY score DESC LIMIT $9
           )
           SELECT * FROM top_facts tf
           WHERE (tf.source_refs = '[]'::jsonb OR memory.select_fact_assertion_refs($1, tf.namespace, tf.source_refs, tf.recorded_from) <> '[]'::jsonb)
           ORDER BY tf.score DESC LIMIT $10`,
          [
            ctx.tenantId,
            input.embeddingSpaceId,
            [...input.namespaces],
            vecLit,
            dim,
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            granularities.size === 1 ? Math.max(input.limit * 2, 16) : Math.max(input.limit * 4, 32),
            input.limit * 2,
          ],
        )
        for (const r of res.rows) {
          const hit = mapFactRowToHit(ctx.tenantId, r, r.score)
          if (
            !excluded.has(hit.nodeId)
            && isEligibleInMemory(hit.validFrom, hit.validTo, hit.recordedFrom, hit.recordedTo, input.temporalWindow, recCut)
          ) {
            hits.push(hit)
          }
        }
      }

      if (granularities.has('synthesis')) {
        const res = await client.query<{
          synthesis_id: string
          revision: number
          namespace: string
          valid_from: Date
          valid_to: Date | null
          recorded_from: Date
          recorded_to: Date | null
          summary_text: string
          support_groups_json: unknown
          trust: string
          vector_text: string | null
          score: number
        }>(
          `SELECT s.synthesis_id, s.revision, s.namespace, s.valid_from, s.valid_to,
                  s.recorded_from, s.recorded_to, s.summary_text, s.support_groups_json, s.trust,
                  se.vector_raw::text AS vector_text,
                  (1.0 - (se.vector_raw <=> $4::vector))::double precision AS score
           FROM memory.v9_synthesis_embeddings se
           JOIN memory.v9_syntheses s ON s.tenant_id = se.tenant_id AND s.synthesis_id = se.synthesis_id AND s.revision = se.revision
           WHERE se.tenant_id = $1 AND se.embedding_space_id = $2 AND se.namespace = ANY($3::text[])
             AND se.dimensions = $5 AND s.retention_status = 'active' AND s.is_latest AND NOT s.dirty
             AND s.recorded_from <= $6::timestamptz AND (s.recorded_to IS NULL OR $6::timestamptz < s.recorded_to)
             AND ($7::timestamptz IS NULL OR s.valid_from <= $7::timestamptz)
             AND ($8::timestamptz IS NULL OR s.valid_to IS NULL OR $8::timestamptz < s.valid_to)
             AND NOT EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))
             AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.target_type = 'scope' AND t.scope_id = s.namespace)
           ORDER BY score DESC LIMIT $9`,
          [
            ctx.tenantId,
            input.embeddingSpaceId,
            [...input.namespaces],
            vecLit,
            dim,
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            input.limit * 2,
          ],
        )
        for (const r of res.rows) {
          const nodeId = `L3:${r.synthesis_id}:v${String(r.revision)}`
          if (excluded.has(nodeId)) continue
          const groups = parsePgSupportGroups(r.support_groups_json)
          if (!(await evaluateSupportGroupsAliveInTx(client, ctx.tenantId, r.namespace, groups)).alive) continue
          hits.push({
            nodeId,
            objectId: r.synthesis_id,
            revision: r.revision,
            tenantId: ctx.tenantId,
            namespace: r.namespace,
            granularity: 'synthesis',
            text: r.summary_text,
            validFrom: r.valid_from,
            validTo: r.valid_to,
            recordedFrom: r.recorded_from,
            recordedTo: r.recorded_to,
            supersedesIds: [],
            extendsIds: [],
            supportGroups: groups,
            embedding: parsePgVectorText(r.vector_text),
            rawScore: r.score,
            rank: 0,
            trust: parsePgV9Trust(r.trust),
          })
        }
      }

      return finalizeRankedHits(hits, input.limit)
    })
  }

  /**
   * Execute ParadeDB BM25 lexical search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param ctx - Authenticated tenant context.
   * @param input - Query string, scopes, temporal window, cutoff, and limit.
   * @returns Ranked homogeneous multi-scale hits.
   */
  async searchUnifiedBm25(
    ctx: TenantContext,
    input: {
      readonly namespaces: readonly string[]
      readonly query: string
      readonly temporalWindow: PgV9TemporalWindow
      readonly recordedCutoffIso: string
      readonly embeddingSpaceId?: string | undefined
      readonly granularities?: readonly PgV9Granularity[] | undefined
      readonly excludeNodeIds?: readonly string[] | undefined
      readonly limit: number
    },
  ): Promise<readonly PgV9UnifiedHit[]> {
    const trimmed = input.query.trim()
    if (input.namespaces.length === 0 || trimmed.length === 0 || input.limit <= 0) return []
    const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
    const excluded = new Set(input.excludeNodeIds ?? [])
    const codeQuery = extractCodeTokens(trimmed)
    const perLimit = granularities.size === 1 ? Math.max(input.limit * 2, 16) : Math.max(input.limit * 2, 32)
    const recCut = toUtcDate(input.recordedCutoffIso, 'recordedCutoffIso')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const scoredIds = new Map<string, number>()

      if (granularities.has('source_unit')) {
        const res = await client.query<{ passage_id: string; bm25_score: number }>(
          'SELECT * FROM memory.search_source_passages_bm25($1, $2, $3::text[], NULL, $4::timestamptz, $5, NULL, $6::timestamptz)',
          [trimmed, codeQuery, [...input.namespaces], input.recordedCutoffIso, perLimit, input.temporalWindow.endUtc],
        )
        for (const r of res.rows) {
          const nid = `L0:${r.passage_id}:v1`
          if (!excluded.has(nid)) scoredIds.set(nid, Math.max(0.0001, r.bm25_score))
        }
      }

      if (granularities.has('episode')) {
        const res = await client.query<{ episode_id: string; bm25_score: number }>(
          'SELECT * FROM memory.search_v9_episodes_bm25($1, $2, $3::text[], $4::timestamptz, $5::timestamptz, $6::timestamptz, $7)',
          [
            trimmed,
            codeQuery,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.startUtc,
            input.temporalWindow.endUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `L1:${r.episode_id}:v1`
          if (!excluded.has(nid)) scoredIds.set(nid, Math.max(0.0001, r.bm25_score))
        }
      }

      if (granularities.has('assertion')) {
        const res = await client.query<{ object_id: string; object_revision: string | number; bm25_score: number }>(
          `SELECT object_id, object_revision, bm25_score
           FROM memory.search_bm25($1, $2, $3::text[], ARRAY['fact']::text[], NULL, NULL, $4::timestamptz, $5)`,
          [trimmed, codeQuery, [...input.namespaces], input.recordedCutoffIso, perLimit],
        )
        for (const r of res.rows) {
          const nid = `F:${r.object_id}:v${String(parsePgInt(r.object_revision))}`
          if (!excluded.has(nid)) scoredIds.set(nid, Math.max(0.0001, r.bm25_score))
        }
      }

      if (granularities.has('synthesis')) {
        const res = await client.query<{ synthesis_id: string; revision: number; bm25_score: number }>(
          'SELECT * FROM memory.search_v9_syntheses_bm25($1, $2, $3::text[], $4::timestamptz, $5::timestamptz, $6::timestamptz, $7)',
          [
            trimmed,
            codeQuery,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.startUtc,
            input.temporalWindow.endUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `L3:${r.synthesis_id}:v${String(r.revision)}`
          if (!excluded.has(nid)) scoredIds.set(nid, Math.max(0.0001, r.bm25_score))
        }
      }

      const hydrated = await this.#hydrateNodesInTx(
        client,
        ctx.tenantId,
        input.namespaces,
        [...scoredIds.keys()],
        input.temporalWindow,
        recCut,
        input.embeddingSpaceId,
      )
      const hits: PgV9UnifiedHit[] = []
      for (const [nid, hit] of hydrated) {
        hits.push({ ...hit, rawScore: scoredIds.get(nid) ?? 0.0001 })
      }
      return finalizeRankedHits(hits, input.limit)
    })
  }

  /**
   * Execute first-class temporal interval overlap search across eligible `L0 ∪ L1 ∪ L2 ∪ L3` records.
   * @param ctx - Authenticated tenant context.
   * @param input - Scopes, temporal window, cutoff, and limit.
   * @returns Homogeneous hits overlapping `temporalWindow`.
   */
  async searchUnifiedTemporal(
    ctx: TenantContext,
    input: PgV9UnifiedSearchBounds & {
      readonly embeddingSpaceId?: string | undefined
    },
  ): Promise<readonly PgV9UnifiedHit[]> {
    if (input.namespaces.length === 0 || input.limit <= 0) return []
    const granularities = new Set(input.granularities ?? ALL_GRANULARITIES)
    const excluded = new Set(input.excludeNodeIds ?? [])
    const recCut = toUtcDate(input.recordedCutoffIso, 'recordedCutoffIso')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const nodeIds: string[] = []
      const perLimit = Math.max(input.limit, 32)

      if (granularities.has('source_unit')) {
        const res = await client.query<{ passage_id: string }>(
          `SELECT rp.passage_id FROM memory.raw_passages rp
           WHERE rp.tenant_id = $1 AND rp.namespace = ANY($2::text[]) AND rp.source_atom AND rp.retention_status = 'active'
             AND rp.recorded_at <= $3::timestamptz
             AND ($4::timestamptz IS NULL OR COALESCE(rp.event_time, rp.recorded_at) <= $4::timestamptz)
             AND ($5::timestamptz IS NULL OR rp.superseded_at IS NULL OR $5::timestamptz < rp.superseded_at)
           ORDER BY COALESCE(rp.event_time, rp.recorded_at) DESC LIMIT $6`,
          [
            ctx.tenantId,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `L0:${r.passage_id}:v1`
          if (!excluded.has(nid)) nodeIds.push(nid)
        }
      }

      if (granularities.has('episode')) {
        const res = await client.query<{ episode_id: string }>(
          `SELECT episode_id FROM memory.v9_episodes
           WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active'
             AND recorded_from <= $3::timestamptz AND (recorded_to IS NULL OR $3::timestamptz < recorded_to)
             AND ($4::timestamptz IS NULL OR valid_from <= $4::timestamptz)
             AND ($5::timestamptz IS NULL OR valid_to IS NULL OR $5::timestamptz < valid_to)
           ORDER BY valid_from DESC LIMIT $6`,
          [
            ctx.tenantId,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `L1:${r.episode_id}:v1`
          if (!excluded.has(nid)) nodeIds.push(nid)
        }
      }

      if (granularities.has('assertion')) {
        const res = await client.query<{ fact_id: string; revision: string | number }>(
          `SELECT fact_id, revision FROM memory.fact_versions
           WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active'
             AND epistemic_status NOT IN ('invalidated', 'pending_revalidation')
             AND recorded_from <= $3::timestamptz AND (recorded_to IS NULL OR $3::timestamptz < recorded_to)
             AND ($4::timestamptz IS NULL OR valid_from <= $4::timestamptz)
             AND ($5::timestamptz IS NULL OR valid_to IS NULL OR $5::timestamptz < valid_to)
           ORDER BY valid_from DESC LIMIT $6`,
          [
            ctx.tenantId,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `F:${r.fact_id}:v${String(parsePgInt(r.revision))}`
          if (!excluded.has(nid)) nodeIds.push(nid)
        }
      }

      if (granularities.has('synthesis')) {
        const res = await client.query<{ synthesis_id: string; revision: number }>(
          `SELECT synthesis_id, revision FROM memory.v9_syntheses
           WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active' AND is_latest AND NOT dirty
             AND recorded_from <= $3::timestamptz AND (recorded_to IS NULL OR $3::timestamptz < recorded_to)
             AND ($4::timestamptz IS NULL OR valid_from <= $4::timestamptz)
             AND ($5::timestamptz IS NULL OR valid_to IS NULL OR $5::timestamptz < valid_to)
           ORDER BY valid_from DESC LIMIT $6`,
          [
            ctx.tenantId,
            [...input.namespaces],
            input.recordedCutoffIso,
            input.temporalWindow.endUtc,
            input.temporalWindow.startUtc,
            perLimit,
          ],
        )
        for (const r of res.rows) {
          const nid = `L3:${r.synthesis_id}:v${String(r.revision)}`
          if (!excluded.has(nid)) nodeIds.push(nid)
        }
      }

      const hydrated = await this.#hydrateNodesInTx(
        client,
        ctx.tenantId,
        input.namespaces,
        nodeIds,
        input.temporalWindow,
        recCut,
        input.embeddingSpaceId,
      )
      const hits: PgV9UnifiedHit[] = [...hydrated.values()].map(hit => ({
        ...hit,
        rawScore: hit.validFrom.getTime() / 1e13,
      }))
      return finalizeRankedHits(hits, input.limit)
    })
  }

  /**
   * Hydrate specific V9 homogeneous nodes by canonical `node_id` (`L0:`, `L1:`, `L2:`, `L3:`).
   * @param ctx - Authenticated tenant context.
   * @param input - Authorized scopes, node IDs, temporal window, cutoff, and optional space ID.
   * @returns Map of eligible hydrated nodes keyed by `nodeId`.
   */
  async getV9NodesByIds(
    ctx: TenantContext,
    input: {
      readonly namespaces: readonly string[]
      readonly nodeIds: readonly string[]
      readonly temporalWindow: PgV9TemporalWindow
      readonly recordedCutoffIso: string
      readonly embeddingSpaceId?: string | undefined
    },
  ): Promise<ReadonlyMap<string, PgV9UnifiedHit>> {
    if (input.namespaces.length === 0 || input.nodeIds.length === 0) return new Map()
    const recCut = toUtcDate(input.recordedCutoffIso, 'recordedCutoffIso')
    return this.#conn.withTenantTransaction(ctx, client =>
      this.#hydrateNodesInTx(client, ctx.tenantId, input.namespaces, input.nodeIds, input.temporalWindow, recCut, input.embeddingSpaceId))
  }

  /**
   * Symmetric bidirectional lookup on `memory.memory_entity_incidences` across `'source'` and `'target'`.
   * @param ctx - Authenticated tenant context.
   * @param input - Scopes, normalized entity keys, temporal window, cutoff, optional space ID, and limit.
   * @returns Eligible incidence matches paired with hydrated L2 assertions and peer entities.
   */
  async listEligibleIncidencesByEntities(
    ctx: TenantContext,
    input: {
      readonly namespaces: readonly string[]
      readonly entityNorms: readonly string[]
      readonly temporalWindow: PgV9TemporalWindow
      readonly recordedCutoffIso: string
      readonly embeddingSpaceId?: string | undefined
      readonly limit: number
    },
  ): Promise<readonly PgV9IncidenceMatch[]> {
    const norms = [...new Set(input.entityNorms.map(normalizeEntityKey).filter(k => k.length > 0))]
    if (input.namespaces.length === 0 || norms.length === 0 || input.limit <= 0) return []
    const recCut = toUtcDate(input.recordedCutoffIso, 'recordedCutoffIso')

    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const incRes = await client.query<PgIncidenceDbRow & { readonly retention_status: string }>(
        `SELECT * FROM memory.memory_entity_incidences
         WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND entity_norm = ANY($3::text[])
           AND retention_status = 'active'
           AND recorded_from <= $4::timestamptz AND (recorded_to IS NULL OR $4::timestamptz < recorded_to)
           AND ($5::timestamptz IS NULL OR valid_from <= $5::timestamptz)
           AND ($6::timestamptz IS NULL OR valid_to IS NULL OR $6::timestamptz < valid_to)
         ORDER BY valid_from DESC, fact_version_id ASC LIMIT $7`,
        [
          ctx.tenantId,
          [...input.namespaces],
          norms,
          input.recordedCutoffIso,
          input.temporalWindow.endUtc,
          input.temporalWindow.startUtc,
          input.limit * 2,
        ],
      )
      if (incRes.rows.length === 0) return []

      const factVersionIds = [...new Set(incRes.rows.map(r => r.fact_version_id))]
      const assertions = await this.#hydrateNodesInTx(
        client,
        ctx.tenantId,
        input.namespaces,
        factVersionIds,
        input.temporalWindow,
        recCut,
        input.embeddingSpaceId,
      )

      const peersRes = await client.query<{ fact_version_id: string; entity_norm: string; entity_display: string }>(
        `SELECT DISTINCT fact_version_id, entity_norm, entity_display
         FROM memory.memory_entity_incidences
         WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND fact_version_id = ANY($3::text[])
           AND retention_status = 'active'`,
        [ctx.tenantId, [...input.namespaces], factVersionIds],
      )
      const peerMap = new Map<string, { readonly entityNorm: string; readonly entityDisplay: string }[]>()
      for (const p of peersRes.rows) {
        const list = peerMap.get(p.fact_version_id) ?? []
        list.push({ entityNorm: p.entity_norm, entityDisplay: p.entity_display })
        peerMap.set(p.fact_version_id, list)
      }

      const out: PgV9IncidenceMatch[] = []
      for (const r of incRes.rows) {
        if (out.length >= input.limit) break
        const assertion = assertions.get(r.fact_version_id)
        if (assertion === undefined) continue
        const retention: PgV9EntityIncidenceRow['retentionStatus'] =
          r.retention_status === 'archived' || r.retention_status === 'tombstoned' || r.retention_status === 'purged'
            ? r.retention_status
            : 'active'
        out.push({
          incidence: incidenceRowToDomain(ctx.tenantId, r, retention),
          assertion,
          peerEntities: peerMap.get(r.fact_version_id) ?? [],
        })
      }
      return out
    })
  }

  /**
   * Load the active scope graph (`L1`, `L2`, incidences, and existing syntheses) for Phase 3 consolidation.
   * @param ctx - Authenticated tenant context.
   * @param namespace - Target scope identifier.
   * @returns Active consolidation graph snapshot.
   */
  async listActiveGraphForConsolidation(
    ctx: TenantContext,
    namespace: string,
  ): Promise<{
    readonly logPosition: number
    readonly episodes: readonly PgV9EpisodeRow[]
    readonly facts: readonly PgFactRawRow[]
    readonly factTrust: Readonly<Record<string, 'verified' | 'internal' | 'untrusted'>>
    readonly incidences: readonly PgV9EntityIncidenceRow[]
    readonly existingSyntheses: readonly PgV9SynthesisRow[]
  }> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const logRes = await client.query<{ next_position: string | number }>(
        'SELECT next_position FROM memory.namespace_log_counters WHERE tenant_id = $1 AND scope_id = $2',
        [ctx.tenantId, namespace],
      )
      const logPosition = logRes.rows[0] === undefined ? 0 : parsePgInt(logRes.rows[0].next_position)

      const epRes = await client.query<{
        episode_id: string
        namespace: string
        session_id: string
        seq_start: number
        seq_end: number
        valid_from: Date
        valid_to: Date | null
        recorded_from: Date
        recorded_to: Date | null
        narrative_text: string
        support_groups_json: unknown
        community_key: string | null
        content_sha256: string
      }>(
        `SELECT episode_id, namespace, session_id, seq_start, seq_end, valid_from, valid_to,
                recorded_from, recorded_to, narrative_text, support_groups_json, community_key, content_sha256
         FROM memory.v9_episodes
         WHERE tenant_id = $1 AND namespace = $2 AND retention_status = 'active' AND valid_to IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM memory.v9_tombstones vt
             WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_episode' AND vt.target_id = episode_id
           )
         ORDER BY valid_from ASC, seq_start ASC`,
        [ctx.tenantId, namespace],
      )
      const episodes: PgV9EpisodeRow[] = []
      for (const r of epRes.rows) {
        const groups = parsePgSupportGroups(r.support_groups_json)
        if (!(await evaluateSupportGroupsAliveInTx(client, ctx.tenantId, namespace, groups)).alive) continue
        episodes.push({
          episodeId: r.episode_id,
          tenantId: ctx.tenantId,
          namespace: r.namespace,
          sessionId: r.session_id,
          seqStart: r.seq_start,
          seqEnd: r.seq_end,
          validFrom: r.valid_from,
          validTo: r.valid_to,
          recordedFrom: r.recorded_from,
          recordedTo: r.recorded_to,
          narrativeText: r.narrative_text,
          supportGroups: groups,
          communityKey: r.community_key,
          retentionStatus: 'active',
          contentSha256: r.content_sha256,
          trust: await resolvePgObservationTrustInTx(client, ctx.tenantId, namespace, groups),
        })
      }

      const factRes = await client.query<PgFactRawRow>(
        `SELECT f.fact_id, f.revision, f.namespace, f.statement, f.valid_from, f.valid_to, f.recorded_from, f.recorded_to,
                f.source_refs, f.supersedes_fact_id, f.supersedes_fact_ids, f.extends_fact_ids, f.epistemic_kind, f.epistemic_status
         FROM memory.fact_versions f
         WHERE f.tenant_id = $1 AND f.namespace = $2 AND f.retention_status = 'active'
           AND f.recorded_to IS NULL AND f.valid_to IS NULL AND f.epistemic_status NOT IN ('invalidated', 'superseded')
           AND NOT EXISTS (
             SELECT 1 FROM memory.tombstones t
             WHERE t.tenant_id = f.tenant_id AND t.target_type = 'fact' AND t.target_id = f.fact_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM jsonb_array_elements(f.source_refs) AS s(ref)
             JOIN memory.tombstones t ON t.tenant_id = f.tenant_id AND t.target_type = 'observation'
               AND t.target_id IN (s.ref->>'observationId', s.ref->>'originalSourceId', s.ref->>'observation_id', s.ref->>'original_source_id')
           )
         ORDER BY f.valid_from ASC, f.fact_id ASC`,
        [ctx.tenantId, namespace],
      )

      const incRes = await client.query<PgIncidenceDbRow>(
        `SELECT namespace, entity_norm, entity_display, fact_version_id, fact_id, revision,
                relation_label, endpoint_role, valid_from, valid_to, recorded_from, recorded_to
         FROM memory.memory_entity_incidences
         WHERE tenant_id = $1 AND namespace = $2 AND retention_status = 'active' AND valid_to IS NULL AND recorded_to IS NULL`,
        [ctx.tenantId, namespace],
      )
      const incidences = incRes.rows.map(r => incidenceRowToDomain(ctx.tenantId, r, 'active'))

      const factTrust: Record<string, 'verified' | 'internal' | 'untrusted'> = {}
      for (const row of factRes.rows) {
        const key = `${row.fact_id}:v${String(parsePgInt(row.revision))}`
        factTrust[key] = await resolvePgObservationTrustInTx(
          client,
          ctx.tenantId,
          namespace,
          parsePgFactSourceRefsForTrust(row.source_refs),
        )
      }

      const existingSyntheses = await this.#listSynthesesInTx(client, ctx.tenantId, [namespace])
      return { logPosition, episodes, facts: factRes.rows, factTrust, incidences, existingSyntheses }
    })
  }

  /**
   * List active latest L3 `v9_syntheses` across authorized namespaces.
   * @param ctx - Authenticated tenant context.
   * @param namespaces - Authorized namespaces.
   * @param communityKey - Optional community key filter.
   * @param dirtyOnly - When true, return only dirty syntheses.
   * @returns Active latest L3 synthesis rows.
   */
  async listV9Syntheses(
    ctx: TenantContext,
    namespaces: readonly string[],
    communityKey?: string,
    dirtyOnly?: boolean,
  ): Promise<readonly PgV9SynthesisRow[]> {
    if (namespaces.length === 0) return []
    return this.#conn.withTenantTransaction(ctx, client =>
      this.#listSynthesesInTx(client, ctx.tenantId, namespaces, communityKey, dirtyOnly))
  }

  /**
   * Commit a new revision of an L3 community synthesis or scope rolling summary atomically.
   * @param ctx - Authenticated tenant context.
   * @param input - Synthesis text, support groups, optional embedding, and scope fence.
   * @returns Newly committed latest L3 synthesis row.
   */
  async upsertV9Synthesis(
    ctx: TenantContext,
    input: PgV9UpsertSynthesisInput,
  ): Promise<PgV9SynthesisRow> {
    return this.#conn.withTenantTransaction(ctx, async (client) => {
      const scopes = await lockScopeStates(client, ctx.tenantId, [input.namespace], 'update')
      const scope = scopes.find(s => s.scopeId === input.namespace)
      if (scope === undefined) throw new ValidationError(`Scope "${input.namespace}" does not exist`)
      if (scope.deletionEpoch !== input.expectedScopeEpoch) {
        throw new DeletionEpochConflictError('Scope deletion epoch changed during L3 synthesis commit')
      }
      if (input.expectedAclVersion !== undefined && scope.aclVersion !== input.expectedAclVersion) {
        throw new DeletionEpochConflictError('Scope ACL version changed during L3 synthesis commit')
      }

      const prevRes = await client.query<{ synthesis_id: string; revision: number }>(
        `SELECT synthesis_id, revision FROM memory.v9_syntheses
         WHERE tenant_id = $1 AND namespace = $2 AND community_key = $3 AND is_latest AND retention_status = 'active'
         ORDER BY revision DESC LIMIT 1`,
        [ctx.tenantId, input.namespace, input.communityKey],
      )
      const prev = prevRes.rows[0]
      const synthesisId = prev === undefined ? input.synthesisId : prev.synthesis_id
      const maxRes = await client.query<{ max_rev: string | null }>(
        `SELECT GREATEST(
           COALESCE((SELECT MAX(revision)::bigint FROM memory.v9_syntheses WHERE tenant_id = $1 AND synthesis_id = $2), 0),
           COALESCE((SELECT MAX(target_revision) FROM memory.v9_tombstones
             WHERE tenant_id = $1 AND target_type = 'v9_synthesis' AND target_id = $2), 0)
         )::bigint AS max_rev`,
        [ctx.tenantId, synthesisId],
      )
      const priorMax = Math.max(prev?.revision ?? 0, parsePgInt(maxRes.rows[0]?.max_rev ?? '0'))
      const nextRevision = priorMax + 1
      if (prev !== undefined) {
        await client.query(
          `UPDATE memory.v9_syntheses SET is_latest = false, recorded_to = $4::timestamptz
           WHERE tenant_id = $1 AND synthesis_id = $2 AND revision = $3`,
          [ctx.tenantId, synthesisId, prev.revision, input.nowIso],
        )
      }

      const trust = parsePgV9Trust(input.trust)
      const docId = `${ctx.tenantId}:L3:${synthesisId}:v${String(nextRevision)}`
      const codeText = extractCodeTokens(input.summaryText)
      await client.query(
        `INSERT INTO memory.v9_syntheses (
           doc_id, synthesis_id, tenant_id, namespace, community_key, revision, is_latest,
           valid_from, valid_to, recorded_from, recorded_to, covered_log_position,
           summary_text, search_text_code, support_groups_json, dirty, retention_status, trust
         ) VALUES ($1, $2, $3, $4, $5, $6, true, $7::timestamptz, $8::timestamptz, $9::timestamptz, NULL, $10, $11, $12, $13::jsonb, false, 'active', $14)`,
        [
          docId,
          synthesisId,
          ctx.tenantId,
          input.namespace,
          input.communityKey,
          nextRevision,
          input.validFrom,
          input.validTo,
          input.nowIso,
          input.coveredLogPosition,
          input.summaryText,
          codeText,
          canonicalJson(input.supportGroups),
          trust,
        ],
      )

      const spaceId = input.embeddingSpaceId ?? null
      if (spaceId !== null && input.embeddingVector !== undefined && input.embeddingVector.length > 0) {
        const norm = computeVectorL2Norm(input.embeddingVector)
        await assertSpaceDimInTx(client, ctx.tenantId, spaceId, input.embeddingVector.length)
        const lit = formatPgVectorLiteral(input.embeddingVector)
        const digest = sha256Hex(`${spaceId}:${synthesisId}:${String(nextRevision)}:${input.embeddingVector.join(',')}`)
        await client.query(
          `INSERT INTO memory.v9_synthesis_embeddings (
             tenant_id, synthesis_id, revision, embedding_space_id, namespace, model_fingerprint,
             dimensions, vector_1024, vector_raw, l2_norm, vector_sha256, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $7 = 1024 THEN $8::vector(1024) ELSE NULL END, $8::vector, $9, $10, $11::timestamptz)
           ON CONFLICT (tenant_id, synthesis_id, revision, embedding_space_id)
           DO UPDATE SET
             model_fingerprint = EXCLUDED.model_fingerprint,
             dimensions = EXCLUDED.dimensions,
             vector_1024 = EXCLUDED.vector_1024,
             vector_raw = EXCLUDED.vector_raw,
             l2_norm = EXCLUDED.l2_norm,
             vector_sha256 = EXCLUDED.vector_sha256,
             created_at = EXCLUDED.created_at`,
          [
            ctx.tenantId,
            synthesisId,
            nextRevision,
            spaceId,
            input.namespace,
            input.modelFingerprint ?? 'v9-unified-cls',
            input.embeddingVector.length,
            lit,
            norm,
            digest,
            input.nowIso,
          ],
        )
      }

      return {
        synthesisId,
        tenantId: ctx.tenantId,
        namespace: input.namespace,
        communityKey: input.communityKey,
        revision: nextRevision,
        validFrom: toUtcDate(input.validFrom, 'validFrom'),
        validTo: input.validTo === null ? null : toUtcDate(input.validTo, 'validTo'),
        recordedFrom: toUtcDate(input.nowIso, 'nowIso'),
        recordedTo: null,
        coveredLogPosition: input.coveredLogPosition,
        summaryText: input.summaryText,
        supportGroups: input.supportGroups,
        dirty: false,
        retentionStatus: 'active',
        trust,
      }
    })
  }

  async #listSynthesesInTx(
    client: PoolClient,
    tenantId: string,
    namespaces: readonly string[],
    communityKey?: string,
    dirtyOnly?: boolean,
  ): Promise<readonly PgV9SynthesisRow[]> {
    const res = await client.query<{
      synthesis_id: string
      namespace: string
      community_key: string
      revision: number
      valid_from: Date
      valid_to: Date | null
      recorded_from: Date
      recorded_to: Date | null
      covered_log_position: string | number
      summary_text: string
      support_groups_json: unknown
      dirty: boolean
      trust: string
    }>(
      `SELECT synthesis_id, namespace, community_key, revision, valid_from, valid_to,
              recorded_from, recorded_to, covered_log_position, summary_text, support_groups_json, dirty, trust
       FROM memory.v9_syntheses
       WHERE tenant_id = $1 AND namespace = ANY($2::text[]) AND retention_status = 'active' AND is_latest
         AND ($3::text IS NULL OR community_key = $3)
         AND ($4::boolean IS NOT TRUE OR dirty)
         AND NOT EXISTS (
           SELECT 1 FROM memory.v9_tombstones vt
           WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_synthesis' AND vt.target_id = synthesis_id
             AND (vt.target_revision IS NULL OR vt.target_revision = revision)
         )
       ORDER BY recorded_from DESC, synthesis_id ASC`,
      [tenantId, [...namespaces], communityKey ?? null, dirtyOnly ?? false],
    )
    return res.rows.map(r => ({
      synthesisId: r.synthesis_id,
      tenantId,
      namespace: r.namespace,
      communityKey: r.community_key,
      revision: r.revision,
      validFrom: r.valid_from,
      validTo: r.valid_to,
      recordedFrom: r.recorded_from,
      recordedTo: r.recorded_to,
      coveredLogPosition: parsePgInt(r.covered_log_position),
      summaryText: r.summary_text,
      supportGroups: parsePgSupportGroups(r.support_groups_json),
      dirty: r.dirty,
      retentionStatus: 'active',
      trust: parsePgV9Trust(r.trust),
    }))
  }

  async #hydrateNodesInTx(
    client: PoolClient,
    tenantId: string,
    namespaces: readonly string[],
    nodeIds: readonly string[],
    window: PgV9TemporalWindow,
    recCut: Date,
    spaceId: string | undefined,
  ): Promise<ReadonlyMap<string, PgV9UnifiedHit>> {
    const out = new Map<string, PgV9UnifiedHit>()
    const nsSet = new Set(namespaces)
    const l0Ids: string[] = []
    const l1Ids: string[] = []
    const l2Pairs: { readonly factId: string; readonly rev: number; readonly nodeId: string }[] = []
    const l3Pairs: { readonly synthesisId: string; readonly rev: number; readonly nodeId: string }[] = []

    for (const nid of new Set(nodeIds)) {
      const m = /^(L0|L1|L2|L3|F):(.+):v([1-9]\d*)$/u.exec(nid)
      if (m === null) continue
      const prefix = m[1]
      const objId = m[2]
      const rev = Number(m[3])
      if (prefix === undefined || objId === undefined || !Number.isSafeInteger(rev)) continue
      if (prefix === 'L0') {
        if (rev !== 1) continue
        l0Ids.push(objId)
      } else if (prefix === 'L1') {
        if (rev !== 1) continue
        l1Ids.push(objId)
      } else if (prefix === 'L2' || prefix === 'F') l2Pairs.push({ factId: objId, rev, nodeId: nid })
      else l3Pairs.push({ synthesisId: objId, rev, nodeId: nid })
    }

    if (l0Ids.length > 0) {
      const res = await client.query<PgPassageHitDbRow>(
        `SELECT rp.passage_id, rp.namespace, rp.observation_id, rp.session_id, rp.sequence,
                rp.start_code_point, rp.end_code_point, rp.speaker_id, rp.epistemic_role,
                rp.event_time, rp.recorded_at, rp.superseded_at, rp.superseded_by_fact_id, rp.text,
                o.content_sha256, o.canonical_content_sha256,
                o.metadata->>'original_source_id' AS original_source_id,
                o.metadata->>'evidence_family_id' AS evidence_family_id,
                COALESCE(pe.vector_1024::text, pe.halfvec_2048::text, pe.vector_raw::text) AS vector_text
         FROM memory.raw_passages rp
         JOIN memory.observations o ON o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace AND o.observation_id = rp.observation_id
         LEFT JOIN memory.passage_embeddings pe
           ON $4::text IS NOT NULL AND pe.tenant_id = rp.tenant_id AND pe.passage_id = rp.passage_id AND pe.embedding_space_id = $4
         WHERE rp.tenant_id = $1 AND rp.namespace = ANY($2::text[]) AND rp.passage_id = ANY($3::text[])
           AND rp.retention_status = 'active' AND o.retention_status = 'active'
           AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones lt WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id)
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = rp.namespace) OR (t.target_type = 'observation' AND t.target_id IN (o.observation_id, o.metadata->>'original_source_id'))))`,
        [tenantId, [...namespaces], l0Ids, spaceId ?? null],
      )
      for (const r of res.rows) {
        const validFrom = r.event_time ?? r.recorded_at
        if (!nsSet.has(r.namespace) || !isEligibleInMemory(validFrom, r.superseded_at, r.recorded_at, null, window, recCut)) continue
        const hit = passageRowToHit(tenantId, r, 1)
        out.set(hit.nodeId, hit)
      }
    }

    if (l1Ids.length > 0) {
      const res = await client.query<PgEpisodeHitDbRow>(
        `SELECT e.episode_id, e.namespace, e.session_id, e.seq_start, e.valid_from, e.valid_to,
                e.recorded_from, e.recorded_to, e.narrative_text, e.support_groups_json,
                ee.vector_raw::text AS vector_text
         FROM memory.v9_episodes e
         LEFT JOIN memory.v9_episode_embeddings ee
           ON $4::text IS NOT NULL AND ee.tenant_id = e.tenant_id AND ee.episode_id = e.episode_id AND ee.embedding_space_id = $4
         WHERE e.tenant_id = $1 AND e.namespace = ANY($2::text[]) AND e.episode_id = ANY($3::text[])
           AND e.retention_status = 'active'
           AND NOT EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_episode' AND vt.target_id = e.episode_id)
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.target_type = 'scope' AND t.scope_id = e.namespace)`,
        [tenantId, [...namespaces], l1Ids, spaceId ?? null],
      )
      for (const r of res.rows) {
        if (
          !nsSet.has(r.namespace)
          || !isEligibleInMemory(r.valid_from, r.valid_to, r.recorded_from, r.recorded_to, window, recCut)
        ) continue
        const groups = parsePgSupportGroups(r.support_groups_json)
        if (!(await evaluateSupportGroupsAliveInTx(client, tenantId, r.namespace, groups)).alive) continue
        const hit = episodeRowToHit(tenantId, r, groups, 1)
        out.set(hit.nodeId, hit)
      }
    }

    if (l2Pairs.length > 0) {
      const factIds = [...new Set(l2Pairs.map(p => p.factId))]
      const wanted = new Map(l2Pairs.map(p => [`${p.factId}:${String(p.rev)}`, p.nodeId]))
      const res = await client.query<PgFactRawRow>(
        `SELECT f.fact_id, f.revision, f.namespace, f.statement, f.valid_from, f.valid_to,
                f.recorded_from, f.recorded_to, f.source_refs, f.supersedes_fact_id,
                f.supersedes_fact_ids, f.extends_fact_ids, f.epistemic_kind, f.epistemic_status,
                COALESCE(er.vector_1024::text, er.halfvec_2048::text, er.vector_raw::text) AS vector_text
         FROM memory.fact_versions f
         LEFT JOIN memory.embedding_records er
           ON $4::text IS NOT NULL AND er.tenant_id = f.tenant_id AND er.object_type = 'fact'
           AND er.object_id = f.fact_id AND er.object_revision = f.revision AND er.chunk_index = 0 AND er.embedding_space_id = $4
         WHERE f.tenant_id = $1 AND f.namespace = ANY($2::text[]) AND f.fact_id = ANY($3::text[])
           AND f.retention_status = 'active' AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
           AND (f.source_refs = '[]'::jsonb OR memory.select_fact_assertion_refs($1, f.namespace, f.source_refs, f.recorded_from) <> '[]'::jsonb)
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = f.namespace) OR (t.target_type = 'fact' AND t.target_id = f.fact_id)))`,
        [tenantId, [...namespaces], factIds, spaceId ?? null],
      )
      for (const r of res.rows) {
        const rev = parsePgInt(r.revision)
        const key = wanted.get(`${r.fact_id}:${String(rev)}`)
        if (key === undefined || !nsSet.has(r.namespace)) continue
        if (!isEligibleInMemory(r.valid_from, r.valid_to, r.recorded_from, r.recorded_to, window, recCut)) continue
        out.set(key, mapFactRowToHit(tenantId, r, 1))
      }
    }

    if (l3Pairs.length > 0) {
      const synIds = [...new Set(l3Pairs.map(p => p.synthesisId))]
      const wanted = new Map(l3Pairs.map(p => [`${p.synthesisId}:${String(p.rev)}`, p.nodeId]))
      const res = await client.query<{
        synthesis_id: string
        revision: number
        namespace: string
        valid_from: Date
        valid_to: Date | null
        recorded_from: Date
        recorded_to: Date | null
        summary_text: string
        support_groups_json: unknown
        trust: string
        vector_text: string | null
      }>(
        `SELECT s.synthesis_id, s.revision, s.namespace, s.valid_from, s.valid_to,
                s.recorded_from, s.recorded_to, s.summary_text, s.support_groups_json, s.trust,
                se.vector_raw::text AS vector_text
         FROM memory.v9_syntheses s
         LEFT JOIN memory.v9_synthesis_embeddings se
           ON $4::text IS NOT NULL AND se.tenant_id = s.tenant_id AND se.synthesis_id = s.synthesis_id
           AND se.revision = s.revision AND se.embedding_space_id = $4
         WHERE s.tenant_id = $1 AND s.namespace = ANY($2::text[]) AND s.synthesis_id = ANY($3::text[])
           AND s.retention_status = 'active' AND NOT s.dirty
           AND NOT EXISTS (SELECT 1 FROM memory.v9_tombstones vt WHERE vt.tenant_id = $1 AND vt.target_type = 'v9_synthesis' AND vt.target_id = s.synthesis_id AND (vt.target_revision IS NULL OR vt.target_revision = s.revision))
           AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND t.target_type = 'scope' AND t.scope_id = s.namespace)`,
        [tenantId, [...namespaces], synIds, spaceId ?? null],
      )
      for (const r of res.rows) {
        const key = wanted.get(`${r.synthesis_id}:${String(r.revision)}`)
        if (key === undefined || !nsSet.has(r.namespace)) continue
        if (!isEligibleInMemory(r.valid_from, r.valid_to, r.recorded_from, r.recorded_to, window, recCut)) continue
        const groups = parsePgSupportGroups(r.support_groups_json)
        if (!(await evaluateSupportGroupsAliveInTx(client, tenantId, r.namespace, groups)).alive) continue
        out.set(key, {
          nodeId: key,
          objectId: r.synthesis_id,
          revision: r.revision,
          tenantId,
          namespace: r.namespace,
          granularity: 'synthesis',
          text: r.summary_text,
          validFrom: r.valid_from,
          validTo: r.valid_to,
          recordedFrom: r.recorded_from,
          recordedTo: r.recorded_to,
          supersedesIds: [],
          trust: parsePgV9Trust(r.trust),
          extendsIds: [],
          supportGroups: groups,
          embedding: parsePgVectorText(r.vector_text),
          rawScore: 1,
          rank: 0,
        })
      }
    }

    return out
  }
}
