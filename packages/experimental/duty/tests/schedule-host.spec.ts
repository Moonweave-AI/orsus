import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { DutyId, ResidentId, type TriggerSpec } from '@moonweaveai/cantilune-experimental-resident/types'
import { ScheduleDispatchService, ScheduleDispatchOwnerId, ScheduleId } from '@moonweaveai/cantilune-schedule'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerDutySchedules, TriggerEventId, type AdmissionDecision, type DutyScheduleEntry, type TriggerEvent } from '../src/index.ts'

const start = Date.parse('2026-11-10T10:00:00.000Z')
const contexts: Context[] = []
const dropped: AdmissionDecision = { decision: 'dropped', eventId: TriggerEventId('x'), reason: 'no-route' }
const entry = (duty: string, config: TriggerSpec['config']): DutyScheduleEntry => ({
  resident: ResidentId('alice'), duty: DutyId(duty), index: 0, trigger: { kind: 'schedule', config },
})
const entries = [entry('a', { everyMinutes: 1 }), entry('b', { everyMinutes: 2 })]

beforeEach(() => {
  vi.useFakeTimers({ now: start, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  try {
    await Promise.all(contexts.splice(0).map(async (ctx) => { await ctx.fiber.dispose() }))
  } finally {
    vi.useRealTimers()
  }
})

async function boot(media: MemoryStorageMedia) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin(ScheduleDispatchService)
  await fiber
  const host = {
    ruleId: ScheduleId, owner: ScheduleDispatchOwnerId,
    register: (source: Parameters<ScheduleDispatchService['register']>[0]) => fiber.ctx.scheduleDispatch.register(source),
  }
  return { ctx, host }
}

describe('duty schedule source on the Host dispatch service', () => {
  it('catches up one latest missed occurrence per duty after a Host restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await boot(media)
    await registerDutySchedules({ deliver: vi.fn() }, first.host, {
      flush: vi.fn(async () => {}), owner: 'duty', entries: () => entries, onError: vi.fn(),
    }).refresh()
    await first.ctx.fiber.dispose()

    vi.setSystemTime(start + 10.5 * 60_000)
    const second = await boot(media)
    const events: TriggerEvent[] = []
    const deliver = vi.fn(async (event: TriggerEvent) => { events.push(event); return dropped })
    await registerDutySchedules({ deliver }, second.host, {
      flush: vi.fn(async () => {}), owner: 'duty', entries: () => entries, onError: vi.fn(),
    }).refresh()
    await vi.advanceTimersByTimeAsync(1)
    // Four minutes of missed 1-minute occurrences and two missed 2-minute occurrences collapse to one event each.
    expect(events.map(event => event.topicHint).toSorted()).toEqual(['a', 'b'])
    expect(events.find(event => event.topicHint === 'a')?.occurredAt.toISOString()).toBe('2026-11-10T10:10:00.000Z')
    expect(events.find(event => event.topicHint === 'b')?.occurredAt.toISOString()).toBe('2026-11-10T10:10:00.000Z')
    expect(events.filter(event => event.occurredAt.getTime() < start + 10 * 60_000)).toEqual([])
    expect(new Set(events.map(event => event.dedupeKey)).size).toBe(events.length)
  })

  it('records a failing delivery and leaves the occurrence pending without dropping it silently', async () => {
    const media = new MemoryStorageMedia()
    const { host, ctx } = await boot(media)
    const warning = vi.spyOn(ctx.logger, 'warn')
    const onError = vi.fn()
    const failure = new Error('admission down')
    const deliver = vi.fn(async () => { throw failure })
    await registerDutySchedules({ deliver }, host, {
      flush: vi.fn(async () => {}), owner: 'duty', entries: () => [entries[0]!], onError,
    }).refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ duty: 'a' }), '2026-11-10T10:01:00.000Z', failure)
    expect(Object.values(media.records('schedule_dispatch', 'rules'))).toMatchObject([{
      scheduledAt: '2026-11-10T10:01:00.000Z', lastFailure: { code: 'dispatch_failed' },
    }])
    expect(warning).toHaveBeenCalled()
    expect(deliver).toHaveBeenCalledOnce()
  })
})
