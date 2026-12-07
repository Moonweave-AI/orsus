import { Context } from '@moonweaveai/cordis'
import { createHash } from 'node:crypto'
import {
  MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain,
} from '@moonweaveai/cantilune-agent-loop-testkit'
import { StorageError } from '@moonweaveai/cantilune-storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduleId } from '../src/domain.ts'
import { scheduleDispatchDomain, scheduleDispatchKey, type DispatchSchedule } from '../src/dispatch-storage.ts'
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

  it('persists quiet-window retries without advancing or stacking timers, including across restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await host(media)
    const retryAt = '2026-11-10T10:10:00.000Z'
    const dispatch = vi.fn(async (_occurrence: RecurringDispatchOccurrence): Promise<undefined | { retryAt: string }> => ({ retryAt }))
    const sibling = { ...everyMinute, id: ScheduleId('healthy') }
    const callback = async (occurrence: RecurringDispatchOccurrence) => {
      if (occurrence.ruleId === everyMinute.id) return dispatch(occurrence)
    }
    const registration = first.service.register({ owner, rules: () => [everyMinute, sibling], dispatch: callback })
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).toMatchObject({
      scheduledAt: '2026-11-10T10:01:00.000Z', retryAt,
    })
    await registration.refresh()
    await first.ctx.fiber.dispose()
    const second = await host(media)
    dispatch.mockResolvedValue(undefined)
    await second.service.register({ owner, rules: () => [everyMinute, sibling], dispatch: callback }).refresh()
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(dispatch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0])
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).not.toHaveProperty('retryAt')
  })

  it.each(['invalid'])('retains a pending occurrence for invalid retry time %s', async (retryAt) => {
    const media = new MemoryStorageMedia()
    const { service } = await host(media)
    const dispatch = vi.fn(async () => ({ retryAt }))
    await service.register({ owner, rules: () => [everyMinute], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).toMatchObject({
      scheduledAt: '2026-11-10T10:01:00.000Z', lastFailure: { code: 'dispatch_failed' },
    })
  })

  it.each([0, -1])('retries the same occurrence on the next tick when retryAt is offset by %s ms', async (offset) => {
    const media = new MemoryStorageMedia()
    const { service } = await host(media)
    const dispatch = vi.fn(async (_occurrence: RecurringDispatchOccurrence): Promise<undefined | { retryAt: string }> => undefined)
      .mockImplementationOnce(async () => ({ retryAt: new Date(Date.now() + offset).toISOString() }))
    await service.register({ owner, rules: () => [everyMinute], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(60_001)
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0])
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).toMatchObject({
      scheduledAt: '2026-11-10T10:02:00.000Z',
    })
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).not.toHaveProperty('lastFailure')
  })

  it('leaves a failed occurrence pending without spinning and redelivers its stable identity', async () => {
    const media = new MemoryStorageMedia()
    const { service, ctx } = await host(media)
    const warning = vi.spyOn(ctx.logger, 'warn')
    const dispatch = accepted().mockRejectedValueOnce(new Error('consumer failed before acknowledging'))
    const registration = service.register({ owner, rules: () => [everyMinute], dispatch })
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('remains pending'), expect.any(Error))
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).toMatchObject({
      scheduledAt: '2026-11-10T10:01:00.000Z',
      lastFailure: { scheduledAt: '2026-11-10T10:01:00.000Z', code: 'dispatch_failed' },
    })

    await vi.advanceTimersByTimeAsync(180_000)
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(1)
    const first = dispatch.mock.calls[0]?.[0]
    const repeated = dispatch.mock.calls[1]?.[0]
    expect(first?.id).toBeDefined()
    expect(repeated).toEqual(first)
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).not.toHaveProperty('lastFailure')
  })

  it('pins an in-flight occurrence before acceptance and recovers it after a later restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await host(media)
    const entered = Promise.withResolvers<RecurringDispatchOccurrence>()
    const registration = first.service.register({ owner, rules: () => [everyMinute],
      dispatch: async (occurrence, signal) => {
        entered.resolve(occurrence)
        await new Promise<undefined>((_resolve, reject) => {
          signal.addEventListener('abort', () => { reject(new Error('registration unloaded')) }, { once: true })
        })
      },
    })
    await registration.refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    const occurrence = await entered.promise
    expect(media.records('schedule_dispatch', 'rules')[scheduleDispatchKey(owner, everyMinute.id)]).toMatchObject({
      scheduledAt: occurrence.scheduledAt, retryAt: occurrence.scheduledAt,
    })
    await first.ctx.fiber.dispose()
    vi.setSystemTime(start + 10 * 60_000)
    const second = await host(media)
    const dispatch = accepted()
    await second.service.register({ owner, rules: () => [everyMinute], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(1)
    expect(dispatch.mock.calls[0]?.[0]).toEqual(occurrence)
  })

  it('does not retry a failed rule when a healthy sibling wakes the owner', async () => {
    const { service } = await host()
    const sibling = { ...everyMinute, id: ScheduleId('healthy') }
    const dispatch = accepted().mockImplementation(async (occurrence) => {
      if (occurrence.ruleId === everyMinute.id) throw new Error('admission unavailable')
    })
    await service.register({ owner, rules: () => [everyMinute, sibling], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(dispatch.mock.calls.filter(([occurrence]) => occurrence.ruleId === everyMinute.id)).toHaveLength(1)
    expect(dispatch.mock.calls.filter(([occurrence]) => occurrence.ruleId === sibling.id)).toHaveLength(3)
  })

  it('records an unavailable failure store as a stopped owner', async () => {
    const media = new MemoryStorageMedia()
    const { service, ctx } = await host(media)
    const report = vi.spyOn(ctx.logger, 'error')
    const dispatch = accepted().mockImplementation(async () => {
      media.failNextWrites(1, new StorageError('version-mismatch', 'failure recording unavailable'))
      throw new Error('consumer failed')
    })
    await service.register({ owner, rules: () => [everyMinute], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledWith(expect.stringContaining('stopped'), expect.any(Error))
  })

  it('uses each recovered occurrence own jitter rather than the saved oldest target offset', async () => {
    const media = new MemoryStorageMedia()
    const rule = { ...everyMinute, jitterMinutes: 3 }
    const first = await host(media)
    await first.service.register({ owner, rules: () => [rule], dispatch: accepted() }).refresh()
    await first.ctx.fiber.dispose()
    const now = start + 10.5 * 60_000
    vi.setSystemTime(now)
    const key = scheduleDispatchKey(owner, rule.id)
    const eligible = Array.from({ length: 10 }, (_, index) => {
      const nominal = new Date(start + (index + 1) * 60_000).toISOString()
      const seed = createHash('sha256').update(JSON.stringify([key, nominal])).digest().readBigUInt64BE()
      return { nominal, due: Date.parse(nominal) + Number(seed % 180_001n) }
    }).filter(occurrence => occurrence.due <= now).at(-1)!
    const second = await host(media)
    const dispatch = accepted()
    await second.service.register({ owner, rules: () => [rule], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(1)
    expect(dispatch).toHaveBeenCalledOnce()
    expect(dispatch.mock.calls[0]?.[0].scheduledAt).toBe(eligible.nominal)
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

  it('fixes jitter per rule and nominal occurrence so a restarted Host dispatches at the same instants', async () => {
    const times: number[][] = []
    for (let run = 0; run < 2; run += 1) {
      vi.setSystemTime(start)
      const { service, ctx } = await host()
      const seen: number[] = []
      const dispatch = vi.fn(async (_occurrence: RecurringDispatchOccurrence) => { seen.push(Date.now()) })
      await service.register({ owner, rules: () => [{ ...everyMinute, jitterMinutes: 3 }], dispatch }).refresh()
      for (let step = 0; step < 24 * 60; step += 1) await vi.advanceTimersByTimeAsync(5_000)
      times.push(seen)
      await ctx.fiber.dispose()
    }
    expect(times[0]!.length).toBeGreaterThan(3)
    expect(times[1]).toEqual(times[0])
    const offsets = new Set(times[0]!.map(at => (at - start) % 60_000))
    expect(offsets.size).toBeGreaterThan(1)
  })

  it('rejects duplicate owners, malformed rule timing, and duplicate rule identities', async () => {
    const { service } = await host()
    const dispatch = accepted()
    let rules = [everyMinute, everyMinute]
    const source = { owner, rules: () => rules, dispatch }
    const registration = service.register(source)
    expect(() => service.register(source)).toThrow(/already registered/)
    expect(() => service.register({ ...source, owner: ScheduleDispatchOwnerId('') })).toThrow(/nonempty and trimmed/)
    expect(() => service.register({ ...source, owner: ScheduleDispatchOwnerId(' ') })).toThrow(/nonempty and trimmed/)
    await expect(registration.refresh()).rejects.toThrow(/duplicate schedule dispatch rule/)
    rules = [{ ...everyMinute, id: ScheduleId('') }]
    await expect(registration.refresh()).rejects.toThrow(/nonempty and trimmed/)
    for (const jitterMinutes of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
      rules = [{ ...everyMinute, jitterMinutes }]
      await expect(registration.refresh()).rejects.toThrow(/invalid jitter/)
    }
    rules = [{ ...everyMinute, timing: { kind: 'every', everySeconds: 0 } }]
    await expect(registration.refresh()).rejects.toThrow(/at least 60/)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('resets anchors for timing and jitter edits and preserves unchanged rules', async () => {
    const media = new MemoryStorageMedia()
    const { service } = await host(media)
    let rule = everyMinute
    const registration = service.register({ owner, rules: () => [rule], dispatch: accepted() })
    await registration.refresh()
    const key = scheduleDispatchKey(owner, rule.id)
    const saved = () => media.records('schedule_dispatch', 'rules')[key]
    const cronTiming = { kind: 'cron' as const, cron: { expression: '*/2 * * * *', time_zone: 'UTC' } }
    rule = { ...rule, timing: cronTiming }
    await registration.refresh()
    expect(saved()).toMatchObject({ timing: { kind: 'cron', expression: '*/2 * * * *' } })
    rule = { ...rule, timing: { ...cronTiming, cron: { ...cronTiming.cron, expression: '*/3 * * * *' } } }
    await registration.refresh()
    expect(saved()).toMatchObject({ timing: { expression: '*/3 * * * *' } })
    rule = { ...rule, timing: { ...cronTiming, cron: { expression: '*/3 * * * *', time_zone: 'Asia/Tokyo' } } }
    await registration.refresh()
    expect(saved()).toMatchObject({ timing: { timeZone: 'Asia/Tokyo' } })
    rule = everyMinute
    await registration.refresh()
    expect(saved()).toMatchObject({ timing: { kind: 'every', everySeconds: 60 } })
    rule = { ...rule, jitterMinutes: 1 }
    await registration.refresh()
    expect(saved()).toMatchObject({ jitterMinutes: 1 })
    const unchanged = saved()
    await registration.refresh()
    expect(saved()).toEqual(unchanged)
    await registration.dispose()
    await expect(registration.refresh()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('skips a rule that is not yet due and stops the drive after disposal', async () => {
    const { service } = await host()
    const slow: RecurringDispatchRule = {
      ...everyMinute, id: ScheduleId('resident/duty/slow'), timing: { kind: 'every', everySeconds: 3600 },
    }
    const dispatch = accepted()
    await service.register({ owner, rules: () => [everyMinute, slow], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(dispatch.mock.calls.map(([event]) => event.ruleId)).toEqual([everyMinute.id])
  })

  it('does not dispatch a later due rule once the registration is aborted mid-drive', async () => {
    const { service } = await host()
    const sibling = { ...everyMinute, id: ScheduleId('resident/duty/sibling') }
    const entered = Promise.withResolvers<AbortSignal>()
    const release = Promise.withResolvers<undefined>()
    const dispatch = vi.fn(async (_occurrence: RecurringDispatchOccurrence, signal: AbortSignal) => {
      entered.resolve(signal)
      await release.promise
      signal.throwIfAborted()
    })
    const registration = service.register({ owner, rules: () => [everyMinute, sibling], dispatch })
    await registration.refresh()
    const advance = vi.advanceTimersByTimeAsync(61_000)
    const warning = vi.spyOn(contexts[0]!.logger, 'warn')
    await entered.promise
    const disposed = registration.dispose()
    release.resolve(undefined)
    await disposed
    await advance
    expect(dispatch).toHaveBeenCalledOnce()
    expect(warning).not.toHaveBeenCalled()
  })

  it('marks a rule inactive after its final representable occurrence', async () => {
    vi.setSystemTime(Date.parse('9999-12-31T23:58:30.000Z'))
    const { service } = await host()
    const everyMinuteCron: RecurringDispatchRule = {
      id: ScheduleId('resident/duty/last'),
      timing: { kind: 'cron', cron: { expression: '* * * * *', time_zone: 'UTC' } },
      jitterMinutes: 0,
    }
    const dispatch = accepted()
    await service.register({ owner, rules: () => [everyMinuteCron], dispatch }).refresh()
    await vi.advanceTimersByTimeAsync(40_000)
    expect(dispatch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it('rejects registration while the Host service is closing', async () => {
    const { service, ctx } = await host()
    const disposed = ctx.fiber.dispose()
    await Promise.resolve()
    await Promise.resolve()
    expect(() => service.register({ owner, rules: () => [], dispatch: accepted() })).toThrow(/closing/)
    await disposed
  })

  describe('persisted records', () => {
    const rule: DispatchSchedule = {
      owner,
      id: everyMinute.id,
      timing: { kind: 'every', everySeconds: 60 },
      jitterMinutes: 0,
      scheduledAt: '2026-11-10T10:01:00.000Z',
      status: 'active',
    }

    async function seed(media: MemoryStorageMedia, key: string, record: DispatchSchedule) {
      const ctx = new Context()
      contexts.push(ctx)
      await mountMemoryStorageDomain(ctx, { media })
      const domain = await ctx.storageDomain.open(scheduleDispatchDomain)
      await domain.transaction((tx) => { tx.table('rules').put(key as ReturnType<typeof scheduleDispatchKey>, record) })
      await domain.close()
      await ctx.fiber.dispose()
    }

    it('refuses to start when a stored key differs from its owner and rule ids', async () => {
      const media = new MemoryStorageMedia()
      await seed(media, 'wrong-key', rule)
      const ctx = new Context()
      contexts.push(ctx)
      await mountMemoryStorageDomain(ctx, { media })
      await mountAgentLoopTestDependencies(ctx)
      await expect(ctx.plugin(ScheduleDispatchService)).rejects.toThrow(/differs from its stored owner and rule ids/)
    })

    it('reports a failed close while refusing a mismatched key', async () => {
      const media = new MemoryStorageMedia()
      await seed(media, 'wrong-key', rule)
      const ctx = new Context()
      contexts.push(ctx)
      await mountMemoryStorageDomain(ctx, { media })
      await mountAgentLoopTestDependencies(ctx)
      const report = vi.spyOn(ctx.logger, 'error')
      const open = ctx.storageDomain.open.bind(ctx.storageDomain)
      vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (definition) => {
        const domain = await open(definition)
        const close = domain.close.bind(domain)
        vi.spyOn(domain, 'close').mockImplementation(async () => {
          await close()
          throw new Error('close failed')
        })
        return domain
      })
      await expect(ctx.plugin(ScheduleDispatchService)).rejects.toThrow(/differs from its stored owner/)
      expect(report).toHaveBeenCalledWith(expect.stringContaining('could not close'), expect.any(Error))
    })

    it('rejects non-canonical and invalid cron timing', async () => {
      for (const timing of [
        { kind: 'cron' as const, expression: 'not a cron', timeZone: 'UTC' },
        { kind: 'cron' as const, expression: '*/2  * * * *', timeZone: 'UTC' },
      ]) {
        const media = new MemoryStorageMedia()
        await seed(media, scheduleDispatchKey(owner, rule.id), { ...rule, timing })
        const ctx = new Context()
        contexts.push(ctx)
        await mountMemoryStorageDomain(ctx, { media })
        await mountAgentLoopTestDependencies(ctx)
        await expect(ctx.plugin(ScheduleDispatchService)).rejects.toThrow()
      }
    })
  })
})
