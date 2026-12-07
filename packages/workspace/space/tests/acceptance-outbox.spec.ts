import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage, { type KvUnit } from '@moonweaveai/cantilune-storage'
import { DomainFacility, type Domain } from '@moonweaveai/cantilune-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AcceptanceOutbox, type AcceptanceDeliveryFailure, type AcceptanceEvent } from '../src/acceptance-outbox.ts'
import { AcceptanceConsumerId, AcceptanceEventId, type AcceptanceEventRecord } from '../src/acceptance-outbox-records.ts'
import { spaceDomainSpec } from '../src/spec.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })
const consumer = AcceptanceConsumerId('project-runs')

async function fixture(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(pool)
  const open = backend.kv.open.bind(backend.kv)
  let unit: KvUnit | undefined
  backend.kv.open = async (descriptor) => { unit = await open(descriptor); return unit }
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  const domain = await facility.open(spaceDomainSpec)
  if (unit === undefined) throw new Error('The domain must open one backend unit')
  const failures: AcceptanceDeliveryFailure[] = []
  const outbox = new AcceptanceOutbox(domain, failure => failures.push(failure))
  let closed = false
  const close = async () => {
    if (closed) return
    await outbox.close()
    await domain.close()
    await backend.close()
    await ctx.fiber.dispose()
    closed = true
  }
  cleanups.push(close)
  return { pool, domain, unit, outbox, failures, close }
}

async function commit(domain: Domain<typeof spaceDomainSpec>, decisionId = 'decision-1'): Promise<AcceptanceEventRecord> {
  const record = { decisionId, spaceId: 'space', taskId: 'task', runId: 'run', createdAt: '2026-10-30T00:00:00Z' }
  await domain.transaction((tx) => {
    tx.table('acceptances').put(decisionId, { runId: record.runId, acceptedBy: 'reviewer',
      acceptedAt: record.createdAt, basis: 'Independent retained acceptance', ruleId: null })
    tx.table('acceptance_events').put(AcceptanceEventId(decisionId), record)
  })
  return record
}

it('commits the acceptance and its event together or leaves both absent', async () => {
  const { pool, domain } = await fixture()
  pool.failNextWrites = 1
  await expect(commit(domain)).rejects.toThrow('injected write failure')
  expect(domain.table('acceptances').size).toBe(0)
  expect(domain.table('acceptance_events').size).toBe(0)
  await commit(domain)
  expect(domain.table('acceptances').size).toBe(1)
  expect(domain.table('acceptance_events').size).toBe(1)
})

it('acknowledges each consumer independently and does not repeat acknowledged events after restart', async () => {
  const first = await fixture()
  await commit(first.domain)
  const handled = vi.fn(async (_event: AcceptanceEvent) => {})
  first.outbox.register(consumer, handled)
  await first.outbox.notify()
  expect(handled).toHaveBeenCalledTimes(1)
  expect(first.domain.table('acceptance_event_acks').size).toBe(1)
  await first.close()
  const reopened = await fixture(first.pool)
  const replayed = vi.fn(async (_event: AcceptanceEvent) => {})
  reopened.outbox.register(consumer, replayed)
  const other = vi.fn(async (_event: AcceptanceEvent) => {})
  reopened.outbox.register(AcceptanceConsumerId('native-reviews'), other)
  await reopened.outbox.notify()
  expect(replayed).not.toHaveBeenCalled()
  expect(other).toHaveBeenCalledTimes(1)
  expect(reopened.domain.table('acceptance_events').size).toBe(1)
  expect(reopened.domain.table('acceptance_event_acks').size).toBe(2)
})

it('repeats the same stable event after a successful handler loses its acknowledgment', async () => {
  const first = await fixture()
  await commit(first.domain)
  const ids: string[] = []
  first.outbox.register(consumer, async (event) => {
    ids.push(event.id)
    first.pool.failNextWrites = 1
  })
  await first.outbox.notify()
  expect(first.failures).toMatchObject([{ consumerId: consumer, eventId: 'decision-1', phase: 'ack' }])
  expect(first.domain.table('acceptance_event_acks').size).toBe(0)
  await first.close()
  const reopened = await fixture(first.pool)
  reopened.outbox.register(consumer, async (event) => { ids.push(event.id) })
  await reopened.outbox.notify()
  expect(ids).toEqual(['decision-1', 'decision-1'])
  expect(reopened.domain.table('acceptance_event_acks').size).toBe(1)
})

it('retains failed delivery without acknowledging or automatically retrying it and isolates other consumers', async () => {
  const { domain, outbox, failures } = await fixture()
  await commit(domain)
  const broken = vi.fn(async (_event: AcceptanceEvent): Promise<void> => { throw new Error('consumer unavailable') })
  const healthy = vi.fn(async (_event: AcceptanceEvent) => {})
  outbox.register(consumer, broken)
  outbox.register(AcceptanceConsumerId('other-consumer'), healthy)
  await outbox.notify()
  expect(broken).toHaveBeenCalledTimes(1)
  expect(healthy).toHaveBeenCalledTimes(1)
  expect(failures).toMatchObject([{ eventId: 'decision-1', phase: 'handler' }])
  expect(domain.table('acceptance_event_acks').size).toBe(1)
  broken.mockImplementation(async () => {})
  await outbox.notify()
  expect(broken).toHaveBeenCalledTimes(2)
  expect(healthy).toHaveBeenCalledTimes(1)
  expect(domain.table('acceptance_event_acks').size).toBe(2)
})

it('serializes a consumer and observes newly committed events while its acknowledgment is in flight', async () => {
  const { domain, unit, outbox } = await fixture()
  await commit(domain)
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  const put = unit.putRecord.bind(unit)
  const barrier = vi.spyOn(unit, 'putRecord').mockImplementation(async (table, key, value) => {
    if (table === 'acceptance_event_acks') {
      entered.resolve(true)
      await release.promise
    }
    await put(table, key, value)
  })
  const handled: string[] = []
  outbox.register(consumer, async (event) => { handled.push(event.id) })
  await entered.promise
  const next = commit(domain, 'decision-2').then(async () => { await outbox.notify() })
  const notifying = outbox.notify()
  try {
    expect(handled).toEqual(['decision-1'])
    expect(domain.table('acceptance_event_acks').size).toBe(0)
  } finally {
    release.resolve(true)
  }
  await Promise.all([next, notifying])
  barrier.mockRestore()
  expect(handled).toEqual(['decision-1', 'decision-2'])
  expect(domain.table('acceptance_event_acks').size).toBe(2)
})

it('rescans a notification arriving after an empty snapshot before the prior drain settles', async () => {
  const { domain, outbox } = await fixture()
  await commit(domain)
  const events = domain.table('acceptance_events')
  // The initial snapshot predates the event; its notification arrives while that drain is settling.
  const initial = vi.spyOn(events, 'entries').mockImplementationOnce(() => [][Symbol.iterator]())
  const handled = vi.fn(async (_event: AcceptanceEvent) => {})
  try {
    outbox.register(consumer, handled)
    await outbox.notify()
    expect(handled).toHaveBeenCalledTimes(1)
    expect(domain.table('acceptance_event_acks').size).toBe(1)
  } finally { initial.mockRestore() }
})

it('reports a failed durable read and resumes only after another notification', async () => {
  const { domain, outbox, failures } = await fixture()
  await commit(domain)
  const events = domain.table('acceptance_events')
  const unavailable = vi.spyOn(events, 'entries').mockImplementation(() => { throw new Error('event medium unavailable') })
  const handled = vi.fn(async (_event: AcceptanceEvent) => {})
  try {
    outbox.register(consumer, handled)
    await outbox.notify()
    expect(handled).not.toHaveBeenCalled()
    expect(failures).toMatchObject([{ consumerId: consumer, eventId: null, phase: 'read' }])
  } finally { unavailable.mockRestore() }
  await outbox.notify()
  expect(handled).toHaveBeenCalledTimes(1)
})

it('uses an independent visible report when its configured reporter fails', async () => {
  const { domain } = await fixture()
  await commit(domain)
  const outbox = new AcceptanceOutbox(domain, () => { throw new Error('reporter failed') })
  const fallback = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    outbox.register(consumer, async () => { throw new Error('handler failed') })
    await outbox.notify()
    expect(fallback).toHaveBeenCalledWith('Acceptance notification delivery and failure reporting failed',
      expect.objectContaining({ eventId: 'decision-1', phase: 'handler' }), expect.objectContaining({ message: 'reporter failed' }))
    expect(domain.table('acceptance_event_acks').size).toBe(0)
  } finally {
    await outbox.close()
    fallback.mockRestore()
  }
})

it('waits for the active handler and acknowledgment when disposed and leaves later events for remount', async () => {
  const { domain, outbox } = await fixture()
  await commit(domain)
  await commit(domain, 'decision-2')
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  const handled: string[] = []
  const dispose = outbox.register(consumer, async (event) => { handled.push(event.id); entered.resolve(true); await release.promise })
  await entered.promise
  let settled = false
  const disposing = dispose().then(() => { settled = true })
  try {
    expect(settled).toBe(false)
    expect(domain.table('acceptance_event_acks').size).toBe(0)
  } finally { release.resolve(true) }
  await disposing
  expect(handled).toEqual(['decision-1'])
  expect(domain.table('acceptance_event_acks').size).toBe(1)
  outbox.register(consumer, async (event) => { handled.push(event.id) })
  await outbox.notify()
  expect(handled).toEqual(['decision-1', 'decision-2'])
})

it('rejects duplicate consumers and drains active work before close returns', async () => {
  const { domain, outbox } = await fixture()
  await commit(domain)
  const entered = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>()
  outbox.register(consumer, async () => { entered.resolve(true); await release.promise })
  expect(() => outbox.register(consumer, async () => {})).toThrow(/already registered/)
  await entered.promise
  let closed = false
  const closing = outbox.close().then(() => { closed = true })
  try { expect(closed).toBe(false) } finally { release.resolve(true) }
  await closing
  expect(domain.table('acceptance_event_acks').size).toBe(1)
  expect(() => outbox.register(consumer, async () => {})).toThrow(/closed/)
  await outbox.notify()
})
