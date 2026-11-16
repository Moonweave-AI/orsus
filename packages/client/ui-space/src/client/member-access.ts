/** Authorized Space member state for Client surfaces that retain protected content. */
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceLocalOwnerBinding, SpaceMemberAccess, UiSpaceMemberAccess } from './member-peer.ts'
import type { SpaceScreenStore } from './store.ts'

/**
 * Publish an access signal tied to the member lease and current Space permissions.
 * An explicit member sign-in takes precedence; without one, the Host's local owner binding grants access.
 * @param store - store owning the login and its permission notifications.
 * @param localOwner - optional lifetime of the owner member the Host binds without a sign-in.
 * @returns the access projection and its disposer.
 */
export function createSpaceMemberAccess(
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'memberPeerSignal'>,
  localOwner?: SpaceLocalOwnerBinding,
): UiSpaceMemberAccess & { dispose(): void } {
  let accessVersion = store.getSnapshot().referenceAccessVersion
  const live = (signal: AbortSignal | undefined): AbortSignal | undefined => signal === undefined || signal.aborted ? undefined : signal
  const source = (): AbortSignal | undefined => live(store.memberPeerSignal()) ?? live(localOwner?.getSnapshot())
  let current = source()
  let authorization = new AbortController()
  const observed = (): AbortSignal | undefined => current === undefined ? undefined : AbortSignal.any([current, authorization.signal])
  const access = createSnapshotStore<SpaceMemberAccess>({ signal: observed(), revision: 0 })
  const refresh = (): void => {
    const version = store.getSnapshot().referenceAccessVersion
    const next = source()
    if (next === current && version === accessVersion) return
    accessVersion = version
    current = next
    authorization.abort()
    authorization = new AbortController()
    access.set({ signal: observed(), revision: access.getSnapshot().revision + 1 })
  }
  const stops = [store.subscribe(refresh), ...localOwner === undefined ? [] : [localOwner.subscribe(refresh)]]
  return {
    getSnapshot: access.getSnapshot,
    subscribe: access.subscribe,
    dispose: () => {
      for (const stop of stops) stop()
      authorization.abort()
      access.set({ signal: undefined, revision: access.getSnapshot().revision + 1 })
    },
  }
}

/** A {@link SpaceLocalOwnerBinding} whose source is attached after the Client mounts. */
export interface LocalOwnerSwitch extends SpaceLocalOwnerBinding {
  /**
   * Follow a binding, replacing any earlier one.
   * @param binding - the provider's binding.
   * @returns a disposer that detaches this binding only if it is still the current one.
   */
  attach(binding: SpaceLocalOwnerBinding): () => void
}

/**
 * Hold the optional local owner binding that a separately loaded plugin provides.
 * @returns the switch; it reports no lease until a binding attaches.
 */
export function createLocalOwnerSwitch(): LocalOwnerSwitch {
  let bound: SpaceLocalOwnerBinding | undefined
  let unsubscribe: (() => void) | undefined
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  return {
    getSnapshot: () => bound?.getSnapshot(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    attach: (binding) => {
      unsubscribe?.()
      bound = binding
      unsubscribe = binding.subscribe(notify)
      notify()
      return () => {
        if (bound !== binding) return
        unsubscribe?.()
        bound = undefined
        unsubscribe = undefined
        notify()
      }
    },
  }
}
