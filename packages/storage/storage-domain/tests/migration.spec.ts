/** Owner migrations validate the whole successor and disable stale domain caches after a format fence. */
import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import Storage from '@moonweaveai/cantilune-storage'
import { defineDomain, descriptorOf, DomainFacility, domainTable } from '../src/index.ts'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'

async function fixture() {
  const ctx = new Context(), pool = new MemoryMediaPool()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  onTestFinished(async () => { await facility.closeAll(); await ctx.fiber.dispose() })
  const spec = defineDomain({ name: 'migrating', version: 1, tables: { records: domainTable(z.object({ value: z.string() })) } })
  const domain = await facility.open(spec)
  await domain.table('records').put('original', { value: 'retained' })
  return { ctx, pool, facility, spec, domain }
}

it('validates all successor rows before publishing a format stamp and preserves the predecessor on rejection', async () => {
  const { facility, spec, domain, pool } = await fixture()
  await domain.close()
  const successor = defineDomain({ ...spec, version: 2, tables: { records: domainTable(z.object({ value: z.number() })) } })
  await expect(facility.open(successor, { fromVersion: 1, prepare: () => [] })).rejects.toMatchObject({ code: 'invalid-record' })
  expect(pool.versions.get('migrating')).toBe(1)
  const restored = await facility.open(spec)
  expect(restored.table('records').get('original')).toEqual({ value: 'retained' })
})

it('disables cached reads and queued writes after another provider advances the unit format', async () => {
  const { domain, pool, spec, ctx } = await fixture()
  const other = new MemoryStorageBackend(pool)
  const current = await other.kv.migrate?.({ ...descriptorOf(spec), version: 2 }, { fromVersion: 1,
    prepare: () => [{ operation: 'put', table: 'records', key: 'original', value: { value: 'new-format' } }] })
  if (current === undefined) throw new Error('The provider supports atomic format migration')
  onTestFinished(async () => { await current.close(); await other.close() })
  await expect(domain.table('records').put('stale-write', { value: 'must not persist' })).rejects.toMatchObject({ code: 'version-mismatch' })
  expect(() => domain.table('records').get('original')).toThrow('changed format')
  await expect(domain.table('records').delete('original')).rejects.toMatchObject({ code: 'version-mismatch' })
  expect((await current.loadAll()).tables['records']).toEqual({ original: { value: 'new-format' } })
  expect(ctx.logger.buffer.some(message => message.type === 'error' && String(message.args[0]).includes('cached reads and writes are disabled'))).toBe(true)
})
