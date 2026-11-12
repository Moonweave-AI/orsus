import { DutyId, ResidentId, type TriggerSpec } from '@moonweaveai/dsh-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import {
  registerDutySchedules,
  type DutyDispatchOccurrence,
  type DutyDispatchRegistration,
  type DutyDispatchRule,
  type DutyScheduleEntry,
  type DutyScheduleHost,
} from '../src/sources/schedule.ts'
import { TriggerEventId, type AdmissionDecision, type DutyService, type TriggerEvent } from '../src/types.ts'

type TestOwner = string & { readonly __brand: 'TestOwner' }
type TestRuleId = string & { readonly __brand: 'TestRuleId' }

interface RegisteredSource {
  readonly owner: TestOwner
  rules(): readonly DutyDispatchRule<TestRuleId>[]
  dispatch(occurrence: DutyDispatchOccurrence<TestRuleId>, signal: AbortSignal): Promise<void>
}

interface MockHostContext {
  host: DutyScheduleHost<TestOwner, TestRuleId>
  getRegisteredSource(): RegisteredSource
  registration: DutyDispatchRegistration
}

function makeHost(): MockHostContext {
  const registration: DutyDispatchRegistration = {
    refresh: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  }
  let currentSource: RegisteredSource | undefined
  const host: DutyScheduleHost<TestOwner, TestRuleId> = {
    owner: v => v as TestOwner,
    ruleId: v => v as TestRuleId,
    register(source) {
      currentSource = source
      return registration
    },
  }
  return {
    host,
    getRegisteredSource: () => {
      if (currentSource === undefined) throw new Error('no source registered')
      return currentSource
    },
    registration,
  }
}

describe('duty schedule source', () => {
  it('registers every-interval and cron schedule rules with host dispatch', () => {
    const { host, getRegisteredSource, registration } = makeHost()
    const duties: Pick<DutyService, 'deliver'> = { deliver: vi.fn() }

    const entryEvery: DutyScheduleEntry = {
      resident: ResidentId('alice'),
      duty: DutyId('daily-standup'),
      index: 0,
      trigger: {
        kind: 'schedule',
        config: { everyMinutes: 60, jitterMinutes: 5 },
      } as TriggerSpec,
    }

    const entryCron: DutyScheduleEntry = {
      resident: ResidentId('bob'),
      duty: DutyId('weekly-report'),
      index: 1,
      trigger: {
        kind: 'schedule',
        config: { cron: '0 9 * * 1', timeZone: 'Asia/Shanghai' },
      } as TriggerSpec,
    }

    const nonScheduleEntry: DutyScheduleEntry = {
      resident: ResidentId('bob'),
      duty: DutyId('other-duty'),
      index: 2,
      trigger: {
        kind: 'webhook',
        config: {},
      } as TriggerSpec,
    }

    const reg = registerDutySchedules(duties, host, {
      owner: 'duty-schedules',
      entries: () => [entryEvery, entryCron, nonScheduleEntry],
    })

    expect(reg).toBe(registration)
    const source = getRegisteredSource()
    expect(source.owner).toBe('duty-schedules')

    const rules = source.rules()
    expect(rules).toHaveLength(2)

    expect(rules[0]).toEqual({
      id: JSON.stringify([ResidentId('alice'), DutyId('daily-standup'), 0]),
      timing: { kind: 'every', everySeconds: 3600 },
      jitterMinutes: 5,
    })

    expect(rules[1]).toEqual({
      id: JSON.stringify([ResidentId('bob'), DutyId('weekly-report'), 1]),
      timing: {
        kind: 'cron',
        cron: { expression: '0 9 * * 1', time_zone: 'Asia/Shanghai' },
      },
      jitterMinutes: 0,
    })
  })

  it('delivers scheduled occurrences to duty admission with internal trust', async () => {
    const { host, getRegisteredSource } = makeHost()
    const admitted: AdmissionDecision = {
      decision: 'dropped',
      eventId: TriggerEventId('schedule:occ'),
      reason: 'no-route',
    }
    const deliver = vi.fn(async (_event: TriggerEvent) => admitted)
    const duties: Pick<DutyService, 'deliver'> = { deliver }

    const resident = ResidentId('carol')
    const duty = DutyId('cleanup-duty')
    const entry: DutyScheduleEntry = {
      resident,
      duty,
      index: 0,
      trigger: {
        kind: 'schedule',
        config: { everyMinutes: 15 },
      } as TriggerSpec,
    }

    registerDutySchedules(duties, host, {
      owner: 'duty-schedules',
      entries: () => [entry],
    })

    const source = getRegisteredSource()
    const ruleKey = JSON.stringify([resident, duty, 0])
    const occurrence: DutyDispatchOccurrence<TestRuleId> = {
      id: 'occ-123',
      ruleId: ruleKey as TestRuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z',
    }

    const controller = new AbortController()
    await source.dispatch(occurrence, controller.signal)

    expect(deliver).toHaveBeenCalledOnce()
    const delivered = deliver.mock.calls[0]?.[0]
    expect(delivered).toEqual({
      id: 'schedule:occ-123',
      kind: 'schedule',
      origin: { source: 'schedule', ref: ruleKey },
      trust: 'internal',
      dedupeKey: 'occ-123',
      occurredAt: new Date('2026-11-10T12:00:00.000Z'),
      payload: [
        {
          type: 'text',
          text: JSON.stringify({ duty, scheduledAt: '2026-11-10T12:00:00.000Z' }),
        },
      ],
      targets: [resident],
      topicHint: duty,
    })
  })

  it('ignores occurrences for entries that no longer exist or are removed', async () => {
    const { host, getRegisteredSource } = makeHost()
    const deliver = vi.fn()
    const duties: Pick<DutyService, 'deliver'> = { deliver }

    registerDutySchedules(duties, host, {
      owner: 'duty-schedules',
      entries: () => [],
    })

    const source = getRegisteredSource()
    const occurrence: DutyDispatchOccurrence<TestRuleId> = {
      id: 'occ-orphan',
      ruleId: 'unknown-rule' as TestRuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z',
    }

    const controller = new AbortController()
    await source.dispatch(occurrence, controller.signal)

    expect(deliver).not.toHaveBeenCalled()
  })

  it('aborts dispatch when signal is already cancelled', async () => {
    const { host, getRegisteredSource } = makeHost()
    const deliver = vi.fn()
    const duties: Pick<DutyService, 'deliver'> = { deliver }

    registerDutySchedules(duties, host, {
      owner: 'duty-schedules',
      entries: () => [],
    })

    const source = getRegisteredSource()
    const occurrence: DutyDispatchOccurrence<TestRuleId> = {
      id: 'occ-abort',
      ruleId: 'any-rule' as TestRuleId,
      scheduledAt: '2026-11-10T12:00:00.000Z',
    }

    const controller = new AbortController()
    controller.abort(new Error('cancelled'))

    await expect(source.dispatch(occurrence, controller.signal)).rejects.toThrow('cancelled')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('validates timing configuration strictly', () => {
    const { host, getRegisteredSource } = makeHost()
    const duties: Pick<DutyService, 'deliver'> = { deliver: vi.fn() }

    const makeEntry = (config: Record<string, unknown>): DutyScheduleEntry => ({
      resident: ResidentId('alice'),
      duty: DutyId('d1'),
      index: 0,
      trigger: {
        kind: 'schedule',
        config,
      } as TriggerSpec,
    })

    // Neither cron nor everyMinutes
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({})],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger needs exactly one of cron or everyMinutes',
    )

    // Both cron and everyMinutes
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ cron: '0 0 * * *', timeZone: 'UTC', everyMinutes: 10 })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger needs exactly one of cron or everyMinutes',
    )

    // Invalid everyMinutes
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ everyMinutes: 0 })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger everyMinutes must be an integer of at least 1',
    )

    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ everyMinutes: '10' })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger everyMinutes must be an integer of at least 1',
    )

    // Invalid cron
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ cron: 123, timeZone: 'UTC' })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger cron must be a string',
    )

    // Missing timeZone for cron
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ cron: '0 0 * * *' })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger cron requires an explicit timeZone',
    )

    // Invalid jitterMinutes
    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ everyMinutes: 10, jitterMinutes: -1 })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger jitterMinutes must be an integer of at least 0',
    )

    registerDutySchedules(duties, host, {
      owner: 'test',
      entries: () => [makeEntry({ everyMinutes: 10, jitterMinutes: 1.5 })],
    })
    expect(() => getRegisteredSource().rules()).toThrow(
      'duty schedule trigger jitterMinutes must be an integer of at least 0',
    )
  })
})
