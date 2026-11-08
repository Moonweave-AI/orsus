/** Pure staging shared by atomic format migration providers and their validating domain owner. */
import type { KvMutation, KvSnapshot, KvUnitDescriptor } from './backend.ts'

/**
 * Stage finite mutations without modifying predecessor records or dropping declared tables.
 * @param snapshot - Predecessor records; opaque keys remain own properties, including reserved JavaScript names.
 * @param descriptor - Complete successor table and global declarations.
 * @param mutations - Ordered mutations confined to the unit.
 * @returns detached successor records, without a format stamp or external effects.
 */
export function stageKvMutations(snapshot: KvSnapshot, descriptor: KvUnitDescriptor, mutations: readonly KvMutation[]): KvSnapshot {
  const tables = new Map(descriptor.tables.map(table => [table, new Map(Object.entries(snapshot.tables[table] ?? {}))]))
  let global = snapshot.global
  for (const mutation of mutations) {
    if (mutation.operation === 'global') {
      if (!descriptor.hasGlobal) throw new Error(`unit '${descriptor.name}' does not declare a global slot`)
      global = mutation.value
    } else {
      const records = tables.get(mutation.table)
      if (records === undefined) throw new Error(`unit '${descriptor.name}' does not declare table '${mutation.table}'`)
      if (mutation.operation === 'put') records.set(mutation.key, mutation.value)
      else records.delete(mutation.key)
    }
  }
  const stagedTables = Object.fromEntries([...tables].map(([table, records]) => [table, Object.fromEntries(records)]))
  return structuredClone({ tables: stagedTables, global })
}
