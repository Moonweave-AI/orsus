import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import {
  createDutySpaceEventSource,
  SPACE_CHANGE_REASONS,
  type SpaceChangedPayload,
  type SpaceEventHost,
  type SpaceMentionPayload,
} from '../src/sources/space-event.ts'
import type { TriggerEvent } from '../src/types.ts'

const START = new Date('2026-11-10T14:00:00.000Z')

function makeHost(): {
  host: SpaceEventHost
  fireChanged(payload: SpaceChangedPayload): void
  fireMentioned(payload: SpaceMentionPayload): void
  listenersCount(): { changed: number; mentioned: number }
} {
  const changedListeners = new Set<(p: SpaceChangedPayload) => void>()
  const mentionListeners = new Set<(p: SpaceMentionPayload) => void>()

  const host: SpaceEventHost = {
    on(name: string, listener: (payload: never) => void) {
      if (name === 'space/changed') {
        changedListeners.add(listener as (p: SpaceChangedPayload) => void)
        return () => {
          changedListeners.delete(listener as (p: SpaceChangedPayload) => void)
        }
      }
      mentionListeners.add(listener as (p: SpaceMentionPayload) => void)
      return () => {
        mentionListeners.delete(listener as (p: SpaceMentionPayload) => void)
      }
    },
  }

  return {
    host,
    fireChanged: (p) => { changedListeners.forEach((l) => { l(p) }) },
    fireMentioned: (p) => { mentionListeners.forEach((l) => { l(p) }) },
    listenersCount: () => ({
      changed: changedListeners.size,
      mentioned: mentionListeners.size,
    }),
  }
}

describe('duty space event source', () => {
  it('describes subscribed events and accepted reasons', () => {
    const clock = createFakeClock(START)
    const { host } = makeHost()

    const source = createDutySpaceEventSource(host, {
      clock,
      reasons: ['task-transition', 'page-created'],
      residentFor: () => undefined,
    })

    expect(source.kind).toBe('space-event')
    expect(source.describe()).toBe(
      'Space events: task-transition, page-created and resident mentions',
    )
  })

  it('routes configured space/changed events as untargeted internal trigger events', () => {
    const clock = createFakeClock(START)
    // oxlint-disable-next-line typescript/unbound-method -- The fixture members are closures that use no receiver.
    const { host, fireChanged } = makeHost()
    const emit = vi.fn()

    const source = createDutySpaceEventSource(host, {
      clock,
      reasons: ['task-transition', 'member'],
      residentFor: () => undefined,
    })

    const dispose = source.start(emit)

    // Unmatched reason should be ignored
    fireChanged({ spaceId: 'space-1', reason: 'property' })
    expect(emit).not.toHaveBeenCalled()

    // Matched reason should emit
    fireChanged({ spaceId: 'space-1', reason: 'task-transition' })
    expect(emit).toHaveBeenCalledOnce()

    const emitted = emit.mock.calls[0]?.[0] as TriggerEvent
    expect(emitted).toMatchObject({
      kind: 'space-event',
      origin: { source: 'space', ref: 'space-1' },
      trust: 'internal',
      dedupeKey: JSON.stringify(['changed', 'space-1', 'task-transition', 0]),
      occurredAt: START,
      topicHint: 'task-transition',
      payload: [
        {
          type: 'text',
          text: JSON.stringify({ spaceId: 'space-1', reason: 'task-transition' }),
        },
      ],
    })
    expect(emitted.targets).toBeUndefined()

    dispose()
  })

  it('targets space/comment-mentioned to the resident mapped from agentId', () => {
    const clock = createFakeClock(START)
    // oxlint-disable-next-line typescript/unbound-method -- The fixture members are closures that use no receiver.
    const { host, fireMentioned } = makeHost()
    const emit = vi.fn()

    const residentMap = new Map<string, ResidentId>([
      ['agent-alice', ResidentId('resident-alice')],
    ])

    const source = createDutySpaceEventSource(host, {
      clock,
      reasons: ['task-transition'],
      residentFor: agentId => residentMap.get(agentId),
    })

    const dispose = source.start(emit)

    // Mention for non-resident agent is ignored
    fireMentioned({
      comment: { id: 'c-1' },
      agent: { id: 'external-bot' },
      page: { id: 'p-1' },
    })
    expect(emit).not.toHaveBeenCalled()

    // Mention for resident agent emits targeted trigger
    fireMentioned({
      comment: { id: 'c-2' },
      agent: { id: 'agent-alice' },
      page: { id: 'p-2' },
    })
    expect(emit).toHaveBeenCalledOnce()

    const emitted = emit.mock.calls[0]?.[0] as TriggerEvent
    expect(emitted).toMatchObject({
      kind: 'space-event',
      origin: { source: 'space', ref: 'p-2' },
      trust: 'internal',
      dedupeKey: JSON.stringify(['mention', 'c-2', 'agent-alice']),
      occurredAt: START,
      targets: [ResidentId('resident-alice')],
      topicHint: 'comment-mentioned',
      payload: [
        {
          type: 'text',
          text: JSON.stringify({
            reason: 'comment-mentioned',
            commentId: 'c-2',
            pageId: 'p-2',
          }),
        },
      ],
    })

    dispose()
  })

  it('disposes both host event listeners on stop', () => {
    const clock = createFakeClock(START)
    // oxlint-disable-next-line typescript/unbound-method -- The fixture members are closures that use no receiver.
    const { host, listenersCount } = makeHost()

    const source = createDutySpaceEventSource(host, {
      clock,
      reasons: ['page-updated'],
      residentFor: () => undefined,
    })

    expect(listenersCount()).toEqual({ changed: 0, mentioned: 0 })

    const dispose = source.start(vi.fn())
    expect(listenersCount()).toEqual({ changed: 1, mentioned: 1 })

    dispose()
    expect(listenersCount()).toEqual({ changed: 0, mentioned: 0 })
  })

  it('keeps two changes of the same page and reason distinct for admission', () => {
    // oxlint-disable-next-line typescript/unbound-method -- The fixture members are closures that use no receiver.
    const { host, fireChanged } = makeHost()
    const emit = vi.fn()
    const source = createDutySpaceEventSource(host, {
      clock: createFakeClock(START),
      reasons: ['page-updated'],
      residentFor: () => undefined,
    })
    const dispose = source.start(emit)

    fireChanged({ spaceId: 'space-1', reason: 'page-updated' })
    fireChanged({ spaceId: 'space-1', reason: 'page-updated' })

    const keys = emit.mock.calls.map(([event]) => (event as TriggerEvent).dedupeKey)
    expect(keys).toEqual([
      JSON.stringify(['changed', 'space-1', 'page-updated', 0]),
      JSON.stringify(['changed', 'space-1', 'page-updated', 1]),
    ])
    dispose()
  })

  it('fails at construction on a reason Space never emits', () => {
    const { host } = makeHost()
    expect(() => createDutySpaceEventSource(host, {
      clock: createFakeClock(START),
      reasons: ['page-updated', 'page-published' as (typeof SPACE_CHANGE_REASONS)[number]],
      residentFor: () => undefined,
    })).toThrow('unknown space change reasons: page-published')
  })
})
