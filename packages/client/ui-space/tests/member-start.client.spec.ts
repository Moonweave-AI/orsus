/** The member sign-in opens at the start, once per Space, and closes when the Space opens. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchMemberStart } from '../src/client/member-start.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

type Store = Parameters<typeof watchMemberStart>[0]
type Screen = ReturnType<Store['getSnapshot']>

const credentialed = {
  members: [{ principalId: 'ada', status: 'active' }, { principalId: 'gone', status: 'removed' }],
  credentials: [{ principalId: 'ada' }],
}

function scripted(initial: object, owner = { attached: true, unbound: false, pending: false }) {
  let screen = { spaceId: 'one', actorId: null, snapshot: null, ...initial } as Screen
  const listeners = new Set<() => void>()
  const show = vi.fn()
  const start = watchMemberStart({
    getSnapshot: () => screen,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }, { isAttached: () => owner.attached, isUnbound: () => owner.unbound, isPending: () => owner.pending }, show)
  const publish = (change: object = {}): void => {
    screen = { ...screen, signInNeeded: false, ...change }
    for (const listener of [...listeners]) listener()
  }
  return { owner, publish, show, start, listeners }
}

it('asks a refused browser once per Space, again after a retry, and closes when the Space opens', () => {
  const { publish, show, start, listeners } = scripted({ signInNeeded: true })
  expect(show.mock.calls).toEqual([[true]])
  publish({ signInNeeded: true })
  publish({ status: 'loading' })
  expect(show).toHaveBeenCalledTimes(1)
  publish({ signInNeeded: true, spaceId: 'two' })
  expect(show).toHaveBeenCalledTimes(2)
  start.again()
  expect(show).toHaveBeenCalledTimes(3)
  publish({ actorId: 'ada', snapshot: credentialed })
  expect(show).toHaveBeenLastCalledWith(false)
  publish()
  expect(show).toHaveBeenCalledTimes(4)
  // The member's sign-in ended.
  publish({ signInNeeded: true, actorId: null, snapshot: null })
  expect(show).toHaveBeenLastCalledWith(true)
  start.dispose()
  expect(listeners.size).toBe(0)
})

it('asks a local window only when the Host stays without an owner and a member can sign in', () => {
  const { owner, publish, show, start } = scripted({ snapshot: credentialed })
  vi.advanceTimersByTime(5000)
  expect(show).not.toHaveBeenCalled()
  // Provisioning binds the owner before the wait ends.
  owner.unbound = true
  publish()
  vi.advanceTimersByTime(1000)
  owner.unbound = false
  publish()
  vi.advanceTimersByTime(5000)
  expect(show).not.toHaveBeenCalled()
  owner.unbound = true
  publish()
  publish()
  vi.advanceTimersByTime(1500)
  expect(show.mock.calls).toEqual([[true]])
  owner.pending = true
  publish()
  expect(show).toHaveBeenCalledTimes(1)
  owner.pending = false
  publish({ actorId: 'ada' })
  expect(show).toHaveBeenLastCalledWith(false)
  publish({ actorId: null })
  start.dispose()
  vi.advanceTimersByTime(5000)
  expect(show).toHaveBeenCalledTimes(2)
})

it('stays silent where nobody can sign in', () => {
  const { show, publish } = scripted({ snapshot: { members: credentialed.members, credentials: [{ principalId: 'gone' }] } },
    { attached: true, unbound: true, pending: false })
  vi.advanceTimersByTime(5000)
  publish({ snapshot: credentialed })
  vi.advanceTimersByTime(1000)
  publish({ snapshot: { members: [], credentials: [] } })
  vi.advanceTimersByTime(5000)
  expect(show).not.toHaveBeenCalled()
})
