import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/dsh-storage'
import { defineDomain, DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AutomationId, AutomationRunId, runDomainMigration, runDomainSpec } from '../src/index.ts'
import { START } from './harness.ts'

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

it('reopens a version 1 run store through its migration and keeps its rows', async () => {
  const pool = new MemoryMediaPool()
  const legacy = await (await facility(pool)).open(defineDomain({ ...runDomainSpec, version: 1 }))
  const run = {
    id: AutomationRunId('r:e'), ruleId: AutomationId('r'), ruleRevision: 1, eventId: 'e', eventKind: 'record.created' as const,
    startedAt: START.getTime(), outcome: 'succeeded' as const, receipts: [], finishedAt: START.getTime(),
  }
  await legacy.table('runs').put(run.id, run)
  await legacy.close()
  const next = await facility(pool)
  await expect(next.open(runDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
  const upgraded = await next.open(runDomainSpec, runDomainMigration)
  expect(upgraded.table('runs').get(run.id)).toEqual(run)
})
