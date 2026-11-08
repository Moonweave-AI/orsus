import { describe, expect, it } from 'vitest'
import { createFakeClock, createFakeTriggerSource, PLANNED_TRIGGER_KINDS } from '../src/index.ts'
import type { ResidentId, TriggerEvent } from '../src/index.ts'

describe('createFakeTriggerSource', () => {
  it('exposes the planned kinds and describes itself', () => {
    expect(PLANNED_TRIGGER_KINDS).toEqual(['schedule', 'signal', 'webhook', 'space-event', 'bus-message', 'heartbeat'])
    expect(createFakeTriggerSource('webhook').describe()).toBe('fake webhook trigger source')
    expect(createFakeTriggerSource('webhook', { description: 'inbound hook' }).describe()).toBe('inbound hook')
    expect(createFakeTriggerSource('custom-kind').kind).toBe('custom-kind')
  })

  it('delivers emitted events to every started subscription in start order and records them', () => {
    const source = createFakeTriggerSource('signal')
    const seen: string[] = []
    source.start(event => seen.push(`one:${event.id}`))
    source.start(event => seen.push(`two:${event.id}`))
    const event = source.event()

    source.emit(event)

    expect(seen).toEqual(['one:signal-1', 'two:signal-1'])
    expect(source.emitted).toEqual([event])
    expect(source.listenerCount).toBe(2)
  })

  it('stops delivering after a subscription stops, and stopping twice is harmless', () => {
    const source = createFakeTriggerSource('signal')
    const kept: TriggerEvent[] = []
    const dropped: TriggerEvent[] = []
    source.start(event => kept.push(event))
    const stop = source.start(event => dropped.push(event))
    source.emit(source.event())
    stop()
    stop()
    source.emit(source.event())

    expect(kept).toHaveLength(2)
    expect(dropped).toHaveLength(1)
    expect(source.listenerCount).toBe(1)
  })

  it('keeps two subscriptions that share one emit function independent', () => {
    const source = createFakeTriggerSource('signal')
    const seen: string[] = []
    const emit = (event: TriggerEvent): void => { seen.push(event.id) }
    const stopFirst = source.start(emit)
    source.start(emit)
    stopFirst()
    stopFirst()
    source.emit(source.event())

    expect(seen).toEqual(['signal-1'])
  })

  it('fails loud when emitting without a started subscription', () => {
    const source = createFakeTriggerSource('signal')
    const event = source.event()

    expect(() => { source.emit(event) }).toThrow(/no started subscription/)
    expect(() => { source.emit(event) }).toThrow(expect.objectContaining({ name: 'FakeTriggerSourceError', code: 'not-started' }))
    source.start(() => {})()
    expect(() => { source.emit(event) }).toThrow(/no started subscription/)
    expect(source.emitted).toEqual([])
  })

  it('rejects an event of another kind', () => {
    const source = createFakeTriggerSource('signal')
    source.start(() => {})

    expect(() => { source.emit({ ...source.event(), kind: 'webhook' }) })
      .toThrow(expect.objectContaining({ code: 'kind-mismatch' }))
    expect(source.emitted).toEqual([])
  })

  it('propagates a listener failure to the emitter and skips later listeners', () => {
    const source = createFakeTriggerSource('signal')
    const later: string[] = []
    source.start(() => { throw new Error('listener failed') })
    source.start(event => later.push(event.id))

    expect(() => { source.emit(source.event()) }).toThrow('listener failed')
    expect(later).toEqual([])
  })

  it('builds deterministic events and applies overrides', () => {
    const clock = createFakeClock(new Date('2026-11-08T09:00:00.000Z'))
    const source = createFakeTriggerSource('bus-message', { clock })
    const target = 'resident-1' as ResidentId

    const first = source.event()
    const second = source.event({ trust: 'untrusted', targets: [target], topicHint: 'budget', dedupeKey: 'same' })

    expect(first).toEqual({
      id: 'bus-message-1',
      kind: 'bus-message',
      origin: { source: 'fake-bus-message' },
      trust: 'internal',
      dedupeKey: 'bus-message-1',
      occurredAt: new Date('2026-11-08T09:00:00.000Z'),
      payload: [{ type: 'text', text: 'fake bus-message event 1' }],
    })
    expect(second).toMatchObject({ id: 'bus-message-2', trust: 'untrusted', targets: [target], topicHint: 'budget', dedupeKey: 'same' })
    expect(createFakeTriggerSource('heartbeat').event().occurredAt).toEqual(new Date(0))
  })
})
