/**
 * Synchronous SQL layer of the memory provider: one method per statement group, transactional where it writes.
 * Supports 5-layer scope hierarchy, bi-temporal entity-relation edges, HippoRAG multi-hop PPR, vector search,
 * sleep-time consolidation runs, and Memory Explorer CRUD operations.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/store
 */

import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  ConsolidationRunId, EpisodeId, FactId, MemoryEdgeId, MemoryError, NotesSnapshotId, ProcedureId, ResidentId,
  conflictPart, defaultScopeForResident, detectMemoryCommunities, formatActor, isSingleValuedRelation,
  isTrustAtLeast, resolveScopeChain, scopeKey, textSimilarity,
  type ConsolidationOptions, type ConsolidationRunRecord, type ExtractionId, type MemoryActor,
  type MemoryClientAcl, type MemoryClientAclUpdate, type MemoryClientAnalytics, type MemoryCommunity,
  type MemoryContradiction, type MemoryEdge, type MemoryEdgeQuery, type MemoryEdgeWrite,
  type MemoryEntityAlias, type MemoryEntitySummary, type MemoryEntitySummaryPatch, type MemoryEntitySummaryQuery,
  type MemoryEpisode, type MemoryEpisodeItem, type MemoryEpisodeQuery, type MemoryExtraction,
  type MemoryExtractionReceipt, type MemoryFact, type MemoryFactHistory, type MemoryFactUpdate,
  type MemoryForgetFilter, type MemoryGovernanceProposal, type MemoryGovernanceProposalKind,
  type MemoryGovernanceProposalStatus, type MemoryGovernanceQuery, type MemoryGovernanceResolutionAction,
  type MemoryIngestionWatermark, type MemoryKind, type MemoryLifecycleEvent, type MemoryLifecycleOperation,
  type MemoryLifecycleQuery, type MemoryListQuery, type MemoryNotes, type MemoryProcedure,
  type MemoryProcedureItem, type MemoryReconciliationOutcome, type MemoryScope, type MemoryScopeLayer,
  type MemoryWrite, type NotesReceipt, type NotesWrite, type ProcedureOutcome, type ProcedureQuery,
  type ProcedureWrite, type RetrievalPprPath, type Trust,
} from '@moonweaveai/orsus-experimental-memory'
import { MemorySqliteError } from './errors.ts'
import { collectUnresolvedContradictions, consolidateEdges, consolidateFacts } from './consolidation.ts'
import { isOpaqueIdentifier } from './extraction.ts'
import type { LocalSemanticEmbedder } from './local-embedder.ts'
import { runPersonalizedPageRank, type GraphEntityEdge, type GraphFactEntityLink } from './ppr.ts'
import { runInTransaction } from './schema.ts'
import { conflictKey, decodeVector, encodeVector, entityKey, shortQueryTerms, similarity } from './search.ts'

type Row = Record<string, SQLOutputValue>

/** A unit vector with the model route that produced it. */
export interface StoredVector {
  readonly model: string
  readonly vector: Float32Array
}

/** A prepared fact and its optional index for an extraction transaction. */
export interface PreparedExtractionFact {
  readonly id: FactId
  readonly write: MemoryWrite
  readonly vector: StoredVector | undefined
}

/** Everything one recall needs to find candidates; the service resolves defaults and embeddings first. */
export interface RecallPlan {
  readonly resident: ResidentId
  /** Resolved ordered scope chain to search. */
  readonly scopes: readonly MemoryScope[]
  /** Optional record kind filter. */
  readonly kinds?: readonly MemoryKind[] | undefined
  /** Raw query text used for entity seed detection. */
  readonly text: string
  /** Epoch milliseconds the facts are evaluated at. */
  readonly asOf: number
  /** Epoch milliseconds of the knowledge cutoff: facts and invalidations recorded later are ignored. */
  readonly recordedBy: number
  /** Trust levels admitted. */
  readonly trusts: readonly Trust[]
  /** FTS5 `MATCH` expression, absent when the text has no usable token. */
  readonly match: string | undefined
  /** Entity keys to match exactly, aliases already expanded. */
  readonly entityKeys: readonly string[]
  /** Unit vector of the query text and its model route, absent when the vector index is off or the text is empty. */
  readonly query: StoredVector | undefined
  /** Minimum cosine similarity for vector hits (0 for external embedders, >0 for local hashed embedder). */
  readonly minVectorSimilarity: number
  /** Maximum candidates taken from each of the text and vector indexes. */
  readonly candidateLimit: number
  /** PPR damping factor in (0, 1). */
  readonly pprDamping: number
  /** PPR power-iteration count. */
  readonly pprIterations: number
}

/** A fact the recall indexes surfaced, with the raw signals that rank it. */
export interface Candidate {
  readonly fact: MemoryFact
  readonly recallWeight: number
  readonly rank: number
  readonly similarity: number
  readonly ppr: number
  readonly entityHit: boolean
  readonly vector?: Float32Array | undefined
}

/** Full candidate collection result including PPR graph diagnostics. */
export interface CandidateCollection {
  readonly candidates: readonly Candidate[]
  readonly seedEntities: readonly string[]
  readonly pprHops: number
  readonly pprPaths: readonly RetrievalPprPath[]
}

/** An episode the text index surfaced, with the raw rank that orders it. */
export interface EpisodeCandidate {
  readonly id: EpisodeId
  readonly session: SessionId
  readonly fromSeq: number
  readonly toSeq: number
  readonly summary: string
  readonly trust: Trust
  readonly recordedAt: Date
  readonly rank: number
}

/** Decay settings of one consolidation pass. */
export interface DecayPolicy {
  /** A fact must be at least this many milliseconds old, and unused for as long, to decay. */
  readonly afterMs: number
  readonly factor: number
  readonly floor: number
  /** A fact decays at most once in this many milliseconds, however often passes run. */
  readonly intervalMs: number
}

/** Detailed SQLite consolidation pass result before optional self-summary generation. */
export interface StoreConsolidationResult {
  readonly runId: ConsolidationRunId
  readonly merged: number
  readonly decayed: number
  readonly invalidated: FactId[]
  readonly promoted: number
  readonly contradictions: readonly MemoryContradiction[]
  readonly summary: string
}

const FACT_COLUMNS = `f.id, f.entity, f.predicate, f.statement, f.valid_from, f.invalid_at, f.source_session, f.source_seq,
  f.trust, f.recall_weight, f.invalidation_recorded_at, f.scope_layer, f.scope_id, f.kind, f.pinned, f.paused_at,
  f.access_count, f.archived_at, f.supersedes_fact_id, f.tags_json, f.metadata_json,
  (SELECT json_group_array(e.entity ORDER BY e.position) FROM fact_entities e WHERE e.fact_id = f.id) AS entities_json`

/**
 * A fact is visible when it belongs to one of the requested scopes, is not paused, was valid at the instant, was
 * recorded by the knowledge cutoff, and no invalidation ending it by then was recorded by the cutoff.
 * Parameters: scopesJson, asOf, recordedBy, asOf, recordedBy, trustsJson.
 */
const HOLDS_AT_SCOPES = `json_array(f.scope_layer, f.scope_id) IN (SELECT value FROM json_each(?))
  AND f.paused_at IS NULL
  AND f.valid_from <= ? AND f.created_at <= ?
  AND (f.invalid_at IS NULL OR f.invalid_at > ? OR f.invalidation_recorded_at > ?)
  AND f.trust IN (SELECT value FROM json_each(?))`

const DEFAULT_CLIENT_ID = 'orsus'

function normalizeClientId(clientId: string | undefined): string {
  const trimmed = clientId?.trim()
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : DEFAULT_CLIENT_ID
}

function deriveSpaceId(scope: MemoryScope | undefined, explicitSpaceId?: string): string | null {
  const trimmed = explicitSpaceId?.trim()
  if (trimmed !== undefined && trimmed.length > 0) return trimmed
  if (scope !== undefined && (scope.layer === 'space' || scope.layer === 'project')) return scope.id
  return null
}

function encodeScopesJson(scopes: readonly MemoryScope[]): string {
  return JSON.stringify(scopes.map(scope => JSON.stringify([scope.layer, scope.id])))
}

function parseTags(raw: SQLOutputValue | undefined): readonly string[] | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '[]') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const tags = parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    return tags.length > 0 ? tags : undefined
  } catch (err: unknown) {
    // Corrupted tags JSON falls back cleanly to undefined.
    void err
    return undefined
  }
}

function parseMetadata(raw: SQLOutputValue | undefined): Readonly<Record<string, string | number | boolean>> | undefined {
  if (typeof raw !== 'string' || raw === '' || raw === '{}') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
    const entries = Object.entries(parsed as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return entries.length > 0 ? Object.fromEntries(entries) as Record<string, string | number | boolean> : undefined
  } catch (err: unknown) {
    // Corrupted metadata JSON falls back cleanly to undefined.
    void err
    return undefined
  }
}

/** @param recordedBy - knowledge cutoff; an end recorded after it is not known yet, so the fact reads as open. */
function toFact(row: Row, recordedBy = Number.POSITIVE_INFINITY): MemoryFact {
  const unknownEnd = row['invalidation_recorded_at'] !== null && Number(row['invalidation_recorded_at']) > recordedBy
  const invalidAt = unknownEnd ? null : row['invalid_at']
  const scopeLayer = (row['scope_layer'] ?? 'agent') as MemoryScopeLayer
  const scopeId = String(row['scope_id'] ?? '')
  const kind = (row['kind'] ?? 'fact') as MemoryKind
  const pinned = Number(row['pinned'] ?? 0) === 1
  const pausedAtRaw = row['paused_at']
  const pausedAt = typeof pausedAtRaw === 'string' && pausedAtRaw.length > 0 ? new Date(pausedAtRaw) : undefined
  const accessCount = Number(row['access_count'] ?? 0)
  const archivedAt = row['archived_at']
  const supersedesRaw = row['supersedes_fact_id']
  const supersedesFactId = typeof supersedesRaw === 'string' && supersedesRaw.length > 0 ? FactId(supersedesRaw) : undefined
  const tags = parseTags(row['tags_json'])
  const metadata = parseMetadata(row['metadata_json'])
  return {
    id: FactId(String(row['id'])),
    statement: String(row['statement']),
    ...(row['entity'] === null ? {} : { entity: String(row['entity']) }),
    ...(row['predicate'] === null ? {} : { predicate: String(row['predicate']) }),
    ...(scopeId === '' ? {} : { scope: { layer: scopeLayer, id: scopeId } }),
    kind,
    pinned,
    paused: pausedAt !== undefined,
    ...(pausedAt === undefined ? {} : { pausedAt }),
    accessCount,
    entities: JSON.parse(String(row['entities_json'])) as string[],
    validFrom: new Date(Number(row['valid_from'])),
    ...(invalidAt === null ? {} : { invalidAt: new Date(Number(invalidAt)) }),
    ...(archivedAt === null || archivedAt === undefined ? {} : { archivedAt: new Date(Number(archivedAt)) }),
    ...(supersedesFactId === undefined ? {} : { supersedesFactId }),
    ...(tags === undefined ? {} : { tags }),
    ...(metadata === undefined ? {} : { metadata }),
    source: { session: SessionId(String(row['source_session'])), seq: Number(row['source_seq']) },
    trust: row['trust'] as Trust,
  }
}

function toEdge(row: Row): MemoryEdge {
  const multiValued = Number(row['multi_valued'] ?? 0) === 1
  return {
    id: MemoryEdgeId(String(row['id'])),
    scope: { layer: row['scope_layer'] as MemoryScopeLayer, id: String(row['scope_id']) },
    sourceEntity: String(row['source_entity']),
    relation: String(row['relation']),
    targetEntity: String(row['target_entity']),
    ...(row['fact_id'] === null ? {} : { factId: FactId(String(row['fact_id'])) }),
    weight: Number(row['weight']),
    ...(multiValued ? { multiValued: true } : {}),
    validFrom: new Date(Number(row['valid_from'])),
    ...(row['valid_to'] === null ? {} : { validTo: new Date(Number(row['valid_to'])) }),
    recordedAt: new Date(Number(row['recorded_at'])),
    ...(row['invalidated_at'] === null ? {} : { invalidatedAt: new Date(Number(row['invalidated_at'])) }),
    ...(row['invalidation_recorded_at'] === null || row['invalidation_recorded_at'] === undefined
      ? {}
      : { invalidationRecordedAt: new Date(Number(row['invalidation_recorded_at'])) }),
    ...(row['superseded_by_edge_id'] === null ? {} : { supersededByEdgeId: MemoryEdgeId(String(row['superseded_by_edge_id'])) }),
  }
}

function encodeEpisodeCommitments(commitments: MemoryEpisode['commitments']): string {
  return JSON.stringify(commitments.map(({ to, what, due }) => ({
    to, what, ...(due === undefined ? {} : { due: due.toISOString() }),
  })))
}

/** The SQL statements behind {@link MemoryService}; it holds no policy beyond the validity rules of invalidation. */
export class MemoryStore {
  /** Bounded in-memory decoded vector cache keyed by `${model}:${factId}` to avoid per-query BLOB decoding. */
  private readonly vectorCache = new Map<string, Float32Array>()

  /** @param db - open, migrated connection owned by the provider. */
  constructor(private readonly db: DatabaseSync) {}

  private cacheVector(model: string, factId: string, vector: Float32Array): void {
    if (this.vectorCache.size > 20_000) this.vectorCache.clear()
    this.vectorCache.set(`${model}:${factId}`, vector)
  }

  private getDecodedVector(model: string, factId: string, blob: Uint8Array): Float32Array {
    const key = `${model}:${factId}`
    const cached = this.vectorCache.get(key)
    if (cached !== undefined) return cached
    const decoded = decodeVector(blob)
    this.cacheVector(model, factId, decoded)
    return decoded
  }

  private invalidateFactEdges(
    factId: FactId,
    at: number,
    recordedAt: number,
    replacementEdgeId: MemoryEdgeId | null = null,
  ): void {
    this.db.prepare(`UPDATE memory_edges
      SET invalidated_at = MAX(valid_from, ?),
          invalidation_recorded_at = ?,
          superseded_by_edge_id = COALESCE(superseded_by_edge_id, ?)
      WHERE fact_id = ? AND invalidated_at IS NULL`)
      .run(at, recordedAt, replacementEdgeId, factId)
  }

  private refreshEntitySummariesAfterInvalidation(factId: FactId, scopeId: string, updatedAt: string): void {
    if (scopeId === '') return
    const entityRows = this.db.prepare('SELECT DISTINCT entity FROM fact_entities WHERE fact_id = ?').all(factId)
    for (const row of entityRows) {
      const entityName = String(row['entity']).trim()
      if (entityName.length >= 2) this.rebuildEntitySummaryRow(scopeId, entityName, updatedAt)
    }
  }

  /**
   * Store a fact, its entities, its optional bi-temporal relation edges, and its indexes in one transaction.
   * @param id - the new fact's id.
   * @param write - the fact to store.
   * @param createdAt - recording time in epoch milliseconds.
   * @param vector - the statement's embedding when the vector index is on.
   * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom`, or `MEMORY_FORBIDDEN` when it is more
   * trusted than the write; nothing is stored.
   * @throws {MemorySqliteError} `MEMORY_SQLITE_SUPERSEDES_UNRELATED` when `supersedes` shares no entity with the write
   * and at least one of them names an entity; nothing is stored or invalidated.
   */
  insertFact(id: FactId, write: MemoryWrite, createdAt: number, vector: StoredVector | undefined): void {
    runInTransaction(this.db, () => {
      this.writeFact(id, write, createdAt, vector)
      const scope = write.scope ?? defaultScopeForResident(write.resident)
      this.logLifecycleEvent({
        spaceId: deriveSpaceId(scope, write.spaceId),
        scopeLayer: scope.layer,
        scopeId: scope.id,
        factId: id,
        operation: 'ADD',
        clientId: normalizeClientId(write.clientId),
        newStatement: write.statement,
        recordedAt: createdAt,
      })
    })
  }

  /**
   * Persist a candidate fact through deterministic Mem0 / OpenMemory `ADD | UPDATE | DELETE | NOOP` reconciliation
   * with Mnemosyne Protected (`pinned`) governance proposal protection.
   * @param id - id to assign if a new fact row is inserted.
   * @param write - candidate fact write.
   * @param createdAt - recording time in epoch milliseconds.
   * @param vector - optional statement embedding.
   * @param localEmbedder - optional local embedder for cosine near-duplicate comparison.
   * @returns reconciliation decision naming affected fact or queued governance proposal ids.
   */
  reconcileFact(
    id: FactId,
    write: MemoryWrite,
    createdAt: number,
    vector: StoredVector | undefined,
    localEmbedder?: LocalSemanticEmbedder,
  ): MemoryReconciliationOutcome {
    return runInTransaction(this.db, () => {
      const scope = write.scope ?? defaultScopeForResident(write.resident)
      const clientId = normalizeClientId(write.clientId)
      const spaceId = deriveSpaceId(scope, write.spaceId)

      // 1. Explicit retraction / negation -> DELETE (or governance queue when protected)
      if (write.retract === true) {
        let match: Row | undefined
        if (write.supersedes !== undefined) {
          match = this.db.prepare(`SELECT id, statement, pinned, valid_from, scope_layer, scope_id FROM facts
            WHERE id = ? AND invalid_at IS NULL`).get(write.supersedes)
        }
        if (match === undefined) {
          const key = write.entity !== undefined && write.predicate !== undefined
            ? conflictKey(write.entity, write.predicate)
            : undefined
          const candidates = key !== undefined
            ? this.db.prepare(`SELECT id, statement, pinned, valid_from, scope_layer, scope_id FROM facts
                WHERE scope_layer = ? AND scope_id = ? AND conflict_key = ? AND invalid_at IS NULL`)
              .all(scope.layer, scope.id, key)
            : this.db.prepare(`SELECT id, statement, pinned, valid_from, scope_layer, scope_id FROM facts
                WHERE scope_layer = ? AND scope_id = ? AND invalid_at IS NULL
                ORDER BY valid_from DESC, id ASC`)
              .all(scope.layer, scope.id)
          if (key !== undefined) {
            match = candidates[0]
          } else {
            const targetEntities = new Set(write.entities.map(entityKey))
            const targetTerms = write.statement.normalize('NFC').toLowerCase()
              .split(/[^\p{L}\p{N}\p{M}]+/u).filter(t => t.length >= 3)
            let bestScore = 0
            for (const row of candidates) {
              const stmt = String(row['statement'])
              const lowerStmt = stmt.toLowerCase()
              const sim = textSimilarity(write.statement, stmt)
              const matchedEntities = [...targetEntities].filter(ent => ent.length >= 2 && lowerStmt.includes(ent))
              const overlap = targetTerms.filter(term => lowerStmt.includes(term)).length
              const strongHit = sim >= 0.42
                || (matchedEntities.length >= 2)
                || (matchedEntities.length >= 1 && (overlap >= 2 || sim >= 0.28))
              if (!strongHit) continue
              const rankScore = sim + matchedEntities.length * 0.25 + overlap * 0.08
              if (rankScore > bestScore) {
                bestScore = rankScore
                match = row
              }
            }
          }
        }
        if (match === undefined) {
          this.logLifecycleEvent({
            spaceId,
            scopeLayer: scope.layer,
            scopeId: scope.id,
            operation: 'NOOP',
            clientId,
            newStatement: write.statement,
            reason: 'No matching active fact to retract',
            recordedAt: createdAt,
          })
          return { operation: 'NOOP', reason: 'retraction-target-not-found' }
        }
        const matchedId = FactId(String(match['id']))
        const matchedStatement = String(match['statement'])
        const matchedScopeLayer = (match['scope_layer'] ?? scope.layer) as MemoryScopeLayer
        const matchedScopeId = String(match['scope_id'] ?? scope.id)
        if (Number(match['pinned'] ?? 0) === 1) {
          const proposalId = this.insertGovernanceProposal({
            spaceId,
            scopeLayer: matchedScopeLayer,
            scopeId: matchedScopeId,
            kind: 'deletion-request',
            targetFactId: matchedId,
            candidateStatement: write.statement,
            entity: write.entity,
            predicate: write.predicate,
            reason: 'Retraction targets a protected (pinned) fact',
            createdAt,
          })
          this.logLifecycleEvent({
            spaceId,
            scopeLayer: matchedScopeLayer,
            scopeId: matchedScopeId,
            factId: matchedId,
            operation: 'NOOP',
            clientId,
            previousStatement: matchedStatement,
            newStatement: write.statement,
            reason: `Protected fact deletion queued (${proposalId})`,
            recordedAt: createdAt,
          })
          return {
            operation: 'NOOP',
            factId: matchedId,
            governanceProposalId: proposalId,
            reason: 'protected-deletion-queued',
          }
        }
        const effectiveAt = Math.max(write.validFrom.getTime(), Number(match['valid_from']))
        const actor = formatActor({ kind: 'system', job: 'supersession' })
        this.db.prepare(`UPDATE facts
          SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?, archived_at = ?
          WHERE id = ?`)
          .run(effectiveAt, actor, `retracted: ${write.statement}`, createdAt, createdAt, matchedId)
        this.invalidateFactEdges(matchedId, effectiveAt, createdAt)
        this.refreshEntitySummariesAfterInvalidation(matchedId, matchedScopeId, new Date(createdAt).toISOString())
        this.logLifecycleEvent({
          spaceId,
          scopeLayer: matchedScopeLayer,
          scopeId: matchedScopeId,
          factId: matchedId,
          operation: 'DELETE',
          clientId,
          previousStatement: matchedStatement,
          reason: write.statement,
          recordedAt: createdAt,
        })
        return { operation: 'DELETE', factId: matchedId, reason: 'retracted' }
      }

      // 2. Explicit semantic UPDATE targeting an existing active fact id (e.g. LLM Mem0 reconciliation)
      const normalizedTarget = conflictPart(write.statement)
      if (write.supersedes !== undefined) {
        const targetRow = this.db.prepare(`SELECT id, statement, trust, valid_from, pinned, scope_layer, scope_id
          FROM facts WHERE id = ? AND invalid_at IS NULL`).get(write.supersedes)
        if (targetRow !== undefined) {
          const targetId = FactId(String(targetRow['id']))
          const targetStatement = String(targetRow['statement'])
          const targetScopeLayer = (targetRow['scope_layer'] ?? scope.layer) as MemoryScopeLayer
          const targetScopeId = String(targetRow['scope_id'] ?? scope.id)
          if (conflictPart(targetStatement) === normalizedTarget) {
            this.db.prepare('UPDATE facts SET access_count = access_count + 1, last_used_at = ? WHERE id = ?')
              .run(createdAt, targetId)
            this.logLifecycleEvent({
              spaceId,
              scopeLayer: targetScopeLayer,
              scopeId: targetScopeId,
              factId: targetId,
              operation: 'NOOP',
              clientId,
              previousStatement: targetStatement,
              newStatement: write.statement,
              reason: 'Semantic update matched existing statement',
              recordedAt: createdAt,
            })
            return { operation: 'NOOP', factId: targetId, reason: 'duplicate' }
          }
          if (Number(targetRow['pinned'] ?? 0) === 1) {
            const proposalId = this.insertGovernanceProposal({
              spaceId,
              scopeLayer: targetScopeLayer,
              scopeId: targetScopeId,
              kind: 'protected-update',
              targetFactId: targetId,
              candidateStatement: write.statement,
              entity: write.entity,
              predicate: write.predicate,
              reason: 'Semantic update targets a protected (pinned) fact',
              createdAt,
            })
            this.logLifecycleEvent({
              spaceId,
              scopeLayer: targetScopeLayer,
              scopeId: targetScopeId,
              factId: targetId,
              operation: 'NOOP',
              clientId,
              previousStatement: targetStatement,
              newStatement: write.statement,
              reason: `Protected update queued (${proposalId})`,
              recordedAt: createdAt,
            })
            return {
              operation: 'NOOP',
              factId: targetId,
              governanceProposalId: proposalId,
              reason: 'protected-update-queued',
            }
          }
          if (isTrustAtLeast(write.trust, targetRow['trust'] as Trust)) {
            const effectiveAt = Math.max(write.validFrom.getTime(), Number(targetRow['valid_from']))
            const actor = formatActor({ kind: 'system', job: 'supersession' })
            this.db.prepare(`UPDATE facts
              SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?
              WHERE id = ?`)
              .run(effectiveAt, actor, `superseded by ${id}`, createdAt, targetId)
            const writeWithoutDirectSupersedes: MemoryWrite = { ...write, supersedes: undefined }
            const createdEdgeIds = this.writeFact(id, writeWithoutDirectSupersedes, createdAt, vector, targetId)
            const replacementEdgeId = createdEdgeIds[0] ?? null
            this.invalidateFactEdges(targetId, effectiveAt, createdAt, replacementEdgeId)
            this.refreshEntitySummariesAfterInvalidation(targetId, targetScopeId, new Date(createdAt).toISOString())
            this.logLifecycleEvent({
              spaceId,
              scopeLayer: scope.layer,
              scopeId: scope.id,
              factId: id,
              operation: 'UPDATE',
              clientId,
              previousStatement: targetStatement,
              newStatement: write.statement,
              reason: `Superseded fact ${targetId}`,
              recordedAt: createdAt,
            })
            return { operation: 'UPDATE', factId: id, supersededFactId: targetId }
          }
        }
      }

      // 3. Exact / case-normalized or high-similarity near-duplicate in same scope -> NOOP (reinforce access_count)
      const activeInScope = this.db.prepare(`SELECT id, statement FROM facts
        WHERE scope_layer = ? AND scope_id = ? AND invalid_at IS NULL`)
        .all(scope.layer, scope.id)
      let duplicateMatch = activeInScope.find(row => conflictPart(String(row['statement'])) === normalizedTarget)
      let duplicateReason = 'duplicate'
      const hasStructuredSlot = write.entity !== undefined && write.predicate !== undefined
      if (duplicateMatch === undefined && !hasStructuredSlot && write.supersedes === undefined) {
        const probeVec = vector?.vector ?? localEmbedder?.embedText(write.statement)
        if (probeVec !== undefined) {
          const probeModel = vector?.model ?? localEmbedder?.model
          for (const row of activeInScope) {
            const rowId = String(row['id'])
            const cached = probeModel === undefined ? undefined : this.vectorCache.get(`${probeModel}:${rowId}`)
            const existingVec = cached ?? (localEmbedder !== undefined ? localEmbedder.embedText(String(row['statement'])) : undefined)
            if (existingVec !== undefined && existingVec.length === probeVec.length && similarity(probeVec, existingVec) >= 0.94) {
              duplicateMatch = row
              duplicateReason = 'near-duplicate'
              break
            }
          }
        }
      }
      if (duplicateMatch !== undefined) {
        const existingId = FactId(String(duplicateMatch['id']))
        const existingStatement = String(duplicateMatch['statement'])
        this.db.prepare('UPDATE facts SET access_count = access_count + 1, last_used_at = ? WHERE id = ?')
          .run(createdAt, existingId)
        this.logLifecycleEvent({
          spaceId,
          scopeLayer: scope.layer,
          scopeId: scope.id,
          factId: existingId,
          operation: 'NOOP',
          clientId,
          previousStatement: existingStatement,
          newStatement: write.statement,
          reason: duplicateReason === 'duplicate' ? 'Exact duplicate reinforced' : 'Near-duplicate reinforced',
          recordedAt: createdAt,
        })
        return { operation: 'NOOP', factId: existingId, reason: duplicateReason }
      }

      // 4. Conflicting value for same (entity, predicate) -> Protected governance proposal OR bi-temporal UPDATE
      const key = write.entity !== undefined && write.predicate !== undefined
        ? conflictKey(write.entity, write.predicate)
        : undefined
      if (key !== undefined) {
        const conflicting = this.db.prepare(`SELECT id, statement, trust, valid_from, pinned FROM facts
          WHERE scope_layer = ? AND scope_id = ? AND conflict_key = ? AND invalid_at IS NULL
          ORDER BY valid_from DESC, id ASC`)
          .all(scope.layer, scope.id, key)
          .filter(row => conflictPart(String(row['statement'])) !== normalizedTarget)

        const pinnedRow = conflicting.find(row => Number(row['pinned'] ?? 0) === 1)
        if (pinnedRow !== undefined) {
          const pinnedId = FactId(String(pinnedRow['id']))
          const pinnedStatement = String(pinnedRow['statement'])
          const proposalId = this.insertGovernanceProposal({
            spaceId,
            scopeLayer: scope.layer,
            scopeId: scope.id,
            kind: 'protected-update',
            targetFactId: pinnedId,
            candidateStatement: write.statement,
            entity: write.entity,
            predicate: write.predicate,
            reason: 'Candidate update conflicts with protected (pinned) fact',
            createdAt,
          })
          this.logLifecycleEvent({
            spaceId,
            scopeLayer: scope.layer,
            scopeId: scope.id,
            factId: pinnedId,
            operation: 'NOOP',
            clientId,
            previousStatement: pinnedStatement,
            newStatement: write.statement,
            reason: `Protected update queued (${proposalId})`,
            recordedAt: createdAt,
          })
          return {
            operation: 'NOOP',
            factId: pinnedId,
            governanceProposalId: proposalId,
            reason: 'protected-update-queued',
          }
        }

        const writeFrom = write.validFrom.getTime()
        const replaceable = conflicting.find(
          row => Number(row['valid_from']) <= writeFrom && isTrustAtLeast(write.trust, row['trust'] as Trust),
        )
        if (replaceable !== undefined) {
          const supersededId = FactId(String(replaceable['id']))
          const previousStatement = String(replaceable['statement'])
          const createdEdgeIds = this.writeFact(id, write, createdAt, vector, supersededId)
          const replacementEdgeId = createdEdgeIds[0] ?? null
          this.invalidateFactEdges(supersededId, writeFrom, createdAt, replacementEdgeId)
          this.refreshEntitySummariesAfterInvalidation(supersededId, scope.id, new Date(createdAt).toISOString())
          this.logLifecycleEvent({
            spaceId,
            scopeLayer: scope.layer,
            scopeId: scope.id,
            factId: id,
            operation: 'UPDATE',
            clientId,
            previousStatement,
            newStatement: write.statement,
            reason: `Superseded fact ${supersededId}`,
            recordedAt: createdAt,
          })
          return { operation: 'UPDATE', factId: id, supersededFactId: supersededId }
        }
      }

      // 5. Novel fact -> ADD
      const writeForAdd: MemoryWrite = write.supersedes === undefined ? write : { ...write, supersedes: undefined }
      this.writeFact(id, writeForAdd, createdAt, vector, undefined)
      this.logLifecycleEvent({
        spaceId,
        scopeLayer: scope.layer,
        scopeId: scope.id,
        factId: id,
        operation: 'ADD',
        clientId,
        newStatement: write.statement,
        recordedAt: createdAt,
      })
      return { operation: 'ADD', factId: id }
    })
  }

  private resolveCanonicalEntityName(scopeId: string, rawName: string): string {
    const trimmed = rawName.trim()
    if (trimmed.length === 0) return trimmed
    const key = entityKey(trimmed)
    const row = this.db.prepare(
      'SELECT canonical_name FROM entity_aliases WHERE scope_id = ? AND alias_key = ?',
    ).get(scopeId, key)
    return row === undefined ? trimmed : String(row['canonical_name'])
  }

  private writeFact(
    id: FactId,
    write: MemoryWrite,
    createdAt: number,
    vector: StoredVector | undefined,
    explicitSupersedesId?: FactId,
  ): MemoryEdgeId[] {
    if (write.supersedes !== undefined) {
      const actor = formatActor({ kind: 'system', job: 'supersession' })
      this.assertSupersessionTrust(write, write.supersedes)
      this.invalidateRow(write.supersedes, write.validFrom.getTime(), `superseded by ${id}`, actor, write.resident, createdAt)
      this.assertSharesEntity(write.supersedes, write.entities)
    }
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const kind: MemoryKind = write.kind ?? 'fact'
    const pinned = write.pinned === true ? 1 : 0
    const key = write.entity === undefined || write.predicate === undefined ? undefined : conflictKey(write.entity, write.predicate)
    const contradictedIds: FactId[] = []
    const ending = key === undefined ? undefined : this.resolveContradictions(id, write, scope, key, createdAt, contradictedIds)
    const actor = ending === undefined ? null : formatActor({ kind: 'system', job: 'supersession' })
    const supersedesFactId = explicitSupersedesId ?? write.supersedes ?? null
    const tagsJson = JSON.stringify(write.tags ?? [])
    const metadataJson = JSON.stringify(write.metadata ?? {})
    this.db.prepare(`INSERT INTO facts (
        id, resident, statement, valid_from, source_session, source_seq, trust, created_at, entity, predicate,
        conflict_key, invalid_at, invalidated_by, invalid_reason, invalidation_recorded_at,
        scope_layer, scope_id, kind, pinned, supersedes_fact_id, tags_json, metadata_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        id, write.resident, write.statement, write.validFrom.getTime(), write.source.session, write.source.seq, write.trust,
        createdAt, write.entity ?? null, write.predicate ?? null, key ?? null, ending?.at ?? null, actor, ending?.reason ?? null,
        ending === undefined ? null : createdAt, scope.layer, scope.id, kind, pinned, supersedesFactId, tagsJson, metadataJson,
      )
    const allEntities: string[] = []
    const existingKeys = new Set<string>()
    const addEntity = (raw: string): void => {
      const canonical = this.resolveCanonicalEntityName(scope.id, raw)
      const k = entityKey(canonical)
      if (k.length === 0 || existingKeys.has(k)) return
      existingKeys.add(k)
      allEntities.push(canonical)
    }
    for (const ent of write.entities) addEntity(ent)
    if (write.relations !== undefined) {
      for (const rel of write.relations) {
        addEntity(rel.sourceEntity)
        addEntity(rel.targetEntity)
      }
    }
    allEntities.forEach((entity, position) => {
      const eKey = entityKey(entity)
      this.db.prepare('INSERT INTO fact_entities (fact_id, position, entity, entity_key) VALUES (?, ?, ?, ?)').run(id, position, entity, eKey)
      this.db.prepare('INSERT OR IGNORE INTO entities (resident, name) VALUES (?, ?)').run(write.resident, eKey)
      this.mergeEntitySummaryRow(
        scope.id,
        entity.trim(),
        'concept',
        write.statement,
        new Date(createdAt).toISOString(),
      )
    })
    this.db.prepare('INSERT INTO facts_fts (statement, fact_id) VALUES (?, ?)').run(write.statement, id)
    if (vector !== undefined) {
      this.db.prepare('INSERT INTO fact_vectors (fact_id, model, dimensions, embedding) VALUES (?, ?, ?, ?)')
        .run(id, vector.model, vector.vector.length, encodeVector(vector.vector))
      this.cacheVector(vector.model, id, vector.vector)
    }
    const createdEdgeIds: MemoryEdgeId[] = []
    if (write.relations !== undefined) {
      for (const rel of write.relations) {
        const edgeId = MemoryEdgeId(randomUUID())
        this.writeEdge(edgeId, {
          resident: write.resident,
          scope,
          sourceEntity: this.resolveCanonicalEntityName(scope.id, rel.sourceEntity),
          relation: rel.relation,
          targetEntity: this.resolveCanonicalEntityName(scope.id, rel.targetEntity),
          factId: id,
          weight: rel.weight ?? 1,
          ...(rel.multiValued === undefined ? {} : { multiValued: rel.multiValued }),
          validFrom: write.validFrom,
        }, createdAt)
        createdEdgeIds.push(edgeId)
      }
    }
    const replacementEdgeId = createdEdgeIds[0] ?? null
    for (const cid of contradictedIds) {
      this.invalidateFactEdges(cid, write.validFrom.getTime(), createdAt, replacementEdgeId)
    }
    return createdEdgeIds
  }

  /**
   * Insert a bi-temporal entity-relation edge, non-destructively superseding older active edges for single-valued
   * `(scope, source_entity, relation)` relations pointing to a different target entity.
   * @param id - new edge id.
   * @param write - edge endpoints, relation, weight, cardinality, and validity interval.
   * @param recordedAt - recording timestamp in epoch milliseconds.
   */
  insertEdge(id: MemoryEdgeId, write: MemoryEdgeWrite, recordedAt: number): void {
    runInTransaction(this.db, () => { this.writeEdge(id, write, recordedAt) })
  }

  private writeEdge(id: MemoryEdgeId, write: MemoryEdgeWrite, recordedAt: number): void {
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    const srcName = this.resolveCanonicalEntityName(scope.id, write.sourceEntity)
    const dstName = this.resolveCanonicalEntityName(scope.id, write.targetEntity)
    const srcKey = entityKey(srcName)
    const relKey = conflictPart(write.relation)
    const dstKey = entityKey(dstName)
    const validFrom = write.validFrom.getTime()
    const validTo = write.validTo === undefined ? null : write.validTo.getTime()
    const weight = Number.isFinite(write.weight) && (write.weight ?? 1) > 0 ? (write.weight ?? 1) : 1
    const multiValued = write.multiValued ?? !isSingleValuedRelation(write.relation)
    this.db.prepare(`INSERT INTO memory_edges (
        id, scope_layer, scope_id, resident, source_entity, source_entity_key, relation, relation_key,
        target_entity, target_entity_key, fact_id, weight, valid_from, valid_to, recorded_at, multi_valued
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        id, scope.layer, scope.id, write.resident, srcName, srcKey, write.relation, relKey,
        dstName, dstKey, write.factId ?? null, weight, validFrom, validTo, recordedAt, multiValued ? 1 : 0,
      )
    this.db.prepare('INSERT OR IGNORE INTO entities (resident, name) VALUES (?, ?)').run(write.resident, srcKey)
    this.db.prepare('INSERT OR IGNORE INTO entities (resident, name) VALUES (?, ?)').run(write.resident, dstKey)
    if (!multiValued) {
      // Non-destructive succession for single-valued relations only.
      this.db.prepare(`UPDATE memory_edges
        SET invalidated_at = ?, invalidation_recorded_at = ?, superseded_by_edge_id = ?
        WHERE id <> ? AND scope_layer = ? AND scope_id = ? AND source_entity_key = ? AND relation_key = ?
          AND target_entity_key <> ? AND multi_valued = 0 AND invalidated_at IS NULL AND valid_from <= ?`)
        .run(validFrom, recordedAt, id, id, scope.layer, scope.id, srcKey, relKey, dstKey, validFrom)
    }
  }

  /**
   * List bi-temporal entity-relation edges for the requested scopes.
   * @param resident - default resident scope owner.
   * @param query - scope filter, optional entity filter, history flag, bi-temporal cutoff, and limit.
   * @returns matching graph edges ordered newest first.
   */
  listEdges(resident: ResidentId, query: MemoryEdgeQuery): MemoryEdge[] {
    const scopes = resolveScopeChain(resident, query.scope, query.scopes, query.layers)
    if (scopes.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    const entityFilter = query.entity === undefined || query.entity.trim() === '' ? null : entityKey(query.entity)
    if (query.asOf !== undefined) {
      const asOfMs = query.asOf instanceof Date ? query.asOf.getTime() : Date.parse(query.asOf)
      if (Number.isNaN(asOfMs)) {
        throw new MemoryError('memory: edge asOf is an invalid date', 'MEMORY_INVALID_REQUEST')
      }
      const recordedByMs = query.recordedBy === undefined
        ? Number.POSITIVE_INFINITY
        : (query.recordedBy instanceof Date ? query.recordedBy.getTime() : Date.parse(query.recordedBy))
      if (Number.isNaN(recordedByMs)) {
        throw new MemoryError('memory: edge recordedBy is an invalid date', 'MEMORY_INVALID_REQUEST')
      }
      const hasCutoff = Number.isFinite(recordedByMs)
      const rows = hasCutoff
        ? this.db.prepare(`SELECT * FROM memory_edges
            WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
              AND valid_from <= ?
              AND recorded_at <= ?
              AND (valid_to IS NULL OR valid_to > ?)
              AND (invalidated_at IS NULL OR invalidated_at > ? OR invalidation_recorded_at > ?)
              AND (? IS NULL OR source_entity_key = ? OR target_entity_key = ?)
            ORDER BY valid_from DESC, recorded_at DESC, id ASC
            LIMIT ?`)
          .all(scopesJson, asOfMs, recordedByMs, asOfMs, asOfMs, recordedByMs, entityFilter, entityFilter, entityFilter, query.limit)
        : this.db.prepare(`SELECT * FROM memory_edges
            WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
              AND valid_from <= ?
              AND (valid_to IS NULL OR valid_to > ?)
              AND (invalidated_at IS NULL OR invalidated_at > ?)
              AND (? IS NULL OR source_entity_key = ? OR target_entity_key = ?)
            ORDER BY valid_from DESC, recorded_at DESC, id ASC
            LIMIT ?`)
          .all(scopesJson, asOfMs, asOfMs, asOfMs, entityFilter, entityFilter, entityFilter, query.limit)
      return rows.map(toEdge)
    }
    const includeInvalidated = query.includeInvalidated ?? true
    const rows = this.db.prepare(`SELECT * FROM memory_edges
      WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
        AND (? = 1 OR invalidated_at IS NULL)
        AND (? IS NULL OR source_entity_key = ? OR target_entity_key = ?)
      ORDER BY valid_from DESC, recorded_at DESC, id ASC
      LIMIT ?`)
      .all(scopesJson, includeInvalidated ? 1 : 0, entityFilter, entityFilter, entityFilter, query.limit)
    return rows.map(toEdge)
  }

  /**
   * Apply the trust-ordered contradiction rule for a new fact of one relationship, inside the caller's transaction.
   */
  private resolveContradictions(
    id: FactId, write: MemoryWrite, scope: MemoryScope, key: string, recordedAt: number, contradictedIds: FactId[],
  ): { at: number; reason: string } | undefined {
    const rows = this.db.prepare(`SELECT id, statement, trust, valid_from, invalid_at, pinned FROM facts
      WHERE scope_layer = ? AND scope_id = ? AND conflict_key = ?`)
      .all(scope.layer, scope.id, key)
    const from = write.validFrom.getTime()
    const statement = conflictPart(write.statement)
    const actor = formatActor({ kind: 'system', job: 'supersession' })
    let ending: { at: number; reason: string } | undefined
    for (const row of rows) {
      const start = Number(row['valid_from'])
      const end = row['invalid_at'] === null ? undefined : Number(row['invalid_at'])
      if (conflictPart(String(row['statement'])) === statement) continue
      if (end !== undefined && end <= start) continue
      const trust = row['trust'] as Trust
      if (start <= from) {
        if (end !== undefined) continue
        if (Number(row['pinned'] ?? 0) === 1 && write.trust !== 'verified') continue
        if (!isTrustAtLeast(write.trust, trust)) continue
        const targetId = FactId(String(row['id']))
        this.db.prepare('UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ? WHERE id = ?')
          .run(from, actor, `contradicted by ${id}`, recordedAt, targetId)
        contradictedIds.push(targetId)
      } else if (isTrustAtLeast(trust, write.trust) && (ending === undefined || start < ending.at)) {
        ending = { at: start, reason: `contradicted by ${String(row['id'])}` }
      }
    }
    return ending
  }

  /**
   * Set `invalid_at` on a fact once, keeping the row.
   * @param id - fact to invalidate.
   * @param at - epoch milliseconds from which the fact no longer holds.
   * @param reason - stored with the invalidation.
   * @param actor - who invalidates it.
   * @param recordedAt - recording time of the invalidation in epoch milliseconds.
   */
  invalidate(id: FactId, at: number, reason: string, actor: MemoryActor, recordedAt: number): void {
    runInTransaction(this.db, () => {
      const prior = this.db.prepare('SELECT statement, scope_layer, scope_id FROM facts WHERE id = ?').get(id)
      this.invalidateRow(id, at, reason, formatActor(actor), actor.kind === 'agent' ? actor.resident : undefined, recordedAt)
      if (prior !== undefined) {
        const scopeLayer = (prior['scope_layer'] ?? 'agent') as MemoryScopeLayer
        const scopeId = String(prior['scope_id'] ?? '')
        this.logLifecycleEvent({
          spaceId: deriveSpaceId({ layer: scopeLayer, id: scopeId }),
          scopeLayer,
          scopeId,
          factId: id,
          operation: 'DELETE',
          clientId: DEFAULT_CLIENT_ID,
          previousStatement: String(prior['statement']),
          reason,
          recordedAt,
        })
      }
    })
  }

  /**
   * Withdraw one resident's currently valid fact inside a single SQLite update and mark `archived_at`.
   * @param resident - resident that owns the fact.
   * @param fact - fact to invalidate.
   * @param at - epoch milliseconds from which the fact no longer holds.
   * @param reason - stored with the invalidation.
   * @param actor - formatted actor string.
   * @param recordedAt - recording time of the withdrawal in epoch milliseconds.
   */
  correctFact(resident: ResidentId, fact: FactId, at: number, reason: string, actor: string, recordedAt: number): void {
    runInTransaction(this.db, () => {
      const prior = this.db.prepare('SELECT statement, scope_layer, scope_id FROM facts WHERE id = ? AND resident = ?').get(fact, resident)
      const result = this.db.prepare(
        `UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?, archived_at = ?
         WHERE id = ? AND resident = ? AND valid_from <= ? AND (invalid_at IS NULL OR invalid_at > ?)`,
      ).run(at, actor, reason, recordedAt, recordedAt, fact, resident, at, at)
      if (result.changes === 0) {
        throw new MemoryError(
          `memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`,
          'MEMORY_FACT_NOT_FOUND',
          { fact },
        )
      }
      this.invalidateFactEdges(fact, at, recordedAt)
      if (prior !== undefined) {
        const scopeLayer = (prior['scope_layer'] ?? 'agent') as MemoryScopeLayer
        const scopeId = String(prior['scope_id'] ?? '')
        this.refreshEntitySummariesAfterInvalidation(fact, scopeId, new Date(recordedAt).toISOString())
        this.logLifecycleEvent({
          spaceId: deriveSpaceId({ layer: scopeLayer, id: scopeId }),
          scopeLayer,
          scopeId,
          factId: fact,
          operation: 'DELETE',
          clientId: DEFAULT_CLIENT_ID,
          previousStatement: String(prior['statement']),
          reason,
          recordedAt,
        })
      }
    })
  }

  /**
   * Supersede an existing fact with an updated statement, entities, scope, or kind while preserving history.
   * @param resident - owner resident.
   * @param fact - fact id to supersede.
   * @param update - new fields.
   * @param newId - id for the superseding row.
   * @param createdAt - recording time in epoch milliseconds.
   * @param vector - embedding for the updated statement.
   * @returns the new fact id.
   */
  updateFact(
    resident: ResidentId,
    fact: FactId,
    update: MemoryFactUpdate,
    newId: FactId,
    createdAt: number,
    vector: StoredVector | undefined,
  ): FactId {
    return runInTransaction(this.db, () => {
      const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE f.id = ? AND f.resident = ?`).get(fact, resident)
      if (row === undefined) {
        throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing or belongs to another resident`, 'MEMORY_FACT_NOT_FOUND', { fact })
      }
      const prior = toFact(row)
      if (prior.invalidAt !== undefined) {
        throw new MemoryError(`memory: fact ${fact} is already invalidated`, 'MEMORY_FACT_ALREADY_INVALID', { fact })
      }
      const requestedAt = update.at?.getTime() ?? createdAt
      const effectiveAt = Math.max(requestedAt, prior.validFrom.getTime())
      const actor = formatActor({ kind: 'system', job: 'supersession' })
      this.invalidateRow(fact, effectiveAt, `edited into ${newId}`, actor, resident, createdAt)
      const nextWrite: MemoryWrite = {
        resident,
        scope: update.scope ?? prior.scope ?? defaultScopeForResident(resident),
        kind: update.kind ?? prior.kind ?? 'fact',
        statement: update.statement,
        entities: update.entities ?? prior.entities,
        ...(update.entity !== undefined
          ? { entity: update.entity }
          : prior.entity === undefined ? {} : { entity: prior.entity }),
        ...(update.predicate !== undefined
          ? { predicate: update.predicate }
          : prior.predicate === undefined ? {} : { predicate: prior.predicate }),
        ...(update.tags !== undefined
          ? { tags: update.tags }
          : prior.tags === undefined ? {} : { tags: prior.tags }),
        ...(update.metadata !== undefined
          ? { metadata: update.metadata }
          : prior.metadata === undefined ? {} : { metadata: prior.metadata }),
        validFrom: new Date(effectiveAt),
        source: prior.source,
        trust: prior.trust,
        pinned: prior.pinned,
      }
      this.writeFact(newId, nextWrite, createdAt, vector, fact)
      const scope = nextWrite.scope ?? defaultScopeForResident(resident)
      this.refreshEntitySummariesAfterInvalidation(fact, scope.id, new Date(createdAt).toISOString())
      this.logLifecycleEvent({
        spaceId: deriveSpaceId(scope),
        scopeLayer: scope.layer,
        scopeId: scope.id,
        factId: newId,
        operation: 'UPDATE',
        clientId: DEFAULT_CLIENT_ID,
        previousStatement: prior.statement,
        newStatement: update.statement,
        reason: `Edited fact ${fact}`,
        recordedAt: createdAt,
      })
      return newId
    })
  }

  /**
   * Toggle OpenMemory `Paused` state on one resident-owned fact and log a `PAUSE` or `RESUME` lifecycle event.
   * @param resident - owner resident.
   * @param fact - fact id to pause or resume.
   * @param paused - true to pause injection and recall, false to resume.
   * @param clientId - client attribution id.
   * @param recordedAt - recording timestamp in epoch milliseconds.
   */
  pauseFact(resident: ResidentId, fact: FactId, paused: boolean, clientId: string | undefined, recordedAt: number): void {
    runInTransaction(this.db, () => {
      const row = this.db.prepare('SELECT statement, scope_layer, scope_id FROM facts WHERE id = ? AND resident = ?').get(fact, resident)
      if (row === undefined) {
        throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing or belongs to another resident`, 'MEMORY_FACT_NOT_FOUND', { fact })
      }
      const pausedAt = paused ? new Date(recordedAt).toISOString() : null
      this.db.prepare('UPDATE facts SET paused_at = ? WHERE id = ? AND resident = ?').run(pausedAt, fact, resident)
      const scopeLayer = (row['scope_layer'] ?? 'agent') as MemoryScopeLayer
      const scopeId = String(row['scope_id'] ?? '')
      this.logLifecycleEvent({
        spaceId: deriveSpaceId({ layer: scopeLayer, id: scopeId }),
        scopeLayer,
        scopeId,
        factId: fact,
        operation: paused ? 'PAUSE' : 'RESUME',
        clientId: normalizeClientId(clientId),
        previousStatement: String(row['statement']),
        newStatement: String(row['statement']),
        reason: paused ? 'Paused from recall and prompt injection' : 'Resumed into active recall and prompt injection',
        recordedAt,
      })
    })
  }

  /**
   * Record a `RECALL` lifecycle event for per-client analytics without modifying fact rows.
   * @param scopes - searched scope chain.
   * @param factIds - recalled fact ids.
   * @param queryText - recall query text.
   * @param clientId - client attribution id.
   * @param recordedAt - recording timestamp in epoch milliseconds.
   */
  logRecallEvent(
    scopes: readonly MemoryScope[],
    factIds: readonly FactId[],
    queryText: string,
    clientId: string | undefined,
    recordedAt: number,
  ): void {
    const primary = scopes.find(s => s.layer === 'space' || s.layer === 'project') ?? scopes[0]
    this.logLifecycleEvent({
      spaceId: deriveSpaceId(primary),
      scopeLayer: primary?.layer,
      scopeId: primary?.id,
      factId: factIds[0],
      operation: 'RECALL',
      clientId: normalizeClientId(clientId),
      newStatement: queryText.slice(0, 240),
      reason: `Recalled ${factIds.length} facts`,
      recordedAt,
    })
  }

  /**
   * List persisted lifecycle audit events newest first.
   * @param query - optional scope, space, client, operation filters and limit.
   * @returns matching lifecycle events.
   */
  listLifecycleEvents(query: MemoryLifecycleQuery): MemoryLifecycleEvent[] {
    const scopesJson = query.scopes !== undefined && query.scopes.length > 0 ? encodeScopesJson(query.scopes) : null
    const spaceId = query.spaceId?.trim() || null
    const clientId = query.clientId?.trim() || null
    const operation = query.operation ?? null
    const rows = this.db.prepare(`SELECT id, space_id, scope_layer, scope_id, fact_id, operation, client_id,
        previous_statement, new_statement, reason, recorded_at
      FROM memory_lifecycle_events
      WHERE (? IS NULL OR json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?)) OR (? IS NOT NULL AND space_id = ?))
        AND (? IS NULL OR client_id = ?)
        AND (? IS NULL OR operation = ?)
      ORDER BY recorded_at DESC, rowid DESC
      LIMIT ?`)
      .all(scopesJson, scopesJson, spaceId, spaceId, clientId, clientId, operation, operation, query.limit)
    return rows.map((row): MemoryLifecycleEvent => ({
      id: String(row['id']),
      ...(row['space_id'] === null ? {} : { spaceId: String(row['space_id']) }),
      ...(row['scope_layer'] === null ? {} : { scopeLayer: row['scope_layer'] as MemoryScopeLayer }),
      ...(row['scope_id'] === null ? {} : { scopeId: String(row['scope_id']) }),
      ...(row['fact_id'] === null ? {} : { factId: FactId(String(row['fact_id'])) }),
      operation: row['operation'] as MemoryLifecycleOperation,
      clientId: String(row['client_id']),
      ...(row['previous_statement'] === null ? {} : { previousStatement: String(row['previous_statement']) }),
      ...(row['new_statement'] === null ? {} : { newStatement: String(row['new_statement']) }),
      ...(row['reason'] === null ? {} : { reason: String(row['reason']) }),
      recordedAt: String(row['recorded_at']),
    }))
  }

  /**
   * Aggregate per-client / harness operation counts from `memory_lifecycle_events`.
   * @param query - optional scope, space, and client filters.
   * @returns per-client analytics ordered by total events descending.
   */
  getClientAccessAnalytics(
    query?: Omit<MemoryLifecycleQuery, 'limit' | 'operation'>,
  ): MemoryClientAnalytics[] {
    const scopesJson = query?.scopes !== undefined && query.scopes.length > 0 ? encodeScopesJson(query.scopes) : null
    const spaceId = query?.spaceId?.trim() || null
    const clientId = query?.clientId?.trim() || null
    const rows = this.db.prepare(`SELECT
        client_id,
        COUNT(*) AS total_events,
        SUM(CASE WHEN operation = 'ADD' THEN 1 ELSE 0 END) AS adds,
        SUM(CASE WHEN operation = 'UPDATE' THEN 1 ELSE 0 END) AS updates,
        SUM(CASE WHEN operation = 'DELETE' THEN 1 ELSE 0 END) AS deletes,
        SUM(CASE WHEN operation = 'NOOP' THEN 1 ELSE 0 END) AS noops,
        SUM(CASE WHEN operation IN ('PAUSE', 'RESUME') THEN 1 ELSE 0 END) AS pauses,
        SUM(CASE WHEN operation = 'RECALL' THEN 1 ELSE 0 END) AS recalls,
        MAX(recorded_at) AS last_activity_at
      FROM memory_lifecycle_events
      WHERE (? IS NULL OR json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?)) OR (? IS NOT NULL AND space_id = ?))
        AND (? IS NULL OR client_id = ?)
      GROUP BY client_id
      ORDER BY total_events DESC, client_id ASC`)
      .all(scopesJson, scopesJson, spaceId, spaceId, clientId, clientId)
    return rows.map((row): MemoryClientAnalytics => ({
      clientId: String(row['client_id']),
      totalEvents: Number(row['total_events']),
      adds: Number(row['adds']),
      updates: Number(row['updates']),
      deletes: Number(row['deletes']),
      noops: Number(row['noops']),
      pauses: Number(row['pauses']),
      recalls: Number(row['recalls']),
      lastActivityAt: String(row['last_activity_at']),
    }))
  }

  /**
   * List persisted Mnemosyne governance proposals newest first.
   * @param query - optional scope, space, status filter, and limit.
   * @returns matching governance proposals.
   */
  listGovernanceProposals(query: MemoryGovernanceQuery): MemoryGovernanceProposal[] {
    const scopesJson = query.scopes !== undefined && query.scopes.length > 0 ? encodeScopesJson(query.scopes) : null
    const spaceId = query.spaceId?.trim() || null
    const status = query.status === undefined || query.status === 'all' ? null : query.status
    const rows = this.db.prepare(`SELECT id, space_id, scope_layer, scope_id, kind, target_fact_id,
        candidate_statement, entity, predicate, reason, status, created_at, resolved_at
      FROM memory_governance_proposals
      WHERE (? IS NULL OR json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?)) OR (? IS NOT NULL AND space_id = ?))
        AND (? IS NULL OR status = ?)
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?`)
      .all(scopesJson, scopesJson, spaceId, spaceId, status, status, query.limit)
    return rows.map((row): MemoryGovernanceProposal => ({
      id: String(row['id']),
      ...(row['space_id'] === null ? {} : { spaceId: String(row['space_id']) }),
      ...(row['scope_layer'] === null ? {} : { scopeLayer: row['scope_layer'] as MemoryScopeLayer }),
      ...(row['scope_id'] === null ? {} : { scopeId: String(row['scope_id']) }),
      kind: row['kind'] as MemoryGovernanceProposalKind,
      ...(row['target_fact_id'] === null ? {} : { targetFactId: FactId(String(row['target_fact_id'])) }),
      ...(row['candidate_statement'] === null ? {} : { candidateStatement: String(row['candidate_statement']) }),
      ...(row['entity'] === null ? {} : { entity: String(row['entity']) }),
      ...(row['predicate'] === null ? {} : { predicate: String(row['predicate']) }),
      ...(row['reason'] === null ? {} : { reason: String(row['reason']) }),
      status: row['status'] as MemoryGovernanceProposalStatus,
      createdAt: String(row['created_at']),
      ...(row['resolved_at'] === null ? {} : { resolvedAt: String(row['resolved_at']) }),
    }))
  }

  /**
   * Look up a single governance proposal by id.
   * @param proposalId - governance proposal id.
   * @returns the proposal if present, otherwise `undefined`.
   */
  getGovernanceProposal(proposalId: string): MemoryGovernanceProposal | undefined {
    const row = this.db.prepare(`SELECT id, space_id, scope_layer, scope_id, kind, target_fact_id,
        candidate_statement, entity, predicate, reason, status, created_at, resolved_at
      FROM memory_governance_proposals WHERE id = ?`).get(proposalId)
    if (row === undefined) return undefined
    return {
      id: String(row['id']),
      ...(row['space_id'] === null ? {} : { spaceId: String(row['space_id']) }),
      ...(row['scope_layer'] === null ? {} : { scopeLayer: row['scope_layer'] as MemoryScopeLayer }),
      ...(row['scope_id'] === null ? {} : { scopeId: String(row['scope_id']) }),
      kind: row['kind'] as MemoryGovernanceProposalKind,
      ...(row['target_fact_id'] === null ? {} : { targetFactId: FactId(String(row['target_fact_id'])) }),
      ...(row['candidate_statement'] === null ? {} : { candidateStatement: String(row['candidate_statement']) }),
      ...(row['entity'] === null ? {} : { entity: String(row['entity']) }),
      ...(row['predicate'] === null ? {} : { predicate: String(row['predicate']) }),
      ...(row['reason'] === null ? {} : { reason: String(row['reason']) }),
      status: row['status'] as MemoryGovernanceProposalStatus,
      createdAt: String(row['created_at']),
      ...(row['resolved_at'] === null ? {} : { resolvedAt: String(row['resolved_at']) }),
    }
  }

  /**
   * Resolve a pending Mnemosyne governance proposal (`approve`, `keep-existing`, or `reject`).
   * @param resident - owner resident.
   * @param proposalId - proposal id.
   * @param action - human governance decision.
   * @param actor - actor applying the decision.
   * @param at - effective timestamp in epoch milliseconds.
   * @param recordedAt - recording timestamp in epoch milliseconds.
   * @param newFactId - fact id to assign when approving a protected update.
   * @param vector - embedding for the candidate statement when approving a protected update.
   * @returns new active fact id when a protected update was approved, otherwise `undefined`.
   */
  resolveGovernanceProposal(
    resident: ResidentId,
    proposalId: string,
    action: MemoryGovernanceResolutionAction,
    actor: MemoryActor,
    at: number,
    recordedAt: number,
    newFactId: FactId,
    vector: StoredVector | undefined,
  ): FactId | undefined {
    return runInTransaction(this.db, () => {
      const proposal = this.getGovernanceProposal(proposalId)
      if (proposal === undefined) {
        throw new MemoryError(`memory: governance proposal "${proposalId}" not found`, 'MEMORY_FACT_NOT_FOUND')
      }
      if (proposal.status !== 'pending') {
        throw new MemoryError(`memory: governance proposal "${proposalId}" is already ${proposal.status}`, 'MEMORY_INVALID_REQUEST')
      }
      const resolvedIso = new Date(recordedAt).toISOString()
      const actorStr = formatActor(actor)

      if (action === 'keep-existing' || action === 'reject') {
        const nextStatus: MemoryGovernanceProposalStatus = action === 'keep-existing' ? 'kept-existing' : 'rejected'
        this.db.prepare('UPDATE memory_governance_proposals SET status = ?, resolved_at = ? WHERE id = ?')
          .run(nextStatus, resolvedIso, proposalId)
        this.logLifecycleEvent({
          spaceId: proposal.spaceId ?? null,
          scopeLayer: proposal.scopeLayer,
          scopeId: proposal.scopeId,
          factId: proposal.targetFactId,
          operation: 'NOOP',
          clientId: DEFAULT_CLIENT_ID,
          newStatement: proposal.candidateStatement,
          reason: `Governance ${nextStatus} (${proposalId}) by ${actorStr}`,
          recordedAt,
        })
        return undefined
      }

      // action === 'approve'
      if (proposal.kind === 'deletion-request' && proposal.targetFactId !== undefined) {
        const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE f.id = ? AND f.resident = ?`)
          .get(proposal.targetFactId, resident)
        if (row === undefined) {
          throw new MemoryError(`memory: target fact ${proposal.targetFactId} for resident "${resident}" not found`, 'MEMORY_FACT_NOT_FOUND', { fact: proposal.targetFactId })
        }
        const prior = toFact(row)
        const effectiveAt = Math.max(at, prior.validFrom.getTime())
        if (prior.invalidAt === undefined) {
          this.db.prepare(`UPDATE facts
            SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?, archived_at = ?
            WHERE id = ?`)
            .run(effectiveAt, actorStr, `governance approved deletion ${proposalId}`, recordedAt, recordedAt, prior.id)
          this.invalidateFactEdges(prior.id, effectiveAt, recordedAt)
          this.refreshEntitySummariesAfterInvalidation(prior.id, prior.scope?.id ?? proposal.scopeId ?? '', resolvedIso)
        }
        this.db.prepare("UPDATE memory_governance_proposals SET status = 'approved', resolved_at = ? WHERE id = ?")
          .run(resolvedIso, proposalId)
        this.logLifecycleEvent({
          spaceId: proposal.spaceId ?? null,
          scopeLayer: prior.scope?.layer ?? proposal.scopeLayer,
          scopeId: prior.scope?.id ?? proposal.scopeId,
          factId: prior.id,
          operation: 'DELETE',
          clientId: DEFAULT_CLIENT_ID,
          previousStatement: prior.statement,
          reason: `Governance approved deletion (${proposalId}) by ${actorStr}`,
          recordedAt,
        })
        return undefined
      }

      if (proposal.targetFactId === undefined || proposal.candidateStatement === undefined) {
        this.db.prepare("UPDATE memory_governance_proposals SET status = 'approved', resolved_at = ? WHERE id = ?")
          .run(resolvedIso, proposalId)
        return undefined
      }

      const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE f.id = ? AND f.resident = ?`)
        .get(proposal.targetFactId, resident)
      if (row === undefined) {
        throw new MemoryError(`memory: target fact ${proposal.targetFactId} for resident "${resident}" not found`, 'MEMORY_FACT_NOT_FOUND', { fact: proposal.targetFactId })
      }
      const prior = toFact(row)
      const effectiveAt = Math.max(at, prior.validFrom.getTime())
      if (prior.invalidAt === undefined) {
        this.invalidateRow(prior.id, effectiveAt, `governance approved update ${newFactId}`, actorStr, resident, recordedAt)
      }
      const nextScope = prior.scope ?? (
        proposal.scopeLayer !== undefined && proposal.scopeId !== undefined
          ? { layer: proposal.scopeLayer, id: proposal.scopeId }
          : defaultScopeForResident(resident)
      )
      const createdEdges = this.writeFact(newFactId, {
        resident,
        scope: nextScope,
        kind: prior.kind ?? 'fact',
        statement: proposal.candidateStatement,
        entities: prior.entities,
        ...(proposal.entity !== undefined
          ? { entity: proposal.entity }
          : prior.entity === undefined ? {} : { entity: prior.entity }),
        ...(proposal.predicate !== undefined
          ? { predicate: proposal.predicate }
          : prior.predicate === undefined ? {} : { predicate: prior.predicate }),
        validFrom: new Date(effectiveAt),
        source: prior.source,
        trust: 'verified',
        pinned: prior.pinned,
      }, recordedAt, vector, prior.id)
      this.invalidateFactEdges(prior.id, effectiveAt, recordedAt, createdEdges[0] ?? null)
      this.refreshEntitySummariesAfterInvalidation(prior.id, nextScope.id, resolvedIso)
      this.db.prepare("UPDATE memory_governance_proposals SET status = 'approved', resolved_at = ? WHERE id = ?")
        .run(resolvedIso, proposalId)
      this.logLifecycleEvent({
        spaceId: proposal.spaceId ?? deriveSpaceId(nextScope),
        scopeLayer: nextScope.layer,
        scopeId: nextScope.id,
        factId: newFactId,
        operation: 'UPDATE',
        clientId: DEFAULT_CLIENT_ID,
        previousStatement: prior.statement,
        newStatement: proposal.candidateStatement,
        reason: `Governance approved protected update (${proposalId}) by ${actorStr}`,
        recordedAt,
      })
      return newFactId
    })
  }

  private logLifecycleEvent(event: {
    readonly spaceId?: string | null | undefined
    readonly scopeLayer?: MemoryScopeLayer | undefined
    readonly scopeId?: string | undefined
    readonly factId?: FactId | undefined
    readonly operation: MemoryLifecycleOperation
    readonly clientId: string
    readonly previousStatement?: string | undefined
    readonly newStatement?: string | undefined
    readonly reason?: string | undefined
    readonly recordedAt: number
  }): void {
    this.db.prepare(`INSERT INTO memory_lifecycle_events (
        id, space_id, scope_layer, scope_id, fact_id, operation, client_id,
        previous_statement, new_statement, reason, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        randomUUID(),
        event.spaceId ?? null,
        event.scopeLayer ?? null,
        event.scopeId ?? null,
        event.factId ?? null,
        event.operation,
        event.clientId,
        event.previousStatement ?? null,
        event.newStatement ?? null,
        event.reason ?? null,
        new Date(event.recordedAt).toISOString(),
      )
  }

  private insertGovernanceProposal(proposal: {
    readonly spaceId?: string | null | undefined
    readonly scopeLayer?: MemoryScopeLayer | undefined
    readonly scopeId?: string | undefined
    readonly kind: MemoryGovernanceProposalKind
    readonly targetFactId?: FactId | undefined
    readonly candidateStatement?: string | undefined
    readonly entity?: string | undefined
    readonly predicate?: string | undefined
    readonly reason?: string | undefined
    readonly createdAt: number
  }): string {
    const id = `gov-${randomUUID()}`
    this.db.prepare(`INSERT INTO memory_governance_proposals (
        id, space_id, scope_layer, scope_id, kind, target_fact_id,
        candidate_statement, entity, predicate, reason, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(
        id,
        proposal.spaceId ?? null,
        proposal.scopeLayer ?? null,
        proposal.scopeId ?? null,
        proposal.kind,
        proposal.targetFactId ?? null,
        proposal.candidateStatement ?? null,
        proposal.entity ?? null,
        proposal.predicate ?? null,
        proposal.reason ?? null,
        new Date(proposal.createdAt).toISOString(),
      )
    return id
  }

  /**
   * Toggle the pinned state on one resident-owned fact.
   * @param resident - owner resident.
   * @param fact - fact id to pin or unpin.
   * @param pinned - desired pinned boolean.
   */
  setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean): void {
    const result = this.db.prepare('UPDATE facts SET pinned = ? WHERE id = ? AND resident = ?').run(pinned ? 1 : 0, fact, resident)
    if (result.changes === 0) {
      throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing or belongs to another resident`, 'MEMORY_FACT_NOT_FOUND', { fact })
    }
  }

  /**
   * Restore a soft-archived or invalidated fact by inserting an active copy preserving original history.
   * @param resident - owner resident.
   * @param fact - archived fact id to restore.
   * @param newId - id for the restored copy.
   * @param at - instant the restored copy holds from.
   * @param createdAt - recording time in epoch milliseconds.
   * @param vector - optional vector for the restored statement.
   * @returns id of the newly active restored fact.
   */
  restoreFact(
    resident: ResidentId,
    fact: FactId,
    newId: FactId,
    at: number,
    createdAt: number,
    vector: StoredVector | undefined,
  ): FactId {
    return runInTransaction(this.db, () => {
      const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE f.id = ? AND f.resident = ?`).get(fact, resident)
      if (row === undefined) {
        throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing or belongs to another resident`, 'MEMORY_FACT_NOT_FOUND', { fact })
      }
      const prior = toFact(row)
      if (prior.invalidAt === undefined) return prior.id
      const effectiveAt = Math.max(at, prior.validFrom.getTime())
      this.writeFact(newId, {
        resident,
        scope: prior.scope ?? defaultScopeForResident(resident),
        kind: prior.kind ?? 'fact',
        statement: prior.statement,
        entities: prior.entities,
        ...(prior.entity === undefined ? {} : { entity: prior.entity }),
        ...(prior.predicate === undefined ? {} : { predicate: prior.predicate }),
        validFrom: new Date(effectiveAt),
        source: prior.source,
        trust: prior.trust,
        pinned: prior.pinned,
      }, createdAt, vector)
      return newId
    })
  }

  /**
   * Resolve a contradiction by withdrawing each losing fact and marking associated edges invalidated.
   * @param resident - owner resident.
   * @param winnerFactId - chosen winning fact.
   * @param loserFactIds - conflicting facts to withdraw.
   * @param at - invalidation instant in epoch milliseconds.
   * @param actor - actor resolving the conflict.
   * @param recordedAt - recording timestamp in epoch milliseconds.
   */
  resolveContradiction(
    resident: ResidentId,
    winnerFactId: FactId,
    loserFactIds: readonly FactId[],
    at: number,
    actor: MemoryActor,
    recordedAt: number,
  ): void {
    runInTransaction(this.db, () => {
      const winner = this.db.prepare('SELECT id FROM facts WHERE id = ? AND resident = ? AND invalid_at IS NULL').get(winnerFactId, resident)
      if (winner === undefined) {
        throw new MemoryError(`memory: winning fact ${winnerFactId} is missing or inactive`, 'MEMORY_FACT_NOT_FOUND', { fact: winnerFactId })
      }
      const actorStr = formatActor(actor)
      const winnerEdge = this.db.prepare('SELECT id FROM memory_edges WHERE fact_id = ? AND invalidated_at IS NULL LIMIT 1').get(winnerFactId)
      const winnerEdgeId = winnerEdge === undefined ? null : String(winnerEdge['id'])
      for (const loserId of loserFactIds) {
        if (loserId === winnerFactId) continue
        const row = this.db.prepare('SELECT valid_from, invalid_at FROM facts WHERE id = ? AND resident = ?').get(loserId, resident)
        if (row === undefined || row['invalid_at'] !== null) continue
        const effectiveAt = Math.max(at, Number(row['valid_from']))
        this.invalidateRow(loserId, effectiveAt, `resolved in favor of ${winnerFactId}`, actorStr, resident, recordedAt)
        this.invalidateFactEdges(loserId, effectiveAt, recordedAt, winnerEdgeId === null ? null : MemoryEdgeId(winnerEdgeId))
      }
    })
  }

  /** Runs inside the caller's transaction, whose rollback undoes an invalidation made before the throw. */
  private assertSharesEntity(superseded: FactId, entities: readonly string[]): void {
    if (entities.length === 0) {
      const hasEntity = this.db.prepare('SELECT 1 FROM fact_entities WHERE fact_id = ? LIMIT 1').get(superseded)
      if (hasEntity === undefined) return
    } else {
      const shared = this.db.prepare(`SELECT 1 FROM fact_entities WHERE fact_id = ?
        AND entity_key IN (SELECT value FROM json_each(?)) LIMIT 1`).get(superseded, JSON.stringify(entities.map(entityKey)))
      if (shared !== undefined) return
    }
    throw new MemorySqliteError(
      `memory-sqlite: fact ${superseded} shares no entity with the new fact, so it is not superseded; name a common entity in both or invalidate it separately`,
      'MEMORY_SQLITE_SUPERSEDES_UNRELATED',
      { fact: superseded },
    )
  }

  /** Runs inside the caller's transaction. `owner` restricts the fact to one resident. */
  private invalidateRow(id: FactId, at: number, reason: string, actor: string, owner: ResidentId | undefined, recordedAt: number): void {
    const row = this.db.prepare('SELECT resident, valid_from, invalid_at FROM facts WHERE id = ?').get(id)
    if (row === undefined) throw new MemoryError(`memory: unknown fact ${id}`, 'MEMORY_FACT_NOT_FOUND', { fact: id })
    if (owner !== undefined && row['resident'] !== owner) {
      throw new MemoryError(`memory: fact ${id} belongs to another resident`, 'MEMORY_FORBIDDEN', { fact: id })
    }
    if (row['invalid_at'] !== null) {
      throw new MemoryError(`memory: fact ${id} is already invalidated`, 'MEMORY_FACT_ALREADY_INVALID', { fact: id })
    }
    if (at < Number(row['valid_from'])) {
      throw new MemoryError(`memory: fact ${id} cannot be invalidated before it became valid`, 'MEMORY_INVALID_INTERVAL', { fact: id })
    }
    this.db.prepare('UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ? WHERE id = ?')
      .run(at, actor, reason, recordedAt, id)
    this.invalidateFactEdges(id, at, recordedAt)
  }

  /**
   * Page through the facts that hold at an instant for a resident.
   * @param resident - whose facts.
   * @param now - epoch milliseconds the facts must hold at.
   * @param limit - page size.
   * @param after - last fact of the previous page.
   * @returns up to `limit` facts by later `validFrom`, then smaller id, and the fact that continues the list.
   */
  listCurrent(
    resident: ResidentId,
    now: number,
    limit: number,
    after: FactId | undefined,
  ): { facts: MemoryFact[]; next: FactId | undefined } {
    let anchor: number | null = null
    if (after !== undefined) {
      const row = this.db.prepare('SELECT valid_from FROM facts WHERE id = ? AND resident = ?').get(after, resident)
      if (row === undefined) throw new MemoryError(`memory: unknown fact ${after}`, 'MEMORY_FACT_NOT_FOUND', { fact: after })
      anchor = Number(row['valid_from'])
    }
    const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f
      WHERE f.resident = ? AND f.valid_from <= ? AND (f.invalid_at IS NULL OR f.invalid_at > ?)
        AND (? IS NULL OR f.valid_from < ? OR (f.valid_from = ? AND f.id > ?))
      ORDER BY f.valid_from DESC, f.id ASC LIMIT ?`).all(resident, now, now, anchor, anchor, anchor, after ?? null, limit + 1)
    const facts = rows.slice(0, limit).map(row => toFact(row))
    const last = facts.at(-1)
    return { facts, next: rows.length > limit && last !== undefined ? last.id : undefined }
  }

  /**
   * List facts across scope layers, kinds, search terms, and optional archived history.
   * @param query - explorer filter request.
   * @param now - current epoch milliseconds.
   * @returns matching facts ordered by pinned state, descending valid time, and id, continuing strictly after the scoped cursor.
   */
  listFacts(query: MemoryListQuery, now: number): { facts: MemoryFact[]; next: FactId | undefined } {
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    if (scopes.length === 0) return { facts: [], next: undefined }
    const scopesJson = encodeScopesJson(scopes)
    const includeArchived = query.includeArchived === true
    const includePaused = query.includePaused !== false
    const kindsJson = query.kinds === undefined || query.kinds.length === 0 ? null : JSON.stringify(query.kinds)
    const trustFilter = query.trust ?? null
    const pinnedOnly = query.pinnedOnly === true ? 1 : 0
    const pausedOnly = query.pausedOnly === true ? 1 : 0
    const entityFilter = query.entity === undefined || query.entity.trim() === '' ? null : entityKey(query.entity)
    const tagsJson = query.tags === undefined || query.tags.length === 0
      ? null
      : JSON.stringify(query.tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))
    const needle = query.search === undefined || query.search.trim() === '' ? null : `%${query.search.trim().toLowerCase()}%`
    let anchorPinned: number | null = null
    let anchorTime: number | null = null
    if (query.after !== undefined) {
      const anchor = this.db.prepare(`SELECT pinned, valid_from FROM facts
        WHERE id = ? AND json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))`)
        .get(query.after, scopesJson)
      if (anchor === undefined) {
        throw new MemoryError(`memory: unknown fact ${query.after}`, 'MEMORY_FACT_NOT_FOUND', { fact: query.after })
      }
      anchorPinned = Number(anchor['pinned'])
      anchorTime = Number(anchor['valid_from'])
    }
    const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f
      WHERE json_array(f.scope_layer, f.scope_id) IN (SELECT value FROM json_each(?))
        AND (? = 1 OR (f.valid_from <= ? AND (f.invalid_at IS NULL OR f.invalid_at > ?)))
        AND (? = 1 OR f.paused_at IS NULL)
        AND (? = 0 OR f.pinned = 1)
        AND (? = 0 OR f.paused_at IS NOT NULL)
        AND (? IS NULL OR f.trust = ?)
        AND (? IS NULL OR f.kind IN (SELECT value FROM json_each(?)))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM fact_entities fe WHERE fe.fact_id = f.id AND fe.entity_key = ?))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(f.tags_json) t WHERE lower(t.value) IN (SELECT value FROM json_each(?))))
        AND (? IS NULL OR lower(f.statement) LIKE ? OR lower(COALESCE(f.entity, '')) LIKE ?)
        AND (? IS NULL OR f.pinned < ? OR (f.pinned = ?
          AND (f.valid_from < ? OR (f.valid_from = ? AND f.id > ?))))
      ORDER BY f.pinned DESC, f.valid_from DESC, f.id ASC
      LIMIT ?`)
      .all(
        scopesJson, includeArchived ? 1 : 0, now, now, includePaused ? 1 : 0, pinnedOnly, pausedOnly,
        trustFilter, trustFilter, kindsJson, kindsJson, entityFilter, entityFilter, tagsJson, tagsJson,
        needle, needle, needle, anchorPinned, anchorPinned, anchorPinned, anchorTime, anchorTime, query.after ?? null, query.limit + 1,
      )
    const facts = rows.slice(0, query.limit).map(row => toFact(row))
    const last = facts.at(-1)
    return { facts, next: rows.length > query.limit && last !== undefined ? last.id : undefined }
  }

  /**
   * Check the owner and validity interval of one fact without changing its recall weight or use time.
   * @param resident - resident whose fact is addressed.
   * @param fact - exact fact id.
   * @param now - sampled provider time in epoch milliseconds.
   * @returns whether the resident owns the fact and it holds at `now`.
   */
  hasCurrentFact(resident: ResidentId, fact: FactId, now: number): boolean {
    return this.db.prepare(`SELECT 1 FROM facts
      WHERE id = ? AND resident = ? AND valid_from <= ? AND (invalid_at IS NULL OR invalid_at > ?)`)
      .get(fact, resident, now, now) !== undefined
  }

  /**
   * Collect facts surfaced by FTS5 lexical search, exact entities, dense vector similarity, and multi-hop PPR.
   * @param plan - the resolved query across the scope chain.
   * @returns merged candidates with all signal components plus PPR diagnostics.
   */
  candidates(plan: RecallPlan): CandidateCollection {
    if (plan.scopes.length === 0) return { candidates: [], seedEntities: [], pprHops: 0, pprPaths: [] }
    const scopesJson = encodeScopesJson(plan.scopes)
    const kindsJson = plan.kinds === undefined || plan.kinds.length === 0 ? null : JSON.stringify(plan.kinds)
    const found = new Map<string, Candidate>()
    const holds = [scopesJson, plan.asOf, plan.recordedBy, plan.asOf, plan.recordedBy, JSON.stringify(plan.trusts)]
    const kindClause = kindsJson === null ? '' : ' AND f.kind IN (SELECT value FROM json_each(?))'
    const kindParams = kindsJson === null ? [] : [kindsJson]

    const merge = (row: Row, signals: Partial<Pick<Candidate, 'rank' | 'similarity' | 'ppr' | 'entityHit' | 'vector'>>): void => {
      const id = String(row['id'])
      const known = found.get(id) ?? {
        fact: toFact(row, plan.recordedBy),
        recallWeight: Number(row['recall_weight']),
        rank: 0,
        similarity: 0,
        ppr: 0,
        entityHit: false,
      }
      found.set(id, { ...known, ...signals })
    }

    if (plan.match !== undefined) {
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, -bm25(facts_fts) AS rank FROM facts_fts JOIN facts f ON f.id = facts_fts.fact_id
        WHERE facts_fts MATCH ? AND ${HOLDS_AT_SCOPES}${kindClause} ORDER BY rank DESC LIMIT ?`)
        .all(plan.match, ...holds, ...kindParams, plan.candidateLimit)
      rows.forEach((row) => { merge(row, { rank: Number(row['rank']) }) })
    } else {
      const shortTerms = shortQueryTerms(plan.text)
      if (shortTerms.length > 0) {
        const likeClauses = shortTerms.map(() => 'lower(f.statement) LIKE ?').join(' OR ')
        const likeParams = shortTerms.map(term => `%${term}%`)
        const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f
          WHERE (${likeClauses}) AND ${HOLDS_AT_SCOPES}${kindClause} ORDER BY f.valid_from DESC LIMIT ?`)
          .all(...likeParams, ...holds, ...kindParams, plan.candidateLimit)
        rows.forEach((row) => {
          const stmt = String(row['statement']).toLowerCase()
          const hits = shortTerms.filter(term => stmt.includes(term)).length
          merge(row, { rank: Math.max(1, hits) })
        })
      }
    }

    if (plan.entityKeys.length > 0) {
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE ${HOLDS_AT_SCOPES}${kindClause}
        AND EXISTS (SELECT 1 FROM fact_entities e WHERE e.fact_id = f.id AND e.entity_key IN (SELECT value FROM json_each(?))) LIMIT ?`)
        .all(...holds, ...kindParams, JSON.stringify(plan.entityKeys), plan.candidateLimit)
      rows.forEach((row) => { merge(row, { entityHit: true }) })
    }

    if (plan.query !== undefined) {
      const model = plan.query.model
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, v.embedding FROM fact_vectors v JOIN facts f ON f.id = v.fact_id
        WHERE v.model = ? AND v.dimensions = ? AND ${HOLDS_AT_SCOPES}${kindClause}`)
        .all(model, plan.query.vector.length, ...holds, ...kindParams)
      const query = plan.query.vector
      rows.map((row) => {
        const vector = this.getDecodedVector(model, String(row['id']), row['embedding'] as Uint8Array)
        return { row, vector, score: similarity(query, vector) }
      })
        .filter(({ score }) => score > 0 && score >= plan.minVectorSimilarity)
        .sort((a, b) => b.score - a.score)
        .slice(0, plan.candidateLimit)
        .forEach(({ row, vector, score }) => { merge(row, { similarity: score, vector }) })
    }

    // HippoRAG-style Multi-Hop Personalized PageRank over active bi-temporal edges (valid-time + recordedBy cutoff).
    const edgeRows = this.db.prepare(`SELECT source_entity_key, target_entity_key, weight, fact_id
      FROM memory_edges
      WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
        AND valid_from <= ? AND recorded_at <= ?
        AND (valid_to IS NULL OR valid_to > ?)
        AND (invalidated_at IS NULL OR invalidated_at > ? OR invalidation_recorded_at > ?)`)
      .all(scopesJson, plan.asOf, plan.recordedBy, plan.asOf, plan.asOf, plan.recordedBy)

    const seedSet = new Set<string>(plan.entityKeys)
    const lowerText = plan.text.normalize('NFC').toLowerCase()
    const entityEdges: GraphEntityEdge[] = []
    if (edgeRows.length > 0) {
      const graphEntityKeys = new Set<string>()
      for (const row of edgeRows) {
        const src = String(row['source_entity_key'])
        const dst = String(row['target_entity_key'])
        graphEntityKeys.add(src)
        graphEntityKeys.add(dst)
        entityEdges.push({
          sourceEntityKey: src,
          targetEntityKey: dst,
          weight: Number(row['weight']),
          ...(row['fact_id'] === null ? {} : { factId: FactId(String(row['fact_id'])) }),
        })
      }
      if (lowerText.length >= 2) {
        for (const key of graphEntityKeys) {
          if (key.length >= 2 && lowerText.includes(key)) seedSet.add(key)
        }
      }
      const expandedSeeds = this.expandEntities(plan.resident, [...seedSet], plan.scopes.map(s => s.id))
      for (const seed of expandedSeeds) seedSet.add(seed)
    }

    let pprHops = 0
    let pprPaths: readonly RetrievalPprPath[] = []
    const seedEntities = [...seedSet]
    if (seedEntities.length > 0 && entityEdges.length > 0) {
      const linkRows = this.db.prepare(`SELECT fe.fact_id, fe.entity_key FROM fact_entities fe
        JOIN facts f ON f.id = fe.fact_id
        WHERE ${HOLDS_AT_SCOPES}${kindClause}`).all(...holds, ...kindParams)
      const factEntities: GraphFactEntityLink[] = linkRows.map(row => ({
        factId: FactId(String(row['fact_id'])),
        entityKey: String(row['entity_key']),
      }))
      const pprResult = runPersonalizedPageRank(
        { entityEdges, factEntities },
        seedEntities,
        { damping: plan.pprDamping, iterations: plan.pprIterations },
      )
      pprHops = pprResult.maxHopReached
      pprPaths = pprResult.activatedPaths
      if (pprResult.factScores.size > 0) {
        const rankedPpr = [...pprResult.factScores.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, plan.candidateLimit)
        const missingIds = rankedPpr.map(([id]) => id).filter(id => !found.has(id))
        if (missingIds.length > 0) {
          const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f
            WHERE f.id IN (SELECT value FROM json_each(?)) AND ${HOLDS_AT_SCOPES}${kindClause}`)
            .all(JSON.stringify(missingIds), ...holds, ...kindParams)
          for (const row of rows) {
            const id = FactId(String(row['id']))
            const pprScore = pprResult.factScores.get(id) ?? 0
            if (pprScore > 0) merge(row, { ppr: pprScore })
          }
        }
        for (const [id, pprScore] of rankedPpr) {
          const existing = found.get(id)
          if (existing !== undefined && existing.ppr === 0) {
            found.set(id, { ...existing, ppr: pprScore })
          }
        }
      }
    }

    return { candidates: [...found.values()], seedEntities, pprHops, pprPaths }
  }

  /**
   * Collect the episode summaries the text index surfaces across the active scopes.
   * @param scopes - active memory scopes.
   * @param recordedBy - epoch milliseconds of the knowledge cutoff; episodes recorded later are excluded.
   * @param trusts - admitted trust levels.
   * @param match - FTS5 `MATCH` expression; absent means no candidates.
   * @param limit - most candidates returned.
   * @returns candidates best rank first.
   */
  episodeCandidates(
    scopes: readonly MemoryScope[], recordedBy: number, trusts: readonly Trust[], match: string | undefined, limit: number,
  ): EpisodeCandidate[] {
    if (match === undefined || scopes.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    return this.db.prepare(`SELECT e.id, e.session, e.from_seq, e.to_seq, e.summary, e.created_at, e.trust, -bm25(episodes_fts) AS rank
      FROM episodes_fts JOIN episodes e ON e.id = episodes_fts.episode_id
      WHERE episodes_fts MATCH ?
        AND json_array(e.scope_layer, e.scope_id) IN (SELECT value FROM json_each(?))
        AND e.created_at <= ?
        AND e.trust IN (SELECT value FROM json_each(?))
      ORDER BY rank DESC LIMIT ?`).all(match, scopesJson, recordedBy, JSON.stringify(trusts), limit).map(row => ({
      id: EpisodeId(String(row['id'])),
      session: SessionId(String(row['session'])),
      fromSeq: Number(row['from_seq']),
      toSeq: Number(row['to_seq']),
      summary: String(row['summary']),
      trust: row['trust'] as Trust,
      recordedAt: new Date(Number(row['created_at'])),
      rank: Number(row['rank']),
    }))
  }

  /**
   * List stored episodes in reverse chronological order across scopes.
   * @param resident - default resident scope owner.
   * @param query - scope filter and limit.
   * @returns episode items ordered newest first.
   */
  listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): MemoryEpisodeItem[] {
    const scopes = resolveScopeChain(resident, query.scope, query.scopes, query.layers)
    if (scopes.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    return this.db.prepare(`SELECT id, session, from_seq, to_seq, summary, created_at, trust
      FROM episodes
      WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC, id ASC LIMIT ?`)
      .all(scopesJson, query.limit).map(row => ({
        id: EpisodeId(String(row['id'])),
        session: SessionId(String(row['session'])),
        fromSeq: Number(row['from_seq']),
        toSeq: Number(row['to_seq']),
        summary: String(row['summary']),
        trust: row['trust'] as Trust,
        recordedAt: new Date(Number(row['created_at'])),
        score: 1,
        untrustedMarker: row['trust'] === 'untrusted',
      }))
  }

  /**
   * Score procedures across active scopes for inclusion in compiled prompt bundles.
   * @param scopes - active memory scopes.
   * @param recordedBy - knowledge cutoff in epoch milliseconds.
   * @param trusts - admitted trust levels.
   * @param text - recall query text.
   * @param untrustedWeight - weighting factor for untrusted records.
   * @param limit - maximum candidate procedures.
   * @returns ranked procedure items matching the query.
   */
  procedureCandidates(
    scopes: readonly MemoryScope[],
    recordedBy: number,
    trusts: readonly Trust[],
    text: string,
    untrustedWeight: number,
    limit: number,
  ): MemoryProcedureItem[] {
    if (scopes.length === 0) return []
    const baseTerms = text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).filter(t => t.length >= 2)
    const terms = [...new Set([...baseTerms, ...shortQueryTerms(text)])]
    if (terms.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    const rows = this.db.prepare(`SELECT id, name, skill, description, trust, successes, failures, scope_layer, scope_id
      FROM procedures
      WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
        AND created_at <= ?
        AND trust IN (SELECT value FROM json_each(?))`)
      .all(scopesJson, recordedBy, JSON.stringify(trusts))
    const scored: MemoryProcedureItem[] = []
    for (const row of rows) {
      const name = String(row['name'])
      const skill = String(row['skill'])
      const description = String(row['description'])
      const haystack = `${name} ${skill} ${description}`.toLowerCase()
      let hits = 0
      for (const term of terms) {
        if (haystack.includes(term)) hits += 1
      }
      if (hits === 0) continue
      const successes = Number(row['successes'])
      const failures = Number(row['failures'])
      const reliability = (successes + 1) / (successes + failures + 2)
      const trust = row['trust'] as Trust
      const baseScore = (hits / terms.length) * (0.7 + 0.3 * reliability)
      scored.push({
        id: ProcedureId(String(row['id'])),
        name,
        skill,
        description,
        trust,
        successes,
        failures,
        scope: { layer: row['scope_layer'] as MemoryScopeLayer, id: String(row['scope_id']) },
        score: trust === 'untrusted' ? baseScore * untrustedWeight : baseScore,
        untrustedMarker: trust === 'untrusted',
      })
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  /**
   * Read every fact that holds at an instant for the given relationships across scopes.
   * @param scopes - active memory scopes.
   * @param asOf - epoch milliseconds the facts must hold at.
   * @param recordedBy - epoch milliseconds of the knowledge cutoff.
   * @param trusts - admitted trust levels.
   * @param keys - {@link conflictKey} values of the relationships.
   * @returns the facts, unordered.
   */
  factsForConflictKeys(
    scopes: readonly MemoryScope[], asOf: number, recordedBy: number, trusts: readonly Trust[], keys: readonly string[],
  ): MemoryFact[] {
    if (keys.length === 0 || scopes.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    return this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE ${HOLDS_AT_SCOPES} AND f.conflict_key IN (SELECT value FROM json_each(?))`)
      .all(scopesJson, asOf, recordedBy, asOf, recordedBy, JSON.stringify(trusts), JSON.stringify(keys)).map(row => toFact(row, recordedBy))
  }

  /**
   * Store a notes snapshot unless the resident's latest snapshot already holds the same content at the same trust.
   * @param id - id for a new row.
   * @param notes - the snapshot.
   * @param createdAt - recording time in epoch milliseconds.
   * @returns the stored or existing snapshot id and whether a row was added.
   */
  insertNotes(id: NotesSnapshotId, notes: NotesWrite, createdAt: number): NotesReceipt {
    return runInTransaction(this.db, () => {
      const hash = createHash('sha256').update(notes.content).digest('hex')
      const latest = this.db.prepare(`SELECT id, content_hash, trust FROM notes_snapshots WHERE resident = ?
        ORDER BY taken_at DESC, created_at DESC, id DESC LIMIT 1`).get(notes.resident)
      if (latest !== undefined && latest['content_hash'] === hash && latest['trust'] === notes.trust) {
        return { id: NotesSnapshotId(String(latest['id'])), changed: false }
      }
      this.db.prepare(`INSERT INTO notes_snapshots (id, resident, content, content_hash, taken_at, trust, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, notes.resident, notes.content, hash, notes.takenAt.getTime(), notes.trust, createdAt)
      return { id, changed: true }
    })
  }

  /**
   * Read the notes snapshot that was current at an instant.
   * @param resident - whose notes.
   * @param asOf - epoch milliseconds.
   * @returns the snapshot with the latest `takenAt` not after `asOf`, or undefined.
   */
  latestNotes(resident: ResidentId, asOf: number): MemoryNotes | undefined {
    const row = this.db.prepare(`SELECT id, content, taken_at, trust FROM notes_snapshots WHERE resident = ? AND taken_at <= ?
      ORDER BY taken_at DESC, created_at DESC, id DESC LIMIT 1`).get(resident, asOf)
    if (row === undefined) return undefined
    return {
      id: NotesSnapshotId(String(row['id'])), resident, content: String(row['content']),
      takenAt: new Date(Number(row['taken_at'])), trust: row['trust'] as Trust,
    }
  }

  /**
   * Store a procedure.
   * @param id - the new procedure's id.
   * @param write - the procedure.
   * @param createdAt - recording time in epoch milliseconds.
   */
  insertProcedure(id: ProcedureId, write: ProcedureWrite, createdAt: number): void {
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    runInTransaction(this.db, () => {
      if (this.db.prepare('SELECT 1 FROM procedures WHERE resident = ? AND name = ?').get(write.resident, write.name) !== undefined) {
        throw new MemoryError(`memory: resident "${write.resident}" already has a procedure named "${write.name}"`, 'MEMORY_INVALID_REQUEST')
      }
      this.db.prepare(`INSERT INTO procedures (id, resident, name, skill, description, source_session, source_seq, trust, created_at, scope_layer, scope_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, write.resident, write.name, write.skill, write.description, write.source.session,
        write.source.seq, write.trust, createdAt, scope.layer, scope.id,
      )
    })
  }

  /**
   * Count one use of a procedure.
   * @param resident - owner.
   * @param procedure - the procedure.
   * @param outcome - success or failure.
   * @param at - epoch milliseconds the use ended.
   */
  recordProcedureOutcome(resident: ResidentId, procedure: ProcedureId, outcome: ProcedureOutcome, at: number): void {
    const result = this.db.prepare(`UPDATE procedures SET successes = successes + ?, failures = failures + ?,
      last_outcome_at = MAX(COALESCE(last_outcome_at, ?), ?) WHERE id = ? AND resident = ?`)
      .run(outcome === 'success' ? 1 : 0, outcome === 'failure' ? 1 : 0, at, at, procedure, resident)
    if (result.changes === 0) {
      throw new MemoryError(`memory: procedure ${procedure} for resident "${resident}" is missing or belongs to another resident`, 'MEMORY_PROCEDURE_NOT_FOUND')
    }
  }

  /**
   * List procedures, most recently used first, then most recently recorded.
   * @param resident - whose procedures.
   * @param query - size and optional skill filter.
   * @returns at most `limit` procedures.
   */
  listProcedures(resident: ResidentId, query: ProcedureQuery): MemoryProcedure[] {
    return this.db.prepare(`SELECT * FROM procedures WHERE resident = ? AND (? IS NULL OR skill = ?)
      ORDER BY last_outcome_at IS NULL, last_outcome_at DESC, created_at DESC, id ASC LIMIT ?`)
      .all(resident, query.skill ?? null, query.skill ?? null, query.limit).map(row => ({
        id: ProcedureId(String(row['id'])),
        resident,
        scope: { layer: (row['scope_layer'] ?? 'agent') as MemoryScopeLayer, id: String(row['scope_id'] ?? resident) },
        name: String(row['name']),
        skill: String(row['skill']),
        description: String(row['description']),
        source: { session: SessionId(String(row['source_session'])), seq: Number(row['source_seq']) },
        trust: row['trust'] as Trust,
        successes: Number(row['successes']),
        failures: Number(row['failures']),
        ...row['last_outcome_at'] === null ? {} : { lastOutcomeAt: new Date(Number(row['last_outcome_at'])) },
        recordedAt: new Date(Number(row['created_at'])),
      }))
  }

  /**
   * List procedures across an explicit scope chain.
   * @param scopes - active memory scopes.
   * @param query - size and optional skill filter.
   * @returns matching procedures newest-used first.
   */
  listProceduresForScopes(scopes: readonly MemoryScope[], query: ProcedureQuery): MemoryProcedure[] {
    if (scopes.length === 0) return []
    const scopesJson = encodeScopesJson(scopes)
    return this.db.prepare(`SELECT * FROM procedures
      WHERE json_array(scope_layer, scope_id) IN (SELECT value FROM json_each(?))
        AND (? IS NULL OR skill = ?)
      ORDER BY last_outcome_at IS NULL, last_outcome_at DESC, created_at DESC, id ASC LIMIT ?`)
      .all(scopesJson, query.skill ?? null, query.skill ?? null, query.limit).map(row => ({
        id: ProcedureId(String(row['id'])),
        resident: ResidentId(String(row['resident'])),
        scope: { layer: (row['scope_layer'] ?? 'agent') as MemoryScopeLayer, id: String(row['scope_id'] ?? row['resident']) },
        name: String(row['name']),
        skill: String(row['skill']),
        description: String(row['description']),
        source: { session: SessionId(String(row['source_session'])), seq: Number(row['source_seq']) },
        trust: row['trust'] as Trust,
        successes: Number(row['successes']),
        failures: Number(row['failures']),
        ...row['last_outcome_at'] === null ? {} : { lastOutcomeAt: new Date(Number(row['last_outcome_at'])) },
        recordedAt: new Date(Number(row['created_at'])),
      }))
  }

  /**
   * Read where a resident's previous maintenance pass ended.
   * @param resident - whose cursor.
   * @returns epoch milliseconds, or undefined before the first pass.
   */
  maintenanceCursor(resident: ResidentId): number | undefined {
    const row = this.db.prepare('SELECT window_end FROM maintenance_cursor WHERE resident = ?').get(resident)
    return row === undefined ? undefined : Number(row['window_end'])
  }

  /**
   * Move a resident's maintenance cursor.
   * @param resident - whose cursor.
   * @param at - epoch milliseconds the pass ended.
   */
  setMaintenanceCursor(resident: ResidentId, at: number): void {
    this.db.prepare(`INSERT INTO maintenance_cursor (resident, window_end) VALUES (?, ?)
      ON CONFLICT (resident) DO UPDATE SET window_end = excluded.window_end`).run(resident, at)
  }

  /**
   * Expand query entities through the alias lists.
   * @param resident - whose entities.
   * @param keys - normalized query entities.
   * @param scopeIds - optional Space or scope identifiers for cross-scope alias lookup.
   * @returns the distinct keys to match.
   */
  expandEntities(resident: ResidentId, keys: readonly string[], scopeIds?: readonly string[]): string[] {
    const expanded = new Set(keys)
    for (const key of keys) {
      const rows = this.db.prepare(`SELECT name, aliases FROM entities WHERE resident = ?
        AND (name = ? OR EXISTS (SELECT 1 FROM json_each(entities.aliases) WHERE value = ?))`).all(resident, key, key)
      for (const row of rows) {
        expanded.add(String(row['name']))
        for (const alias of JSON.parse(String(row['aliases'])) as string[]) expanded.add(alias)
      }
      const aliasRows = scopeIds !== undefined && scopeIds.length > 0
        ? this.db.prepare(`SELECT alias_key, canonical_key FROM entity_aliases
            WHERE scope_id IN (SELECT value FROM json_each(?)) AND (alias_key = ? OR canonical_key = ?)`)
          .all(JSON.stringify(scopeIds), key, key)
        : this.db.prepare('SELECT alias_key, canonical_key FROM entity_aliases WHERE alias_key = ? OR canonical_key = ?')
          .all(key, key)
      for (const row of aliasRows) {
        expanded.add(String(row['alias_key']))
        expanded.add(String(row['canonical_key']))
      }
    }
    return [...expanded]
  }

  /**
   * Replace the alias list of one entity, creating the entity when no fact mentions it yet.
   * @param resident - whose entity.
   * @param name - entity name as written.
   * @param aliases - alternative names as written; duplicates collapse.
   */
  setAliases(resident: ResidentId, name: string, aliases: readonly string[]): void {
    const keys = [...new Set(aliases.map(entityKey))]
    this.db.prepare(`INSERT INTO entities (resident, name, aliases) VALUES (?, ?, ?)
      ON CONFLICT (resident, name) DO UPDATE SET aliases = excluded.aliases`).run(resident, entityKey(name), JSON.stringify(keys))
  }

  /**
   * Record that facts were returned by a recall: updates `last_used_at`, increments `access_count`, and reinforces
   * previously decayed recall weight back toward 1.0.
   * @param ids - returned facts.
   * @param at - epoch milliseconds of the recall.
   */
  markUsed(ids: readonly FactId[], at: number): void {
    if (ids.length === 0) return
    this.db.prepare(`UPDATE facts
      SET last_used_at = ?,
          access_count = access_count + 1,
          recall_weight = CASE WHEN recall_weight < 1.0 THEN MIN(1.0, recall_weight * 1.25) ELSE recall_weight END
      WHERE id IN (SELECT value FROM json_each(?))`).run(at, JSON.stringify(ids))
  }

  /**
   * Store an episode summary and index it.
   * @param id - the new episode's id.
   * @param episode - the summary and its Session range.
   * @param createdAt - recording time in epoch milliseconds.
   */
  insertEpisode(id: string, episode: MemoryEpisode, createdAt: number): void {
    runInTransaction(this.db, () => { this.writeEpisode(id, episode, createdAt) })
  }

  private writeEpisode(id: string, episode: MemoryEpisode, createdAt: number): void {
    const scope = episode.scope ?? defaultScopeForResident(episode.resident)
    const commitments = encodeEpisodeCommitments(episode.commitments)
    this.db.prepare(`INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at, commitments, trust, scope_layer, scope_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, episode.resident, episode.session, episode.fromSeq, episode.toSeq, episode.summary, createdAt, commitments, episode.trust ?? 'internal', scope.layer, scope.id)
    this.db.prepare('INSERT INTO episodes_fts (summary, episode_id) VALUES (?, ?)').run(episode.summary, id)
  }

  /**
   * Verify the stored episode and its receipt in one scoped read.
   * @param expected - extraction reconstructed from retained source evidence.
   * @param digest - canonical hash of the expected extraction.
   * @returns false when the resident has no receipted episode under this id, true when both records agree.
   */
  verifyCommittedExtraction(expected: MemoryExtraction, digest: string): boolean {
    const { episode } = expected
    const row = this.db.prepare(`SELECT (
      r.input_hash = ? AND e.session = ? AND e.from_seq = ? AND e.to_seq = ?
      AND e.summary = ? AND e.commitments = ?
      AND CASE WHEN json_valid(r.fact_ids) THEN
        json_type(r.fact_ids) = 'array' AND json_array_length(r.fact_ids) = ?
        AND (
          SELECT COUNT(DISTINCT value) FROM json_each(r.fact_ids) WHERE type = 'text' AND value <> ''
        ) = ?
      ELSE 0 END
    ) AS matches
    FROM episodes e JOIN extraction_receipts r ON r.id = e.id
    WHERE e.resident = ? AND e.id = ?`).get(
      digest, episode.session, episode.fromSeq, episode.toSeq, episode.summary,
      encodeEpisodeCommitments(episode.commitments), expected.facts.length, expected.facts.length, episode.resident, expected.id,
    )
    if (row === undefined) return false
    if (row['matches'] !== 1) {
      throw new MemoryError(`memory-sqlite: committed extraction "${expected.id}" disagrees with its retained evidence`,
        'MEMORY_EXTRACTION_INCONSISTENT')
    }
    return true
  }

  /**
   * Read a prior receipt after checking its input digest.
   * @param id - stable extraction key.
   * @param digest - hash of the canonical validated payload.
   * @returns the committed receipt, if one exists.
   */
  extractionReceipt(id: ExtractionId, digest: string): MemoryExtractionReceipt | undefined {
    const row = this.db.prepare('SELECT input_hash, fact_ids FROM extraction_receipts WHERE id = ?').get(id)
    if (row === undefined) return undefined
    if (row['input_hash'] !== digest) {
      throw new MemoryError(`memory-sqlite: extraction "${id}" already has different input`, 'MEMORY_INVALID_REQUEST')
    }
    const facts: unknown = JSON.parse(String(row['fact_ids']))
    if (!Array.isArray(facts) || !facts.every((fact: unknown) => typeof fact === 'string')) {
      throw new MemoryError(`memory-sqlite: extraction "${id}" receipt is invalid`, 'MEMORY_INVALID_REQUEST')
    }
    return { facts: facts.map(FactId) }
  }

  /**
   * Insert all extraction records and its receipt in one transaction, or return the existing receipt.
   * @param extraction - the owned source and episode input.
   * @param digest - hash of the canonical validated payload.
   * @param facts - the facts prepared for insertion.
   * @param createdAt - recording time in milliseconds.
   * @returns the existing or newly committed receipt.
   */
  commitExtraction(
    extraction: MemoryExtraction, digest: string, facts: readonly PreparedExtractionFact[], createdAt: number,
  ): MemoryExtractionReceipt {
    return runInTransaction(this.db, () => {
      const previous = this.extractionReceipt(extraction.id, digest)
      if (previous !== undefined) return previous
      this.writeEpisode(extraction.id, extraction.episode, createdAt)
      for (const fact of facts) {
        this.assertExtractionSupersession(fact.write)
        this.writeFact(fact.id, fact.write, createdAt, fact.vector)
      }
      const ids = facts.map(fact => fact.id)
      this.db.prepare('INSERT INTO extraction_receipts (id, input_hash, fact_ids) VALUES (?, ?, ?)')
        .run(extraction.id, digest, JSON.stringify(ids))
      return { facts: ids }
    })
  }

  /**
   * Check whether an identical or near-duplicate active statement already exists in the given scope.
   * @param scope - target scope to inspect.
   * @param statement - candidate statement to deduplicate.
   * @param localEmbedder - local semantic embedder used for cosine similarity comparison.
   * @returns true when an active exact or near-duplicate fact already exists in `scope`.
   */
  hasSimilarFactInScope(scope: MemoryScope, statement: string, localEmbedder: LocalSemanticEmbedder): boolean {
    const targetNorm = conflictPart(statement)
    const rows = this.db.prepare(`SELECT id, statement FROM facts
      WHERE scope_layer = ? AND scope_id = ? AND invalid_at IS NULL`)
      .all(scope.layer, scope.id)
    const queryVec = localEmbedder.embedText(statement)
    for (const row of rows) {
      const existing = String(row['statement'])
      if (conflictPart(existing) === targetNorm) return true
      if (queryVec !== undefined) {
        const factId = String(row['id'])
        const cacheKey = `${localEmbedder.model}:${factId}`
        let existingVec = this.vectorCache.get(cacheKey)
        if (existingVec === undefined) {
          existingVec = localEmbedder.embedText(existing)
          if (existingVec !== undefined) this.cacheVector(localEmbedder.model, factId, existingVec)
        }
        if (existingVec !== undefined && existingVec.length === queryVec.length && similarity(queryVec, existingVec) >= 0.94) {
          return true
        }
      }
    }
    return false
  }

  /** An extraction reports a foreign or unknown target as missing, without revealing another resident's fact. */
  private assertExtractionSupersession(write: MemoryWrite): void {
    if (write.supersedes === undefined) return
    const row = this.db.prepare('SELECT 1 FROM facts WHERE id = ? AND resident = ?').get(write.supersedes, write.resident)
    if (row === undefined) {
      throw new MemoryError('memory-sqlite: no fact matches the extraction supersession target', 'MEMORY_FACT_NOT_FOUND', { fact: write.supersedes })
    }
  }

  /** Runs inside the caller's transaction. An unknown or foreign target is left to {@link invalidateRow} to report. */
  private assertSupersessionTrust(write: MemoryWrite, target: FactId): void {
    const row = this.db.prepare('SELECT trust FROM facts WHERE id = ? AND resident = ?').get(target, write.resident)
    if (row !== undefined && !isTrustAtLeast(write.trust, row['trust'] as Trust)) {
      throw new MemoryError(
        `memory: a ${write.trust} fact cannot supersede fact ${target}, which is ${String(row['trust'])}`,
        'MEMORY_FORBIDDEN', { fact: target },
      )
    }
  }

  /**
   * List all distinct resident/scope owners across facts, episodes, and procedures.
   * Covers agent residents as well as `session:*`, `space:*`, `project:*`, and `global:*` owners.
   * @returns each owner id that has stored memory records, in sorted order.
   */
  residents(): ResidentId[] {
    return this.db.prepare(`SELECT DISTINCT resident FROM facts
      UNION SELECT DISTINCT resident FROM episodes
      UNION SELECT DISTINCT resident FROM procedures
      ORDER BY resident`).all().map(row => ResidentId(String(row['resident'])))
  }

  /**
   * List persisted sleep-time consolidation run records newest first.
   * @param resident - owner resident.
   * @param limit - maximum rows returned.
   * @param scope - optional scope filter.
   * @returns audit records from `consolidation_runs`.
   */
  listConsolidationRuns(resident: ResidentId, limit: number, scope?: MemoryScope): ConsolidationRunRecord[] {
    const filterKey = scope === undefined ? null : scopeKey(scope)
    const rows = this.db.prepare(`SELECT id, scope_key, started_at, finished_at, promoted_count, merged_count,
        invalidated_count, contradictions_json, summary
      FROM consolidation_runs
      WHERE resident = ? AND (? IS NULL OR scope_key = ?)
      ORDER BY finished_at DESC, id ASC LIMIT ?`)
      .all(resident, filterKey, filterKey, limit)
    return rows.map(row => ({
      id: ConsolidationRunId(String(row['id'])),
      scopeKey: String(row['scope_key']),
      startedAt: new Date(Number(row['started_at'])),
      finishedAt: new Date(Number(row['finished_at'])),
      promotedCount: Number(row['promoted_count']),
      mergedCount: Number(row['merged_count']),
      invalidatedCount: Number(row['invalidated_count']),
      contradictions: JSON.parse(String(row['contradictions_json'])) as MemoryContradiction[],
      summary: String(row['summary']),
    }))
  }

  /**
   * Sleep-time consolidation: alias discovery, predicate & edge conflict resolution, lexical/semantic duplicate
   * folding, high-utility layer promotion, unused fact decay, and persisted `consolidation_runs` audit logging.
   * @param resident - whose facts.
   * @param from - window start, epoch milliseconds, inclusive.
   * @param to - window end, epoch milliseconds, exclusive.
   * @param decay - decay settings.
   * @param aliasSimilarity - minimum name similarity with shared-fact evidence.
   * @param recordedAt - recording time of the pass in epoch milliseconds.
   * @param options - optional scope and promotion settings.
   * @param localEmbedder - local embedder for semantic deduplication and promoted copies.
   * @returns detailed consolidation metrics and audit run id.
   */
  consolidate(
    resident: ResidentId,
    from: number,
    to: number,
    decay: DecayPolicy,
    aliasSimilarity: number,
    recordedAt: number,
    options?: ConsolidationOptions,
    localEmbedder?: LocalSemanticEmbedder,
  ): StoreConsolidationResult {
    return runInTransaction(this.db, () => {
      const startedAt = recordedAt
      const invalidated = consolidateFacts(this.db, resident, to, aliasSimilarity, recordedAt, options?.scope)
      consolidateEdges(this.db, resident, to, recordedAt)

      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, f.created_at FROM facts f WHERE f.resident = ? AND f.invalid_at IS NULL
        ORDER BY f.valid_from, f.created_at, f.id`).all(resident)
      const inWindow = (row: Row): boolean => Number(row['created_at']) >= from && Number(row['created_at']) < to
      const groups = new Map<string, { survivor: Row; duplicates: Row[]; examined: boolean }>()
      for (const row of rows) {
        const entities = (JSON.parse(String(row['entities_json'])) as string[]).map(entityKey).sort()
        const statement = String(row['statement']).normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
        const key = JSON.stringify([row['scope_layer'], row['scope_id'], row['trust'], statement, entities, row['entity'], row['predicate']])
        const group = groups.get(key)
        if (group === undefined) {
          groups.set(key, { survivor: row, duplicates: [], examined: inWindow(row) })
        } else {
          group.duplicates.push(row)
          group.examined ||= inWindow(row)
        }
      }
      const actor = formatActor({ kind: 'system', job: 'consolidation' })
      let merged = 0
      const mergedIds = new Set<string>()
      for (const { survivor, duplicates, examined } of groups.values()) {
        if (!examined) continue
        for (const duplicate of duplicates) {
          const dupId = String(duplicate['id'])
          const reason = `merged into ${String(survivor['id'])}`
          this.invalidateRow(FactId(dupId), Number(duplicate['valid_from']), reason, actor, undefined, recordedAt)
          mergedIds.add(dupId)
          merged += 1
        }
      }

      // Utility-based layer promotion (A-MEM reinforcement): promote frequently accessed or pinned non-untrusted facts.
      let promoted = 0
      const promoteTarget = options?.promoteToScope
      const minAccess = options?.minAccessCountForPromotion ?? 2
      if (promoteTarget !== undefined) {
        const sourceScope = options?.scope
        const candidates = rows.filter((row) => {
          const id = String(row['id'])
          if (mergedIds.has(id)) return false
          if (row['trust'] === 'untrusted') return false
          const layer = String(row['scope_layer']) as MemoryScopeLayer
          const scopeId = String(row['scope_id'])
          if (layer === promoteTarget.layer && scopeId === promoteTarget.id) return false
          if (sourceScope !== undefined && (layer !== sourceScope.layer || scopeId !== sourceScope.id)) return false
          return Number(row['access_count']) >= minAccess || Number(row['pinned']) === 1
        })
        for (const row of candidates) {
          const statement = String(row['statement'])
          if (localEmbedder !== undefined && this.hasSimilarFactInScope(promoteTarget, statement, localEmbedder)) continue
          const prior = toFact(row)
          const vec = localEmbedder?.embedText(statement)
          const storedVector = vec === undefined || localEmbedder === undefined
            ? undefined
            : { model: localEmbedder.model, vector: vec }
          this.writeFact(FactId(randomUUID()), {
            resident,
            scope: promoteTarget,
            kind: prior.kind ?? 'fact',
            statement: prior.statement,
            entities: prior.entities,
            ...(prior.entity === undefined ? {} : { entity: prior.entity }),
            ...(prior.predicate === undefined ? {} : { predicate: prior.predicate }),
            validFrom: prior.validFrom,
            source: prior.source,
            trust: prior.trust,
            pinned: prior.pinned,
          }, recordedAt, storedVector)
          promoted += 1
        }

        // Also promote verified or proven procedures (successes >= 1, failures === 0) into the target layer.
        const procRows = this.db.prepare(`SELECT name, skill, description, source_session, source_seq, trust, successes, failures, scope_layer, scope_id
          FROM procedures
          WHERE resident = ? AND trust != 'untrusted' AND (trust = 'verified' OR (successes >= 1 AND failures = 0))`)
          .all(resident)
        for (const proc of procRows) {
          const layer = String(proc['scope_layer']) as MemoryScopeLayer
          const scopeId = String(proc['scope_id'])
          if (layer === promoteTarget.layer && scopeId === promoteTarget.id) continue
          if (sourceScope !== undefined && (layer !== sourceScope.layer || scopeId !== sourceScope.id)) continue
          const procName = String(proc['name'])
          const existsInTarget = this.db.prepare(
            'SELECT 1 FROM procedures WHERE scope_layer = ? AND scope_id = ? AND lower(name) = lower(?)',
          ).get(promoteTarget.layer, promoteTarget.id, procName)
          if (existsInTarget !== undefined) continue
          const promotedName = `${procName} (${promoteTarget.layer})`
          const existsForResident = this.db.prepare(
            'SELECT 1 FROM procedures WHERE resident = ? AND name = ?',
          ).get(resident, promotedName)
          if (existsForResident !== undefined) continue
          this.db.prepare(`INSERT INTO procedures (id, resident, name, skill, description, source_session, source_seq, trust, successes, failures, created_at, scope_layer, scope_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(
              ProcedureId(randomUUID()),
              resident,
              promotedName,
              String(proc['skill']),
              String(proc['description']),
              String(proc['source_session']),
              Number(proc['source_seq']),
              String(proc['trust']),
              Number(proc['successes']),
              Number(proc['failures']),
              recordedAt,
              promoteTarget.layer,
              promoteTarget.id,
            )
          promoted += 1
        }
      }

      // Ebbinghaus access-boosted decay: repeated recalls extend effective stability half-life.
      const decayCandidates = this.db.prepare(`SELECT id, created_at, last_used_at, last_decayed_at, access_count, recall_weight
        FROM facts
        WHERE resident = ? AND invalid_at IS NULL AND pinned = 0 AND recall_weight > ?`)
        .all(resident, decay.floor)
      const updateDecay = this.db.prepare('UPDATE facts SET recall_weight = MAX(?, recall_weight * ?), last_decayed_at = ? WHERE id = ?')
      let decayed = 0
      for (const candidate of decayCandidates) {
        const createdMs = Number(candidate['created_at'])
        const lastUsedMs = candidate['last_used_at'] === null ? createdMs : Number(candidate['last_used_at'])
        const lastDecayedMs = candidate['last_decayed_at'] === null ? null : Number(candidate['last_decayed_at'])
        const accessCount = Math.max(0, Number(candidate['access_count'] ?? 0))
        const stabilityFactor = 1 + 0.5 * Math.log1p(accessCount)
        const effectiveAfterMs = decay.afterMs * stabilityFactor
        if (createdMs > to - effectiveAfterMs || lastUsedMs > to - effectiveAfterMs) continue
        if (lastDecayedMs !== null && lastDecayedMs > to - decay.intervalMs) continue
        const res = updateDecay.run(decay.floor, decay.factor, to, String(candidate['id']))
        decayed += Number(res.changes)
      }

      const contradictions = collectUnresolvedContradictions(this.db, resident, to)
      const targetScope = options?.scope ?? defaultScopeForResident(resident)
      this.refreshPersistedCommunities(resident, targetScope, new Date(recordedAt).toISOString())
      const runId = ConsolidationRunId(randomUUID())
      const summary = `Consolidated ${scopeKey(targetScope)}: promoted ${promoted}, merged ${merged}, invalidated ${invalidated.length}, decayed ${decayed}, unresolved conflicts ${contradictions.length}.`
      this.db.prepare(`INSERT INTO consolidation_runs (
          id, scope_key, resident, started_at, finished_at, promoted_count, merged_count,
          invalidated_count, contradictions_json, summary
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          runId, scopeKey(targetScope), resident, startedAt, recordedAt, promoted, merged,
          invalidated.length, JSON.stringify(contradictions), summary,
        )
      return { runId, merged, decayed, invalidated, promoted, contradictions, summary }
    })
  }

  /**
   * Read one persisted ingestion watermark for a workspace data source.
   * @param sourceKind - source category (`space_page`, `comms_channel`, `work_project`, `work_task`, `objective`, `session`).
   * @param sourceId - stable source identifier.
   * @returns stored watermark, or `undefined` when never ingested.
   */
  getWatermark(sourceKind: string, sourceId: string): MemoryIngestionWatermark | undefined {
    const row = this.db.prepare(
      'SELECT source_kind, source_id, revision, ingested_at FROM memory_ingestion_watermarks WHERE source_kind = ? AND source_id = ?',
    ).get(sourceKind, sourceId)
    if (row === undefined) return undefined
    return {
      sourceKind: String(row['source_kind']),
      sourceId: String(row['source_id']),
      revision: String(row['revision']),
      ingestedAt: String(row['ingested_at']),
    }
  }

  /**
   * Insert or update one workspace ingestion watermark.
   * @param sourceKind - source category.
   * @param sourceId - stable source identifier.
   * @param revision - latest ingested revision stamp.
   * @param ingestedAt - ISO timestamp of ingestion.
   */
  upsertWatermark(sourceKind: string, sourceId: string, revision: string, ingestedAt: string): void {
    this.db.prepare(`INSERT INTO memory_ingestion_watermarks (source_kind, source_id, revision, ingested_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (source_kind, source_id) DO UPDATE SET revision = excluded.revision, ingested_at = excluded.ingested_at`)
      .run(sourceKind, sourceId, revision, ingestedAt)
  }

  /**
   * Count total recorded workspace ingestion watermarks.
   * @returns number of rows in `memory_ingestion_watermarks`.
   */
  countWatermarks(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM memory_ingestion_watermarks').get()
    return Number(row?.['n'] ?? 0)
  }

  /**
   * Count workspace ingestion watermarks written by the LLM semantic distillation pipeline (`v3:llm:`).
   * @returns number of LLM-distilled rows in `memory_ingestion_watermarks`.
   */
  countLlmWatermarks(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM memory_ingestion_watermarks WHERE revision LIKE 'v3:llm:%'").get()
    return Number(row?.['n'] ?? 0)
  }

  /**
   * Detect and remove legacy auto-backfilled facts, edges, episodes, entity summaries, and watermarks
   * polluted by raw opaque UUID strings so the next backfill pass re-ingests them with resolved human names.
   * Pinned (`pinned = 1`), verified (`trust = 'verified'`), and manually entered facts are never touched.
   * @returns number of polluted legacy records removed (0 when the store is already clean).
   */
  purgeLegacyPollutedBackfill(): number {
    const factRows = this.db.prepare(`
      SELECT id, statement, entity, source_session
      FROM facts
      WHERE pinned = 0 AND trust != 'verified'
        AND (
          source_session LIKE 'page:%'
          OR source_session LIKE 'comms:%'
          OR source_session LIKE 'project:%'
          OR source_session LIKE 'task:%'
          OR source_session LIKE 'goal:%'
        )
    `).all()
    const pollutedFactIds = new Set<string>()
    for (const row of factRows) {
      const id = String(row['id'])
      const stmt = String(row['statement'] ?? '')
      const entity = typeof row['entity'] === 'string' ? row['entity'] : ''
      if (isOpaqueIdentifier(stmt) || (entity.length > 0 && isOpaqueIdentifier(entity))) {
        pollutedFactIds.add(id)
      }
    }
    const entityRows = this.db.prepare('SELECT fact_id, entity FROM fact_entities').all()
    for (const row of entityRows) {
      const ent = String(row['entity'] ?? '')
      if (isOpaqueIdentifier(ent)) pollutedFactIds.add(String(row['fact_id']))
    }
    const summaryRows = this.db.prepare('SELECT scope_id, entity_name, summary FROM entity_summaries').all()
    const pollutedSummaries: Array<{ readonly scopeId: string; readonly entityName: string }> = []
    for (const row of summaryRows) {
      const name = String(row['entity_name'] ?? '')
      const summary = String(row['summary'] ?? '')
      if (isOpaqueIdentifier(name) || isOpaqueIdentifier(summary)) {
        pollutedSummaries.push({ scopeId: String(row['scope_id']), entityName: name })
      }
    }
    const edgeRows = this.db.prepare('SELECT id, source_entity, target_entity FROM memory_edges').all()
    const pollutedEdgeIds: string[] = []
    for (const row of edgeRows) {
      const s = String(row['source_entity'] ?? '')
      const t = String(row['target_entity'] ?? '')
      if (isOpaqueIdentifier(s) || isOpaqueIdentifier(t)) {
        pollutedEdgeIds.push(String(row['id']))
      }
    }
    const episodeRows = this.db.prepare(`
      SELECT id, summary FROM episodes
      WHERE session LIKE 'page:%' OR session LIKE 'comms:%'
         OR session LIKE 'project:%' OR session LIKE 'task:%' OR session LIKE 'goal:%'
    `).all()
    const pollutedEpisodeIds: string[] = []
    for (const row of episodeRows) {
      if (isOpaqueIdentifier(String(row['summary'] ?? ''))) {
        pollutedEpisodeIds.push(String(row['id']))
      }
    }

    const totalPolluted = pollutedFactIds.size + pollutedSummaries.length + pollutedEdgeIds.length + pollutedEpisodeIds.length
    if (totalPolluted === 0) return 0

    runInTransaction(this.db, () => {
      // Clear synthetic backfill facts (non-pinned, non-verified) so clean re-ingestion rebuilds them uniformly
      // without duplicates or orphaned UUID references.
      const backfillFactRows = this.db.prepare(`
        SELECT id FROM facts
        WHERE pinned = 0 AND trust != 'verified'
          AND (
            source_session LIKE 'page:%'
            OR source_session LIKE 'comms:%'
            OR source_session LIKE 'project:%'
            OR source_session LIKE 'task:%'
            OR source_session LIKE 'goal:%'
          )
      `).all()
      const delFactFts = this.db.prepare('DELETE FROM facts_fts WHERE fact_id = ?')
      const delFactVec = this.db.prepare('DELETE FROM fact_vectors WHERE fact_id = ?')
      const delFactEnt = this.db.prepare('DELETE FROM fact_entities WHERE fact_id = ?')
      const delFactEdge = this.db.prepare('DELETE FROM memory_edges WHERE fact_id = ?')
      const unlinkSupersedes = this.db.prepare('UPDATE facts SET supersedes_fact_id = NULL WHERE supersedes_fact_id = ?')
      const delFact = this.db.prepare('DELETE FROM facts WHERE id = ?')
      for (const row of backfillFactRows) {
        const fid = String(row['id'])
        delFactFts.run(fid)
        delFactVec.run(fid)
        delFactEnt.run(fid)
        delFactEdge.run(fid)
        unlinkSupersedes.run(fid)
        delFact.run(fid)
        this.vectorCache.delete(fid)
      }
      const delEdge = this.db.prepare('DELETE FROM memory_edges WHERE id = ?')
      for (const eid of pollutedEdgeIds) delEdge.run(eid)
      const delSummary = this.db.prepare('DELETE FROM entity_summaries WHERE scope_id = ? AND entity_name = ?')
      for (const item of pollutedSummaries) delSummary.run(item.scopeId, item.entityName)
      const delEpFts = this.db.prepare('DELETE FROM episodes_fts WHERE episode_id = ?')
      const delEp = this.db.prepare('DELETE FROM episodes WHERE id = ?')
      for (const epId of pollutedEpisodeIds) {
        delEpFts.run(epId)
        delEp.run(epId)
      }
      this.db.prepare(`
        DELETE FROM memory_ingestion_watermarks
        WHERE source_kind IN ('space_page', 'comms_channel', 'work_project', 'work_task', 'objective')
      `).run()
    })
    return totalPolluted
  }

  /**
   * Remove legacy pre-LLM (`v1:`/`v2:` regex-scraped) auto-backfill facts, edges, episodes, and watermarks once
   * live LLM semantic distillation is active, so workspace sources re-distill cleanly through the LLM.
   * Pinned (`pinned = 1`), verified (`trust = 'verified'`), and manually entered facts are never touched.
   * @returns number of legacy regex backfill facts removed (0 when already migrated to LLM distillation).
   */
  purgeLegacyRegexBackfill(): number {
    const legacyWatermarks = this.db.prepare(`
      SELECT COUNT(*) AS n FROM memory_ingestion_watermarks
      WHERE revision NOT LIKE 'v3:llm:%'
    `).get()
    const legacyFactRows = this.db.prepare(`
      SELECT f.id FROM facts f
      WHERE f.pinned = 0 AND f.trust != 'verified'
        AND COALESCE(json_extract(f.metadata_json, '$.distiller'), '') != 'llm'
        AND (
          f.source_session LIKE 'page:%'
          OR f.source_session LIKE 'comms:%'
          OR f.source_session LIKE 'project:%'
          OR f.source_session LIKE 'task:%'
          OR f.source_session LIKE 'goal:%'
          OR EXISTS (
            SELECT 1 FROM memory_lifecycle_events ev
            WHERE ev.fact_id = f.id AND ev.client_id = 'backfill'
          )
        )
    `).all()
    const legacyWatermarkCount = Number(legacyWatermarks?.['n'] ?? 0)
    if (legacyWatermarkCount === 0 && legacyFactRows.length === 0) return 0

    runInTransaction(this.db, () => {
      const delFactFts = this.db.prepare('DELETE FROM facts_fts WHERE fact_id = ?')
      const delFactVec = this.db.prepare('DELETE FROM fact_vectors WHERE fact_id = ?')
      const delFactEnt = this.db.prepare('DELETE FROM fact_entities WHERE fact_id = ?')
      const delFactEdge = this.db.prepare('DELETE FROM memory_edges WHERE fact_id = ?')
      const unlinkSupersedes = this.db.prepare('UPDATE facts SET supersedes_fact_id = NULL WHERE supersedes_fact_id = ?')
      const delFact = this.db.prepare('DELETE FROM facts WHERE id = ?')
      for (const row of legacyFactRows) {
        const fid = String(row['id'])
        delFactFts.run(fid)
        delFactVec.run(fid)
        delFactEnt.run(fid)
        delFactEdge.run(fid)
        unlinkSupersedes.run(fid)
        delFact.run(fid)
        for (const cacheKey of [...this.vectorCache.keys()]) {
          if (cacheKey.endsWith(`:${fid}`)) this.vectorCache.delete(cacheKey)
        }
      }
      // Clean orphan entity summaries that no longer have any active backing fact.
      this.db.prepare(`
        DELETE FROM entity_summaries
        WHERE NOT EXISTS (
          SELECT 1 FROM fact_entities fe
          JOIN facts f ON f.id = fe.fact_id
          WHERE f.scope_id = entity_summaries.scope_id
            AND fe.entity_key = lower(trim(entity_summaries.entity_name))
            AND f.invalid_at IS NULL
        )
      `).run()
      // Reset non-v3:llm watermarks so every source re-distills cleanly under LLM.
      this.db.prepare("DELETE FROM memory_ingestion_watermarks WHERE revision NOT LIKE 'v3:llm:%'").run()
    })
    return legacyFactRows.length
  }

  /**
   * Read active statements mentioning one canonical entity within a scope, used for Zep entity narrative synthesis.
   * @param scopeId - owning scope identifier.
   * @param entityName - entity display name.
   * @param limit - maximum statements to return (defaults to 12).
   * @returns active fact statements ordered by pinned then recency.
   */
  getEntityActiveStatements(scopeId: string, entityName: string, limit = 12): string[] {
    const key = entityKey(this.resolveCanonicalEntityName(scopeId, entityName))
    if (key.length < 2) return []
    const rows = this.db.prepare(`SELECT f.statement FROM facts f
      JOIN fact_entities fe ON fe.fact_id = f.id
      WHERE f.scope_id = ? AND fe.entity_key = ? AND f.invalid_at IS NULL
      ORDER BY f.pinned DESC, f.valid_from DESC
      LIMIT ?`).all(scopeId, key, limit)
    return rows.map(r => String(r['statement']))
  }

  /**
   * Replace an entity's stored summary with a crisp LLM-synthesized Zep narrative profile.
   * @param scopeId - owning scope identifier.
   * @param entityName - canonical entity name.
   * @param entityType - optional entity ontology classification.
   * @param summary - synthesized 1-2 sentence narrative profile.
   * @param updatedAt - ISO timestamp.
   */
  setSynthesizedEntitySummary(
    scopeId: string,
    entityName: string,
    entityType: string | undefined,
    summary: string,
    updatedAt: string,
  ): void {
    const cleanName = this.resolveCanonicalEntityName(scopeId, entityName)
    const cleanSummary = summary.replace(/\s+/gu, ' ').trim().slice(0, 600)
    if (cleanName.length < 2 || cleanSummary.length === 0) return
    runInTransaction(this.db, () => {
      const existing = this.db.prepare(
        'SELECT entity_name, entity_type, mention_count FROM entity_summaries WHERE scope_id = ? AND lower(entity_name) = lower(?)',
      ).get(scopeId, cleanName)
      if (existing === undefined) {
        this.db.prepare(`INSERT INTO entity_summaries (scope_id, entity_name, entity_type, summary, mention_count, updated_at)
          VALUES (?, ?, ?, ?, 1, ?)`)
          .run(scopeId, cleanName, entityType ?? 'concept', cleanSummary, updatedAt)
        return
      }
      const priorType = String(existing['entity_type'])
      const nextType = entityType !== undefined && entityType !== 'concept' ? entityType : priorType
      this.db.prepare(`UPDATE entity_summaries
        SET entity_type = ?, summary = ?, updated_at = ?
        WHERE scope_id = ? AND entity_name = ?`)
        .run(nextType, cleanSummary, updatedAt, scopeId, String(existing['entity_name']))
    })
  }

  /**
   * Incrementally merge a statement or context note into one Zep-style entity narrative summary.
   * @param scopeId - owning scope identifier (e.g. Space id or `'default'`).
   * @param entityName - canonical display name of the entity.
   * @param entityType - semantic type (`person`, `agent`, `project`, `document`, `technology`, `concept`).
   * @param contextNote - fact statement or narrative snippet describing the entity.
   * @param updatedAt - ISO timestamp.
   */
  upsertEntitySummary(
    scopeId: string,
    entityName: string,
    entityType: string,
    contextNote: string,
    updatedAt: string,
  ): void {
    runInTransaction(this.db, () => {
      this.mergeEntitySummaryRow(scopeId, entityName, entityType, contextNote, updatedAt)
    })
  }

  private mergeEntitySummaryRow(
    scopeId: string,
    entityName: string,
    entityType: string,
    contextNote: string,
    updatedAt: string,
  ): void {
    const cleanName = this.resolveCanonicalEntityName(scopeId, entityName)
    const cleanNote = contextNote.replace(/\s+/gu, ' ').trim().slice(0, 200)
    if (cleanName.length < 2 || cleanNote.length === 0) return
    const existing = this.db.prepare(
      'SELECT entity_name, entity_type, summary, mention_count FROM entity_summaries WHERE scope_id = ? AND lower(entity_name) = lower(?)',
    ).get(scopeId, cleanName)
    if (existing === undefined) {
      this.db.prepare(`INSERT INTO entity_summaries (scope_id, entity_name, entity_type, summary, mention_count, updated_at)
        VALUES (?, ?, ?, ?, 1, ?)`)
        .run(scopeId, cleanName, entityType, cleanNote, updatedAt)
      return
    }
    const storedName = String(existing['entity_name'])
    const priorSummary = String(existing['summary'])
    const priorType = String(existing['entity_type'])
    const nextType = priorType === 'concept' && entityType !== 'concept' ? entityType : priorType
    const nextCount = Number(existing['mention_count'] ?? 1) + 1
    let nextSummary = priorSummary
    if (!priorSummary.toLowerCase().includes(cleanNote.toLowerCase().slice(0, 48))) {
      const pieces = priorSummary.split(' · ').filter(p => p.length > 0)
      pieces.push(cleanNote)
      while (pieces.length > 3 || pieces.join(' · ').length > 480) {
        if (pieces.length <= 1) break
        pieces.shift()
      }
      nextSummary = pieces.join(' · ').slice(0, 480)
    }
    this.db.prepare(`UPDATE entity_summaries
      SET entity_type = ?, summary = ?, mention_count = ?, updated_at = ?
      WHERE scope_id = ? AND entity_name = ?`)
      .run(nextType, nextSummary, nextCount, updatedAt, scopeId, storedName)
  }

  private rebuildEntitySummaryRow(scopeId: string, entityName: string, updatedAt: string): void {
    const key = entityKey(entityName)
    if (key.length < 2) return
    const activeRows = this.db.prepare(`SELECT f.statement FROM facts f
      JOIN fact_entities fe ON fe.fact_id = f.id
      WHERE f.scope_id = ? AND fe.entity_key = ? AND f.invalid_at IS NULL
      ORDER BY f.pinned DESC, f.valid_from DESC
      LIMIT 4`).all(scopeId, key)
    const existing = this.db.prepare(
      'SELECT entity_name, entity_type FROM entity_summaries WHERE scope_id = ? AND lower(entity_name) = lower(?)',
    ).get(scopeId, entityName)
    if (activeRows.length === 0) {
      if (existing !== undefined) {
        this.db.prepare('DELETE FROM entity_summaries WHERE scope_id = ? AND entity_name = ?')
          .run(scopeId, String(existing['entity_name']))
      }
      return
    }
    const pieces = [...new Set(activeRows.map(r => String(r['statement']).replace(/\s+/gu, ' ').trim().slice(0, 200)))]
    const summary = pieces.slice(0, 3).join(' · ').slice(0, 480)
    if (existing === undefined) {
      this.db.prepare(`INSERT INTO entity_summaries (scope_id, entity_name, entity_type, summary, mention_count, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(scopeId, entityName.trim(), 'concept', summary, activeRows.length, updatedAt)
    } else {
      this.db.prepare(`UPDATE entity_summaries
        SET summary = ?, mention_count = ?, updated_at = ?
        WHERE scope_id = ? AND entity_name = ?`)
        .run(summary, activeRows.length, updatedAt, scopeId, String(existing['entity_name']))
    }
  }

  /**
   * Look up a single fact directly by id across all scopes (active or archived).
   * @param factId - target fact id.
   * @returns the stored fact, or `undefined` when absent.
   */
  getFactById(factId: FactId): MemoryFact | undefined {
    const row = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE f.id = ?`).get(factId)
    return row === undefined ? undefined : toFact(row)
  }

  /**
   * Walk the exact bi-temporal supersession chain (predecessors and descendants) plus lifecycle audit events for one fact.
   * @param factId - target fact id.
   * @returns ordered version chain (newest first) and lifecycle audit trail.
   */
  getFactHistory(factId: FactId): MemoryFactHistory {
    const visited = new Set<string>()
    const queue: FactId[] = [factId]
    const collected: MemoryFact[] = []

    while (queue.length > 0 && visited.size < 32) {
      const current = queue.shift()
      if (current === undefined || visited.has(current)) continue
      visited.add(current)
      const row = this.db.prepare(`SELECT ${FACT_COLUMNS}, f.invalid_reason FROM facts f WHERE f.id = ?`).get(current)
      if (row === undefined) continue
      const fact = toFact(row)
      collected.push(fact)
      if (fact.supersedesFactId !== undefined && !visited.has(fact.supersedesFactId)) {
        queue.push(fact.supersedesFactId)
      }
      // Walk forward to any fact that superseded this version.
      const children = this.db.prepare('SELECT id FROM facts WHERE supersedes_fact_id = ?').all(current)
      for (const child of children) {
        const cid = FactId(String(child['id']))
        if (!visited.has(cid)) queue.push(cid)
      }
      // Legacy fallback: follow `edited into <id>` / `superseded by <id>` markers written before schema v8.
      const reason = typeof row['invalid_reason'] === 'string' ? row['invalid_reason'] : ''
      const match = /(?:edited into|superseded by|merged into|contradicted by)\s+([0-9a-f-]{8,64})/iu.exec(reason)
      if (match?.[1] !== undefined && !visited.has(match[1])) {
        queue.push(FactId(match[1]))
      }
    }

    collected.sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime() || a.id.localeCompare(b.id))
    const idsJson = JSON.stringify(collected.map(f => f.id))
    const eventRows = collected.length === 0
      ? []
      : this.db.prepare(`SELECT id, space_id, scope_layer, scope_id, fact_id, operation, client_id,
          previous_statement, new_statement, reason, recorded_at
        FROM memory_lifecycle_events
        WHERE fact_id IN (SELECT value FROM json_each(?))
        ORDER BY recorded_at DESC, rowid DESC
        LIMIT 50`).all(idsJson)
    const lifecycleEvents: MemoryLifecycleEvent[] = eventRows.map(row => ({
      id: String(row['id']),
      ...(row['space_id'] === null ? {} : { spaceId: String(row['space_id']) }),
      ...(row['scope_layer'] === null ? {} : { scopeLayer: row['scope_layer'] as MemoryScopeLayer }),
      ...(row['scope_id'] === null ? {} : { scopeId: String(row['scope_id']) }),
      ...(row['fact_id'] === null ? {} : { factId: FactId(String(row['fact_id'])) }),
      operation: row['operation'] as MemoryLifecycleOperation,
      clientId: String(row['client_id']),
      ...(row['previous_statement'] === null ? {} : { previousStatement: String(row['previous_statement']) }),
      ...(row['new_statement'] === null ? {} : { newStatement: String(row['new_statement']) }),
      ...(row['reason'] === null ? {} : { reason: String(row['reason']) }),
      recordedAt: String(row['recorded_at']),
    }))
    return { factId, versions: collected, lifecycleEvents }
  }

  /**
   * Soft-archive active facts matching a filter (entity, session, client, or cutoff timestamp).
   * @param resident - default resident owner.
   * @param filter - selective forgetting criteria.
   * @param actor - formatted actor string.
   * @param at - invalidation instant in epoch milliseconds.
   * @param recordedAt - recording instant in epoch milliseconds.
   * @returns number of facts archived.
   */
  forgetByFilter(
    resident: ResidentId,
    filter: MemoryForgetFilter,
    actor: string,
    at: number,
    recordedAt: number,
  ): number {
    return runInTransaction(this.db, () => {
      const scopes = resolveScopeChain(resident, undefined, filter.scopes)
      if (scopes.length === 0) return 0
      const scopesJson = encodeScopesJson(scopes)
      const entityFilter = filter.entity === undefined || filter.entity.trim() === '' ? null : entityKey(filter.entity)
      const sessionFilter = filter.sessionId?.trim() || null
      const beforeMs = filter.before === undefined ? null : filter.before.getTime()
      const clientFilter = filter.clientId?.trim() || null
      const rows = this.db.prepare(`SELECT f.id, f.statement, f.valid_from, f.scope_layer, f.scope_id
        FROM facts f
        WHERE json_array(f.scope_layer, f.scope_id) IN (SELECT value FROM json_each(?))
          AND f.invalid_at IS NULL
          AND f.pinned = 0
          AND (? IS NULL OR EXISTS (SELECT 1 FROM fact_entities fe WHERE fe.fact_id = f.id AND fe.entity_key = ?))
          AND (? IS NULL OR f.source_session = ?)
          AND (? IS NULL OR f.valid_from < ?)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM memory_lifecycle_events ev WHERE ev.fact_id = f.id AND ev.client_id = ?))`)
        .all(scopesJson, entityFilter, entityFilter, sessionFilter, sessionFilter, beforeMs, beforeMs, clientFilter, clientFilter)
      const reason = filter.reason ?? 'Selective forget'
      const nowIso = new Date(recordedAt).toISOString()
      for (const row of rows) {
        const id = FactId(String(row['id']))
        const effectiveAt = Math.max(at, Number(row['valid_from']))
        const scopeLayer = (row['scope_layer'] ?? 'agent') as MemoryScopeLayer
        const scopeId = String(row['scope_id'] ?? '')
        this.db.prepare(`UPDATE facts
          SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?, archived_at = ?
          WHERE id = ?`)
          .run(effectiveAt, actor, reason, recordedAt, recordedAt, id)
        this.invalidateFactEdges(id, effectiveAt, recordedAt)
        this.refreshEntitySummariesAfterInvalidation(id, scopeId, nowIso)
        this.logLifecycleEvent({
          spaceId: deriveSpaceId({ layer: scopeLayer, id: scopeId }),
          scopeLayer,
          scopeId,
          factId: id,
          operation: 'DELETE',
          clientId: clientFilter ?? DEFAULT_CLIENT_ID,
          previousStatement: String(row['statement']),
          reason,
          recordedAt,
        })
      }
      return rows.length
    })
  }

  /**
   * Merge one or more entity aliases into a canonical entity name across aliases, fact links, edges, and summaries.
   * @param scopeId - target Space or scope id.
   * @param canonicalName - surviving canonical entity display name.
   * @param aliasNames - variant names to merge into `canonicalName`.
   * @param nowIso - ISO timestamp.
   * @returns number of updated fact-entity and edge references.
   */
  mergeEntities(
    scopeId: string,
    canonicalName: string,
    aliasNames: readonly string[],
    nowIso: string,
  ): number {
    const cleanCanonical = canonicalName.trim()
    const canonicalKey = entityKey(cleanCanonical)
    if (cleanCanonical.length < 1 || canonicalKey.length < 1) {
      throw new MemoryError('memory: canonical entity name must not be empty', 'MEMORY_INVALID_REQUEST')
    }
    return runInTransaction(this.db, () => {
      let updated = 0
      for (const rawAlias of aliasNames) {
        const cleanAlias = rawAlias.trim()
        const aliasKey = entityKey(cleanAlias)
        if (aliasKey.length === 0 || aliasKey === canonicalKey) continue
        this.db.prepare(`INSERT INTO entity_aliases (scope_id, alias_key, alias_name, canonical_name, canonical_key, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (scope_id, alias_key) DO UPDATE SET
            alias_name = excluded.alias_name,
            canonical_name = excluded.canonical_name,
            canonical_key = excluded.canonical_key,
            created_at = excluded.created_at`)
          .run(scopeId, aliasKey, cleanAlias, cleanCanonical, canonicalKey, nowIso)
        const r1 = this.db.prepare(`UPDATE fact_entities
          SET entity = ?, entity_key = ?
          WHERE entity_key = ? AND fact_id IN (SELECT id FROM facts WHERE scope_id = ?)`).run(cleanCanonical, canonicalKey, aliasKey, scopeId)
        const r2 = this.db.prepare(`UPDATE memory_edges
          SET source_entity = ?, source_entity_key = ?
          WHERE scope_id = ? AND source_entity_key = ?`).run(cleanCanonical, canonicalKey, scopeId, aliasKey)
        const r3 = this.db.prepare(`UPDATE memory_edges
          SET target_entity = ?, target_entity_key = ?
          WHERE scope_id = ? AND target_entity_key = ?`).run(cleanCanonical, canonicalKey, scopeId, aliasKey)
        // Drop self-loops created by merging both endpoints into one canonical entity.
        this.db.prepare(`UPDATE memory_edges
          SET invalidated_at = COALESCE(invalidated_at, valid_from), invalidation_recorded_at = COALESCE(invalidation_recorded_at, ?)
          WHERE scope_id = ? AND source_entity_key = target_entity_key AND invalidated_at IS NULL`)
          .run(Date.parse(nowIso) || Date.now(), scopeId)
        this.db.prepare('DELETE FROM entity_summaries WHERE scope_id = ? AND lower(entity_name) = lower(?)').run(scopeId, cleanAlias)
        updated += Number(r1.changes) + Number(r2.changes) + Number(r3.changes)
      }
      this.rebuildEntitySummaryRow(scopeId, cleanCanonical, nowIso)
      return updated
    })
  }

  /**
   * List persisted cross-scope entity aliases for one scope.
   * @param scopeId - target Space or scope id.
   * @returns alias records ordered alphabetically.
   */
  listEntityAliases(scopeId: string): MemoryEntityAlias[] {
    const rows = this.db.prepare(`SELECT scope_id, alias_name, canonical_name, created_at
      FROM entity_aliases
      WHERE scope_id = ?
      ORDER BY canonical_name ASC, alias_name ASC`).all(scopeId)
    return rows.map(row => ({
      scopeId: String(row['scope_id']),
      alias: String(row['alias_name']),
      canonicalName: String(row['canonical_name']),
      createdAt: String(row['created_at']),
    }))
  }

  /**
   * Explicitly edit or create an entity's narrative summary and semantic type.
   * @param scopeId - owning scope id.
   * @param entityName - entity display name.
   * @param patch - updated type and/or narrative summary.
   * @param nowIso - ISO timestamp.
   * @returns updated summary record.
   */
  updateEntitySummary(
    scopeId: string,
    entityName: string,
    patch: MemoryEntitySummaryPatch,
    nowIso: string,
  ): MemoryEntitySummary {
    const cleanName = this.resolveCanonicalEntityName(scopeId, entityName)
    if (cleanName.length < 1) {
      throw new MemoryError('memory: entity name must not be empty', 'MEMORY_INVALID_REQUEST')
    }
    return runInTransaction(this.db, () => {
      const existing = this.db.prepare(
        'SELECT entity_name, entity_type, summary, mention_count FROM entity_summaries WHERE scope_id = ? AND lower(entity_name) = lower(?)',
      ).get(scopeId, cleanName)
      const nextType = patch.entityType?.trim() || (existing !== undefined ? String(existing['entity_type']) : 'concept')
      const nextSummary = patch.summary !== undefined
        ? patch.summary.trim().slice(0, 800)
        : (existing !== undefined ? String(existing['summary']) : '')
      const mentionCount = existing !== undefined ? Number(existing['mention_count'] ?? 1) : 1
      if (existing === undefined) {
        this.db.prepare(`INSERT INTO entity_summaries (scope_id, entity_name, entity_type, summary, mention_count, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)`)
          .run(scopeId, cleanName, nextType, nextSummary, mentionCount, nowIso)
      } else {
        this.db.prepare(`UPDATE entity_summaries
          SET entity_type = ?, summary = ?, updated_at = ?
          WHERE scope_id = ? AND entity_name = ?`)
          .run(nextType, nextSummary, nowIso, scopeId, String(existing['entity_name']))
      }
      return {
        scopeId,
        entityName: existing !== undefined ? String(existing['entity_name']) : cleanName,
        entityType: nextType,
        summary: nextSummary,
        mentionCount,
        updatedAt: nowIso,
      }
    })
  }

  /**
   * Non-destructively invalidate one bi-temporal knowledge graph edge by id.
   * @param edgeId - edge id to invalidate.
   * @param at - invalidation instant in epoch milliseconds.
   * @param recordedAt - recording instant in epoch milliseconds.
   */
  invalidateEdge(edgeId: MemoryEdgeId, at: number, recordedAt: number): void {
    const row = this.db.prepare('SELECT valid_from, invalidated_at FROM memory_edges WHERE id = ?').get(edgeId)
    if (row === undefined) {
      throw new MemoryError(`memory: edge ${edgeId} was not found`, 'MEMORY_FACT_NOT_FOUND')
    }
    if (row['invalidated_at'] !== null) return
    const effectiveAt = Math.max(at, Number(row['valid_from']))
    this.db.prepare('UPDATE memory_edges SET invalidated_at = ?, invalidation_recorded_at = ? WHERE id = ?')
      .run(effectiveAt, recordedAt, edgeId)
  }

  /**
   * Read one client's access control policy, if explicitly configured.
   * @param clientId - harness or MCP client identifier.
   * @returns configured ACL, or `undefined` when unrestricted defaults apply.
   */
  getClientAcl(clientId: string): MemoryClientAcl | undefined {
    const row = this.db.prepare(
      'SELECT client_id, paused, can_read, can_write, allowed_layers_json, updated_at FROM memory_client_acl WHERE client_id = ?',
    ).get(normalizeClientId(clientId))
    if (row === undefined) return undefined
    const allowedRaw = row['allowed_layers_json']
    const allowedLayers = typeof allowedRaw === 'string' && allowedRaw.length > 0
      ? (JSON.parse(allowedRaw) as MemoryScopeLayer[])
      : undefined
    return {
      clientId: String(row['client_id']),
      paused: Number(row['paused']) === 1,
      canRead: Number(row['can_read']) === 1,
      canWrite: Number(row['can_write']) === 1,
      ...(allowedLayers === undefined ? {} : { allowedLayers }),
      updatedAt: String(row['updated_at']),
    }
  }

  /**
   * List all configured OpenMemory per-client access control policies.
   * @returns configured client ACLs ordered alphabetically by client id.
   */
  listClientAcls(): MemoryClientAcl[] {
    const rows = this.db.prepare(
      'SELECT client_id, paused, can_read, can_write, allowed_layers_json, updated_at FROM memory_client_acl ORDER BY client_id ASC',
    ).all()
    return rows.map((row): MemoryClientAcl => {
      const allowedRaw = row['allowed_layers_json']
      const allowedLayers = typeof allowedRaw === 'string' && allowedRaw.length > 0
        ? (JSON.parse(allowedRaw) as MemoryScopeLayer[])
        : undefined
      return {
        clientId: String(row['client_id']),
        paused: Number(row['paused']) === 1,
        canRead: Number(row['can_read']) === 1,
        canWrite: Number(row['can_write']) === 1,
        ...(allowedLayers === undefined ? {} : { allowedLayers }),
        updatedAt: String(row['updated_at']),
      }
    })
  }

  /**
   * Create or update one client's OpenMemory access control policy.
   * @param clientId - client identifier.
   * @param update - pause/read/write/layer overrides.
   * @param nowIso - ISO timestamp.
   * @returns persisted client ACL.
   */
  setClientAcl(clientId: string, update: MemoryClientAclUpdate, nowIso: string): MemoryClientAcl {
    const normalizedId = normalizeClientId(clientId)
    const prior = this.getClientAcl(normalizedId)
    const next: MemoryClientAcl = {
      clientId: normalizedId,
      paused: update.paused ?? prior?.paused ?? false,
      canRead: update.canRead ?? prior?.canRead ?? true,
      canWrite: update.canWrite ?? prior?.canWrite ?? true,
      ...(update.allowedLayers !== undefined
        ? { allowedLayers: [...update.allowedLayers] }
        : prior?.allowedLayers === undefined ? {} : { allowedLayers: prior.allowedLayers }),
      updatedAt: nowIso,
    }
    this.db.prepare(`INSERT INTO memory_client_acl (client_id, paused, can_read, can_write, allowed_layers_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (client_id) DO UPDATE SET
        paused = excluded.paused,
        can_read = excluded.can_read,
        can_write = excluded.can_write,
        allowed_layers_json = excluded.allowed_layers_json,
        updated_at = excluded.updated_at`)
      .run(
        next.clientId,
        next.paused ? 1 : 0,
        next.canRead ? 1 : 0,
        next.canWrite ? 1 : 0,
        next.allowedLayers === undefined ? null : JSON.stringify(next.allowedLayers),
        next.updatedAt,
      )
    return next
  }

  private refreshPersistedCommunities(resident: ResidentId, scope: MemoryScope, updatedAt: string): void {
    const key = scopeKey(scope)
    const edges = this.listEdges(resident, { scope, includeInvalidated: false, limit: 400 })
    const facts = this.listFacts({ resident, scope, includeArchived: false, limit: 400 }, Date.now()).facts
    const communities = detectMemoryCommunities(edges, facts)
    this.db.prepare('DELETE FROM memory_communities WHERE scope_key = ?').run(key)
    const insert = this.db.prepare(`INSERT INTO memory_communities (
        id, scope_key, label, summary, color_index, member_entities_json, fact_count, active_edge_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const comm of communities) {
      insert.run(
        `${key}:${comm.id}`,
        key,
        comm.label,
        comm.summary,
        comm.colorIndex,
        JSON.stringify(comm.memberEntities),
        comm.factCount,
        comm.activeEdgeCount,
        updatedAt,
      )
    }
  }

  /**
   * List persisted Zep/Graphiti community clusters.
   * @param scopeKeyFilter - optional `layer:id` filter.
   * @returns persisted community summaries ordered by density.
   */
  listCommunities(scopeKeyFilter?: string): MemoryCommunity[] {
    const rows = scopeKeyFilter === undefined
      ? this.db.prepare(`SELECT id, label, summary, color_index, member_entities_json, fact_count, active_edge_count
          FROM memory_communities
          ORDER BY active_edge_count DESC, fact_count DESC, label ASC
          LIMIT 64`).all()
      : this.db.prepare(`SELECT id, label, summary, color_index, member_entities_json, fact_count, active_edge_count
          FROM memory_communities
          WHERE scope_key = ?
          ORDER BY active_edge_count DESC, fact_count DESC, label ASC
          LIMIT 64`).all(scopeKeyFilter)
    return rows.map(row => ({
      id: String(row['id']),
      label: String(row['label']),
      summary: String(row['summary']),
      colorIndex: Number(row['color_index'] ?? 0),
      memberEntities: JSON.parse(String(row['member_entities_json'])) as string[],
      factCount: Number(row['fact_count'] ?? 0),
      activeEdgeCount: Number(row['active_edge_count'] ?? 0),
    }))
  }

  /**
   * Insert or update a workspace-source episode in place so re-ingesting an edited doc/task/goal does not spam duplicate rows.
   * @param id - new episode id when inserting.
   * @param episode - episode metadata and summary.
   * @param createdAt - recording time in epoch milliseconds.
   */
  upsertWorkspaceEpisode(id: string, episode: MemoryEpisode, createdAt: number): void {
    runInTransaction(this.db, () => {
      const scope = episode.scope ?? defaultScopeForResident(episode.resident)
      const existing = this.db.prepare(
        'SELECT id FROM episodes WHERE scope_layer = ? AND scope_id = ? AND session = ? ORDER BY created_at DESC LIMIT 1',
      ).get(scope.layer, scope.id, episode.session)
      if (existing === undefined) {
        this.writeEpisode(id, episode, createdAt)
        return
      }
      const existingId = String(existing['id'])
      this.db.prepare('UPDATE episodes SET summary = ?, created_at = ?, to_seq = ? WHERE id = ?')
        .run(episode.summary, createdAt, episode.toSeq, existingId)
      this.db.prepare('DELETE FROM episodes_fts WHERE episode_id = ?').run(existingId)
      this.db.prepare('INSERT INTO episodes_fts (summary, episode_id) VALUES (?, ?)').run(episode.summary, existingId)
    })
  }

  /**
   * List incrementally maintained entity narrative summaries across one or more scopes.
   * @param query - optional scope filter and maximum count (defaults to 100).
   * @returns entity summaries ordered by mention count descending, then most recently updated.
   */
  listEntitySummaries(query?: MemoryEntitySummaryQuery): MemoryEntitySummary[] {
    const limit = query?.limit ?? 100
    const scopeIds = new Set<string>(query?.scopeIds ?? [])
    for (const scope of query?.scopes ?? []) scopeIds.add(scope.id)
    const idsList = [...scopeIds]
    const rows = idsList.length === 0
      ? this.db.prepare(`SELECT scope_id, entity_name, entity_type, summary, mention_count, updated_at
          FROM entity_summaries
          ORDER BY mention_count DESC, updated_at DESC, entity_name ASC
          LIMIT ?`).all(limit)
      : this.db.prepare(`SELECT scope_id, entity_name, entity_type, summary, mention_count, updated_at
          FROM entity_summaries
          WHERE scope_id IN (SELECT value FROM json_each(?))
          ORDER BY mention_count DESC, updated_at DESC, entity_name ASC
          LIMIT ?`).all(JSON.stringify(idsList), limit)
    return rows.map((row): MemoryEntitySummary => ({
      scopeId: String(row['scope_id']),
      entityName: String(row['entity_name']),
      entityType: String(row['entity_type']),
      summary: String(row['summary']),
      mentionCount: Number(row['mention_count'] ?? 1),
      updatedAt: String(row['updated_at']),
    }))
  }
}
