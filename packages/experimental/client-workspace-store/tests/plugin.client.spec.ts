/** The plugin mounts the Remote, follows the member lease, provides the store, and releases everything on unload. */
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeRemote, label } from './fake-remote.client.ts'

const contribution = { namespace: 'workspace' }
vi.mock('@moonweaveai/dsh-experimental-workspace-domain/remote', () => ({ default: contribution }))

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
})
