/** Durable resident ownership and the pending forget-request queue. */
import { expect, it, vi } from 'vitest'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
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
  await memory.invalidate(invalid, now, 'withdrawn', { kind: 'human', principal: approval.principal })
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

it('records the validated request when caller-owned fields change during lookup', async () => {
  const { ctx, disk, resident, other, source, memory, write } = await setup()
  const fact = await write()
  const foreign = await write(other)
  const { id: otherSession } = await ctx.residents.openThread(other, TopicKey('main'))
  const request = { resident, fact, source: { ...source }, reason: 'withdraw' }
  const lookupStarted = Promise.withResolvers<boolean>()
  const lookup = Promise.withResolvers<boolean>()
  vi.spyOn(memory, 'hasCurrentFact').mockImplementationOnce(() => {
    lookupStarted.resolve(true)
    return lookup.promise
  })
  const recording = ctx.residentMemory.requestForget(request)
  await lookupStarted.promise
  request.fact = foreign
  request.source.session = otherSession
  lookup.resolve(true)
  const receipt = await recording
  expect(Object.values(disk.media.records('resident', 'pending_forget_requests')))
    .toEqual([{ resident, fact, source, reason: 'withdraw', id: receipt.id }])
})

it('rejects malformed direct requests and keeps the resident store reloadable', async () => {
  const { ctx, disk, resident, session, source, memory, write } = await setup()
  const fact = await write()
  const request = { resident, fact, source, reason: 'withdraw' }
  const lookup = vi.spyOn(memory, 'hasCurrentFact')
  await expect(ctx.residentMemory.requestForget({ ...request, reason: '' }))
    .rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  await expect(ctx.residentMemory.requestForget({ ...request, source: { ...source, seq: -1 } }))
    .rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
  expect(lookup).not.toHaveBeenCalled()
  await stopHost(ctx)
  const restarted = await bootHost(disk)
  await expect(restarted.ctx.residentMemory.residentOf(session)).resolves.toBe(resident)
  expect(disk.media.records('resident', 'pending_forget_requests')).toEqual({})
})

it('resolves externally bound Work Sessions in residentOf and requestForget while keeping durable thread precedence and archive guards', async () => {
  const { ctx, resident, other, session, write } = await setup()
  const fact = await write()
  const workSession = SessionId('work-memory-session')
  await expect(ctx.residentMemory.residentOf(workSession)).resolves.toBeUndefined()
  await expect(ctx.residentMemory.conversationBindingOf(workSession)).resolves.toEqual({ kind: 'unbound' })

  const release = ctx.residentBindings.registerSessionBinding!(workSession, resident)
  await expect(ctx.residentMemory.residentOf(workSession)).resolves.toBe(resident)
  await expect(ctx.residentMemory.conversationBindingOf(workSession)).resolves.toEqual({ kind: 'external', resident })
  await expect(ctx.residentMemory.requestForget({
    resident, fact, source: { session: workSession, seq: 1 }, reason: 'withdraw from work session',
  })).resolves.toMatchObject({ status: 'pending' })

  // Durable resident_thread bindings take precedence over external bindings.
  const releaseOverride = ctx.residentBindings.registerSessionBinding!(session, other)
  await expect(ctx.residentMemory.residentOf(session)).resolves.toBe(resident)
  await expect(ctx.residentMemory.conversationBindingOf(session)).resolves.toEqual({ kind: 'excluded' })
  releaseOverride()

  // Archived residents still resolve to undefined even with an external binding.
  await ctx.residents.archive(resident, approval)
  await expect(ctx.residentMemory.residentOf(workSession)).resolves.toBeUndefined()
  await expect(ctx.residentMemory.conversationBindingOf(workSession)).resolves.toEqual({ kind: 'excluded' })
  release()
})
