import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SessionAgentNameSource } from '../src/client/contract/agent-names.ts'
import { SessionAgentNameRegistry } from '../src/client/input/agent-names.ts'

const SID = 's1' as SessionId

function source(name: string) {
  const listeners = new Set<() => void>()
  let current: string | undefined = name
  const value: SessionAgentNameSource = {
    nameOf: sessionId => sessionId === SID ? current : undefined,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return {
    value,
    listeners,
    rename: (next: string | undefined) => {
      current = next
      for (const listener of listeners) listener()
    },
  }
}

describe('SessionAgentNameRegistry', () => {
  it('has no name without a source, and only for Sessions the source knows', () => {
    const registry = new SessionAgentNameRegistry()
    expect(registry.observe(SID).getSnapshot()).toBeUndefined()
    registry.provide(source('Reviewer').value)
    expect(registry.observe(SID).getSnapshot()).toBe('Reviewer')
    expect(registry.observe('other' as SessionId).getSnapshot()).toBeUndefined()
  })

  it('lets the latest source win until it is disposed, then falls back', () => {
    const registry = new SessionAgentNameRegistry()
    const observed = registry.observe(SID)
    const first = source('First')
    const second = source('Second')
    const disposeFirst = registry.provide(first.value)
    const disposeSecond = registry.provide(second.value)
    expect(observed.getSnapshot()).toBe('Second')
    expect(first.listeners.size).toBe(0)

    disposeSecond()
    expect(observed.getSnapshot()).toBe('First')
    expect(second.listeners.size).toBe(0)
    // A repeated disposal does not remove another source.
    disposeSecond()
    expect(observed.getSnapshot()).toBe('First')

    disposeFirst()
    expect(observed.getSnapshot()).toBeUndefined()
    expect(first.listeners.size).toBe(0)
  })

  it('notifies listeners of source changes and name changes until they unsubscribe', () => {
    const registry = new SessionAgentNameRegistry()
    const listener = vi.fn()
    const off = registry.observe(SID).subscribe(listener)
    const active = source('Reviewer')
    const dispose = registry.provide(active.value)
    expect(listener).toHaveBeenCalledTimes(1)
    active.rename('Editor')
    expect(listener).toHaveBeenCalledTimes(2)
    dispose()
    expect(listener).toHaveBeenCalledTimes(3)
    off()
    registry.provide(source('Late').value)
    expect(listener).toHaveBeenCalledTimes(3)
  })
})
