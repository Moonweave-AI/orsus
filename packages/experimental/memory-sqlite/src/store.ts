/**
 * Synchronous SQL layer of the memory provider: one method per statement group, transactional where it writes.
 * @module @moonweaveai/cantilune-experimental-memory-sqlite/src/store
 */

import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  EpisodeId, FactId, MemoryError, NotesSnapshotId, ProcedureId, ResidentId, conflictPart, formatActor, isTrustAtLeast,
  type ExtractionId, type MemoryActor, type MemoryEpisode, type MemoryExtraction, type MemoryExtractionReceipt,
  type MemoryFact, type MemoryNotes, type MemoryProcedure, type MemoryWrite, type NotesReceipt, type NotesWrite, type ProcedureOutcome,
  type ProcedureQuery, type ProcedureWrite, type Trust,
} from '@moonweaveai/cantilune-experimental-memory'
import { MemorySqliteError } from './errors.ts'
import { conflictKey, decodeVector, encodeVector, entityKey, similarity } from './search.ts'
import { consolidateFacts } from './consolidation.ts'
import { runInTransaction } from './schema.ts'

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
  /** Maximum candidates taken from each of the text and vector indexes. */
  readonly candidateLimit: number
}

/** A fact the recall indexes surfaced, with the raw signals that rank it. */
export interface Candidate {
  readonly fact: MemoryFact
  readonly recallWeight: number
  readonly rank: number
  readonly similarity: number
  readonly entityHit: boolean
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

const FACT_COLUMNS = `f.id, f.entity, f.predicate, f.statement, f.valid_from, f.invalid_at, f.source_session, f.source_seq, f.trust, f.recall_weight, f.invalidation_recorded_at,
  (SELECT json_group_array(e.entity ORDER BY e.position) FROM fact_entities e WHERE e.fact_id = f.id) AS entities_json`

/**
 * A fact is visible when it was valid at the instant, the provider had recorded it by the knowledge cutoff, and no
 * invalidation that ended it by then had been recorded by the cutoff. Parameters: resident, asOf, recordedBy, asOf,
 * recordedBy, trusts.
 */
const HOLDS_AT = `f.resident = ? AND f.valid_from <= ? AND f.created_at <= ?
  AND (f.invalid_at IS NULL OR f.invalid_at > ? OR f.invalidation_recorded_at > ?)
  AND f.trust IN (SELECT value FROM json_each(?))`

/** @param recordedBy - knowledge cutoff; an end recorded after it is not known yet, so the fact reads as open. */
function toFact(row: Row, recordedBy = Number.POSITIVE_INFINITY): MemoryFact {
  const unknownEnd = Number(row['invalidation_recorded_at']) > recordedBy
  const invalidAt = unknownEnd ? null : row['invalid_at']
  return {
    id: FactId(String(row['id'])),
    statement: String(row['statement']),
    ...(row['entity'] === null ? {} : { entity: String(row['entity']) }),
    ...(row['predicate'] === null ? {} : { predicate: String(row['predicate']) }),
    entities: JSON.parse(String(row['entities_json'])) as string[],
    validFrom: new Date(Number(row['valid_from'])),
    ...(invalidAt === null ? {} : { invalidAt: new Date(Number(invalidAt)) }),
    source: { session: SessionId(String(row['source_session'])), seq: Number(row['source_seq']) },
    trust: row['trust'] as Trust,
  }
}

function encodeEpisodeCommitments(commitments: MemoryEpisode['commitments']): string {
  return JSON.stringify(commitments.map(({ to, what, due }) => ({
    to, what, ...(due === undefined ? {} : { due: due.toISOString() }),
  })))
}

/** The SQL statements behind {@link MemoryService}; it holds no policy beyond the validity rules of invalidation. */
export class MemoryStore {
  /** @param db - open, migrated connection owned by the provider. */
  constructor(private readonly db: DatabaseSync) {}

  /**
   * Store a fact, its entities, and its indexes, first invalidating the fact it supersedes, in one transaction. A
   * superseded fact must share at least one entity with the new fact, compared by {@link entityKey} (aliases do not
   * count), unless neither fact names any entity.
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
    runInTransaction(this.db, () => { this.writeFact(id, write, createdAt, vector) })
  }

  private writeFact(id: FactId, write: MemoryWrite, createdAt: number, vector: StoredVector | undefined): void {
    if (write.supersedes !== undefined) {
      const actor = formatActor({ kind: 'system', job: 'supersession' })
      this.assertSupersessionTrust(write, write.supersedes)
      this.invalidateRow(write.supersedes, write.validFrom.getTime(), `superseded by ${id}`, actor, write.resident, createdAt)
      this.assertSharesEntity(write.supersedes, write.entities)
    }
    const key = write.entity === undefined || write.predicate === undefined ? undefined : conflictKey(write.entity, write.predicate)
    const ending = key === undefined ? undefined : this.resolveContradictions(id, write, key, createdAt)
    const actor = ending === undefined ? null : formatActor({ kind: 'system', job: 'supersession' })
    this.db.prepare(`INSERT INTO facts (id, resident, statement, valid_from, source_session, source_seq, trust, created_at, entity, predicate,
      conflict_key, invalid_at, invalidated_by, invalid_reason, invalidation_recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, write.resident, write.statement, write.validFrom.getTime(), write.source.session, write.source.seq, write.trust, createdAt,
        write.entity ?? null, write.predicate ?? null, key ?? null, ending?.at ?? null, actor, ending?.reason ?? null,
        ending === undefined ? null : createdAt)
    write.entities.forEach((entity, position) => {
      const key = entityKey(entity)
      this.db.prepare('INSERT INTO fact_entities (fact_id, position, entity, entity_key) VALUES (?, ?, ?, ?)').run(id, position, entity, key)
      this.db.prepare('INSERT OR IGNORE INTO entities (resident, name) VALUES (?, ?)').run(write.resident, key)
    })
    this.db.prepare('INSERT INTO facts_fts (statement, fact_id) VALUES (?, ?)').run(write.statement, id)
    if (vector !== undefined) {
      this.db.prepare('INSERT INTO fact_vectors (fact_id, model, dimensions, embedding) VALUES (?, ?, ?, ?)')
        .run(id, vector.model, vector.vector.length, encodeVector(vector.vector))
    }
  }

  /**
   * Apply the trust-ordered contradiction rule for a new fact of one relationship, inside the caller's transaction.
   * An older fact that is still open and states something else ends at the new fact's `validFrom` when the new fact is
   * at least as trusted; otherwise both stay. A fact that already has an end, scheduled or recorded, keeps the actor,
   * reason, and instant of that end. A newer fact that is at least as trusted as the new one ends the new fact where
   * it begins.
   * @param id - the new fact's id.
   * @param write - the new fact.
   * @param key - its {@link conflictKey}.
   * @param recordedAt - recording time of the write in epoch milliseconds.
   * @returns when and why the new fact itself ends, or undefined when it stays open.
   */
  private resolveContradictions(
    id: FactId, write: MemoryWrite, key: string, recordedAt: number,
  ): { at: number; reason: string } | undefined {
    const rows = this.db.prepare('SELECT id, statement, trust, valid_from, invalid_at FROM facts WHERE resident = ? AND conflict_key = ?')
      .all(write.resident, key)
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
        if (!isTrustAtLeast(write.trust, trust)) continue
        this.db.prepare('UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ? WHERE id = ?')
          .run(from, actor, `contradicted by ${id}`, recordedAt, String(row['id']))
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
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FORBIDDEN` for an agent of another resident,
   * `MEMORY_FACT_ALREADY_INVALID`, or `MEMORY_INVALID_INTERVAL`; nothing changes.
   */
  invalidate(id: FactId, at: number, reason: string, actor: MemoryActor, recordedAt: number): void {
    runInTransaction(this.db, () => {
      this.invalidateRow(id, at, reason, formatActor(actor), actor.kind === 'agent' ? actor.resident : undefined, recordedAt)
    })
  }

  /**
   * Withdraw one resident's currently valid fact inside a single SQLite update.
   * @param resident - resident that owns the fact.
   * @param fact - fact to invalidate.
   * @param at - epoch milliseconds from which the fact no longer holds.
   * @param reason - stored with the invalidation.
   * @param actor - formatted actor string.
   * @param recordedAt - recording time of the withdrawal in epoch milliseconds.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, foreign, or inactive.
   */
  correctFact(resident: ResidentId, fact: FactId, at: number, reason: string, actor: string, recordedAt: number): void {
    const result = this.db.prepare(
      `UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?, invalidation_recorded_at = ?
       WHERE id = ? AND resident = ? AND valid_from <= ? AND (invalid_at IS NULL OR invalid_at > ?)`,
    ).run(at, actor, reason, recordedAt, fact, resident, at, at)
    if (result.changes === 0) {
      throw new MemoryError(
        `memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`,
        'MEMORY_FACT_NOT_FOUND',
        { fact },
      )
    }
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
  }

  /**
   * Page through the facts that hold at an instant.
   * @param resident - whose facts.
   * @param now - epoch milliseconds the facts must hold at.
   * @param limit - page size.
   * @param after - last fact of the previous page.
   * @returns up to `limit` facts by later `validFrom`, then smaller id, and the fact that continues the list.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when `after` is unknown or belongs to another resident.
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
   * Collect the facts any recall index surfaces, restricted to the resident, the instant, and the trust levels.
   * @param plan - the resolved query.
   * @returns one candidate per fact with its text rank, vector similarity, and entity hit.
   */
  candidates(plan: RecallPlan): Candidate[] {
    const found = new Map<string, Candidate>()
    const holds = [plan.resident, plan.asOf, plan.recordedBy, plan.asOf, plan.recordedBy, JSON.stringify(plan.trusts)]
    const merge = (row: Row, signals: Partial<Pick<Candidate, 'rank' | 'similarity' | 'entityHit'>>): void => {
      const id = String(row['id'])
      const known = found.get(id) ?? { fact: toFact(row, plan.recordedBy), recallWeight: Number(row['recall_weight']), rank: 0, similarity: 0, entityHit: false }
      found.set(id, { ...known, ...signals })
    }
    if (plan.match !== undefined) {
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, -bm25(facts_fts) AS rank FROM facts_fts JOIN facts f ON f.id = facts_fts.fact_id
        WHERE facts_fts MATCH ? AND ${HOLDS_AT} ORDER BY rank DESC LIMIT ?`).all(plan.match, ...holds, plan.candidateLimit)
      rows.forEach((row) =>{  merge(row, { rank: Number(row['rank']) }) })
    }
    if (plan.entityKeys.length > 0) {
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE ${HOLDS_AT}
        AND EXISTS (SELECT 1 FROM fact_entities e WHERE e.fact_id = f.id AND e.entity_key IN (SELECT value FROM json_each(?))) LIMIT ?`)
        .all(...holds, JSON.stringify(plan.entityKeys), plan.candidateLimit)
      rows.forEach((row) =>{  merge(row, { entityHit: true }) })
    }
    if (plan.query !== undefined) {
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, v.embedding FROM fact_vectors v JOIN facts f ON f.id = v.fact_id
        WHERE v.model = ? AND v.dimensions = ? AND ${HOLDS_AT}`).all(plan.query.model, plan.query.vector.length, ...holds)
      const query = plan.query.vector
      rows.map(row => ({ row, score: similarity(query, decodeVector(row['embedding'] as Uint8Array)) }))
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, plan.candidateLimit)
        .forEach(({ row, score }) =>{  merge(row, { similarity: score }) })
    }
    return [...found.values()]
  }

  /**
   * Collect the episode summaries the text index surfaces, restricted to the resident, the recording time, and the
   * trust levels.
   * @param resident - whose episodes.
   * @param recordedBy - epoch milliseconds of the knowledge cutoff; episodes recorded later are excluded.
   * @param trusts - admitted trust levels.
   * @param match - FTS5 `MATCH` expression; absent means no candidates.
   * @param limit - most candidates returned.
   * @returns candidates best rank first.
   */
  episodeCandidates(
    resident: ResidentId, recordedBy: number, trusts: readonly Trust[], match: string | undefined, limit: number,
  ): EpisodeCandidate[] {
    if (match === undefined) return []
    return this.db.prepare(`SELECT e.id, e.session, e.from_seq, e.to_seq, e.summary, e.created_at, e.trust, -bm25(episodes_fts) AS rank
      FROM episodes_fts JOIN episodes e ON e.id = episodes_fts.episode_id
      WHERE episodes_fts MATCH ? AND e.resident = ? AND e.created_at <= ? AND e.trust IN (SELECT value FROM json_each(?))
      ORDER BY rank DESC LIMIT ?`).all(match, resident, recordedBy, JSON.stringify(trusts), limit).map(row => ({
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
   * Read every fact that holds at an instant for the given relationships.
   * @param resident - whose facts.
   * @param asOf - epoch milliseconds the facts must hold at.
   * @param recordedBy - epoch milliseconds of the knowledge cutoff.
   * @param trusts - admitted trust levels.
   * @param keys - {@link conflictKey} values of the relationships.
   * @returns the facts, unordered.
   */
  factsForConflictKeys(
    resident: ResidentId, asOf: number, recordedBy: number, trusts: readonly Trust[], keys: readonly string[],
  ): MemoryFact[] {
    if (keys.length === 0) return []
    return this.db.prepare(`SELECT ${FACT_COLUMNS} FROM facts f WHERE ${HOLDS_AT} AND f.conflict_key IN (SELECT value FROM json_each(?))`)
      .all(resident, asOf, recordedBy, asOf, recordedBy, JSON.stringify(trusts), JSON.stringify(keys)).map(row => toFact(row, recordedBy))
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
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the resident already has a procedure of that name.
   */
  insertProcedure(id: ProcedureId, write: ProcedureWrite, createdAt: number): void {
    runInTransaction(this.db, () => {
      if (this.db.prepare('SELECT 1 FROM procedures WHERE resident = ? AND name = ?').get(write.resident, write.name) !== undefined) {
        throw new MemoryError(`memory: resident "${write.resident}" already has a procedure named "${write.name}"`, 'MEMORY_INVALID_REQUEST')
      }
      this.db.prepare(`INSERT INTO procedures (id, resident, name, skill, description, source_session, source_seq, trust, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, write.resident, write.name, write.skill, write.description, write.source.session,
        write.source.seq, write.trust, createdAt)
    })
  }

  /**
   * Count one use of a procedure.
   * @param resident - owner.
   * @param procedure - the procedure.
   * @param outcome - success or failure.
   * @param at - epoch milliseconds the use ended.
   * @throws {MemoryError} `MEMORY_PROCEDURE_NOT_FOUND` when the procedure is unknown or another resident's.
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
   * Expand query entities through the alias lists: a key matches the entity it names, the entities that list it as an
   * alias, and every alias of those entities.
   * @param resident - whose entities.
   * @param keys - normalized query entities.
   * @returns the distinct keys to match.
   */
  expandEntities(resident: ResidentId, keys: readonly string[]): string[] {
    const expanded = new Set(keys)
    for (const key of keys) {
      const rows = this.db.prepare(`SELECT name, aliases FROM entities WHERE resident = ?
        AND (name = ? OR EXISTS (SELECT 1 FROM json_each(entities.aliases) WHERE value = ?))`).all(resident, key, key)
      for (const row of rows) {
        expanded.add(String(row['name']))
        for (const alias of JSON.parse(String(row['aliases'])) as string[]) expanded.add(alias)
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
   * Record that facts were returned by a recall, which postpones their decay.
   * @param ids - returned facts.
   * @param at - epoch milliseconds of the recall.
   */
  markUsed(ids: readonly FactId[], at: number): void {
    this.db.prepare('UPDATE facts SET last_used_at = ? WHERE id IN (SELECT value FROM json_each(?))').run(at, JSON.stringify(ids))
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
    const commitments = encodeEpisodeCommitments(episode.commitments)
    this.db.prepare(`INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at, commitments, trust)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, episode.resident, episode.session, episode.fromSeq, episode.toSeq, episode.summary, createdAt, commitments, episode.trust ?? 'internal')
    this.db.prepare('INSERT INTO episodes_fts (summary, episode_id) VALUES (?, ?)').run(episode.summary, id)
  }

  /**
   * Verify the stored episode and its receipt in one scoped read.
   * @param expected - extraction reconstructed from retained source evidence.
   * @param digest - canonical hash of the expected extraction.
   * @returns false when the resident has no receipted episode under this id, true when both records agree.
   * @throws {MemoryError} `MEMORY_EXTRACTION_INCONSISTENT` for a contradictory same-resident episode or receipt.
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
   * List the residents that have stored facts.
   * @returns each resident that owns at least one fact, in id order.
   */
  residents(): ResidentId[] {
    return this.db.prepare('SELECT DISTINCT resident FROM facts ORDER BY resident').all().map(row => ResidentId(String(row['resident'])))
  }

  /**
   * Discover aliases, resolve explicit predicate conflicts, fold duplicates, and decay unused facts in one transaction. Two current
   * facts are duplicates when resident, trust, normalized statement, and entity set agree. The earliest-valid fact survives; each
   * other duplicate is invalidated at its own `validFrom`, so it never held, with the system job `consolidation`. A group is
   * examined when at least one member was created inside the window.
   * @param resident - whose facts.
   * @param from - window start, epoch milliseconds, inclusive.
   * @param to - window end, epoch milliseconds, exclusive.
   * @param decay - decay settings; decay is not limited to the window because use is measured by recall time.
   * @param aliasSimilarity - minimum name similarity with shared-fact evidence.
   * @param recordedAt - recording time of the pass in epoch milliseconds, stored with every invalidation.
   * @returns folded and decayed counts plus structured-conflict invalidations.
   */
  consolidate(
    resident: ResidentId,
    from: number,
    to: number,
    decay: DecayPolicy,
    aliasSimilarity: number,
    recordedAt: number,
  ): { merged: number; decayed: number; invalidated: FactId[] } {
    return runInTransaction(this.db, () => {
      const invalidated = consolidateFacts(this.db, resident, to, aliasSimilarity, recordedAt)
      const rows = this.db.prepare(`SELECT ${FACT_COLUMNS}, f.created_at FROM facts f WHERE f.resident = ? AND f.invalid_at IS NULL
        ORDER BY f.valid_from, f.created_at, f.id`).all(resident)
      const inWindow = (row: Row): boolean => Number(row['created_at']) >= from && Number(row['created_at']) < to
      const groups = new Map<string, { survivor: Row; duplicates: Row[]; examined: boolean }>()
      for (const row of rows) {
        const entities = (JSON.parse(String(row['entities_json'])) as string[]).map(entityKey).sort()
        const statement = String(row['statement']).normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()
        const key = JSON.stringify([row['trust'], statement, entities, row['entity'], row['predicate']])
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
      for (const { survivor, duplicates, examined } of groups.values()) {
        if (!examined) continue
        for (const duplicate of duplicates) {
          const reason = `merged into ${String(survivor['id'])}`
          this.invalidateRow(FactId(String(duplicate['id'])), Number(duplicate['valid_from']), reason, actor, undefined, recordedAt)
          merged += 1
        }
      }
      const threshold = to - decay.afterMs
      const { changes } = this.db.prepare(`UPDATE facts SET recall_weight = MAX(?, recall_weight * ?), last_decayed_at = ?
        WHERE resident = ? AND invalid_at IS NULL AND created_at <= ? AND COALESCE(last_used_at, created_at) <= ? AND recall_weight > ?
          AND (last_decayed_at IS NULL OR last_decayed_at <= ?)`)
        .run(decay.floor, decay.factor, to, resident, threshold, threshold, decay.floor, to - decay.intervalMs)
      return { merged, decayed: Number(changes), invalidated }
    })
  }
}
