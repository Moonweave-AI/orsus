/** The `autonomy_cap` domain gains its allowance table without losing stored caps. */

import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import Storage from '@moonweaveai/cantilune-storage'
import { defineDomain, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { autonomyCapDomainMigration, autonomyCapDomainSpec, type AutonomyCapRecord } from '../src/index.ts'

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

it('reopens a version 1 cap store through its migration, keeps its caps, and starts an empty allowance table', async () => {
  const pool = new MemoryMediaPool()
  const { autonomy_caps } = autonomyCapDomainSpec.tables
  const v1 = defineDomain({ name: autonomyCapDomainSpec.name, version: 1, tables: { autonomy_caps } })
  const legacy = await (await facility(pool)).open(v1)
  const cap: AutonomyCapRecord = { residentId: ResidentId('ada'), level: 1, reason: 'spike', cappedAt: 7, observedSession: SessionId('s1') }
  await legacy.table('autonomy_caps').put(cap.residentId, cap)
  await legacy.close()

  const next = await facility(pool)
  await expect(next.open(autonomyCapDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
  const upgraded = await next.open(autonomyCapDomainSpec, autonomyCapDomainMigration)

  expect(upgraded.table('autonomy_caps').get(cap.residentId)).toEqual(cap)
  expect([...upgraded.table('autonomy_allowances').entries()]).toEqual([])
})
