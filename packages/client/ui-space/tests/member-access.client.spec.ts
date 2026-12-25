import { describe, expect, it, vi } from 'vitest'
import { createLocalOwnerSwitch, createSpaceMemberAccess } from '../src/client/member-access.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'
import type { SpaceLocalOwnerBinding } from '../src/client/member-peer.ts'

function fakeStore() {
  const listeners = new Set<() => void>()
  const state = {
    version: 0, spaceId: 'space-1' as string | null, status: 'ready', explicit: false, member: undefined as AbortSignal | undefined,
  }
  return {
    state,
    store: {
      getSnapshot: () => ({
        memberAccessVersion: state.version, spaceId: state.spaceId, status: state.status, actorId: state.explicit ? 'member' : null,
      }) as never,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      memberPeerSignal: () => state.member,
      memberPeerLeaseSignal: () => state.member,
    },
    notify: () => { for (const listener of [...listeners]) listener() },
    listeners,
  }
}

function fakeOwner(initial?: AbortSignal) {
  const listeners = new Set<() => void>()
  const state = { signal: initial }
  const binding: SpaceLocalOwnerBinding = {
    getSnapshot: spaceId => spaceId === 'space-1' ? state.signal : undefined,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  return { binding, state, notify: () => { for (const listener of [...listeners]) listener() }, listeners }
}

describe('member access with a local owner binding', () => {
  it('stays signed out without a member or a local owner', () => {
    const { store } = fakeStore()
    const access = createSpaceMemberAccess(store, createLocalOwnerSwitch())
    expect(access.getSnapshot()).toEqual({ signal: undefined, revision: 0, spaceId: 'space-1', unbound: false })
    access.dispose()
  })

  it('follows only the member lease when no local owner source exists', () => {
    const fixture = fakeStore()
    const access = createSpaceMemberAccess(fixture.store)
    fixture.state.explicit = true
    fixture.state.member = new AbortController().signal
    fixture.notify()
    expect(access.getSnapshot().signal?.aborted).toBe(false)
    access.dispose()
    expect(fixture.listeners.size).toBe(0)
  })

  it('grants access from the local owner lease and withdraws it when the lease ends', () => {
    const { store } = fakeStore()
    const lease = new AbortController()
    const owner = fakeOwner(lease.signal)
    const access = createSpaceMemberAccess(store, owner.binding)
    const first = access.getSnapshot()
    expect(first.signal?.aborted).toBe(false)
    const listener = vi.fn()
    access.subscribe(listener)
    owner.state.signal = undefined
    owner.notify()
    expect(first.signal?.aborted).toBe(true)
    expect(access.getSnapshot()).toEqual({ signal: undefined, revision: 1, spaceId: 'space-1', unbound: false })
    expect(listener).toHaveBeenCalledOnce()
    const next = new AbortController()
    owner.state.signal = next.signal
    owner.notify()
    expect(access.getSnapshot().signal?.aborted).toBe(false)
    next.abort()
    expect(access.getSnapshot().signal?.aborted).toBe(true)
    access.dispose()
  })

  it('renews the access of a local owner on a permission change without replacing what is on screen', () => {
    const fixture = fakeStore()
    const owner = fakeOwner(new AbortController().signal)
    let bound: object | undefined = {}
    const access = createSpaceMemberAccess(fixture.store, { ...owner.binding, getPresentation: () => bound })
    const first = access.getSnapshot()
    fixture.state.version += 1
    fixture.notify()
    expect(first.signal?.aborted).toBe(true)
    expect(access.getSnapshot().signal?.aborted).toBe(false)
    expect(access.getSnapshot().presentationRevision).toBe(first.presentationRevision)
    bound = {}
    owner.notify()
    const rebound = access.getSnapshot().presentationRevision
    expect(rebound).not.toBe(first.presentationRevision)
    fixture.state.spaceId = 'space-2'
    fixture.notify()
    expect(access.getSnapshot().presentationRevision).not.toBe(rebound)
    access.dispose()
  })

  it('reports that the Host binds no owner, except while a member is signed in', () => {
    const fixture = fakeStore()
    const owner = fakeOwner()
    let unbound = false
    const access = createSpaceMemberAccess(fixture.store, { ...owner.binding, isUnbound: () => unbound })
    const listener = vi.fn()
    access.subscribe(listener)
    owner.notify()
    expect(listener).not.toHaveBeenCalled()
    unbound = true
    owner.notify()
    expect(listener).toHaveBeenCalledOnce()
    expect(access.getSnapshot().unbound).toBe(true)
    fixture.state.explicit = true
    fixture.notify()
    expect(access.getSnapshot().unbound).toBe(false)
    access.dispose()
  })

  it('treats an already aborted local owner lease as signed out', () => {
    const { store } = fakeStore()
    const lease = new AbortController()
    lease.abort()
    const access = createSpaceMemberAccess(store, fakeOwner(lease.signal).binding)
    expect(access.getSnapshot().signal).toBeUndefined()
    access.dispose()
  })

  it('prefers an explicit member sign-in and returns to the local owner after sign-out', () => {
    const fixture = fakeStore()
    const owner = fakeOwner(new AbortController().signal)
    const access = createSpaceMemberAccess(fixture.store, owner.binding)
    const asOwner = access.getSnapshot()
    const member = new AbortController()
    fixture.state.explicit = true
    fixture.state.member = member.signal
    fixture.notify()
    const asMember = access.getSnapshot()
    expect(asOwner.signal?.aborted).toBe(true)
    expect(asMember.signal).not.toBe(asOwner.signal)
    expect(asMember.revision).toBe(asOwner.revision + 1)
    owner.state.signal = new AbortController().signal
    owner.notify()
    expect(access.getSnapshot()).toBe(asMember)
    fixture.state.explicit = false
    fixture.state.member = undefined
    fixture.notify()
    expect(asMember.signal?.aborted).toBe(true)
    expect(access.getSnapshot().signal?.aborted).toBe(false)
    expect(access.getSnapshot().revision).toBe(asMember.revision + 1)
    access.dispose()
  })


  it('aborts the old owner projection on a Space switch and waits for the new Space member', () => {
    const fixture = fakeStore()
    const owner = fakeOwner(new AbortController().signal)
    const access = createSpaceMemberAccess(fixture.store, owner.binding)
    const first = access.getSnapshot()
    expect(first.signal?.aborted).toBe(false)
    fixture.state.spaceId = 'space-2'
    fixture.notify()
    expect(first.signal?.aborted).toBe(true)
    expect(access.getSnapshot()).toEqual({ signal: undefined, revision: first.revision + 1, spaceId: 'space-2', unbound: false })
    fixture.state.spaceId = 'space-3'
    fixture.notify()
    expect(access.getSnapshot()).toEqual({ signal: undefined, revision: first.revision + 2, spaceId: 'space-3', unbound: false })
    fixture.state.explicit = true
    fixture.state.member = new AbortController().signal
    fixture.notify()
    const explicit = access.getSnapshot()
    expect(explicit.signal?.aborted).toBe(false)
    fixture.state.explicit = false
    fixture.state.member = undefined
    fixture.state.spaceId = 'space-1'
    fixture.notify()
    expect(explicit.signal?.aborted).toBe(true)
    expect(access.getSnapshot().signal?.aborted).toBe(false)
    access.dispose()
  })

  it('does not project local owner access while an explicit member is waiting for their lease', () => {
    const fixture = fakeStore()
    const access = createSpaceMemberAccess(fixture.store, fakeOwner(new AbortController().signal).binding)
    const owner = access.getSnapshot()
    fixture.state.explicit = true
    fixture.notify()
    expect(owner.signal?.aborted).toBe(true)
    expect(access.getSnapshot().signal).toBeUndefined()
    access.dispose()
  })

  it('ignores a store notification that changes neither lease nor permission version', () => {
    const fixture = fakeStore()
    const access = createSpaceMemberAccess(fixture.store, fakeOwner(new AbortController().signal).binding)
    const before = access.getSnapshot()
    fixture.notify()
    expect(access.getSnapshot()).toBe(before)
    fixture.state.version += 1
    fixture.notify()
    expect(before.signal?.aborted).toBe(true)
    expect(access.getSnapshot().revision).toBe(before.revision + 1)
    access.dispose()
  })

  it('stops observing both sources after disposal', () => {
    const fixture = fakeStore()
    const owner = fakeOwner(new AbortController().signal)
    const access = createSpaceMemberAccess(fixture.store, owner.binding)
    const live = access.getSnapshot()
    access.dispose()
    expect(fixture.listeners.size).toBe(0)
    expect(owner.listeners.size).toBe(0)
    expect(live.signal?.aborted).toBe(true)
    expect(access.getSnapshot().signal).toBeUndefined()
  })
})

describe('pending member access', () => {
  it('marks access pending until the binding answers, then drops the key and notifies', () => {
    const { store } = fakeStore()
    const owner = fakeOwner()
    let looking = true
    const access = createSpaceMemberAccess(store, { ...owner.binding, isPending: () => looking })
    expect(access.getSnapshot().pending).toBe(true)
    const listener = vi.fn()
    access.subscribe(listener)
    looking = false
    owner.notify()
    expect(listener).toHaveBeenCalledOnce()
    expect(access.getSnapshot()).not.toHaveProperty('pending')
    looking = true
    owner.notify()
    expect(listener).toHaveBeenCalledTimes(2)
    expect(access.getSnapshot().pending).toBe(true)
    access.dispose()
  })

  it('is not pending while a member is signed in, a lease is live, or the Host binds no owner', () => {
    const fixture = fakeStore()
    const owner = fakeOwner()
    let unbound = false
    const access = createSpaceMemberAccess(fixture.store, { ...owner.binding, isPending: () => true, isUnbound: () => unbound })
    fixture.state.explicit = true
    fixture.notify()
    expect(access.getSnapshot()).not.toHaveProperty('pending')
    fixture.state.explicit = false
    owner.state.signal = new AbortController().signal
    fixture.notify()
    expect(access.getSnapshot()).not.toHaveProperty('pending')
    owner.state.signal = undefined
    unbound = true
    owner.notify()
    expect(access.getSnapshot()).not.toHaveProperty('pending')
    access.dispose()
  })

  it('is pending while the first Space list loads', () => {
    const fixture = fakeStore()
    fixture.state.spaceId = null
    fixture.state.status = 'loading'
    const access = createSpaceMemberAccess(fixture.store)
    expect(access.getSnapshot().pending).toBe(true)
    fixture.state.status = 'ready'
    fixture.notify()
    expect(access.getSnapshot()).not.toHaveProperty('pending')
    access.dispose()
  })

  it('forwards the attached binding through the switch and is not pending without one', () => {
    const holder = createLocalOwnerSwitch()
    expect(holder.isPending?.()).toBe(false)
    const detach = holder.attach({ ...fakeOwner().binding, isPending: () => true })
    expect(holder.isPending?.()).toBe(true)
    detach()
    expect(holder.isPending?.()).toBe(false)
    holder.attach(fakeOwner().binding)
    expect(holder.isPending?.()).toBe(false)
  })
})

describe('local owner switch', () => {
  it('follows the attached binding and reports signed out after it detaches', () => {
    const owner = fakeOwner(new AbortController().signal)
    const holder = createLocalOwnerSwitch()
    const listener = vi.fn()
    holder.subscribe(listener)
    expect(holder.getSnapshot('space-1')).toBeUndefined()
    const detach = holder.attach(owner.binding)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(holder.getSnapshot('space-1')).toBe(owner.state.signal)
    owner.notify()
    expect(listener).toHaveBeenCalledTimes(2)
    detach()
    expect(listener).toHaveBeenCalledTimes(3)
    expect(holder.getSnapshot('space-1')).toBeUndefined()
    expect(owner.listeners.size).toBe(0)
    owner.notify()
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('keeps a newer binding when an older one detaches late and unsubscribes listeners', () => {
    const first = fakeOwner(new AbortController().signal)
    const second = fakeOwner(new AbortController().signal)
    const holder = createLocalOwnerSwitch()
    const listener = vi.fn()
    const stop = holder.subscribe(listener)
    const detachFirst = holder.attach(first.binding)
    holder.attach(second.binding)
    detachFirst()
    expect(holder.getSnapshot('space-1')).toBe(second.state.signal)
    stop()
    second.notify()
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

describe('member identity over the real screen store', () => {
  it('keeps the member access of a page update that left permissions unchanged', async () => {
    const lease = new AbortController()
    const host = await api()
    try {
      const store = new SpaceScreenStore(host.api, {
        binding: () => ({ bind: async () => ({ signal: lease.signal, search: async () => new Set<string>() }) }),
        bindingFailureMessage: () => 'unavailable',
      })
      await store.createSpace('Renames')
      await host.space.inviteMember(store.getSnapshot().spaceId!, null, 'Editor', 'admin', 'fixture-password')
      await store.refresh()
      const access = createSpaceMemberAccess(store)
      expect(await store.login('Editor', 'fixture-password')).toBe(true)
      const before = access.getSnapshot()
      const references = store.getSnapshot().referenceAccessVersion
      store.invalidateReferenceAccess('page-updated', true)
      expect(access.getSnapshot()).toBe(before)
      expect(before.signal?.aborted).toBe(false)
      expect(store.getSnapshot().referenceAccessVersion).toBe(references + 1)
      access.dispose()
    } finally { await host.dispose() }
  })

  it('survives page-updated and agent-session refreshes and ends at sign-out', async () => {
    const host = await api()
    try {
      const lease = new AbortController()
      const store = new SpaceScreenStore(host.api, {
        binding: () => ({ bind: async () => ({ signal: lease.signal, search: async () => new Set<string>() }) }),
        bindingFailureMessage: () => 'unavailable',
      })
      await store.createSpace('Identity')
      await host.space.inviteMember(store.getSnapshot().spaceId!, null, 'Editor', 'admin', 'fixture-password')
      await store.refresh()
      const access = createSpaceMemberAccess(store)
      expect(await store.login('Editor', 'fixture-password')).toBe(true)
      const identity = access.getIdentity?.()
      expect(identity?.aborted).toBe(false)
      for (const reason of ['page-updated', 'agent-session']) {
        const protectedAccess = access.getSnapshot().signal
        store.invalidateReferenceAccess(reason)
        expect(protectedAccess?.aborted).toBe(true)
        expect(access.getSnapshot().signal).toBeUndefined()
        expect(access.getIdentity?.()).toBe(identity)
        await store.refresh()
        expect(access.getSnapshot().signal?.aborted).toBe(false)
        expect(access.getIdentity?.()).toBe(identity)
      }
      store.signOut()
      expect(identity?.aborted).toBe(true)
      expect(access.getIdentity?.()).toBeUndefined()
      access.dispose()
    } finally { await host.dispose() }
  })
})

describe('local owner switch identity', () => {
  it('reads the identity from the binding, falling back to its snapshot when the binding has none', () => {
    const holder = createLocalOwnerSwitch()
    const signal = new AbortController().signal
    const identity = new AbortController().signal
    const detach = holder.attach({ ...fakeOwner(signal).binding, getIdentity: () => identity })
    expect(holder.getIdentity?.('space-1')).toBe(identity)
    detach()
    holder.attach(fakeOwner(signal).binding)
    expect(holder.getIdentity?.('space-1')).toBe(signal)
  })
})
