/** The workspace store plugin over a scripted Host, with a member lease the spec can drop and restore. */
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { expect, vi } from 'vitest'
import { apply, inject, type WorkspaceStore } from '../src/client/index.ts'
import { FakeRemote } from './fake-remote.client.ts'

/** The signed-in member's person id. */
export const SELF_ID = 'me'

const SELF = { id: SELF_ID, rev: 1, kind: 'human', name: 'Mika', status: 'active', self: true }

/** Rows served per kind; `person` defaults to the signed-in member. */
export type Lists = Record<string, readonly object[]>

/**
 * Mount the plugin and sign a member in.
 * @param lists - rows served per kind.
 * @returns the store, the scripted Remote, the connection switches and the disposer.
 */
export async function connected(lists: Lists) {
  const ctx = new Context()
  const fake = new FakeRemote()
  for (const [kind, rows] of Object.entries({ person: [SELF], ...lists })) fake.lists.set(kind, rows as never)
  let lease = new AbortController()
  type Access = { signal: AbortSignal | undefined; presentationRevision?: number | undefined; spaceId?: string; unbound?: boolean }
  const access = createSnapshotStore<Access>({ signal: lease.signal, presentationRevision: 1, spaceId: 'space-1' })
  ctx.provide('remote', Object.assign(fake, { $mount: async () => async () => {} }))
  ctx.provide('remote.workspace', fake.workspace)
  ctx.provide('uiSpaceMemberAccess', access)
  await ctx.plugin({ inject, apply }).await()
  const store = (ctx as Context & { workspaceStore: WorkspaceStore }).workspaceStore
  await vi.waitFor(() => { expect(store.getSnapshot().link).toBe('live') })
  return {
    store,
    fake,
    access,
    /** Lose the connection: the lease ends and the presentation is retained. */
    drop: (): void => {
      lease.abort()
      access.set({ signal: undefined, presentationRevision: 1, spaceId: 'space-1' })
    },
    /** Restore the connection with a new lease, as a reconnect does. */
    restore: (): void => {
      lease = new AbortController()
      access.set({ signal: lease.signal, presentationRevision: 2, spaceId: 'space-1' })
    },
    dispose: (): Promise<void> => ctx.fiber.dispose(),
  }
}
