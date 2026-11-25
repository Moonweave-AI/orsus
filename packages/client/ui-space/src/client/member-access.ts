/** Authorized Space member state for Client surfaces that retain protected content. */
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { SpaceLocalOwnerBinding, SpaceMemberAccess, UiSpaceMemberAccess } from './member-peer.ts'
import type { SpaceScreenStore } from './store.ts'

/**
 * Publish an access signal tied to the member lease and current Space permissions.
 * An explicit member sign-in takes precedence. The Host's local owner binding grants access to its own Space.
 * @param store - store owning the login and its permission notifications.
 * @param localOwner - optional lifetime of the owner member the Host binds without a sign-in.
 * @returns the access projection and its disposer.
 */
export function createSpaceMemberAccess(
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'memberPeerSignal'>,
  localOwner?: SpaceLocalOwnerBinding,
): UiSpaceMemberAccess & { dispose(): void } {
  const initial = store.getSnapshot()
  let accessVersion = initial.memberAccessVersion
  let spaceId = initial.spaceId
  const live = (signal: AbortSignal | undefined): AbortSignal | undefined => signal === undefined || signal.aborted ? undefined : signal
  const source = (state: Pick<ReturnType<SpaceScreenStore['getSnapshot']>, 'spaceId' | 'actorId'>): AbortSignal | undefined => {
    if (state.spaceId === null) return undefined
    if (state.actorId !== null) return live(store.memberPeerSignal())
    return live(localOwner?.getSnapshot(state.spaceId))
  }
  const display = (state: Pick<ReturnType<SpaceScreenStore['getSnapshot']>, 'spaceId' | 'actorId'>): object | undefined =>
    state.spaceId === null || state.actorId !== null ? undefined : localOwner?.getPresentation?.(state.spaceId)
  let current = source(initial)
  let presentation = display(initial)
  let presentationRevision = 0
  let authorization = new AbortController()
  const observed = (): AbortSignal | undefined => current === undefined ? undefined : AbortSignal.any([current, authorization.signal])
  const access = createSnapshotStore<SpaceMemberAccess>({ signal: observed(), revision: 0,
    ...(presentation === undefined ? {} : { presentationRevision }) })
  const refresh = (): void => {
    const state = store.getSnapshot()
    const next = source(state)
    const nextPresentation = display(state)
    const scopeChanged = state.memberAccessVersion !== accessVersion || state.spaceId !== spaceId
    if (next === current && nextPresentation === presentation && !scopeChanged) return
    if (nextPresentation !== presentation || scopeChanged) presentationRevision++
    presentation = nextPresentation
    accessVersion = state.memberAccessVersion
    spaceId = state.spaceId
    current = next
    authorization.abort()
    authorization = new AbortController()
    access.set({ signal: observed(), revision: access.getSnapshot().revision + 1,
      ...(presentation === undefined ? {} : { presentationRevision }) })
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
    getSnapshot: spaceId => bound?.getSnapshot(spaceId),
    getPrincipalId: spaceId => bound?.getPrincipalId?.(spaceId),
    getPresentation: spaceId => bound?.getPresentation?.(spaceId),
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
