/**
 * Synchronous SQL layer of the memory provider: one method per statement group, transactional where it writes.
 * @module @moonweaveai/dsh-experimental-memory-sqlite/src/store
 */

import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { SessionId } from '@moonweaveai/dsh-session'
import {
  FactId, MemoryError, ResidentId, TRUST_LEVELS, formatActor,
  type ExtractionId, type MemoryActor, type MemoryEpisode, type MemoryExtraction, type MemoryExtractionReceipt,
  type MemoryFact, type MemoryWrite, type Trust,
} from '@moonweaveai/dsh-experimental-memory'
import { MemorySqliteError } from './errors.ts'
import { decodeVector, encodeVector, entityKey, similarity } from './search.ts'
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

/** Decay settings of one consolidation pass. */
export interface DecayPolicy {
  /** A fact must be at least this many milliseconds old, and unused for as long, to decay. */
  readonly afterMs: number
  readonly factor: number
  readonly floor: number
}

const FACT_COLUMNS = `f.id, f.entity, f.predicate, f.statement, f.valid_from, f.invalid_at, f.source_session, f.source_seq, f.trust, f.recall_weight,
  (SELECT json_group_array(e.entity ORDER BY e.position) FROM fact_entities e WHERE e.fact_id = f.id) AS entities_json`

const HOLDS_AT = `f.resident = ? AND f.valid_from <= ? AND (f.invalid_at IS NULL OR f.invalid_at > ?)
  AND f.trust IN (SELECT value FROM json_each(?))`

function toFact(row: Row): MemoryFact {
  const invalidAt = row['invalid_at']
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
   * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom`; nothing is stored.
   * @throws {MemorySqliteError} `MEMORY_SQLITE_SUPERSEDES_UNRELATED` when `supersedes` shares no entity with the write
   * and at least one of them names an entity; nothing is stored or invalidated.
   */
  insertFact(id: FactId, write: MemoryWrite, createdAt: number, vector: StoredVector | undefined): void {
    runInTransaction(this.db, () => { this.writeFact(id, write, createdAt, vector) })
  }

  private writeFact(id: FactId, write: MemoryWrite, createdAt: number, vector: StoredVector | undefined): void {
    if (write.supersedes !== undefined) {
      const actor = formatActor({ kind: 'system', job: 'supersession' })
      this.invalidateRow(write.supersedes, write.validFrom.getTime(), `superseded by ${id}`, actor, write.resident)
      this.assertSharesEntity(write.supersedes, write.entities)
    }
    this.db.prepare(`INSERT INTO facts (id, resident, statement, valid_from, source_session, source_seq, trust, created_at, entity, predicate)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, write.resident, write.statement, write.validFrom.getTime(), write.source.session, write.source.seq, write.trust, createdAt, write.entity ?? null, write.predicate ?? null)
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
   * Set `invalid_at` on a fact once, keeping the row.
   * @param id - fact to invalidate.
   * @param at - epoch milliseconds from which the fact no longer holds.
   * @param reason - stored with the invalidation.
   * @param actor - who invalidates it.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FORBIDDEN` for an agent of another resident,
   * `MEMORY_FACT_ALREADY_INVALID`, or `MEMORY_INVALID_INTERVAL`; nothing changes.
   */
  invalidate(id: FactId, at: number, reason: string, actor: MemoryActor): void {
    runInTransaction(this.db, () => {
      this.invalidateRow(id, at, reason, formatActor(actor), actor.kind === 'agent' ? actor.resident : undefined)
    })
  }

  /**
   * Withdraw one resident's currently valid fact inside a single SQLite update.
   * @param resident - resident that owns the fact.
   * @param fact - fact to invalidate.
   * @param at - epoch milliseconds from which the fact no longer holds.
   * @param reason - stored with the invalidation.
   * @param actor - formatted actor string.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, foreign, or inactive.
   */
  correctFact(resident: ResidentId, fact: FactId, at: number, reason: string, actor: string): void {
    const result = this.db.prepare(
      `UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ?
       WHERE id = ? AND resident = ? AND valid_from <= ? AND (invalid_at IS NULL OR invalid_at > ?)`,
    ).run(at, actor, reason, fact, resident, at, at)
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
  private invalidateRow(id: FactId, at: number, reason: string, actor: string, owner: ResidentId | undefined): void {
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
    this.db.prepare('UPDATE facts SET invalid_at = ?, invalidated_by = ?, invalid_reason = ? WHERE id = ?').run(at, actor, reason, id)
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
    const facts = rows.slice(0, limit).map(toFact)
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
    const holds = [plan.resident, plan.asOf, plan.asOf, JSON.stringify(plan.trusts)]
    const merge = (row: Row, signals: Partial<Pick<Candidate, 'rank' | 'similarity' | 'entityHit'>>): void => {
      const id = String(row['id'])
      const known = found.get(id) ?? { fact: toFact(row), recallWeight: Number(row['recall_weight']), rank: 0, similarity: 0, entityHit: false }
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
    this.db.prepare(`INSERT INTO episodes (id, resident, session, from_seq, to_seq, summary, created_at, commitments)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, episode.resident, episode.session, episode.fromSeq, episode.toSeq, episode.summary, createdAt, commitments)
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

  private assertExtractionSupersession(write: MemoryWrite): void {
    if (write.supersedes === undefined) return
    const row = this.db.prepare('SELECT trust FROM facts WHERE id = ? AND resident = ?')
      .get(write.supersedes, write.resident)
    if (row === undefined) {
      throw new MemoryError('memory-sqlite: no fact matches the extraction supersession target', 'MEMORY_FACT_NOT_FOUND', { fact: write.supersedes })
    }
    const target = TRUST_LEVELS.findIndex(level => level === row['trust'])
    if (TRUST_LEVELS.indexOf(write.trust) > target) {
      throw new MemoryError('memory-sqlite: the extraction fact has lower trust than its supersession target', 'MEMORY_FORBIDDEN')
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
   * @returns folded and decayed counts plus structured-conflict invalidations.
   */
  consolidate(
    resident: ResidentId,
    from: number,
    to: number,
    decay: DecayPolicy,
    aliasSimilarity: number,
  ): { merged: number; decayed: number; invalidated: FactId[] } {
    return runInTransaction(this.db, () => {
      const invalidated = consolidateFacts(this.db, resident, to, aliasSimilarity)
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
          this.invalidateRow(FactId(String(duplicate['id'])), Number(duplicate['valid_from']), reason, actor, undefined)
          merged += 1
        }
      }
      const threshold = to - decay.afterMs
      const { changes } = this.db.prepare(`UPDATE facts SET recall_weight = MAX(?, recall_weight * ?)
        WHERE resident = ? AND invalid_at IS NULL AND created_at <= ? AND COALESCE(last_used_at, created_at) <= ? AND recall_weight > ?`)
        .run(decay.floor, decay.factor, resident, threshold, threshold, decay.floor)
      return { merged, decayed: Number(changes), invalidated }
    })
  }
}
