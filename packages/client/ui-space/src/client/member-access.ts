/** Authorized Space member state for Client surfaces that retain protected content. */
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceMemberAccess, UiSpaceMemberAccess } from './member-peer.ts'
import type { SpaceScreenStore } from './store.ts'

/**
 * Publish the active lease and withdraw cached content on access changes.
 * @param store - store owning the login and its permission notifications.
 * @returns the access projection and its disposer.
 */
export function createSpaceMemberAccess(
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'memberPeerSignal'>,
): UiSpaceMemberAccess & { dispose(): void } {
  let accessVersion = store.getSnapshot().referenceAccessVersion
  const access = createSnapshotStore<SpaceMemberAccess>({ signal: store.memberPeerSignal(), revision: 0 })
  const stop = store.subscribe(() => {
    const version = store.getSnapshot().referenceAccessVersion
    const signal = store.memberPeerSignal()
    const previous = access.getSnapshot()
    if (signal === previous.signal && version === accessVersion) return
    accessVersion = version
    access.set({ signal, revision: previous.revision + 1 })
  })
  return {
    getSnapshot: access.getSnapshot,
    subscribe: access.subscribe,
    dispose: () => {
      stop()
      access.set({ signal: undefined, revision: access.getSnapshot().revision + 1 })
    },
  }
}
