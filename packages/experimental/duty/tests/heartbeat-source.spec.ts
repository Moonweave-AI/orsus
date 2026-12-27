import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import {
  createDutyHeartbeatSource,
  type AgendaItem,
  type AgendaProvider,
  type DutyHeartbeatOptions,
  type HeartbeatGateVerdict,
  type HeartbeatLedger,
} from '../src/sources/heartbeat.ts'
import type { TriggerEvent } from '../src/types.ts'

const START = new Date('2026-11-10T10:00:00.000Z')

describe('duty heartbeat source', () => {
  it('validates minutes and jitterMinutes parameters', () => {
    const clock = createFakeClock(START)
    const base: DutyHeartbeatOptions = {
      clock,
      residents: () => [ResidentId('resident-1')],
      providers: [],
      ledger: { recordNoop: vi.fn() },
      minutes: 30,
      jitterMinutes: 5,
      random: () => 0.5,
      onError: vi.fn(),
    }

    expect(() => createDutyHeartbeatSource({ ...base, minutes: 0 })).toThrow(
      'heartbeat minutes must be an integer of at least 1',
    )
    expect(() => createDutyHeartbeatSource({ ...base, minutes: 1.5 })).toThrow(
      'heartbeat minutes must be an integer of at least 1',
    )
    expect(() => createDutyHeartbeatSource({ ...base, jitterMinutes: -1 })).toThrow(
      'heartbeat jitterMinutes must be an integer below minutes',
    )
    expect(() => createDutyHeartbeatSource({ ...base, jitterMinutes: 30 })).toThrow(
      'heartbeat jitterMinutes must be an integer below minutes',
    )
    expect(() => createDutyHeartbeatSource({ ...base, jitterMinutes: 1.2 })).toThrow(
      'heartbeat jitterMinutes must be an integer below minutes',
    )
  })

  it('provides descriptive metadata and ignores sync before start', async () => {
    const clock = createFakeClock(START)
    const collect = vi.fn()
    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [ResidentId('resident-1')],
      providers: [{ name: 'test', collect }],
      ledger: { recordNoop: vi.fn() },
      minutes: 30,
      jitterMinutes: 5,
      random: () => 0.5,
      onError: vi.fn(),
    })

    expect(source.kind).toBe('heartbeat')
    expect(source.describe()).toBe('Heartbeat every 30 ± 5 minutes per resident')

    // Calling sync before start does nothing
    source.sync()
    await clock.advance(60 * 60 * 1000)
    expect(collect).not.toHaveBeenCalled()
  })

  it('records noop in ledger and skips model triage when agenda is empty', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('alice')
    const emit = vi.fn()
    const recordNoop = vi.fn<HeartbeatLedger['recordNoop']>(async () => {})
    const ledger: HeartbeatLedger = { recordNoop }

    const emptyProvider: AgendaProvider = {
      name: 'empty-test',
      collect: vi.fn(async () => []),
    }

    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [emptyProvider],
      ledger,
      minutes: 10,
      jitterMinutes: 2,
      random: () => 0.5, // (10 + (0.5 * 2 - 1) * 2) * 60_000 = 10 * 60_000 = 600_000 ms
      onError: vi.fn(),
    })

    const dispose = source.start(emit)

    // Advance to trigger time
    await clock.advance(10 * 60 * 1000)

    // oxlint-disable-next-line typescript/unbound-method -- The assertion inspects the spy and never calls it.
    expect(emptyProvider.collect).toHaveBeenCalledWith(resident, new Date('2026-11-10T10:10:00.000Z'))
    expect(recordNoop).toHaveBeenCalledOnce()
    expect(emit).not.toHaveBeenCalled()

    const [recordedResident, event] = recordNoop.mock.calls[0] ?? []
    expect(recordedResident).toBe(resident)
    expect(event).toMatchObject({
      id: `heartbeat:alice:${new Date('2026-11-10T10:10:00.000Z').getTime()}`,
      kind: 'heartbeat',
      origin: { source: 'heartbeat', ref: resident },
      trust: 'internal',
      dedupeKey: JSON.stringify([resident, new Date('2026-11-10T10:10:00.000Z').getTime()]),
      occurredAt: new Date('2026-11-10T10:10:00.000Z'),
      targets: [resident],
      payload: [{ type: 'text', text: JSON.stringify({ agenda: [] }) }],
    })

    dispose()
  })

  it('emits internal trigger event when agenda has items and re-arms next beat', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('bob')
    const emit = vi.fn()
    const ledger: HeartbeatLedger = { recordNoop: vi.fn(async () => {}) }

    const item: AgendaItem = {
      kind: 'commitment-overdue',
      summary: 'Review PR 123',
      ref: 'commitments/123',
      dueAt: '2026-11-10T09:30:00.000Z',
    }
    const provider: AgendaProvider = {
      name: 'commitments-provider',
      collect: vi.fn(async () => [item]),
    }

    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [provider],
      ledger,
      minutes: 15,
      jitterMinutes: 0,
      random: () => 0,
      onError: vi.fn(),
    })

    const dispose = source.start(emit)

    // First beat after 15m
    await clock.advance(15 * 60 * 1000)

    expect(emit).toHaveBeenCalledOnce()
    // oxlint-disable-next-line typescript/unbound-method -- The assertion inspects the spy and never calls it.
    expect(ledger.recordNoop).not.toHaveBeenCalled()

    const emittedEvent = emit.mock.calls[0]?.[0] as TriggerEvent
    expect(emittedEvent).toMatchObject({
      id: `heartbeat:bob:${new Date('2026-11-10T10:15:00.000Z').getTime()}`,
      kind: 'heartbeat',
      origin: { source: 'heartbeat', ref: resident },
      trust: 'internal',
      targets: [resident],
      payload: [{ type: 'text', text: JSON.stringify({ agenda: [item] }) }],
    })

    // Second beat fires 15m later because it re-arms
    await clock.advance(15 * 60 * 1000)
    expect(emit).toHaveBeenCalledTimes(2)

    dispose()
  })

  it('reports provider failures to onError and continues scheduling', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('charlie')
    const emit = vi.fn()
    const onError = vi.fn()
    const failure = new Error('database connection failed')

    const faultProvider: AgendaProvider = {
      name: 'faulty',
      collect: vi.fn(() => {
        throw failure
      }),
    }

    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [faultProvider],
      ledger: { recordNoop: vi.fn() },
      minutes: 10,
      jitterMinutes: 0,
      random: () => 0,
      onError,
    })

    const dispose = source.start(emit)

    await clock.advance(10 * 60 * 1000)

    expect(onError).toHaveBeenCalledWith(resident, failure)
    expect(emit).not.toHaveBeenCalled()

    // Verifies it re-armed despite the error
    await clock.advance(10 * 60 * 1000)
    expect(onError).toHaveBeenCalledTimes(2)

    dispose()
  })

  it('syncs dynamically when residents are added, and drops removed residents', async () => {
    const clock = createFakeClock(START)
    const activeResidents = [ResidentId('r1')]
    const emit = vi.fn()
    const provider: AgendaProvider = {
      name: 'test',
      collect: vi.fn(async () => [{ kind: 'task', summary: 'do work' }]),
    }

    const source = createDutyHeartbeatSource({
      clock,
      residents: () => activeResidents,
      providers: [provider],
      ledger: { recordNoop: vi.fn() },
      minutes: 20,
      jitterMinutes: 0,
      random: () => 0,
      onError: vi.fn(),
    })

    const dispose = source.start(emit)

    // Call sync without changes; doesn't create duplicate timers
    source.sync()

    // Dynamically add r2 and sync
    activeResidents.push(ResidentId('r2'))
    source.sync()

    // Remove r1 before advance
    activeResidents.shift() // activeResidents is now [r2]

    await clock.advance(20 * 60 * 1000)

    // Only r2 should have beaten, since r1 was removed
    expect(emit).toHaveBeenCalledOnce()
    expect((emit.mock.calls[0]?.[0] as { targets?: unknown } | undefined)?.targets).toEqual([ResidentId('r2')])

    dispose()
  })

  it('handles disposal while async provider collection is in flight', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('dave')
    const emit = vi.fn()
    let finishCollect!: () => void
    const slowProvider: AgendaProvider = {
      name: 'slow',
      collect: () =>
        new Promise<readonly AgendaItem[]>((resolve) => {
          finishCollect = () => { resolve([{ kind: 'item', summary: 'done' }]) }
        }),
    }

    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [slowProvider],
      ledger: { recordNoop: vi.fn() },
      minutes: 10,
      jitterMinutes: 0,
      random: () => 0,
      onError: vi.fn(),
    })

    const dispose = source.start(emit)

    const advancePromise = clock.advance(10 * 60 * 1000)
    // Now provider is in flight
    dispose()
    finishCollect()
    await advancePromise

    // Because it was disposed before provider finished, emitEvent is undefined -> returns early
    expect(emit).not.toHaveBeenCalled()
  })

  it('does not run two chains when restarted while a beat from the stopped run is in flight', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('erin')
    const emit = vi.fn()
    const finishers: (() => void)[] = []
    const provider: AgendaProvider = {
      name: 'slow',
      collect: () =>
        new Promise<readonly AgendaItem[]>((resolve) => {
          finishers.push(() => { resolve([{ kind: 'item', summary: 'work' }]) })
        }),
    }
    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [provider],
      ledger: { recordNoop: vi.fn() },
      minutes: 10,
      jitterMinutes: 0,
      random: () => 0,
      onError: vi.fn(),
    })

    const stopFirst = source.start(emit)
    const firstBeat = clock.advance(10 * 60 * 1000)
    stopFirst()
    const stopSecond = source.start(emit)
    finishers[0]?.()
    await firstBeat

    expect(emit).not.toHaveBeenCalled()
    const secondBeat = clock.advance(10 * 60 * 1000)
    finishers[1]?.()
    await secondBeat
    expect(emit).toHaveBeenCalledOnce()
    expect(finishers).toHaveLength(2)
    stopSecond()
  })

  it('keeps beating when the error sink throws', async () => {
    const clock = createFakeClock(START)
    const resident = ResidentId('frank')
    const collect = vi.fn(async () => {
      throw new Error('provider failed')
    })
    const onError = vi.fn(() => {
      throw new Error('sink failed')
    })
    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [resident],
      providers: [{ name: 'failing', collect }],
      ledger: { recordNoop: vi.fn() },
      minutes: 5,
      jitterMinutes: 0,
      random: () => 0,
      onError,
    })
    const dispose = source.start(vi.fn())

    await clock.advance(5 * 60 * 1000)
    await clock.advance(5 * 60 * 1000)

    expect(collect).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('keeps one chain per resident when sync runs during an in-flight beat', async () => {
    const clock = createFakeClock(START)
    const finishers: (() => void)[] = []
    const provider: AgendaProvider = {
      name: 'slow',
      collect: () =>
        new Promise<readonly AgendaItem[]>((resolve) => {
          finishers.push(() => { resolve([{ kind: 'item', summary: 'work' }]) })
        }),
    }
    const emit = vi.fn()
    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [ResidentId('gina')],
      providers: [provider],
      ledger: { recordNoop: vi.fn() },
      minutes: 10,
      jitterMinutes: 0,
      random: () => 0,
      onError: vi.fn(),
    })
    const dispose = source.start(emit)

    const firstBeat = clock.advance(10 * 60 * 1000)
    source.sync()
    finishers[0]?.()
    await firstBeat

    const secondBeat = clock.advance(10 * 60 * 1000)
    finishers[1]?.()
    await secondBeat
    expect(finishers).toHaveLength(2)
    expect(emit).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('arms again from the new cadence on restart', async () => {
    const clock = createFakeClock(START)
    let minutes = 1440
    const emit = vi.fn()
    const source = createDutyHeartbeatSource({
      clock,
      residents: () => [ResidentId('gina')],
      providers: [{ name: 'one', collect: () => [{ kind: 'task', summary: 'do it' }] }],
      ledger: { recordNoop: vi.fn() },
      minutes: 30,
      jitterMinutes: 0,
      cadence: () => ({ minutes, jitterMinutes: 0 }),
      random: () => 0.5,
      onError: vi.fn(),
    })
    const dispose = source.start(emit)
    minutes = 15
    source.restart(ResidentId('gina'))
    await clock.advance(15 * 60 * 1000)
    expect(emit).toHaveBeenCalledTimes(1)
    dispose()
  })

  describe('per-resident cadence, gate and payload', () => {
    const MINUTE = 60_000
    const providers: AgendaProvider[] = [{ name: 'one', collect: () => [{ kind: 'task', summary: 'do it' }] }]

    function build(overrides: Partial<DutyHeartbeatOptions>): DutyHeartbeatOptions {
      return {
        clock: createFakeClock(START),
        residents: () => [ResidentId('ann')],
        providers,
        ledger: { recordNoop: vi.fn() },
        minutes: 30,
        jitterMinutes: 0,
        random: () => 0.5,
        onError: vi.fn(),
        ...overrides,
      }
    }

    it('reads the cadence of each resident every time it arms and ends a chain that has none', async () => {
      const clock = createFakeClock(START)
      const cadences = new Map<string, { minutes: number; jitterMinutes: number } | undefined>([
        ['ann', { minutes: 10, jitterMinutes: 0 }], ['bo', { minutes: 20, jitterMinutes: 0 }], ['cy', undefined],
      ])
      const emit = vi.fn()
      const source = createDutyHeartbeatSource(build({
        clock,
        residents: () => [ResidentId('ann'), ResidentId('bo'), ResidentId('cy')],
        cadence: resident => cadences.get(resident),
      }))
      expect(source.describe()).toBe('Heartbeat every 30 ± 0 minutes per resident unless a resident sets its own cadence')
      const dispose = source.start(emit)
      await clock.advance(20 * MINUTE)
      expect(emit.mock.calls.map(call => (call[0] as TriggerEvent).targets)).toEqual([
        [ResidentId('ann')], [ResidentId('bo')], [ResidentId('ann')],
      ])
      cadences.set('ann', undefined)
      emit.mockClear()
      await clock.advance(60 * MINUTE)
      const residentsBeating = emit.mock.calls.map(call => (call[0] as TriggerEvent).targets?.[0])
      expect(residentsBeating.filter(resident => resident === ResidentId('ann'))).toHaveLength(1)
      expect(residentsBeating.filter(resident => resident === ResidentId('bo'))).toHaveLength(3)
      expect(residentsBeating).not.toContain(ResidentId('cy'))
      dispose()
    })

    it('reports an invalid cadence and does not arm that resident', async () => {
      const clock = createFakeClock(START)
      const onError = vi.fn()
      const emit = vi.fn()
      const thrown = new Error('lookup failed')
      let mode: 'invalid' | 'throws' = 'invalid'
      const source = createDutyHeartbeatSource(build({
        clock, onError,
        cadence: () => {
          if (mode === 'throws') throw thrown
          return { minutes: 5, jitterMinutes: 5 }
        },
      }))
      const dispose = source.start(emit)
      await clock.advance(60 * MINUTE)
      expect(onError).toHaveBeenCalledWith(ResidentId('ann'), expect.objectContaining({ message: 'heartbeat jitterMinutes must be an integer below minutes' }))
      mode = 'throws'
      source.sync()
      expect(onError).toHaveBeenLastCalledWith(ResidentId('ann'), thrown)
      expect(emit).not.toHaveBeenCalled()
      dispose()
    })

    it('skips a gated beat without an agenda or ledger entry and retries at the verdict or the regular interval', async () => {
      const clock = createFakeClock(START)
      const verdicts: HeartbeatGateVerdict[] = [{ run: false, retryInMinutes: 5 }, { run: false }, { run: true }]
      const gate = vi.fn(async (_resident: ResidentId, _now: Date) => verdicts.shift() ?? { run: true as const })
      const collect = vi.fn(() => [{ kind: 'task', summary: 'do it' }])
      const recordNoop = vi.fn()
      const emit = vi.fn()
      const source = createDutyHeartbeatSource(build({
        clock, gate, providers: [{ name: 'one', collect }], ledger: { recordNoop },
      }))
      const dispose = source.start(emit)
      await clock.advance(30 * MINUTE)
      expect(gate).toHaveBeenCalledTimes(1)
      await clock.advance(5 * MINUTE)
      expect(gate).toHaveBeenCalledTimes(2)
      expect(collect).not.toHaveBeenCalled()
      await clock.advance(29 * MINUTE)
      expect(gate).toHaveBeenCalledTimes(2)
      await clock.advance(MINUTE)
      expect(gate).toHaveBeenCalledTimes(3)
      expect(emit).toHaveBeenCalledOnce()
      expect(recordNoop).not.toHaveBeenCalled()
      expect(gate.mock.calls[0]?.[1]).toEqual(new Date(START.getTime() + 30 * MINUTE))
      dispose()
    })

    it('drops a gated beat whose chain stopped while the gate was pending', async () => {
      const clock = createFakeClock(START)
      let release!: (verdict: HeartbeatGateVerdict) => void
      const gate = vi.fn(() => new Promise<HeartbeatGateVerdict>((resolve) => { release = resolve }))
      const collect = vi.fn(() => [])
      const source = createDutyHeartbeatSource(build({ clock, gate, providers: [{ name: 'one', collect }] }))
      const dispose = source.start(vi.fn())
      const advancing = clock.advance(30 * MINUTE)
      dispose()
      release({ run: true })
      await advancing
      expect(collect).not.toHaveBeenCalled()
    })

    it('reports a gate failure and keeps the chain', async () => {
      const clock = createFakeClock(START)
      const onError = vi.fn()
      const failure = new Error('gate offline')
      const gate = vi.fn(() => { throw failure })
      const dispose = createDutyHeartbeatSource(build({ clock, gate, onError })).start(vi.fn())
      await clock.advance(60 * MINUTE)
      expect(onError).toHaveBeenCalledTimes(2)
      expect(onError).toHaveBeenCalledWith(ResidentId('ann'), failure)
      dispose()
    })

    it('composes the payload of a non-empty beat, leaves an empty one as JSON, and stamps the topic hint', async () => {
      const clock = createFakeClock(START)
      const emit = vi.fn()
      const recordNoop = vi.fn()
      let items: AgendaItem[] = [{ kind: 'task', summary: 'do it' }]
      const compose = vi.fn(async (resident: ResidentId, agenda: readonly AgendaItem[], now: Date) => [
        { type: 'text' as const, text: `${resident}:${agenda.length}:${now.toISOString()}` },
      ])
      const source = createDutyHeartbeatSource(build({
        clock, compose, topicHint: 'heartbeat', ledger: { recordNoop },
        providers: [{ name: 'one', collect: () => items }],
      }))
      const dispose = source.start(emit)
      await clock.advance(30 * MINUTE)
      expect(emit.mock.calls[0]?.[0]).toMatchObject({
        topicHint: 'heartbeat', payload: [{ type: 'text', text: 'ann:1:2026-11-10T10:30:00.000Z' }],
      })
      items = []
      await clock.advance(30 * MINUTE)
      expect(compose).toHaveBeenCalledOnce()
      expect(recordNoop.mock.calls[0]?.[1]).toMatchObject({ payload: [{ type: 'text', text: JSON.stringify({ agenda: [] }) }], topicHint: 'heartbeat' })
      dispose()
    })

    it('drops a composed beat whose chain stopped while the payload was rendered', async () => {
      const clock = createFakeClock(START)
      let release!: () => void
      const compose = vi.fn(() => new Promise<readonly { type: 'text'; text: string }[]>((resolve) => {
        release = () => { resolve([{ type: 'text', text: 'late' }]) }
      }))
      const emit = vi.fn()
      const dispose = createDutyHeartbeatSource(build({ clock, compose })).start(emit)
      const advancing = clock.advance(30 * MINUTE)
      await vi.waitFor(() => { expect(compose).toHaveBeenCalled() })
      dispose()
      release()
      await advancing
      expect(emit).not.toHaveBeenCalled()
    })
  })
})
