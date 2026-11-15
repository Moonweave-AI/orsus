/** Authorized Space member state for Client surfaces that retain protected content. */
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceMemberAccess, UiSpaceMemberAccess } from './member-peer.ts'
import type { SpaceScreenStore } from './store.ts'

/**
 * Publish an access signal tied to the member lease and current Space permissions.
 * @param store - store owning the login and its permission notifications.
 * @returns the access projection and its disposer.
 */
export function createSpaceMemberAccess(
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'memberPeerSignal'>,
): UiSpaceMemberAccess & { dispose(): void } {
  let accessVersion = store.getSnapshot().referenceAccessVersion
  let memberSignal = store.memberPeerSignal()
  let authorization = new AbortController()
  const observed = (): AbortSignal | undefined => memberSignal === undefined || memberSignal.aborted
    ? undefined
    : AbortSignal.any([memberSignal, authorization.signal])
  const access = createSnapshotStore<SpaceMemberAccess>({ signal: observed(), revision: 0 })
  const stop = store.subscribe(() => {
    const version = store.getSnapshot().referenceAccessVersion
    const signal = store.memberPeerSignal()
    if (signal === memberSignal && version === accessVersion) return
    accessVersion = version
    memberSignal = signal
    authorization.abort()
    authorization = new AbortController()
    access.set({ signal: observed(), revision: access.getSnapshot().revision + 1 })
  })
  return {
    getSnapshot: access.getSnapshot,
    subscribe: access.subscribe,
    dispose: () => {
      stop()
      authorization.abort()
      access.set({ signal: undefined, revision: access.getSnapshot().revision + 1 })
    },
  }
}
