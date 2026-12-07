/** Unit tests for `scripts/verify-tenant-isolation.ts` (positive + negative rejection proofs). */

import { describe, expect, it } from 'vitest'
import { checkPartitionedTableSource, checkSpaceWildcardSource } from './verify-tenant-isolation.ts'

describe('verify-tenant-isolation', () => {
  it('rejects spaceId === undefined || wildcard bypasses', () => {
    const bad = `
      function inSpace(row: { spaceId?: string }, spaceId: string) {
        return row.spaceId === undefined || row.spaceId === spaceId
      }
    `
    const violations = checkSpaceWildcardSource(bad, 'packages/experimental/demo/src/teams.ts')
    expect(violations).toHaveLength(1)
    expect(violations[0]?.rule).toBe('no-space-wildcard-bypass')
  })

  it('accepts strict spaceId equality', () => {
    const good = `
      function inSpace(row: { spaceId?: string }, spaceId: string) {
        return row.spaceId === spaceId
      }
    `
    expect(checkSpaceWildcardSource(good, 'packages/experimental/demo/src/teams.ts')).toEqual([])
  })

  it('rejects direct bare-key table operations in partitioned packages', () => {
    const bad = 'const row = domain.table(\'task\').get(id)'
    const violations = checkPartitionedTableSource(bad, 'packages/experimental/workspace-work/src/tasks.ts', new Set(['counter']))
    expect(violations).toHaveLength(1)
    expect(violations[0]?.rule).toBe('require-scoped-table-key')
  })

  it('accepts scopedTable, scopedKey, and exempt space-keyed counter table', () => {
    const good = `
      const task = scopedTable(domain.table('task'), actor.spaceId).get(id)
      const directScoped = domain.table('task').get(scopedKey(actor.spaceId, id))
      const counter = domain.table('counter').get(actor.spaceId)
    `
    expect(checkPartitionedTableSource(good, 'packages/experimental/workspace-work/src/tasks.ts', new Set(['counter']))).toEqual([])
  })
})
