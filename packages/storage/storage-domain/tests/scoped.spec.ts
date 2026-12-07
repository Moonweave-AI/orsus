/** Unit tests for tenant-scoped KV table wrappers (`scopedKey`, `unscopeKey`, `scopedTable`, `scopedTxTable`). */

import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { defineDomain, domainTable, scopedKey, scopedTable, scopedTxTable, unscopeKey } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

const spec = defineDomain({
  name: 'scoped_table_test',
  version: 1,
  tables: {
    task: domainTable(z.object({ id: z.string(), title: z.string() })),
  },
})

describe('scopedTable / scopedTxTable', () => {
  it('partitions identical logical IDs across distinct scopes without collision', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx)
    const domain = await ctx.storageDomain.open(spec)

    const spaceA = scopedTable(domain.table('task'), 'space-a')
    const spaceB = scopedTable(domain.table('task'), 'space-b')

    await spaceA.put('CAN-1', { id: 'CAN-1', title: 'Task in A' })
    await spaceB.put('CAN-1', { id: 'CAN-1', title: 'Task in B' })

    expect(spaceA.get('CAN-1')?.title).toBe('Task in A')
    expect(spaceB.get('CAN-1')?.title).toBe('Task in B')
    expect([...spaceA.keys()]).toEqual(['CAN-1'])
    expect([...spaceB.keys()]).toEqual(['CAN-1'])
    expect([...spaceA.values()].map(v => v.title)).toEqual(['Task in A'])
    expect([...spaceB.entries()]).toEqual([['CAN-1', { id: 'CAN-1', title: 'Task in B' }]])

    await domain.transaction((tx) => {
      const txA = scopedTxTable(tx.table('task'), 'space-a')
      const txB = scopedTxTable(tx.table('task'), 'space-b')
      txA.put('CAN-2', { id: 'CAN-2', title: 'Second in A' })
      expect(txB.get('CAN-2')).toBeUndefined()
      expect(txB.delete('CAN-1')).toBe(true)
    })

    expect(spaceA.get('CAN-2')?.title).toBe('Second in A')
    expect(spaceB.get('CAN-1')).toBeUndefined()
    expect(await spaceA.delete('CAN-1')).toBe(true)
    expect(spaceA.get('CAN-1')).toBeUndefined()
  })

  it('validates scopeId and round-trips scopedKey/unscopeKey', () => {
    const key = scopedKey('space-1', 'CAN-1')
    expect(key).toBe('space-1\0CAN-1')
    expect(unscopeKey('space-1', key)).toBe('CAN-1')
    expect(unscopeKey('space-2', key)).toBeUndefined()
    expect(() => scopedKey('', 'CAN-1')).toThrow()
    expect(() => scopedKey('bad\0scope', 'CAN-1')).toThrow()
  })
})
