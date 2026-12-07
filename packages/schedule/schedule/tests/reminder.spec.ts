/** Tasks that name Inbox recipients announce each acknowledged delivery after it is durable. */
import type { Context } from '@moonweaveai/cordis'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import { SessionId } from '@moonweaveai/cantilune-session'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createAfterScheduleRecord, createEveryScheduleRecord, ScheduleId } from '../src/domain.ts'
import type { ScheduleTask } from '../src/storage.ts'
import type { ScheduleRecord, ScheduleReminderDelivery } from '../src/types.ts'
import { agentFor, harness } from './harness.ts'

const contexts: Context[] = []
const sessionId = SessionId('reminder-owner')
const reminder = { from: 'ada', to: ['bob', 'cy'] }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T00:00:00.125Z')) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
})
function setup(options: Parameters<typeof harness>[0] = {}) {
  return harness({ ...options, onContext: ctx => contexts.push(ctx) })
}
function table(test: Awaited<ReturnType<typeof setup>>) {
  const domain = test.ctx.storageDomain.get('schedule')
  if (domain === undefined) throw new Error('Schedule domain not initialized')
  return domain.table('tasks') as KvTable<ScheduleRecord['id'], ScheduleTask>
}

it('stores, replaces, keeps, and clears the recipients of a form-created task', async () => {
  const test = await setup()
  const { session } = agentFor(test.ctx, 'form-session')
  const schedule = { title: 'Check-in', prompt: 'Share your update', every_seconds: 3600 }
  const record = await test.service.createFromForm({ sessionId: session.id, schedule, reminder })
  expect((await test.service.catalog())[0]).toMatchObject({ id: record.id, reminder })
  const request = { sessionId: session.id, id: record.id }
  const renamed = await test.service.update({ ...request, expected: record, title: 'Check-in 2' })
  if (!('record' in renamed)) throw new Error('rename was refused')
  expect((await test.service.catalog())[0]?.reminder).toEqual(reminder)
  const replaced = { from: 'ada', to: ['dee'] }
  const second = await test.service.update({ ...request, expected: renamed.record, reminder: replaced })
  if (!('record' in second)) throw new Error('replace was refused')
  expect((await test.service.catalog())[0]?.reminder).toEqual(replaced)
  const third = await test.service.update({ ...request, expected: second.record, reminder: null })
  expect(third).toMatchObject({ updated: true })
  expect((await test.service.catalog())[0]).not.toHaveProperty('reminder')
})

it('refuses recipients with a blank sender, no members, or repeats', async () => {
  const test = await setup()
  const { session } = agentFor(test.ctx, 'form-session')
  const schedule = { title: 'Check-in', prompt: 'Share your update', every_seconds: 3600 }
  for (const bad of [{ from: ' ', to: ['bob'] }, { from: 'ada', to: [] }, { from: 'ada', to: ['bob', 'bob'] }, { from: 'ada', to: [''] }]) {
    await expect(test.service.createFromForm({ sessionId: session.id, schedule, reminder: bad })).rejects.toMatchObject({ code: 'gateway/bad-request' })
  }
  expect(await test.service.catalog()).toEqual([])
})

it('announces a manual run and a due one-shot, and survives a failing listener', async () => {
  const test = await setup()
  const agent = agentFor(test.ctx, sessionId)
  test.resolve.mockResolvedValue({ agent })
  const seen: ScheduleReminderDelivery[] = []
  test.ctx.on('schedule/reminder-delivered', (delivery) => { seen.push(delivery) })
  const every = createEveryScheduleRecord(ScheduleId('manual'), 'Check status', 600, Date.now(), 'Status')
  await table(test).put(every.id, { sessionId, record: every, status: 'active', reminder })
  expect(await test.service.runNow({ sessionId, id: every.id, requestId: 'manual-run' })).toEqual({ state: 'delivered' })
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ id: every.id, title: 'Status', prompt: 'Check status', reminder, sessionId })

  const warn = vi.spyOn(test.ctx.logger, 'warn').mockImplementation(() => undefined)
  test.ctx.on('schedule/reminder-delivered', () => { throw new Error('listener down') })
  const one = createAfterScheduleRecord(ScheduleId('one-shot'), 'Once', 1, Date.now(), 'Once')
  await table(test).put(one.id, { sessionId, record: one, status: 'active', reminder })
  const plain = createAfterScheduleRecord(ScheduleId('plain'), 'No inbox', 1, Date.now(), 'Plain')
  await table(test).put(plain.id, { sessionId, record: plain, status: 'active' })
  test.service['runtime']?.requestDrive()
  await vi.advanceTimersByTimeAsync(3000)
  await vi.waitFor(() => { expect(seen.map(item => item.id)).toContain(one.id) })
  expect(seen.map(item => item.id)).not.toContain(plain.id)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('reminder-delivered listener failed'))
})

it('applies registered reminder policies to a form create and an update, and stops after removal', async () => {
  const test = await setup()
  const { session } = agentFor(test.ctx, 'policy-session')
  const schedule = { title: 'Check-in', prompt: 'Share your update', every_seconds: 3600 }
  const seen: unknown[] = []
  const remove = test.service.registerReminderPolicy((targets, invocation) => {
    seen.push([targets, invocation])
    return targets.from === 'ada' ? undefined : 'Only ada may send reminders.'
  })
  await expect(test.service.createFromForm({ sessionId: session.id, schedule, reminder: { from: 'eve', to: ['bob'] } }))
    .rejects.toMatchObject({ code: 'schedule/reminder-refused', message: 'Only ada may send reminders.' })
  expect(await test.service.catalog()).toEqual([])
  const record = await test.service.createFromForm({ sessionId: session.id, schedule, reminder })
  expect(seen[0]).toEqual([{ from: 'eve', to: ['bob'] }, undefined])
  const request = { sessionId: session.id, id: record.id, expected: record }
  await expect(test.service.update({ ...request, reminder: { from: 'eve', to: ['dee'] } }))
    .rejects.toMatchObject({ code: 'schedule/reminder-refused' })
  expect((await test.service.catalog())[0]?.reminder).toEqual(reminder)
  remove()
  const accepted = await test.service.update({ ...request, reminder: { from: 'eve', to: ['dee'] } })
  expect(accepted).toMatchObject({ updated: true })
  expect((await test.service.catalog())[0]?.reminder).toEqual({ from: 'eve', to: ['dee'] })
})
