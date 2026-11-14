/** Conservative alias discovery and structured valid-time conflict resolution inside the caller's transaction. */

import type { DatabaseSync } from 'node:sqlite'
import { FactId, TRUST_LEVELS, type ResidentId } from '@moonweaveai/dsh-experimental-memory'
import { entityKey } from './search.ts'

function normalized(text: string): string {
  return entityKey(text.normalize('NFC').replace(/\s+/gu, ' '))
}

function nameSimilarity(left: string, right: string): number {
  const a = [...left]
  const b = [...right]
  let row = b.map((_, index) => index + 1)
  row.unshift(0)
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < b.length; j++) {
      next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + (a[i] === b[j] ? 0 : 1)))
    }
    row = next
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length, 1)
}

/**
 * Discover aliases only for similar names with an identical current statement, then resolve explicit predicates.
 * Equal timestamps and equal trust remain unresolved. Facts without both metadata fields are never inferred to conflict.
 * @param db - connection in the caller's write transaction.
 * @param resident - resident whose names and facts may change.
 * @param at - pass instant; future facts are excluded.
 * @param threshold - minimum normalized name similarity, in [0, 1].
 * @returns ids invalidated by structured conflicts; alias links retain original entity names and fact rows.
 */
export function consolidateFacts(db: DatabaseSync, resident: ResidentId, at: number, threshold: number): FactId[] {
  const rows = db.prepare(`SELECT f.id, f.statement, f.entity, f.predicate, f.valid_from, f.trust,
    e.entity_key FROM facts f LEFT JOIN fact_entities e ON e.fact_id = f.id
    WHERE f.resident = ? AND f.invalid_at IS NULL AND f.valid_from <= ? ORDER BY f.valid_from DESC, f.id`)
    .all(resident, at)
  const evidence = new Map<string, Set<string>>()
  for (const row of rows) {
    if (row['entity_key'] === null) continue
    const name = String(row['entity_key'])
    const statements = evidence.get(name) ?? new Set<string>()
    statements.add(normalized(String(row['statement'])))
    evidence.set(name, statements)
  }
  const names = [...evidence.keys()].sort()
  const aliases = db.prepare('SELECT name, aliases FROM entities WHERE resident = ?').all(resident)
  const links = new Map<string, Set<string>>()
  const link = (name: string, other: string) => {
    for (const [left, right] of [[name, other], [other, name]] as const) {
      const group = links.get(left) ?? new Set<string>()
      group.add(right)
      links.set(left, group)
    }
  }
  for (const row of aliases) {
    for (const alias of JSON.parse(String(row['aliases'])) as string[]) link(String(row['name']), alias)
  }
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!
    for (const other of names.slice(i + 1)) {
      if (nameSimilarity(name, other) < threshold) continue
      if (![...evidence.get(name)!].some(statement => evidence.get(other)!.has(statement))) continue
      link(name, other)
    }
  }
  const canonical = new Map<string, string>()
  for (const name of links.keys()) {
    if (canonical.has(name)) continue
    const group = new Set([name])
    for (const member of group) {
      for (const alias of links.get(member)!) group.add(alias)
    }
    const members = [...group].sort()
    for (const member of members) {
      canonical.set(member, members[0]!)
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
    const winner = group[0]!
    for (const loser of group.slice(1)) {
      if (normalized(String(loser['statement'])) === normalized(String(winner['statement']))) continue
      if (loser['valid_from'] === winner['valid_from'] && loser['trust'] === winner['trust']) continue
      const id = FactId(String(loser['id']))
      db.prepare(`UPDATE facts SET invalid_at = ?, invalidated_by = 'system:consolidation', invalid_reason = ? WHERE id = ?`)
        .run(winner['valid_from']!, `contradicted by ${String(winner['id'])}`, id)
      invalidated.push(id)
    }
  }
  return invalidated
}
