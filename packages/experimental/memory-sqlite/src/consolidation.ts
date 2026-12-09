/** Conservative alias discovery and structured valid-time conflict resolution inside the caller's transaction. */

import type { DatabaseSync } from 'node:sqlite'
import {
  FactId, TRUST_LEVELS, conflictingGroups, describeConflict, isSingleValuedRelation, isTrustAtLeast,
  type MemoryContradiction, type MemoryFact, type MemoryScope, type Trust, type ResidentId,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { entityKey } from './search.ts'

function normalized(text: string): string {
  return entityKey(text.normalize('NFC').replace(/\s+/gu, ' '))
}

function nameSimilarity(left: string, right: string): number {
  const a = Array.from(left)
  let cells = Array.from(right).map((char, index) => ({ char, distance: index + 1 }))
  for (const [i, leftChar] of a.entries()) {
    let diagonal = i
    let across = i + 1
    cells = cells.map(({ char, distance: up }) => {
      across = Math.min(across + 1, up + 1, diagonal + (leftChar === char ? 0 : 1))
      diagonal = up
      return { char, distance: across }
    })
  }
  const distance = cells.reduce((_, cell) => cell.distance, a.length)
  return 1 - distance / Math.max(a.length, cells.length, 1)
}

/**
 * Discover aliases from at least two distinct, alone-attributable current statements, then resolve explicit predicates.
 * Equal timestamps and equal trust remain unresolved. Facts without both metadata fields are never inferred to conflict.
 * A winner never invalidates a more trusted fact, so assertions from fetched pages or the resident's own turns cannot withdraw a
 * verified fact and fetched pages cannot withdraw an internal one; both stay current and `compile` reports the contradiction.
 * @param db - connection in the caller's write transaction.
 * @param resident - resident whose names and facts may change.
 * @param at - pass instant; future facts are excluded.
 * @param threshold - minimum normalized name similarity, in [0, 1].
 * @param recordedAt - recording time of the pass in epoch milliseconds, stored with every invalidation.
 * @param scope - optional scope filter restricting consolidation to one layer and id.
 * @returns ids invalidated by structured conflicts; alias links retain original entity names and fact rows.
 */
export function consolidateFacts(
  db: DatabaseSync,
  resident: ResidentId,
  at: number,
  threshold: number,
  recordedAt: number,
  scope?: MemoryScope,
): FactId[] {
  const rows = scope === undefined
    ? db.prepare(`SELECT f.id, f.statement, f.entity, f.predicate, f.valid_from, f.trust, f.pinned,
        e.entity_key FROM facts f LEFT JOIN fact_entities e ON e.fact_id = f.id
        WHERE f.resident = ? AND f.invalid_at IS NULL AND f.valid_from <= ? ORDER BY f.valid_from DESC, f.id`)
      .all(resident, at)
    : db.prepare(`SELECT f.id, f.statement, f.entity, f.predicate, f.valid_from, f.trust, f.pinned,
        e.entity_key FROM facts f LEFT JOIN fact_entities e ON e.fact_id = f.id
        WHERE f.resident = ? AND f.scope_layer = ? AND f.scope_id = ? AND f.invalid_at IS NULL AND f.valid_from <= ?
        ORDER BY f.valid_from DESC, f.id`)
      .all(resident, scope.layer, scope.id, at)
  const attributed = new Map<string, { statement: string; names: Set<string> }>()
  for (const row of rows) {
    if (row['entity_key'] === null) continue
    const id = String(row['id'])
    const fact = attributed.get(id) ?? { statement: normalized(String(row['statement'])), names: new Set<string>() }
    fact.names.add(String(row['entity_key']))
    attributed.set(id, fact)
  }
  const evidence = new Map<string, Set<string>>()
  for (const { names, statement } of attributed.values()) {
    for (const name of names) {
      const statements = evidence.get(name) ?? new Set<string>()
      // Co-occurrence, even across duplicate rows, cannot establish identity.
      if (names.size === 1) statements.add(statement)
      evidence.set(name, statements)
    }
  }
  const ordered = [...evidence].sort(([left], [right]) => left < right ? -1 : 1)
  const aliases = db.prepare('SELECT name, aliases FROM entities WHERE resident = ?').all(resident)
  const links = new Map<string, Set<string>>()
  const neighbors = (name: string): Set<string> => {
    const group = links.get(name) ?? new Set<string>()
    links.set(name, group)
    return group
  }
  const link = (name: string, other: string) => {
    neighbors(name).add(other)
    neighbors(other).add(name)
  }
  for (const row of aliases) {
    for (const alias of JSON.parse(String(row['aliases'])) as string[]) link(String(row['name']), alias)
  }
  for (const [i, [name, statements]] of ordered.entries()) {
    for (const [other, otherStatements] of ordered.slice(i + 1)) {
      if (nameSimilarity(name, other) < threshold) continue
      const shared = [...statements].filter(statement => otherStatements.has(statement)
        && !(statement.includes(normalized(name)) && statement.includes(normalized(other))))
      if (shared.length < 2) continue
      link(name, other)
    }
  }
  const canonical = new Map<string, string>()
  for (const name of links.keys()) {
    if (canonical.has(name)) continue
    const group = new Set([name])
    for (const member of group) {
      for (const alias of neighbors(member)) group.add(alias)
    }
    const members = [...group].sort()
    const head = members.reduce(smallest => smallest)
    for (const member of members) {
      canonical.set(member, head)
      db.prepare('UPDATE entities SET aliases = ? WHERE resident = ? AND name = ?')
        .run(JSON.stringify(members.filter(alias => alias !== member)), resident, member)
    }
  }
  const facts = new Map(rows.map(row => [String(row['id']), row]))
  const groups = new Map<string, Array<(typeof rows)[number]>>()
  for (const row of facts.values()) {
    if (row['entity'] === null || row['predicate'] === null) continue
    const entity = normalized(String(row['entity']))
    const key = JSON.stringify([canonical.get(entity) ?? entity, normalized(String(row['predicate']))])
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  const invalidated: FactId[] = []
  for (const group of groups.values()) {
    group.sort((a, b) => Number(b['valid_from']) - Number(a['valid_from'])
      || TRUST_LEVELS.indexOf(a['trust'] as typeof TRUST_LEVELS[number])
      - TRUST_LEVELS.indexOf(b['trust'] as typeof TRUST_LEVELS[number]))
    const winner = group.reduce(first => first)
    for (const loser of group.slice(1)) {
      if (normalized(String(loser['statement'])) === normalized(String(winner['statement']))) continue
      if (Number(loser['pinned'] ?? 0) === 1) continue
      if (loser['valid_from'] === winner['valid_from'] && loser['trust'] === winner['trust']) continue
      if (!isTrustAtLeast(winner['trust'] as Trust, loser['trust'] as Trust)) continue
      const id = FactId(String(loser['id']))
      const winFrom = Number(winner['valid_from'])
      db.prepare('UPDATE facts SET invalid_at = ?, invalidated_by = \'system:consolidation\', invalid_reason = ?, invalidation_recorded_at = ? WHERE id = ?')
        .run(winFrom, `contradicted by ${String(winner['id'])}`, recordedAt, id)
      db.prepare('UPDATE memory_edges SET invalidated_at = ?, invalidation_recorded_at = ? WHERE fact_id = ? AND invalidated_at IS NULL')
        .run(winFrom, recordedAt, id)
      invalidated.push(id)
    }
  }
  return invalidated
}

/**
 * Supersede conflicting older bi-temporal edges sharing `(scope_layer, scope_id, source_entity_key, relation_key)`
 * when a newer edge states a different target entity. Marks `invalidated_at` and `superseded_by_edge_id` non-destructively.
 * @param db - open connection inside the caller's write transaction.
 * @param resident - resident whose edges are examined.
 * @param at - pass instant; future edges are excluded.
 * @param recordedAt - epoch millisecond recording timestamp for edge invalidations.
 * @returns number of superseded edges updated.
 */
export function consolidateEdges(db: DatabaseSync, resident: ResidentId, at: number, recordedAt: number = at): number {
  const rows = db.prepare(`SELECT id, scope_layer, scope_id, source_entity_key, relation, relation_key,
      target_entity_key, valid_from, multi_valued
    FROM memory_edges
    WHERE resident = ? AND invalidated_at IS NULL AND valid_from <= ?
    ORDER BY valid_from DESC, recorded_at DESC, id ASC`).all(resident, at)
  const grouped = new Map<string, Array<(typeof rows)[number]>>()
  for (const row of rows) {
    if (Number(row['multi_valued'] ?? 0) === 1 || !isSingleValuedRelation(String(row['relation'] ?? row['relation_key']))) {
      continue
    }
    const key = JSON.stringify([
      String(row['scope_layer']),
      String(row['scope_id']),
      String(row['source_entity_key']),
      String(row['relation_key']),
    ])
    const list = grouped.get(key) ?? []
    list.push(row)
    grouped.set(key, list)
  }
  let superseded = 0
  const update = db.prepare('UPDATE memory_edges SET invalidated_at = ?, invalidation_recorded_at = ?, superseded_by_edge_id = ? WHERE id = ?')
  for (const group of grouped.values()) {
    const winner = group[0]
    if (winner === undefined) continue
    const winnerTarget = String(winner['target_entity_key'])
    const winnerId = String(winner['id'])
    const winnerFrom = Number(winner['valid_from'])
    for (const candidate of group.slice(1)) {
      if (String(candidate['target_entity_key']) === winnerTarget) continue
      const candidateFrom = Number(candidate['valid_from'])
      if (candidateFrom >= winnerFrom) continue
      update.run(winnerFrom, recordedAt, winnerId, String(candidate['id']))
      superseded += 1
    }
  }
  return superseded
}

/**
 * Collect unresolved current contradictions for a resident so consolidation runs can surface them for human review.
 * @param db - open connection.
 * @param resident - resident whose current facts are scanned.
 * @param at - evaluation instant in epoch milliseconds.
 * @returns every active contradiction group.
 */
export function collectUnresolvedContradictions(
  db: DatabaseSync,
  resident: ResidentId,
  at: number,
): readonly MemoryContradiction[] {
  const rows = db.prepare(`SELECT id, statement, entity, predicate, valid_from, invalid_at, source_session, source_seq, trust
    FROM facts
    WHERE resident = ? AND entity IS NOT NULL AND predicate IS NOT NULL
      AND valid_from <= ? AND (invalid_at IS NULL OR invalid_at > ?)`)
    .all(resident, at, at)
  const facts: MemoryFact[] = rows.map(row => ({
    id: FactId(String(row['id'])),
    statement: String(row['statement']),
    entities: [],
    entity: String(row['entity']),
    predicate: String(row['predicate']),
    validFrom: new Date(Number(row['valid_from'])),
    ...(row['invalid_at'] === null ? {} : { invalidAt: new Date(Number(row['invalid_at'])) }),
    source: { session: SessionId(String(row['source_session'])), seq: Number(row['source_seq']) },
    trust: row['trust'] as Trust,
  }))
  const contradictions: MemoryContradiction[] = []
  for (const group of conflictingGroups(facts)) {
    const described = describeConflict(group)
    if (described !== undefined) contradictions.push(described)
  }
  return contradictions
}
