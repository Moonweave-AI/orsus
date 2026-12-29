/** The plugin mounts the Remote, follows the member lease, provides the store, and releases everything on unload. */
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { connected } from './dropped-connection.client.ts'
import { FakeRemote, label } from './fake-remote.client.ts'

const contribution = vi.hoisted(() => ({ namespace: 'workspace' }))
vi.mock('@moonweaveai/orsus-experimental-workspace-domain/remote', () => ({ default: contribution }))

const { apply, inject } = await import('../src/client/index.ts')

let ctx: Context | undefined
afterEach(async () => { await ctx?.fiber.dispose(); ctx = undefined })

type Access = ReturnType<typeof createSnapshotStore<{ signal: AbortSignal | undefined }>>

function boot(): { fake: FakeRemote; access: Access; unmount: ReturnType<typeof vi.fn>; mounted: unknown[] } {
  ctx = new Context()
  const fake = new FakeRemote()
  fake.lists.set('label', [label('a', 1)])
  const mounted: unknown[] = []
  const unmount = vi.fn(async () => {})
  ctx.provide('remote', Object.assign(fake, { $mount: async (value: unknown) => { mounted.push(value); return unmount } }))
  ctx.provide('remote.workspace', fake.workspace)
  const access = createSnapshotStore<{ signal: AbortSignal | undefined }>({ signal: undefined })
  ctx.provide('uiSpaceMemberAccess', access)
  return { fake, access, unmount, mounted }
}

describe('workspace store plugin', () => {
  it('asks the Connection for a new one when the change stream never answers', async () => {
    const { fake, access } = boot()
    const reconnect = vi.fn()
    ctx!.provide('connection' as never, { reconnect } as never)
    fake.autoReady = false
    await ctx!.plugin({ inject, apply }).await()
    vi.useFakeTimers()
    try {
      access.set({ signal: new AbortController().signal })
      // The stream is restarted first; the silent replacement replaces the connection.
      await vi.advanceTimersByTimeAsync(60_000)
      expect(reconnect).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('mounts the Remote, provides the store, and follows the member lease', async () => {
    const { fake, access, unmount, mounted } = boot()
    const fiber = ctx!.plugin({ inject, apply })
    await fiber.await()
    expect(mounted).toEqual([contribution])
    const store = (ctx as Context & { workspaceStore: { load(kind: 'label'): Promise<void>; all(kind: 'label'): unknown[] } }).workspaceStore
    await store.load('label')
    expect(fake.generations).toHaveLength(0)

    const first = new AbortController()
    access.set({ signal: first.signal })
    access.set({ signal: first.signal })
    await vi.waitFor(() => { expect(store.all('label')).toHaveLength(1) })
    expect(fake.generations).toHaveLength(1)

    first.abort()
    access.set({ signal: first.signal })
    await vi.waitFor(() => { expect(store.all('label')).toHaveLength(0) })

    await fiber.dispose()
    expect(unmount).toHaveBeenCalledTimes(1)
    expect((ctx as Context & { workspaceStore?: unknown }).workspaceStore).toBeUndefined()
  })

  it('attaches at once when a member is already signed in', async () => {
    const { fake, access } = boot()
    const lease = new AbortController()
    access.set({ signal: lease.signal })
    const fiber = ctx!.plugin({ inject, apply })
    await fiber.await()
    await vi.waitFor(() => { expect(fake.generations).toHaveLength(1) })
    lease.abort()
    await fiber.dispose()
  })

  it('keeps the cache and stream mounted across permission refreshes when identity stays unchanged', async () => {
    const { fake, access } = boot()
    const identity = new AbortController()
    const firstSnap = new AbortController()
    const secondSnap = new AbortController()
    const accessWithIdentity = Object.assign(access, {
      getIdentity: () => (identity.signal.aborted ? undefined : identity.signal),
    })
    const fiber = ctx!.plugin({ inject, apply })
    await fiber.await()
    const store = (ctx as Context & { workspaceStore: { load(kind: 'label'): Promise<void>; all(kind: 'label'): unknown[] } }).workspaceStore
    await store.load('label')

    accessWithIdentity.set({ signal: firstSnap.signal })
    await vi.waitFor(() => { expect(store.all('label')).toHaveLength(1) })
    expect(fake.generations).toHaveLength(1)

    // Simulate space/changed invalidating snapshot signal and revision while member identity stays identical.
    firstSnap.abort()
    accessWithIdentity.set({ signal: secondSnap.signal })
    await Promise.resolve()
    expect(fake.generations).toHaveLength(1)
    expect(store.all('label')).toHaveLength(1)

    // Ending the member identity immediately detaches and clears cached entities.
    identity.abort()
    accessWithIdentity.set({ signal: undefined })
    await vi.waitFor(() => { expect(store.all('label')).toHaveLength(0) })
    await fiber.dispose()
  })

  it('keeps loaded entities through a lost connection, refuses writes, and reloads for the same member only', async () => {
    const link = await connected({ label: [label('a', 1)] })
    await link.store.load('label')

    link.drop()
    await vi.waitFor(() => { expect(link.store.getSnapshot().link).toBe('reconnecting') })
    expect(link.store.all('label')).toHaveLength(1)
    const refused = await link.store.act('createLabel', {})
    expect(refused.ok).toBe(false)
    expect(link.fake.acts).toHaveLength(0)

    link.fake.lists.set('label', [label('a', 1), label('b', 1)])
    link.restore()
    await vi.waitFor(() => { expect(link.store.all('label')).toHaveLength(2) })
    expect(link.store.getSnapshot().link).toBe('live')

    link.drop()
    link.fake.lists.set('person', [{ id: 'other', rev: 1, self: true } as never])
    link.fake.lists.set('label', [])
    link.restore()
    await vi.waitFor(() => { expect(link.store.all('label')).toHaveLength(0) })
    await link.dispose()
  })

  it.each([
    ['another Space is chosen', { signal: undefined, spaceId: 'space-2' }],
    ['the Host binds no owner any more', { signal: undefined, spaceId: 'space-1', unbound: true }],
  ])('clears the held entities when %s during a lost connection', async (_case, state) => {
    const link = await connected({ label: [label('a', 1)] })
    await link.store.load('label')
    link.drop()
    await vi.waitFor(() => { expect(link.store.getSnapshot().link).toBe('reconnecting') })
    // A new connection withdraws the presentation before the Host has answered who is signed in.
    link.access.set({ signal: undefined, spaceId: 'space-1' })
    await Promise.resolve()
    expect(link.store.all('label')).toHaveLength(1)
    link.access.set(state)
    await vi.waitFor(() => { expect(link.store.all('label')).toHaveLength(0) })
    expect(link.store.getSnapshot().link).toBe('idle')
    await link.dispose()
  })

  it('reads the access kinds again when an edit request is decided or a role changes, and only those already requested', async () => {
    const { fake, access } = boot()
    const viewer = (grantedSessions: string[]) => ({ id: EntityId('gus'), rev: 1, self: true, spaceRole: 'guest', grantedSessions })
    const files = (writable: string[]) => ({ id: EntityId('gus'), rev: 1, role: 'viewer', writable })
    fake.lists.set('person', [viewer([])])
    fake.lists.set('file_access', [files([])])
    const lease = new AbortController()
    access.set({ signal: lease.signal })
    const fiber = ctx!.plugin({ inject, apply })
    await fiber.await()
    const store = (ctx as Context & { workspaceStore: {
      load(kind: 'file_access' | 'file'): Promise<void>
      all(kind: 'person' | 'file_access' | 'file'): unknown[]
    } }).workspaceStore
    await vi.waitFor(() => { expect(store.all('person')).toHaveLength(1) })

    fake.lists.set('person', [viewer(['s1'])])
    fake.queries.length = 0
    fake.spaceChanged('page')
    expect(fake.queries).toEqual([])
    fake.spaceChanged('access-decided')
    await vi.waitFor(() => { expect(store.all('person')).toEqual([viewer(['s1'])]) })
    // A kind nobody asked for is not read.
    expect(fake.queries.map(query => query.kind)).toEqual(['person'])

    await store.load('file_access')
    fake.lists.set('file_access', [files(['f1'])])
    fake.spaceChanged('access-decided')
    await vi.waitFor(() => { expect(store.all('file_access')).toEqual([files(['f1'])]) })

    fake.lists.set('person', [viewer([])])
    fake.spaceChanged('access-decided')
    await vi.waitFor(() => { expect(store.all('person')).toEqual([viewer([])]) })

    // A role change keeps a file's revision, and whether its writer may be stopped follows the role.
    const written = { id: EntityId('f1'), rev: 1, writing: 'scout' }
    fake.lists.set('file', [written])
    await store.load('file')
    fake.lists.set('file', [{ ...written, stoppable: true }])
    fake.spaceChanged('member-role')
    await vi.waitFor(() => { expect(store.all('file')).toEqual([{ ...written, stoppable: true }]) })

    await fiber.dispose()
    fake.queries.length = 0
    fake.spaceChanged('access-decided')
    expect(fake.queries).toEqual([])
    lease.abort()
  })

  it('preloads person entities on sign-in so persisted agent avatars sync globally across all pages', async () => {
    const spy = vi.spyOn(kit, 'syncAgentLooks')
    try {
      const { fake, access } = boot()
      fake.lists.set('person', [
        { id: EntityId('a-global'), rev: 1, name: 'Global Bot', kind: 'agent', avatar: 'spark:#0ea5e9' },
      ])
      const lease = new AbortController()
      access.set({ signal: lease.signal })
      const fiber = ctx!.plugin({ inject, apply })
      await fiber.await()
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledWith([{ id: 'a-global', avatar: 'spark:#0ea5e9' }])
      })
      lease.abort()
      await fiber.dispose()
    } finally {
      spy.mockRestore()
    }
  })
})
