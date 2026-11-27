// @vitest-environment jsdom
/**
 * Which changes cancel a clicked approval, with the real pending-approval owner, Space member access, and local owner
 * binding. Only an identity change cancels; a permission refresh sends exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLocalOwnerSwitch, createSpaceMemberAccess } from '@moonweaveai/dsh-client-ui-space/src/client/member-access.ts'
import { createLocalOwnerBinding, type LocalOwnerRemote } from '@moonweaveai/dsh-experimental-space-peer-auth/src/client/local-owner.ts'
import { APPROVAL_SEND_DEADLINE_MS, APPROVAL_UNDO_MS, type PendingDecisionsOptions } from '../src/inbox/pending-decisions.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import { ok } from './support.client.ts'
import { VIEWER, disposeInboxOwners, inboxOwner } from './support-inbox.client.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  disposeInboxOwners()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Owner = { spaceId: string; principalId: string } | null
type Answer = { ok: true; value: { owner: Owner } } | { ok: false; error: { code: string; message: string } }
const ME: Owner = { spaceId: VIEWER.spaceId, principalId: VIEWER.principalId }
const answered = (owner: Owner): Promise<Answer> => Promise.resolve({ ok: true, value: { owner } })

function observable<T>(initial: T) {
  const listeners = new Set<() => void>()
  let value = initial
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: T) => {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** The parts of the Space screen store that member access reads. */
function fakeStore(actorId: string | null) {
  const initial: { spaceId: string | null; actorId: string | null; memberAccessVersion: number } =
    { spaceId: VIEWER.spaceId, actorId, memberAccessVersion: 0 }
  const screen = observable(initial)
  const member = { lease: actorId === null ? undefined : new AbortController(), pending: false }
  const store = {
    getSnapshot: () => screen.getSnapshot() as never,
    subscribe: screen.subscribe,
    memberPeerSignal: () => member.pending ? undefined : member.lease?.signal,
    memberPeerLeaseSignal: () => member.lease?.signal,
  }
  const change = (patch: Partial<ReturnType<typeof screen.getSnapshot>>): void => {
    screen.set({ ...screen.getSnapshot(), ...patch })
  }
  /** What `invalidateReferenceAccess` does for a permission reason: access is pending until a refresh succeeds. */
  const invalidate = (): void => {
    member.pending = true
    change({ memberAccessVersion: screen.getSnapshot().memberAccessVersion + 1 })
  }
  const refreshed = (): void => {
    member.pending = false
    change({})
  }
  return { store, member, change, invalidate, refreshed }
}

async function fixture(actorId: string | null) {
  const space = fakeStore(actorId)
  const generation = observable<number | undefined>(1)
  const availability = observable<'connected' | 'connecting' | undefined>('connected')
  const lifetime = new AbortController()
  let answer = (): Promise<Answer> => answered(ME)
  const remote: LocalOwnerRemote = { localOwner: () => answer() as ReturnType<LocalOwnerRemote['localOwner']> }
  let renew = (): void => {}
  const binding = createLocalOwnerBinding(generation, remote, lifetime.signal, (refresh) => {
    renew = refresh
    return () => {}
  }, availability)
  const holder = createLocalOwnerSwitch()
  const detach = holder.attach(binding)
  const access = createSpaceMemberAccess(space.store, holder)
  await vi.advanceTimersByTimeAsync(0)
  const decide = vi.fn<InboxPort['decide']>(request => Promise.resolve(ok({ settled: request.ids, failed: [] })))
  const decisions = inboxOwner({ list: vi.fn(), decide }, { memberAccess: access satisfies PendingDecisionsOptions['memberAccess'] })
  return {
    ...space, generation, availability, lifetime, access, decisions, decide, detach,
    /** A `member` or Space lifecycle event, answered by the next owner lookup. */
    renew: (next: () => Promise<Answer>) => {
      answer = next
      renew()
    },
    answerWith: (next: () => Promise<Answer>) => { answer = next },
    click: () => { decisions.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, 'Approve shell') },
    notices: () => decisions.getSnapshot().notices.map(notice => notice.kind),
  }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

for (const [mode, actorId] of [['local owner', null], ['signed-in member', VIEWER.principalId]] as const) {
  describe(`approval by a ${mode} across permission refreshes`, () => {
    it('is sent exactly once after unrelated page-updated and agent-session refreshes', async () => {
      const app = await fixture(actorId)
      app.click()
      for (let bump = 0; bump < 3; bump++) {
        app.invalidate()
        await vi.advanceTimersByTimeAsync(1000)
        app.refreshed()
      }
      await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS)
      expect(app.decide).toHaveBeenCalledExactlyOnceWith(
        { ids: ['a1'], decision: 'approved', viewer: VIEWER }, expect.any(AbortSignal))
      expect(app.notices()).toEqual(['approved'])
      app.access.dispose()
    })

    it('is accepted when clicked while a refresh is pending', async () => {
      const app = await fixture(actorId)
      app.invalidate()
      app.click()
      await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS)
      expect(app.decide).toHaveBeenCalledOnce()
      app.access.dispose()
    })
  })
}

it('keeps the local owner approval through a renewal that finds the same owner, even while it is unanswered', async () => {
  const app = await fixture(null)
  const lease = app.access.getSnapshot().signal
  const lookup = Promise.withResolvers<Answer>()
  app.click()
  app.renew(() => lookup.promise)
  expect(lease?.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  lookup.resolve({ ok: true, value: { owner: ME } })
  await vi.advanceTimersByTimeAsync(APPROVAL_UNDO_MS)
  expect(app.decide).toHaveBeenCalledOnce()
  app.access.dispose()
})

const SHARED: readonly [string, (app: Fixture) => void][] = [
  ['another Space', (app) => { app.change({ spaceId: 'space-2' }) }],
  ['no Space', (app) => { app.change({ spaceId: null }) }],
  ['another actor', (app) => { app.change({ actorId: 'member-other' }) }],
  ['disposal of the member access', (app) => { app.access.dispose() }],
]

const LOCAL: readonly [string, (app: Fixture) => void][] = [
  ...SHARED,
  ['a renewal that finds another principal', (app) => { app.renew(() => answered({ ...ME, principalId: 'member-other' })) }],
  ['a renewal that finds another Space', (app) => { app.renew(() => answered({ ...ME, spaceId: 'space-2' })) }],
  ['a renewal that finds no owner', (app) => { app.renew(() => answered(null)) }],
  ['a refused renewal', (app) => {
    app.renew(() => Promise.resolve({ ok: false, error: { code: 'gateway/internal', message: 'refused' } }))
  }],
  ['a failed renewal', (app) => { app.renew(() => Promise.reject(new Error('offline'))) }],
  ['a lost connection generation', (app) => { app.generation.set(undefined) }],
  ['a replaced connection generation with the same owner', (app) => { app.generation.set(2) }],
  ['lost availability', (app) => { app.availability.set(undefined) }],
  ['a reconnection check that finds no owner', (app) => {
    app.answerWith(() => answered(null))
    app.generation.set(undefined)
    app.availability.set('connecting')
  }],
  ['disposal of the owner binding', (app) => { app.lifetime.abort() }],
  ['detaching the owner binding', (app) => { app.detach() }],
]

const MEMBER: readonly [string, (app: Fixture) => void][] = [
  ...SHARED,
  ['sign-out', (app) => {
    app.member.lease = undefined
    app.change({ actorId: null })
  }],
  ['an ended lease', (app) => { app.member.lease?.abort() }],
  ['a replaced lease for the same member', (app) => {
    app.member.lease = new AbortController()
    app.change({})
  }],
  ['sign-out during a pending refresh', (app) => {
    app.invalidate()
    app.member.lease = undefined
    app.change({ actorId: null })
  }],
]

for (const [mode, actorId, cases] of [['local owner', null, LOCAL], ['signed-in member', VIEWER.principalId, MEMBER]] as const) {
  describe(`approval by a ${mode} across identity changes`, () => {
    it.each(cases)('sends nothing after %s', async (_name, change) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const app = await fixture(actorId)
      app.click()
      change(app)
      await vi.advanceTimersByTimeAsync(APPROVAL_SEND_DEADLINE_MS)
      expect(app.decide).not.toHaveBeenCalled()
      expect(app.notices()).toEqual(['not-sent'])
      app.access.dispose()
    })
  })
}

it('sends nothing when no identity is available at the click', async () => {
  const app = await fixture(null)
  app.generation.set(undefined)
  app.click()
  await vi.advanceTimersByTimeAsync(APPROVAL_SEND_DEADLINE_MS)
  expect(app.decide).not.toHaveBeenCalled()
  expect(app.notices()).toEqual(['not-sent'])
  app.access.dispose()
})
