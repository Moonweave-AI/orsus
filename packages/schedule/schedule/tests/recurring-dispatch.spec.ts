import { Context } from '@moonweaveai/cordis'
import {
  MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain,
} from '@moonweaveai/dsh-agent-loop-testkit'
import { StorageError } from '@moonweaveai/dsh-storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduleId } from '../src/domain.ts'
import {
  ScheduleDispatchOwnerId, ScheduleDispatchService,
  type RecurringDispatchOccurrence, type RecurringDispatchRule,
} from '../src/dispatch.ts'

const contexts: Context[] = []
const start = Date.parse('2026-11-10T10:00:00.000Z')
const owner = ScheduleDispatchOwnerId('duty-test')
const everyMinute: RecurringDispatchRule = {
  id: ScheduleId('resident/duty/0'),
  timing: { kind: 'every', everySeconds: 60 },
  jitterMinutes: 0,
}
const cron: RecurringDispatchRule = {
  id: ScheduleId('resident/duty/1'),
  timing: { kind: 'cron', cron: { expression: '*/2 * * * *', time_zone: 'UTC' } },
  jitterMinutes: 0,
}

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

async function host(media = new MemoryStorageMedia()) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin(ScheduleDispatchService)
  await fiber
  return { ctx, fiber, service: fiber.ctx.scheduleDispatch }
}

function accepted() {
  return vi.fn(async (_occurrence: RecurringDispatchOccurrence) => {})
}

describe('Schedule recurring Host dispatch', () => {
  it('retains fixed-rate and cron anchors across Host restart and emits only the latest due occurrence', async () => {
    const media = new MemoryStorageMedia()
    const first = await host(media)
    const dispatch = accepted()
    const rules = () => [everyMinute, cron]
    await first.service.register({ owner, rules, dispatch }).refresh()
    await first.ctx.fiber.dispose()

    vi.setSystemTime(start + 5.5 * 60_000)
    const second = await host(media)
    await second.service.register({ owner, rules, dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(1)
    expect(dispatch.mock.calls.map(([event]) => [event.ruleId, event.scheduledAt])).toEqual([
      [everyMinute.id, '2026-11-10T10:05:00.000Z'],
      [cron.id, '2026-11-10T10:04:00.000Z'],
    ])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(dispatch.mock.calls.slice(2).map(([event]) => [event.ruleId, event.scheduledAt])).toEqual([
      [everyMinute.id, '2026-11-10T10:06:00.000Z'],
      [cron.id, '2026-11-10T10:06:00.000Z'],
    ])
  })

  it('leaves a failed occurrence pending without spinning and redelivers its stable identity', async () => {
    const { service, ctx } = await host()
    const warning = vi.spyOn(ctx.logger, 'warn')
    const dispatch = accepted().mockRejectedValueOnce(new Error('consumer failed before acknowledging'))
    const registration = service.register({ owner, rules: () => [everyMinute], dispatch })
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('remains pending'), expect.any(Error))

    await registration.refresh()
    await vi.advanceTimersByTimeAsync(1)
    const first = dispatch.mock.calls[0]?.[0]
    const repeated = dispatch.mock.calls[1]?.[0]
    expect(first?.id).toBeDefined()
    expect(repeated).toEqual(first)
  })

  it('stops before dispatching another due rule when the timing write is uncertain', async () => {
    const media = new MemoryStorageMedia()
    const { service, ctx } = await host(media)
    const report = vi.spyOn(ctx.logger, 'error')
    const sibling = { ...everyMinute, id: ScheduleId('resident/duty/sibling') }
    const dispatch = accepted().mockImplementationOnce(async () => {
      media.failNextWrites(1, new StorageError('commit-uncertain', 'timing acknowledgement outcome unknown'))
    })
    const registration = service.register({ owner, rules: () => [everyMinute, sibling], dispatch })
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(dispatch.mock.calls.map(([event]) => event.ruleId)).toEqual([everyMinute.id])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('Schedule dispatch owner'), expect.any(Error))
    await expect(registration.refresh()).rejects.toMatchObject({ code: 'commit-uncertain' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('preserves separate owner identities and removes retired rules without replaying them', async () => {
    const { service } = await host()
    const dispatch = accepted()
    const otherDispatch = accepted()
    let rules = [everyMinute]
    const registration = service.register({ owner, rules: () => rules, dispatch })
    await registration.refresh()
    await service.register({ owner: ScheduleDispatchOwnerId('other'), rules: () => [everyMinute], dispatch: otherDispatch }).refresh()

    rules = []
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(dispatch).not.toHaveBeenCalled()
    expect(otherDispatch).toHaveBeenCalledOnce()

    rules = [everyMinute]
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(dispatch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(dispatch.mock.calls[0]?.[0].id).not.toBe(otherDispatch.mock.calls[0]?.[0].id)
  })

  it('retains a stable nominal target after jitter and drains a running callback on disposal', async () => {
    const { service } = await host()
    const entered = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<undefined>()
    const dispatch = vi.fn(async (_occurrence: RecurringDispatchOccurrence, signal: AbortSignal) => {
      entered.resolve(signal)
      await release.promise
    })
    const rules = () => [{ ...everyMinute, jitterMinutes: 1 }]
    const registration = service.register({ owner, rules, dispatch })
    await registration.refresh()
    const advance = vi.advanceTimersByTimeAsync(120_000)
    try {
      const signal = await entered.promise
      expect(dispatch.mock.calls[0]?.[0].scheduledAt).toBe('2026-11-10T10:01:00.000Z')
      const finished = vi.fn()
      const disposed = registration.dispose().then(finished)
      expect(signal.aborted).toBe(true)
      await Promise.resolve()
      expect(finished).not.toHaveBeenCalled()
      release.resolve(undefined)
      await disposed
      await advance
      await vi.advanceTimersByTimeAsync(600_000)
      expect(dispatch).toHaveBeenCalledOnce()
    } finally {
      release.resolve(undefined)
      await advance
    }
  })

  it('rejects duplicate owners, malformed rule timing, and duplicate rule identities', async () => {
    const { service } = await host()
    const dispatch = accepted()
    let rules = [everyMinute, everyMinute]
    const source = { owner, rules: () => rules, dispatch }
    const registration = service.register(source)
    expect(() => service.register(source)).toThrow(/already registered/)
    expect(() => service.register({ ...source, owner: ScheduleDispatchOwnerId(' ') })).toThrow(/nonempty and trimmed/)
    await expect(registration.refresh()).rejects.toThrow(/duplicate schedule dispatch rule/)
    rules = [{ ...everyMinute, jitterMinutes: -1 }]
    await expect(registration.refresh()).rejects.toThrow(/invalid jitter/)
    rules = [{ ...everyMinute, timing: { kind: 'every', everySeconds: 0 } }]
    await expect(registration.refresh()).rejects.toThrow(/at least 60/)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(dispatch).not.toHaveBeenCalled()
  })
})
