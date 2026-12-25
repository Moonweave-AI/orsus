import { DutyId, ResidentId, type DutySpec, type ResidentView, type TriggerSpec } from '@moonweaveai/orsus-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { describe, expect, it, vi } from 'vitest'
import {
  DutyScheduleDeliveryError, DutyScheduleTriggerError, dutyScheduleRuleKey, registerDutySchedules, routeTriggerEvent,
  type DutyDispatchRegistration, type DutyScheduleEntry,
  type DutyScheduleHost,
} from '../src/index.ts'
import { SessionId } from '@moonweaveai/orsus-session'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { TriggerEventId, type AdmissionDecision, type TriggerEvent } from '../src/types.ts'

type Owner = string & { readonly __brand: 'Owner' }
type RuleId = string & { readonly __brand: 'RuleId' }

type Source = Parameters<DutyScheduleHost<Owner, RuleId>['register']>[0]

function makeHost() {
  const registration: DutyDispatchRegistration = { refresh: vi.fn(async () => {}), dispose: vi.fn(async () => {}) }
  let source: Source | undefined
  const host: DutyScheduleHost<Owner, RuleId> = {
    owner: value => value as Owner,
    ruleId: value => value as RuleId,
    register(registered) {
      source = registered
      return registration
    },
  }
  return { host, registration, source: () => source as Source }
}

const resident = ResidentId('alice')
const duty = DutyId('standup')
const entry = (config: TriggerSpec['config'], index = 0): DutyScheduleEntry => ({
  resident, duty, index, trigger: { kind: 'schedule', config },
})
const dropped: AdmissionDecision = { decision: 'dropped', eventId: TriggerEventId('x'), reason: 'no-route' }

describe('duty schedule source', () => {
  it('resolves omitted cron timeZone and jitterMinutes to UTC and zero', () => {
    const { host, source } = makeHost()
    registerDutySchedules({ deliver: vi.fn() }, host, {
      flush: vi.fn(async () => {}), owner: 'o', entries: () => [entry({ cron: '0 9 * * 1' })], onError: vi.fn(),
    })
    expect(source().rules()[0]).toMatchObject({
      timing: { kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'UTC' } }, jitterMinutes: 0,
    })
  })

  it('maps every-interval and cron triggers to Host rules and ignores other trigger kinds', () => {
    const { host, source, registration } = makeHost()
    const other: DutyScheduleEntry = { ...entry({}), trigger: { kind: 'webhook', config: {} } }
    const result = registerDutySchedules({ deliver: vi.fn() }, host, {
      flush: vi.fn(async () => {}), owner: 'duty-schedules',
      entries: () => [entry({ everyMinutes: 60, jitterMinutes: 5 }), entry({ cron: '0 9 * * 1', timeZone: 'Asia/Shanghai' }, 1), other],
      onError: vi.fn(),
    })
    expect(result).toBe(registration)
    expect(source().owner).toBe('duty-schedules')
    expect(source().rules()).toEqual([
      { id: dutyScheduleRuleKey(resident, duty, 0), timing: { kind: 'every', everySeconds: 3600 }, jitterMinutes: 5 },
      {
        id: dutyScheduleRuleKey(resident, duty, 1),
        timing: { kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'Asia/Shanghai' } },
        jitterMinutes: 0,
      },
    ])
  })

  it('delivers an internal event with a dedupeKey per duty trigger and occurrence', async () => {
    const { host, source } = makeHost()
    const deliver = vi.fn(async (_event: TriggerEvent) => dropped)
    registerDutySchedules({ deliver }, host, {
      flush: vi.fn(async () => {}), owner: 'o', entries: () => [entry({ everyMinutes: 15 })], onError: vi.fn(),
    })
    const ruleId = dutyScheduleRuleKey(resident, duty, 0) as RuleId
    const signal = new AbortController().signal
    await source().dispatch({ id: 'p1', ruleId, scheduledAt: '2026-11-10T12:00:00.000Z' }, signal)
    await source().dispatch({ id: 'p2', ruleId, scheduledAt: '2026-11-10T12:15:00.000Z' }, signal)
    const [first, second] = deliver.mock.calls.map(([event]) => event)
    expect(first).toMatchObject({
      kind: 'schedule', trust: 'internal', origin: { source: 'schedule', ref: ruleId },
      occurredAt: new Date('2026-11-10T12:00:00.000Z'), targets: [resident], topicHint: duty,
      payload: [{ type: 'text', text: JSON.stringify({ duty, scheduledAt: '2026-11-10T12:00:00.000Z' }) }],
    })
    expect(first?.dedupeKey).toBe(JSON.stringify([resident, duty, 0, '2026-11-10T12:00:00.000Z']))
    expect(second?.dedupeKey).not.toBe(first?.dedupeKey)
  })

  it('returns the quiet-window wake time and assigns redelivery to the Host', async () => {
    const { host, source } = makeHost()
    const until = new Date('2026-11-10T13:00:00.000Z')
    const deliver = vi.fn(async (): Promise<AdmissionDecision> => ({
      decision: 'deferred', eventId: TriggerEventId('x'), residentId: resident, dutyId: duty, until, reason: 'quiet-hours',
    }))
    const flush = vi.fn(async () => {})
    registerDutySchedules({ deliver }, host, { owner: 'o', entries: () => [entry({ everyMinutes: 1 })], onError: vi.fn(), flush })
    const occurrence = { id: 'p', ruleId: dutyScheduleRuleKey(resident, duty, 0) as RuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z' }
    await expect(source().dispatch(occurrence, new AbortController().signal)).resolves.toEqual({ retryAt: until.toISOString() })
    expect(deliver).toHaveBeenCalledWith(expect.any(Object), { deferredRedelivery: 'caller' })
    expect(flush).not.toHaveBeenCalled()
  })

  it.each(['activated', 'coalesced'] as const)('awaits Session persistence for %s and rejects a flush failure', async (decision) => {
    const { host, source } = makeHost()
    const sessionId = SessionId('thread')
    const deliver = vi.fn(async (): Promise<AdmissionDecision> => ({
      decision, eventId: TriggerEventId('x'), residentId: resident, dutyId: duty, topicKey: TopicKey('work'), sessionId,
    }))
    const release = Promise.withResolvers<undefined>()
    const flush = vi.fn(() => release.promise)
    const onError = vi.fn()
    registerDutySchedules({ deliver }, host, { owner: 'o', entries: () => [entry({ everyMinutes: 1 })], onError, flush })
    const occurrence = { id: 'p', ruleId: dutyScheduleRuleKey(resident, duty, 0) as RuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z' }
    const finished = vi.fn()
    const pending = source().dispatch(occurrence, new AbortController().signal).then(finished)
    await vi.waitFor(() => { expect(flush).toHaveBeenCalled() })
    expect(flush).toHaveBeenCalledWith(sessionId, TriggerEventId('x'), expect.any(AbortSignal))
    expect(finished).not.toHaveBeenCalled()
    release.resolve(undefined)
    await pending
    const failure = new Error('flush failed')
    flush.mockRejectedValueOnce(failure)
    await expect(source().dispatch(occurrence, new AbortController().signal)).rejects.toMatchObject({ cause: failure })
    expect(onError).toHaveBeenCalledWith(expect.any(Object), occurrence.scheduledAt, failure)
    await source().dispatch(occurrence, new AbortController().signal)
    expect(deliver).toHaveBeenCalledTimes(2)
    expect(flush).toHaveBeenCalledTimes(3)
  })

  it.each(['admission', 'flush', 'error sink'] as const)('aborts a stalled %s without retaining abort listeners', async (stage) => {
    const { host, source } = makeHost()
    const entered = Promise.withResolvers<undefined>()
    const stalled = () => { entered.resolve(undefined); return new Promise<never>(() => {}) }
    const decision: AdmissionDecision = {
      decision: 'activated', eventId: TriggerEventId('x'), residentId: resident, dutyId: duty,
      topicKey: TopicKey('work'), sessionId: SessionId('thread'),
    }
    const deliver = stage === 'admission' ? vi.fn(stalled) : vi.fn(async () => decision)
    const flush = stage === 'flush' ? vi.fn(stalled) : vi.fn(async () => {
      if (stage === 'error sink') throw new Error('disk unavailable')
    })
    registerDutySchedules({ deliver }, host, {
      owner: 'o', entries: () => [entry({ everyMinutes: 1 })], flush,
      onError: stage === 'error sink' ? stalled : vi.fn(),
    })
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const pending = source().dispatch({ id: 'p', ruleId: dutyScheduleRuleKey(resident, duty, 0) as RuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z' }, controller.signal)
    const rejected = expect(pending).rejects.toThrow(DutyScheduleDeliveryError)
    await entered.promise
    controller.abort(new Error('stopped'))
    await rejected
    expect(remove.mock.calls).toEqual(add.mock.calls.map(([name, listener]) => [name, listener]))
  })

  it('releases a failed admission when its rule is removed', async () => {
    const { host, source } = makeHost()
    let entries = [entry({ everyMinutes: 1 })]
    const deliver = vi.fn(async (): Promise<AdmissionDecision> => ({
      decision: 'activated', eventId: TriggerEventId('x'), residentId: resident, dutyId: duty,
      topicKey: TopicKey('work'), sessionId: SessionId('thread'),
    }))
    const flush = vi.fn(async () => {}).mockRejectedValueOnce(new Error('disk unavailable'))
    registerDutySchedules({ deliver }, host, { owner: 'o', entries: () => entries, onError: vi.fn(), flush })
    const occurrence = { id: 'p', ruleId: dutyScheduleRuleKey(resident, duty, 0) as RuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z' }
    await expect(source().dispatch(occurrence, new AbortController().signal)).rejects.toThrow(DutyScheduleDeliveryError)
    expect(source().rules()).toHaveLength(1)
    entries = []
    expect(source().rules()).toEqual([])
    entries = [entry({ everyMinutes: 1 })]
    await source().dispatch(occurrence, new AbortController().signal)
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('ignores occurrences of removed triggers and refuses an aborted dispatch', async () => {
    const { host, source } = makeHost()
    const deliver = vi.fn()
    registerDutySchedules({ deliver }, host, { flush: vi.fn(async () => {}), owner: 'o', entries: () => [], onError: vi.fn() })
    const occurrence = { id: 'o', ruleId: 'gone' as RuleId, scheduledAt: '2026-11-10T12:00:00.000Z' }
    await source().dispatch(occurrence, new AbortController().signal)
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled'))
    await expect(source().dispatch(occurrence, aborted.signal)).rejects.toThrow('cancelled')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('records a failed delivery through onError and rethrows it, even when the sink throws', async () => {
    const { host, source } = makeHost()
    const failure = new Error('admission down')
    const onError = vi.fn(() => { throw new Error('sink down') })
    registerDutySchedules({ deliver: vi.fn(async () => { throw failure }) }, host, {
      flush: vi.fn(async () => {}), owner: 'o', entries: () => [entry({ everyMinutes: 1 })], onError,
    })
    const ruleId = dutyScheduleRuleKey(resident, duty, 0) as RuleId
    await expect(source().dispatch({ id: 'p', ruleId, scheduledAt: '2026-11-10T12:00:00.000Z' }, new AbortController().signal))
      .rejects.toHaveProperty('cause', expect.any(AggregateError))
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ duty }), '2026-11-10T12:00:00.000Z', failure)
  })

  it('preserves the admission failure when the recording sink succeeds', async () => {
    const { host, source } = makeHost()
    const failure = new Error('admission down')
    registerDutySchedules({ deliver: vi.fn(async () => { throw failure }) }, host, {
      flush: vi.fn(async () => {}), owner: 'o', entries: () => [entry({ everyMinutes: 1 })], onError: vi.fn(async () => {}),
    })
    const occurrence = { id: 'p', ruleId: dutyScheduleRuleKey(resident, duty, 0) as RuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z' }
    const rejected = source().dispatch(occurrence, new AbortController().signal)
    await expect(rejected).rejects.toBeInstanceOf(DutyScheduleDeliveryError)
    await expect(rejected).rejects.toMatchObject({ cause: failure })
  })

  it.each([
    [{}, 'everyMinutes'],
    [{ cron: '0 0 * * *', timeZone: 'UTC', everyMinutes: 10 }, 'cron'],
    [{ everyMinutes: Number.MAX_SAFE_INTEGER }, 'everyMinutes'],
    [{ everyMinutes: 10, jitterMinutes: Number.MAX_SAFE_INTEGER }, 'jitterMinutes'],
    [{ everyMinutes: 0 }, 'everyMinutes'],
    [{ everyMinutes: '10' }, 'everyMinutes'],
    [{ cron: 123, timeZone: 'UTC' }, 'cron'],
    [{ cron: '0 0 * * *', timeZone: 123 }, 'timeZone'],
    [{ everyMinutes: 10, jitterMinutes: -1 }, 'jitterMinutes'],
    [{ everyMinutes: 10, jitterMinutes: null }, 'jitterMinutes'],
    [{ everyMinutes: 10, jitterMinutes: 1.5 }, 'jitterMinutes'],
  ])('rejects invalid trigger config %j with a typed error naming %s', (config, field) => {
    const { host, source } = makeHost()
    registerDutySchedules({ deliver: vi.fn() }, host, {
      flush: vi.fn(async () => {}), owner: 'o', entries: () => [entry(config)], onError: vi.fn(),
    })
    let caught: unknown
    try {
      source().rules()
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DutyScheduleTriggerError)
    expect(caught).toMatchObject({ field, name: 'DutyScheduleTriggerError' })
  })
})

describe('schedule event routing', () => {
  const spec = (id: string, triggers: TriggerSpec[]): DutySpec => ({
    id: DutyId(id), kind: 'routine', triggers, procedure: 'Run scheduled duty', output: 'message', autonomy: 2,
    topicKey: { template: 'duty:{dutyId}' }, cooldownMs: 0, maxActivationsPerDay: 10,
  })
  const duties = [
    spec('standup', [{ kind: 'webhook', config: {} }, { kind: 'schedule', config: { everyMinutes: 5 } }]),
    spec('report', [{ kind: 'schedule', config: { everyMinutes: 5 } }]),
  ]
  const view: ResidentView = {
    id: resident, name: 'Alice', state: 'active', charterRevision: 1, createdAt: 0,
    charter: {
      residentId: resident, revision: 1, role: { title: 'Scheduler' }, purpose: 'Run scheduled duties',
      domains: [], accountabilities: [], duties,
      autonomy: {
        read: 4, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 2,
        'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
      },
      budget: {}, scopes: [], escalation: [], quietHours: [], presetId: 'default',
      personaPage: { spaceId: 'space', pageId: 'alice' }, kpis: [],
    },
  }
  const unused = () => { throw new Error('Unexpected resident service call') }
  const residents: ResidentService = {
    validateCharter: async () => undefined,
    get: () => view,
    lastNamedDailyCostLimitUsd: () => undefined,
    list: () => [view],
    provision: unused,
    amendCharter: unused,
    openThread: unused,
    threads: unused,
    archive: unused,
    reactivate: unused,
    activateProbation: unused,
    registerCharterResolver: unused,
    registerIdentityMessage: unused,
    onChange: unused,
    registerAdmissionPrecondition: unused,
    registerThreadAdmissionPrecondition: unused,
    roleTitles: () => undefined,
    registerRoleTitles: unused,
    rename: unused,
  }
  const event = (ref: string, targets?: ResidentId[]): TriggerEvent => ({
    id: TriggerEventId('e'), kind: 'schedule', origin: { source: 'schedule', ref }, trust: 'internal', dedupeKey: 'k',
    occurredAt: new Date(0), payload: [], targets,
  })

  it('activates only the duty trigger that owns the rule key', () => {
    const ref = dutyScheduleRuleKey(resident, DutyId('standup'), 1)
    expect(routeTriggerEvent(event(ref, [resident]), residents, { automationRunsPerDay: 100 }).map(c => c.duty.id)).toEqual(['standup'])
    expect(routeTriggerEvent(event(ref), residents, { automationRunsPerDay: 100 }).map(c => c.duty.id)).toEqual(['standup'])
    expect(routeTriggerEvent(event(dutyScheduleRuleKey(resident, DutyId('standup'), 0), [resident]), residents, { automationRunsPerDay: 100 })).toEqual([])
    expect(routeTriggerEvent(event(dutyScheduleRuleKey(resident, DutyId('report'), 0)), residents, { automationRunsPerDay: 100 }).map(c => c.duty.id)).toEqual(['report'])
  })
})
