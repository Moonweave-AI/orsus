/** Duty-owned Host scheduling over the resident registry and durable storage. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Service } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/dsh-session'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import Include from '@moonweaveai/cordis-plugin-include'
import { ScheduleDispatchService } from '@moonweaveai/dsh-schedule'
import { DutyId, TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk, stopHost } from '../../resident/tests/threads-fixtures.ts'
import { textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { flushScheduledTrigger } from '../src/schedule-persistence.ts'
import { Config, createDutyPlugin, TriggerEventId, type AdmissionDecision, type TriggerEvent } from '../src/index.ts'

const start = Date.parse('2026-11-10T10:00:00.000Z')
const dropped: AdmissionDecision = { decision: 'dropped', eventId: TriggerEventId('x'), reason: 'no-route' }

beforeEach(() => { vi.useFakeTimers({ now: start, toFake: ['Date', 'setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

async function boot(throughLoader = false) {
  const disk = await makeDisk()
  const host = await bootHost(disk, { start: new Date(start) })
  const charter = charterDraft({ quietHours: [] })
  const duty = { ...charter.duties[0]!, id: DutyId('scheduled'), triggers: [{ kind: 'schedule', config: { everyMinutes: 1 } }] }
  const resident = await host.ctx.residents.provision(provisionRequest('Scheduler', {
    charter: { ...charter, duties: [duty] },
  }), approval)
  const dutyPlugin = createDutyPlugin({ clock: host.clock })
  const plugin = throughLoader
    ? await host.ctx.plugin({
      name: 'duty-schedule-fixture',
      inject: ['loader'],
      async apply(ctx) {
        ctx.loader.builtins['schedule-duty'] = dutyPlugin
        const tree = new Include(ctx, { path: new URL('./fixtures/schedule.cordis.yml', import.meta.url).href })
        await ctx.effect(() => tree[Service.init]())
        await tree.await()
        await tree.resolve('duty').fiber!.await()
      },
    })
    : await host.ctx.plugin(dutyPlugin, Config({ triageModel: 'mock/mock' }))
  return { ...host, plugin, resident, duty }
}

describe('duty plugin schedule ownership', () => {
  it('recovers one latest occurrence and releases its owner while retaining an external Host provider', async () => {
    const host = await boot()
    await host.plugin.dispose()
    await host.ctx.plugin(ScheduleDispatchService)
    vi.setSystemTime(start + 10.5 * 60_000)
    const plugin = await host.ctx.plugin(createDutyPlugin({ clock: host.clock }), Config({ triageModel: 'mock/mock' }))
    const deliver = vi.spyOn(host.ctx.duties, 'deliver').mockResolvedValue(dropped)
    await vi.advanceTimersByTimeAsync(1)
    expect(deliver).toHaveBeenCalledOnce()
    expect(deliver.mock.calls[0]?.[0].occurredAt.toISOString()).toBe('2026-11-10T10:10:00.000Z')
    await plugin.dispose()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(deliver).toHaveBeenCalledOnce()
    expect(host.ctx.get('scheduleDispatch')).toBeDefined()
    await stopHost(host.ctx)
  })

  it('records and reports an automatically scheduled delivery failure', async () => {
    const host = await boot()
    vi.spyOn(host.ctx.duties, 'deliver').mockRejectedValue(new Error('admission unavailable'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([
      { lastFailure: { code: 'dispatch_failed' } },
    ])
    expect(host.warn).toHaveBeenCalledWith(expect.stringContaining('schedule delivery failed'), expect.any(Error))
    await stopHost(host.ctx)
  })

  it('uses only Host retries during quiet hours and recovers the nominal occurrence after unloading', async () => {
    const host = await boot()
    await host.ctx.residents.amendCharter(host.resident.id, {
      quietHours: [{ cron: '0 10 * * *', durationMinutes: 10, timeZone: 'UTC' }],
    }, 1)
    const deliver = vi.spyOn(host.ctx.duties, 'deliver')
    await host.clock.advance(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await deliver.mock.results[0]?.value).toMatchObject({ decision: 'deferred' })
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toEqual([
      expect.objectContaining({ scheduledAt: '2026-11-10T10:01:00.000Z', retryAt: '2026-11-10T10:10:00.000Z' }),
    ])
    await host.clock.advance(4 * 60_000)
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(deliver).toHaveBeenCalledOnce()
    await host.plugin.dispose()
    const plugin = await host.ctx.plugin(createDutyPlugin({ clock: host.clock }), Config({ triageModel: 'mock/mock' }))
    host.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: false, reason: 'No work needed.',
    }))))
    const recovered = vi.spyOn(host.ctx.duties, 'deliver')
    await host.clock.advance(5 * 60_000)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(recovered.mock.calls[0]?.[0].occurredAt.toISOString()).toBe('2026-11-10T10:01:00.000Z')
    await plugin.dispose()
    await stopHost(host.ctx)
  })

  it.each([false, 'throw', 'missing'] as const)('keeps timing pending when Session persistence returns %s', async (result) => {
    const host = await boot()
    const agent = await host.ctx.residents.openThread(host.resident.id, TopicKey('scheduled'))
    vi.spyOn(host.ctx.duties, 'deliver').mockResolvedValue({
      decision: 'activated', eventId: TriggerEventId('x'), residentId: host.resident.id,
      dutyId: host.duty.id, topicKey: TopicKey('scheduled'), sessionId: agent.id,
    })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Scheduled trigger' }], source: { kind: 'duty-trigger', eventId: 'x' },
    }), { surfaceOp: 'append' })
    const flush = vi.spyOn(host.ctx.sessions, 'flush')
    if (result === 'throw') flush.mockRejectedValueOnce(new Error('disk unavailable'))
    else if (result === false) flush.mockResolvedValueOnce(false)
    const get = vi.spyOn(host.ctx.sessions, 'get')
    if (result === 'missing') get.mockReturnValueOnce(undefined)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([
      { scheduledAt: '2026-11-10T10:01:00.000Z', lastFailure: { code: 'dispatch_failed' } },
    ])
    flush.mockRestore()
    get.mockRestore()
    await stopHost(host.ctx)
  })

  it('awaits the Session flush before writing the next cursor', async () => {
    const host = await boot()
    const agent = await host.ctx.residents.openThread(host.resident.id, TopicKey('scheduled'))
    vi.spyOn(host.ctx.duties, 'deliver').mockResolvedValue({
      decision: 'coalesced', eventId: TriggerEventId('x'), residentId: host.resident.id,
      dutyId: host.duty.id, topicKey: TopicKey('scheduled'), sessionId: agent.id,
    })
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<boolean>()
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Scheduled trigger' }], source: { kind: 'duty-trigger', eventId: 'x' },
    }), { surfaceOp: 'append' })
    const flush = vi.spyOn(host.ctx.sessions, 'flush').mockImplementationOnce(async (session) => {
      expect(session).toBe(agent.session)
      entered.resolve(undefined)
      return release.promise
    })
    const advancing = vi.advanceTimersByTimeAsync(60_000)
    try {
      await entered.promise
      expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toEqual([
        expect.objectContaining({ scheduledAt: '2026-11-10T10:01:00.000Z' }),
      ])
      release.resolve(true)
      await advancing
      expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toEqual([
        expect.objectContaining({ scheduledAt: '2026-11-10T10:02:00.000Z' }),
      ])
    } finally {
      release.resolve(true)
      await advancing
      flush.mockRestore()
      await stopHost(host.ctx)
    }
  })

  it('keeps a coalesced occurrence pending until its matching message is logged', async () => {
    const host = await boot(true)
    const agent = await host.ctx.residents.openThread(host.resident.id, TopicKey('scheduled'))
    const other = await host.ctx.agents.create({ sessionId: SessionId('other') })
    const deliver = vi.spyOn(host.ctx.duties, 'deliver').mockResolvedValue({
      decision: 'coalesced', eventId: TriggerEventId('queued'), residentId: host.resident.id,
      dutyId: host.duty.id, topicKey: TopicKey('scheduled'), sessionId: agent.id,
    })
    const original = host.ctx.sessions.flush.bind(host.ctx.sessions)
    const flush = vi.spyOn(host.ctx.sessions, 'flush')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deliver).toHaveBeenCalledOnce()
    expect(flush).not.toHaveBeenCalled()
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Unrelated' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('user/message', createUserMessage({
      content: [], source: { kind: 'duty-trigger', eventId: 'different' },
    }), { surfaceOp: 'append' })
    const message = createUserMessage({ content: [], source: { kind: 'duty-trigger', eventId: 'queued' } })
    other.agent.session.append('user/message', message, { surfaceOp: 'append' })
    await other.dispose()
    await Promise.resolve()
    expect(flush).not.toHaveBeenCalled()
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([{
      scheduledAt: '2026-11-10T10:01:00.000Z', retryAt: '2026-11-10T10:01:00.000Z',
    }])
    const flushed = Promise.withResolvers<undefined>()
    flush.mockImplementation(async (session) => {
      const result = await original(session)
      flushed.resolve(undefined)
      return result
    })
    agent.session.append('user/message', message, { surfaceOp: 'append' })
    await flushed.promise
    // Disposal drains the dispatch, including its durable cursor write.
    await host.plugin.dispose()
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([{
      scheduledAt: '2026-11-10T10:02:00.000Z',
    }])
    const stored = await host.ctx.sessionPersistence.open(agent.id, 'read')
    try {
      expect((await stored.read()).events.some(event => event.type === 'user/message'
        && event.data.source.kind === 'duty-trigger' && event.data.source.eventId === 'queued')).toBe(true)
    } finally { await stored.close() }
    await stopHost(host.ctx)
  })

  it('keeps a real running thread occurrence pending until the loop logs its queued trigger', async () => {
    const host = await boot(true)
    host.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true, reason: 'Scheduled work',
    }))))
    const agent = await host.ctx.residents.openThread(host.resident.id, TopicKey('digest:{week}'))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(host.adapter, 'stream').mockImplementationOnce(async function* () {
      entered.resolve(undefined)
      await release.promise
      yield* textResponse('Initial work finished.')
    })
    try {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start work' }], source: { kind: 'user' } }))
      await entered.promise
      const deliver = vi.spyOn(host.ctx.duties, 'deliver')
      const flush = vi.spyOn(host.ctx.sessions, 'flush')
      await host.clock.advance(60_000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await deliver.mock.results[0]?.value).toMatchObject({ decision: 'coalesced' })
      expect(flush).not.toHaveBeenCalled()
      expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([{
        scheduledAt: '2026-11-10T10:01:00.000Z', retryAt: '2026-11-10T10:01:00.000Z',
      }])
      release.resolve(undefined)
      await agent.whenIdle()
      await host.plugin.dispose()
      expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([{
        scheduledAt: '2026-11-10T10:02:00.000Z',
      }])
      const stored = await host.ctx.sessionPersistence.open(agent.id, 'read')
      try {
        expect((await stored.read()).events.some(event => event.type === 'user/message'
          && event.data.source.kind === 'duty-trigger')).toBe(true)
      } finally { await stored.close() }
    } finally {
      release.resolve(undefined)
      await stopHost(host.ctx)
    }
  })

  it.each(['unload', 'session', 'already-aborted'] as const)('cancels an unlogged trigger on %s', async (mode) => {
    const host = await boot()
    const controller = new AbortController()
    if (mode === 'already-aborted') controller.abort(new Error('stopped'))
    const handle = await host.ctx.agents.create({ sessionId: SessionId('unlogged') })
    const pending = flushScheduledTrigger(host.ctx, handle.agent.id, TriggerEventId('unlogged'), controller.signal)
    const rejected = expect(pending).rejects.toThrow(mode === 'session' ? 'closed before logging' : 'stopped')
    if (mode === 'session') await handle.dispose()
    else controller.abort(new Error('stopped'))
    await rejected
    await stopHost(host.ctx)
  })

  it.each([false, 'throw'] as const)('retries persistence after %s without consuming the daily cap again', async (failure) => {
    const host = await boot()
    await host.ctx.residents.amendCharter(host.resident.id, {
      duties: [{ ...host.duty, cooldownMs: 3_600_000 }],
    }, 1)
    host.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true, reason: 'Scheduled work',
    }))))
    const deliver = vi.spyOn(host.ctx.duties, 'deliver')
    const flush = vi.spyOn(host.ctx.sessions, 'flush')
    if (failure === false) flush.mockResolvedValueOnce(false)
    else flush.mockRejectedValueOnce(new Error('disk unavailable'))
    await host.clock.advance(60_000)
    await vi.advanceTimersByTimeAsync(60_000)
    const agent = await host.ctx.residents.openThread(host.resident.id, TopicKey('digest:{week}'))
    await agent.whenIdle()
    // Refresh drains the failed attempt before queuing its redelivery.
    await host.ctx.residents.amendCharter(host.resident.id, { role: { title: 'Refreshed scheduler' } }, 2)
    await vi.advanceTimersByTimeAsync(1)
    await host.plugin.dispose()
    expect(deliver).toHaveBeenCalledOnce()
    expect(await deliver.mock.results[0]?.value).toMatchObject({ decision: 'activated' })
    expect(flush).toHaveBeenCalledTimes(2)
    expect(Object.values(host.disk.media.records('schedule_dispatch', 'rules'))).toMatchObject([{
      scheduledAt: '2026-11-10T10:02:00.000Z',
    }])
    await stopHost(host.ctx)
  })

  it('starts charter schedules automatically and reconciles changes and archiving', async () => {
    const host = await boot(true)
    const deliver = vi.spyOn(host.ctx.duties, 'deliver').mockResolvedValue(dropped)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deliver).toHaveBeenCalledOnce()
    expect(deliver.mock.calls[0]?.[0]).toMatchObject({ kind: 'schedule', trust: 'internal', targets: [host.resident.id] })

    await host.ctx.residents.amendCharter(host.resident.id, {
      duties: [{ ...host.duty, triggers: [{ kind: 'schedule', config: { everyMinutes: 2 } }] }],
    }, 1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deliver).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deliver).toHaveBeenCalledTimes(2)
    await host.ctx.residents.archive(host.resident.id, approval)
    await vi.advanceTimersByTimeAsync(180_000)
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(host.disk.media.records('schedule_dispatch', 'rules')).toEqual({})
    await stopHost(host.ctx)
  })

  it('drains a delivery before closing the duty ledger and removes the registration on unload', async () => {
    const host = await boot()
    host.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: false, reason: 'No work needed.',
    }))))
    const original = host.ctx.duties.deliver.bind(host.ctx.duties)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const deliver = vi.spyOn(host.ctx.duties, 'deliver').mockImplementation(async (event: TriggerEvent) => {
      entered.resolve(undefined)
      await release.promise
      return original(event)
    })
    const advancing = vi.advanceTimersByTimeAsync(60_000)
    try {
      await entered.promise
      const finished = vi.fn()
      const disposing = host.plugin.dispose().then(finished)
      await Promise.resolve()
      expect(finished).not.toHaveBeenCalled()
      release.resolve(undefined)
      await disposing
      await advancing
      expect(await deliver.mock.results[0]?.value).toMatchObject({ decision: 'dropped', reason: 'triage-noop', message: 'No work needed.' })
      expect(Object.values(host.disk.media.records('duty_ledger', 'ledger'))).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(180_000)
      expect(deliver).toHaveBeenCalledOnce()
      expect(host.ctx.get('scheduleDispatch')).toBeUndefined()
    } finally {
      release.resolve(undefined)
      await advancing
      await stopHost(host.ctx)
    }
  })

  it('fails startup for invalid schedule config and reports invalid charter amendments', async () => {
    const host = await boot()
    const reported = Promise.withResolvers<undefined>()
    const report = vi.spyOn(host.ctx.logger, 'error').mockImplementation(() => { reported.resolve(undefined) })
    await host.ctx.residents.amendCharter(host.resident.id, {
      duties: [{ ...host.duty, triggers: [{ kind: 'schedule', config: { everyMinutes: 0 } }] }],
    }, 1)
    await reported.promise
    expect(report).toHaveBeenCalledWith(expect.stringContaining('Duty schedules stopped'), expect.any(Error))
    await vi.advanceTimersByTimeAsync(120_000)
    const records = host.disk.media.records('duty_ledger', 'ledger')
    expect(records).toEqual({})
    await host.plugin.dispose()
    await expect(host.ctx.plugin(createDutyPlugin({ clock: host.clock }), Config({ triageModel: 'mock/mock' })))
      .rejects.toMatchObject({ name: 'DutyScheduleTriggerError', field: 'everyMinutes' })
    await stopHost(host.ctx)
  })
})
