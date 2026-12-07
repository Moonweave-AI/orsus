import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/cantilune-storage'
import { defineDomain, DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { dutyDomainSpec, openDutyDomain, TriggerEventId } from '../src/index.ts'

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

it.each([1, 2])('reopens a version %i duty ledger store and keeps its rows', async (version) => {
  const pool = new MemoryMediaPool()
  const legacy = await (await facility(pool)).open(defineDomain({ ...dutyDomainSpec, version }))
  await legacy.table('paused_targets').put('all', {
    targetKey: 'all', target: 'all', reason: 'maintenance', actor: { kind: 'human', principal: 'ada' }, pausedAt: 1,
  })
  await legacy.table('ledger').put('row', {
    id: 'row', eventId: TriggerEventId('old'), occurredAt: 1, stageOutcomes: {},
    timings: { receivedAt: 1, completedAt: 1, durationMs: 0 },
    decision: { decision: 'dropped', eventId: TriggerEventId('old'), reason: 'no-route' }, createdAt: 1,
  })
  await legacy.close()
  const next = await facility(pool)
  await expect(next.open(dutyDomainSpec)).rejects.toMatchObject({ code: 'version-mismatch' })
  const upgraded = await openDutyDomain(next)
  expect(upgraded.table('paused_targets').get('all')).toMatchObject({ reason: 'maintenance' })
  expect(upgraded.table('ledger').get('row')?.decision).toEqual({ decision: 'dropped', eventId: 'old', reason: 'no-route' })
})

it('refuses a store of an unknown version and reports other open failures unchanged', async () => {
  const pool = new MemoryMediaPool()
  const newer = await (await facility(pool)).open(defineDomain({ ...dutyDomainSpec, version: 9 }))
  await newer.close()
  await expect(openDutyDomain(await facility(pool))).rejects.toMatchObject({ code: 'version-mismatch' })
  const shared = await facility(new MemoryMediaPool())
  await openDutyDomain(shared)
  await expect(openDutyDomain(shared)).rejects.toMatchObject({ code: 'already-open' })
})
