/** A global search projection follows the same Space member and page access as the Store. */
import { expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { createSpaceMemberAccess } from '../src/client/member-access.ts'
import { createSpacePaletteSearch } from '../src/client/palette-search.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

it('withdraws results and old navigation when a signed-in member loses access', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Search')
  const shared = await host.space.createPage({ spaceId: space.id, title: 'Shared project', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const privatePage = await host.space.createPage({ spaceId: space.id, title: 'Private project', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.updatePage(privatePage.page.id, { aclMode: 'restrict' })
  const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'palette-fixture-password')
  const bodySearch = vi.fn(host.api.search)
  const store = new SpaceScreenStore({ ...host.api, search: bodySearch })
  const openPage = vi.fn()
  const { source, dispose } = createSpacePaletteSearch(store, openPage)
  onTestFinished(dispose)
  expect(source.pages()).toEqual([])
  await store.refresh()
  const ownerRow = source.pages().find(page => page.key === `space:${privatePage.page.id}`)
  expect(ownerRow?.title).toBe('Private project')
  await store.login('Reader', 'palette-fixture-password')
  expect(store.getSnapshot()).toMatchObject({ actorId: member.principalId, status: 'ready' })
  expect(store.getSnapshot().snapshot?.members).toEqual(expect.arrayContaining([
    expect.objectContaining({ principalId: member.principalId, spaceId: space.id, status: 'active' }),
  ]))
  expect(source.pages().map(page => page.key)).toContain(`space:${shared.page.id}`)
  expect(source.pages().map(page => page.key)).not.toContain(`space:${privatePage.page.id}`)
  expect(ownerRow?.open()).toBe(false)
  const memberRow = source.pages().find(page => page.key === `space:${shared.page.id}`)
  expect(memberRow?.open()).toBe(true)
  expect(openPage).toHaveBeenCalledOnce()
  expect(openPage).toHaveBeenCalledWith(shared.page.id)
  const changed = vi.fn()
  const unsubscribe = source.subscribe(changed)
  store.navigate('page')
  expect(changed).not.toHaveBeenCalled()
  await host.space.removeMember(space.id, 'owner', member.principalId)
  store.invalidateReferenceAccess('member')
  expect(source.pages()).toEqual([])
  expect(memberRow?.open()).toBe(false)
  expect(changed).toHaveBeenCalledOnce()
  await store.refresh()
  expect(source.pages()).toEqual([])
  unsubscribe()
  expect(bodySearch).not.toHaveBeenCalled()
})

it('rejects a projection for a different Space or an identity without an active human membership', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Search')
  const otherSpace = await host.space.createSpace('Other')
  await host.space.createPage({ spaceId: space.id, title: 'Shared project', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'palette-fixture-password')
  const store = new SpaceScreenStore(host.api)
  await store.refresh()
  const snapshot = host.space.snapshot(space.id, member.principalId)
  const screen = { ...store.getSnapshot(), spaceId: space.id, snapshot, actorId: member.principalId }
  const screenStore = createSnapshotStore({ ...screen, spaceId: otherSpace.id })
  const openPage = vi.fn()
  const { source, dispose } = createSpacePaletteSearch({ ...screenStore, searchMemberPages: async () => new Set<string>() }, openPage)
  expect(source.pages()).toEqual([])
  screenStore.set({ ...screen, actorId: 'another-member' })
  expect(source.pages()).toEqual([])
  screenStore.set({ ...screen, snapshot: { ...snapshot, principals: snapshot.principals.map(principal =>
    principal.id === member.principalId ? { ...principal, kind: 'agent' as const } : principal) } })
  expect(source.pages()).toEqual([])
  screenStore.set(screen)
  const row = source.pages().find(page => page.title === 'Shared project')
  expect(row).toBeDefined()
  dispose()
  expect(source.pages()).toEqual([])
  expect(row?.open()).toBe(false)
  expect(openPage).not.toHaveBeenCalled()
})

it('clears old results before a Space switch finishes refreshing', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const first = await host.space.createSpace('First')
  const next = await host.space.createSpace('Next')
  await host.space.createPage({ spaceId: first.id, title: 'First document', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.createPage({ spaceId: next.id, title: 'Next document', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const refreshed = await host.api.snapshot({ spaceId: next.id })
  const started = Promise.withResolvers<undefined>()
  const pending = Promise.withResolvers<typeof refreshed>()
  let defer = false
  const store = new SpaceScreenStore({ ...host.api, snapshot: (request) => {
    if (!defer || request.spaceId !== next.id) return host.api.snapshot(request)
    started.resolve(undefined)
    return pending.promise
  } })
  await store.selectSpace(first.id)
  let observeEarly = (): void => {}
  onTestFinished(store.subscribe(() => { observeEarly() }))
  const openPage = vi.fn()
  const { source, dispose } = createSpacePaletteSearch(store, openPage)
  onTestFinished(dispose)
  const old = source.pages().find(row => row.title === 'First document')
  expect(old).toBeDefined()
  const early = vi.fn()
  observeEarly = () => {
    if (store.getSnapshot().spaceId !== next.id || early.mock.calls.length > 0) return
    early(source.pages(), old?.open())
  }
  const notified = vi.fn()
  const unsubscribe = source.subscribe(notified)
  onTestFinished(unsubscribe)
  defer = true
  const switching = store.selectSpace(next.id)
  try {
    expect(notified).toHaveBeenCalledOnce()
    expect(early).toHaveBeenCalledExactlyOnceWith([], false)
    expect(source.pages()).toEqual([])
    await started.promise
    expect(source.pages()).toEqual([])
    expect(old?.open()).toBe(false)
    expect(openPage).not.toHaveBeenCalled()
  } finally {
    pending.resolve(refreshed)
    await switching
  }
  expect(source.pages().some(row => row.title === 'Next document')).toBe(true)
  expect(old?.open()).toBe(false)
})


it('merges bound body hits only while the same authorized page projection is current', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Body search')
  const page = await host.space.createPage({ spaceId: space.id, title: 'Authorized page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'palette-fixture-password')
  const search = vi.fn(async () => new Set([`space:${page.page.id}`, 'space:foreign']))
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind: async (_token, signal) => ({ signal, search }) }),
    bindingFailureMessage: () => 'Sign in again',
  })
  const { source, dispose } = createSpacePaletteSearch(store, vi.fn())
  onTestFinished(dispose)
  await store.refresh()
  const signal = new AbortController().signal
  expect(await source.search('body-only match', signal)).toEqual([])
  expect(search).not.toHaveBeenCalled()
  await store.login('Reader', 'palette-fixture-password')
  expect((await source.search('body-only match', signal)).map(row => row.title)).toEqual(['Authorized page'])
  expect(search).toHaveBeenCalledWith('body-only match', signal)
  search.mockRejectedValueOnce(new Error('search failed'))
  await expect(source.search('body-only match', signal)).rejects.toThrow('search failed')

  const stale = Promise.withResolvers<Set<string>>()
  search.mockReturnValueOnce(stale.promise)
  const pending = source.search('old body match', signal)
  store.invalidateReferenceAccess('member')
  stale.resolve(new Set([`space:${page.page.id}`]))
  expect(await pending).toEqual([])
  await store.refresh()
  const rejected = Promise.withResolvers<Set<string>>()
  search.mockReturnValueOnce(rejected.promise)
  const pendingRejection = source.search('old failure', signal)
  store.signOut()
  rejected.reject(new Error('stale'))
  expect(await pendingRejection).toEqual([])
})

it('keeps the Host rank order of body hits instead of the page tree order', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Ranked search')
  const first = await host.space.createPage({ spaceId: space.id, title: 'Alpha page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  const second = await host.space.createPage({ spaceId: space.id, title: 'Beta page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'palette-fixture-password')
  const search = vi.fn(async () => new Set([`space:${second.page.id}`, `space:${first.page.id}`]))
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind: async (_token, signal) => ({ signal, search }) }),
    bindingFailureMessage: () => 'Sign in again',
  })
  const { source, dispose } = createSpacePaletteSearch(store, vi.fn())
  onTestFinished(dispose)
  await store.refresh()
  await store.login('Reader', 'palette-fixture-password')
  expect((await source.search('ranked', new AbortController().signal)).map(row => row.title)).toEqual(['Beta page', 'Alpha page'])
})

it('withdraws the member access projection on a Host permission notification and lease end', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Member access')
  const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'lease-fixture-password')
  const lease = new AbortController()
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind: async () => ({ signal: lease.signal, search: async () => new Set() }) }),
    bindingFailureMessage: () => 'Sign in again',
  })
  const access = createSpaceMemberAccess(store)
  onTestFinished(access.dispose)
  const initial = access.getSnapshot()
  await store.refresh()
  expect(initial).toEqual({ signal: undefined, revision: 0, spaceId: null, unbound: false, pending: true })
  expect(access.getSnapshot()).toEqual({ signal: undefined, revision: initial.revision + 1, spaceId: space.id, unbound: false })
  await store.login('Reader', 'lease-fixture-password')
  const current = access.getSnapshot()
  expect(current.signal?.aborted).toBe(false)
  const before = store.getSnapshot().referenceAccessVersion
  store.invalidateReferenceAccess('run-work-set-created')
  store.invalidateReferenceAccess('run-session')
  expect(store.getSnapshot().referenceAccessVersion).toBe(before + 2)
  expect(access.getSnapshot()).toBe(current)
  const stop = host.ctx.on('space/changed', ({ reason }) => { store.invalidateReferenceAccess(reason) })
  onTestFinished(() => { stop() })
  await host.space.removeMember(space.id, 'owner', member.principalId)
  expect(current.signal?.aborted).toBe(true)
  expect(access.getSnapshot().signal).toBeUndefined()
  expect(access.getSnapshot().revision).toBe(current.revision + 1)
  lease.abort()
  expect(access.getSnapshot().signal).toBeUndefined()
  expect(access.getSnapshot().revision).toBeGreaterThan(current.revision + 1)
})

it('ends the verified member lease when the Host no longer lists the active Space', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Revoked member access')
  const member = await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'lease-fixture-password')
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind: async (_token, signal) => ({ signal, search: async () => new Set() }) }),
    bindingFailureMessage: () => 'Sign in again',
  })
  const access = createSpaceMemberAccess(store)
  onTestFinished(access.dispose)
  await store.refresh()
  await store.login('Reader', 'lease-fixture-password')
  const active = access.getSnapshot()
  expect(active.signal?.aborted).toBe(false)
  await host.space.removeMember(space.id, 'owner', member.principalId)
  store.invalidateReferenceAccess('member')
  await store.refresh()
  expect(active.signal?.aborted).toBe(true)
  expect(access.getSnapshot().signal).toBeUndefined()
  expect(store.getSnapshot().actorId).toBeNull()
})

it('holds new authorization until a fresh Space snapshot validates the bound member', async () => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Permission refresh')
  await host.space.inviteMember(space.id, 'owner', 'Reader', 'member', 'lease-fixture-password')
  const lease = new AbortController()
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind: async () => ({ signal: lease.signal, search: async () => new Set() }) }),
    bindingFailureMessage: () => 'Sign in again',
  })
  const access = createSpaceMemberAccess(store)
  onTestFinished(access.dispose)
  await store.refresh()
  await store.login('Reader', 'lease-fixture-password')
  const active = access.getSnapshot().signal
  store.invalidateReferenceAccess('member-role')
  expect(active?.aborted).toBe(true)
  expect(access.getSnapshot().signal).toBeUndefined()
  await store.refresh()
  expect(access.getSnapshot().signal?.aborted).toBe(false)
  expect(access.getSnapshot().signal).not.toBe(active)
  expect(lease.signal.aborted).toBe(false)
})
