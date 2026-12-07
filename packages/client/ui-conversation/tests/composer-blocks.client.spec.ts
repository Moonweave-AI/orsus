import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { ComposerBlockRegistry } from '../src/client/input/blocks.ts'

const SESSION = 'blocked-session' as SessionId

describe('ComposerBlockRegistry', () => {
  it('keeps current and new composers blocked until the shared prerequisite returns', () => {
    const registry = new ComposerBlockRegistry()
    const existing = registry.storeFor(SESSION)
    const local = { reason: 'select a model first' }
    registry.set(SESSION, local)
    const release = registry.guard({ reason: 'sign in again' })
    const opened = registry.storeFor('opened-while-blocked' as SessionId)
    expect(existing.getSnapshot()?.reason).toBe('sign in again')
    expect(opened.getSnapshot()?.reason).toBe('sign in again')
    release()
    expect(existing.getSnapshot()).toBe(local)
    expect(opened.getSnapshot()).toBeUndefined()
  })

  it('republishes only when the copy changes', () => {
    const registry = new ComposerBlockRegistry()
    const listener = vi.fn()
    const store = registry.storeFor(SESSION)
    store.subscribe(listener)

    registry.set(SESSION, { reason: 'select a model first' })
    expect(store.getSnapshot()).toEqual({ reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    // Identical copy: no publication at all.
    registry.set(SESSION, { reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    registry.set(SESSION, undefined)
    expect(store.getSnapshot()).toBeUndefined()

    registry.forget(SESSION)
    expect(registry.storeFor(SESSION).getSnapshot()).toBeUndefined()
  })
})
