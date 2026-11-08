/** Closed-unit migration conformance: one atomic successor stamp, retained predecessor facts and safe retries. */
import { describe, expect, it } from 'vitest'
import type { KvBackendContractHarness } from './contract.ts'

/**
 * Exercise the optional atomic migration provider against real owned temporary media.
 * @param label - Provider name.
 * @param create - Fresh backend and same-medium reopen factory.
 */
export function runKvMigrationContract(label: string, create: () => Promise<KvBackendContractHarness>): void {
  describe(`atomic unit migration: ${label}`, () => {
    const predecessor = { name: 'migration', version: 1, tables: ['legacy'], hasGlobal: true }
    const successor = { ...predecessor, version: 2, tables: ['legacy', 'claims'] }
    it('publishes successor rows and version together, retains raw legacy records and fences old writers after reopen', async () => {
      const harness = await create(), backend = harness.backend, kv = backend.kv
      if (kv?.migrate === undefined) throw new Error('This provider must support atomic migrations')
      const old = await kv.open(predecessor), fact = { opaque: { original: ['unchanged', 3] }, attribution: 'original' }
      await old.putRecord('legacy', 'old/key', fact); await old.setGlobal({ previous: true }); await old.close()
      const unit = await kv.migrate(successor, { fromVersion: 1, prepare(snapshot) {
        expect(snapshot.tables['legacy']?.['old/key']).toEqual(fact)
        return [{ operation: 'put', table: 'claims', key: 'alias', value: { previous: 'old/key' } },
          { operation: 'global', value: { previous: true, generation: 2 } }]
      } })
      expect(await unit.loadAll()).toEqual({ tables: { legacy: { 'old/key': fact }, claims: { alias: { previous: 'old/key' } } },
        global: { previous: true, generation: 2 } })
      await backend.close()
      const reopened = await harness.reopen()
      try {
        await expect(reopened.kv?.open(predecessor)).rejects.toMatchObject({ code: 'version-mismatch' })
        expect((await (await reopened.kv?.open(successor))?.loadAll())?.tables['claims']).toHaveProperty('alias')
      } finally { await reopened.close() }
    })

    it.each(['preparation', 'late-mutation'] as const)('preserves the predecessor on %s failure and permits an exact retry', async (failure) => {
      const { backend } = await create(), kv = backend.kv
      if (kv?.migrate === undefined) throw new Error('This provider must support atomic migrations')
      try {
        const old = await kv.open(predecessor)
        await old.putRecord('legacy', 'original', { retained: true }); await old.close()
        await expect(kv.migrate(successor, { fromVersion: 1, prepare() {
          if (failure === 'preparation') throw new Error('migration preparation failed')
          return [{ operation: 'put', table: 'claims', key: 'must-roll-back', value: {} },
            { operation: 'put', table: 'undeclared', key: 'late-failure', value: {} }]
        } })).rejects.toThrow()
        const intact = await kv.open(predecessor)
        expect((await intact.loadAll()).tables['legacy']).toEqual({ original: { retained: true } }); await intact.close()
        const migrated = await kv.migrate(successor, { fromVersion: 1,
          prepare: () => [{ operation: 'put', table: 'claims', key: 'retry', value: { committed: true } }] })
        expect((await migrated.loadAll()).tables['claims']).toEqual({ retry: { committed: true } })
      } finally { await backend.close() }
    })

    it('rejects a live unit and an incorrect predecessor without running the owner transformation', async () => {
      const { backend } = await create(), kv = backend.kv
      if (kv?.migrate === undefined) throw new Error('This provider must support atomic migrations')
      let prepared = 0
      const migration = { fromVersion: 0, prepare: () => { prepared += 1; return [] } }
      try {
        const old = await kv.open(predecessor); await old.putRecord('legacy', 'original', {} )
        await expect(kv.migrate(successor, migration)).rejects.toThrow()
        await old.close()
        await expect(kv.migrate(successor, migration)).rejects.toMatchObject({ code: 'version-mismatch' })
        expect(prepared).toBe(0)
      } finally { await backend.close() }
    })

    it('fences an already-open predecessor handle after another provider publishes the successor', async () => {
      const harness = await create(), oldBackend = harness.backend, currentBackend = await harness.reopen()
      const oldKv = oldBackend.kv, currentKv = currentBackend.kv
      if (oldKv === undefined || currentKv?.migrate === undefined) throw new Error('This provider must support migrations')
      try {
        const stale = await oldKv.open(predecessor)
        await stale.putRecord('legacy', 'original', { retained: true })
        const current = await currentKv.migrate(successor, { fromVersion: 1,
          prepare: () => [{ operation: 'put', table: 'claims', key: 'new-format', value: { retained: true } }] })
        const expected = await current.loadAll()
        await expect(stale.putRecord('legacy', 'stale-put', {})).rejects.toMatchObject({ code: 'version-mismatch' })
        await expect(stale.deleteRecord('legacy', 'original')).rejects.toMatchObject({ code: 'version-mismatch' })
        await expect(stale.setGlobal({ stale: true })).rejects.toMatchObject({ code: 'version-mismatch' })
        await expect(stale.loadAll()).rejects.toMatchObject({ code: 'version-mismatch' })
        expect(await current.loadAll()).toEqual(expected)
      } finally { await oldBackend.close(); await currentBackend.close() }
    })
  })
}
