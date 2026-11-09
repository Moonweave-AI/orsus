/** Durable resident ownership and the pending forget-request queue. */
import { expect, it, vi } from 'vitest'
import { FactId } from '@moonweaveai/dsh-experimental-memory'
import { SessionId } from '@moonweaveai/dsh-session'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { TopicKey } from '../src/index.ts'
import { approval, provisionRequest } from './harness.ts'
import { bootHost, makeDisk, stopHost } from './threads-fixtures.ts'

async function setup() {
  const disk = await makeDisk()
  const host = await bootHost(disk)
  const { ctx } = host
  const resident = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
  const other = (await ctx.residents.provision(provisionRequest('Bob'), approval)).id
  const { id: session } = await ctx.residents.openThread(resident, TopicKey('main'))
  const source = { session, seq: 7 }
  const memory = new InMemoryMemory(ctx, () => host.clock.now())
  const write = (owner = resident, validFrom = host.clock.now()) => memory.remember({
    resident: owner, statement: 'A fact', entities: [], source, validFrom, trust: 'internal',
  })
  return { ctx, disk, host, resident, other, session, source, memory, write }
}

it('returns one pending receipt across concurrent requests and a Host restart', async () => {
  const { ctx, disk, resident, session, source, memory, write } = await setup()
  const fact = await write()
  const request = { resident, fact, source, reason: 'Please withdraw this.' }
  const link = ctx.residentMemory
  await expect(link.residentOf(session)).resolves.toBe(resident)
  const receipts = await Promise.all([link.requestForget(request), link.requestForget({ ...request, reason: 'Retry.' })])
  expect(receipts.map(receipt => receipt.status).sort()).toEqual(['already-pending', 'pending'])
  expect(new Set(receipts.map(receipt => receipt.id)).size).toBe(1)
  const saved = Object.values(disk.media.records('resident', 'pending_forget_requests'))
  expect(saved).toEqual([{ ...request, id: receipts[0]?.id }])
  await expect(memory.hasCurrentFact(resident, fact)).resolves.toBe(true)
  await stopHost(ctx)
  const restarted = await bootHost(disk)
  await expect(restarted.ctx.residentMemory.residentOf(session)).resolves.toBe(resident)
  expect(Object.values(disk.media.records('resident', 'pending_forget_requests'))).toEqual(saved)
})

it('reports one public error for missing, foreign, future, and invalidated facts', async () => {
  const { ctx, disk, host, resident, other, source, memory, write } = await setup()
  const now = host.clock.now()
  const foreign = await write(other)
  const future = await write(resident, new Date(now.getTime() + 1))
  const invalid = await write()
  await memory.invalidate(invalid, now, 'withdrawn', { kind: 'system', job: 'test' })
  for (const fact of [FactId('missing'), foreign, future, invalid]) {
    await expect(ctx.residentMemory.requestForget({ resident, fact, source, reason: 'withdraw' }))
      .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND', message: 'No current fact matches this request.' })
  }
  expect(disk.media.records('resident', 'pending_forget_requests')).toEqual({})
})

it('rejects requests from unbound and foreign Sessions and rechecks ownership when archive races lookup', async () => {
  const { ctx, disk, resident, other, session, source, memory, write } = await setup()
  const fact = await write()
  const link = ctx.residentMemory
  const unbound = SessionId('ordinary-fork')
  await expect(link.residentOf(unbound)).resolves.toBeUndefined()
  const request = { resident, fact, source, reason: 'withdraw' }
  const lookup = vi.spyOn(memory, 'hasCurrentFact')
  await expect(link.requestForget({ ...request, resident: other })).rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
  await expect(link.requestForget({ ...request, source: { ...source, session: unbound } }))
    .rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
  expect(lookup).not.toHaveBeenCalled()
  lookup.mockImplementationOnce(async () => {
    await ctx.residents.archive(resident, approval)
    return true
  })
  await expect(link.requestForget(request)).rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
  await expect(link.residentOf(session)).resolves.toBeUndefined()
  expect(disk.media.records('resident', 'pending_forget_requests')).toEqual({})
})

it('rejects requests without a mounted memory provider and closes stale service handles on unload', async () => {
  const host = await bootHost(await makeDisk())
  const { ctx } = host
  const resident = (await ctx.residents.provision(provisionRequest('Ada'), approval)).id
  const { id: session } = await ctx.residents.openThread(resident, TopicKey('main'))
  const link = ctx.residentMemory
  const request = { resident, fact: FactId('fact'), source: { session, seq: 1 }, reason: 'withdraw' }
  await expect(link.requestForget(request)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  await host.unloadResident()
  expect(ctx.get('residentMemory')).toBeUndefined()
  await expect(link.residentOf(session)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  await expect(link.requestForget(request)).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
})

it('drains an admitted request before unload closes the domain', async () => {
  const { ctx, disk, host, resident, source, memory, write } = await setup()
  const fact = await write()
  const link = ctx.residentMemory
  const request = { resident, fact, source, reason: 'withdraw' }
  const lookup = Promise.withResolvers<boolean>()
  const lookupStarted = Promise.withResolvers<boolean>()
  vi.spyOn(memory, 'hasCurrentFact').mockImplementationOnce(() => {
    lookupStarted.resolve(true)
    return lookup.promise
  })
  const recorded = link.requestForget(request)
  await lookupStarted.promise
  const unloaded = host.unloadResident()
  lookup.resolve(true)
  await expect(recorded).resolves.toMatchObject({ status: 'pending' })
  await unloaded
  expect(Object.values(disk.media.records('resident', 'pending_forget_requests'))).toHaveLength(1)
})
