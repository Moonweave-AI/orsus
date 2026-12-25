/** One observable that moves with the active Session. */
import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { followSession } from '../src/client/follow-session.ts'

const A = 'a' as SessionId
const B = 'b' as SessionId

describe('followSession', () => {
  it('reads and follows the source of whichever Session is active', () => {
    const active = createSnapshotStore<SessionId | undefined>(undefined)
    const sources = { [A]: createSnapshotStore('one'), [B]: createSnapshotStore('two') }
    const followed = followSession(active, id => sources[id], 'none')
    const listener = vi.fn()
    const stop = followed.subscribe(listener)
    expect(followed.getSnapshot()).toBe('none')
    active.set(A)
    expect(followed.getSnapshot()).toBe('one')
    sources[A]!.set('one again')
    active.set(B)
    expect(followed.getSnapshot()).toBe('two')
    const calls = listener.mock.calls.length
    sources[A]!.set('ignored')
    expect(listener).toHaveBeenCalledTimes(calls)
    stop()
    sources[B]!.set('after stop')
    active.set(A)
    expect(listener).toHaveBeenCalledTimes(calls)
  })

  it('subscribes to a source that appears after the Session became active', () => {
    const active = createSnapshotStore<SessionId | undefined>(A)
    const bindings = createSnapshotStore(0)
    const later = createSnapshotStore('one')
    let bound = false
    const followed = followSession(active, () => bound ? later : undefined, 'none', bindings)
    const listener = vi.fn()
    const stop = followed.subscribe(listener)
    bound = true
    bindings.set(1)
    expect(followed.getSnapshot()).toBe('one')
    const calls = listener.mock.calls.length
    later.set('two')
    expect(listener.mock.calls.length).toBeGreaterThan(calls)
    stop()
  })
})
