import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { defineDomain, DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { dutyDomainMigration, dutyDomainSpec } from '../src/index.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

async function facility(pool: MemoryMediaPool): Promise<DomainFacility> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  return new DomainFacility(ctx, { backend: 'memory', routes: {} })
}

it('reopens a version 1 duty ledger store through its migration and keeps its rows', async () => {
  const pool = new MemoryMediaPool()
  const legacy = await (await facility(pool)).open(defineDomain({ ...dutyDomainSpec, version: 1 }))
  await legacy.table('paused_targets').put('all', {
    targetKey: 'all', target: 'all', reason: 'maintenance', actor: { kind: 'human', principal: 'ada' }, pausedAt: 1,
  })
  await legacy.close()
  const next = await facility(pool)
  await expect(next.open(dutyDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
  const upgraded = await next.open(dutyDomainSpec, dutyDomainMigration)
  expect(upgraded.table('paused_targets').get('all')).toMatchObject({ reason: 'maintenance' })
})
