/** Authorized Space member state for Client surfaces that retain protected content. */
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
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
  store: Pick<SpaceScreenStore, 'getSnapshot' | 'subscribe' | 'memberPeerSignal' | 'memberPeerLeaseSignal'>,
  localOwner?: SpaceLocalOwnerBinding,
): UiSpaceMemberAccess & { dispose: () => void } {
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
  const isUnbound = (state: Pick<ReturnType<SpaceScreenStore['getSnapshot']>, 'actorId'>): boolean =>
    state.actorId === null && localOwner?.isUnbound?.() === true
  const isPending = (state: Pick<ReturnType<SpaceScreenStore['getSnapshot']>, 'spaceId' | 'actorId' | 'status'>): boolean =>
    state.actorId === null && source(state) === undefined && !isUnbound(state)
    && (localOwner?.isPending?.() === true || (state.spaceId === null && state.status === 'loading'))
  let unbound = isUnbound(initial)
  let pending = isPending(initial)
  let authorization = new AbortController()
  const observed = (): AbortSignal | undefined => current === undefined ? undefined : AbortSignal.any([current, authorization.signal])
  const facts = (): Omit<SpaceMemberAccess, 'signal' | 'revision'> => ({
    spaceId, unbound, ...(pending ? { pending } : {}), ...(presentation === undefined ? {} : { presentationRevision }) })
  const access = createSnapshotStore<SpaceMemberAccess>({ signal: observed(), revision: 0, ...facts() })
  let identityScope = ''
  let identitySource: AbortSignal | undefined
  let identityEnd = new AbortController()
  let identity: AbortSignal | undefined
  const followIdentity = (): void => {
    const state = store.getSnapshot()
    const scope = JSON.stringify([state.spaceId, state.actorId])
    const lease = state.spaceId === null ? undefined
      : state.actorId !== null ? store.memberPeerLeaseSignal()
        : localOwner?.getIdentity === undefined ? localOwner?.getSnapshot(state.spaceId) : localOwner.getIdentity(state.spaceId)
    const next = live(lease)
    if (scope === identityScope && next === identitySource) return
    identityScope = scope
    identitySource = next
    identityEnd.abort()
    identityEnd = new AbortController()
    identity = next === undefined ? undefined : AbortSignal.any([next, identityEnd.signal])
  }
  followIdentity()
  const refresh = (): void => {
    followIdentity()
    const state = store.getSnapshot()
    const next = source(state)
    const nextPresentation = display(state)
    const scopeChanged = state.memberAccessVersion !== accessVersion || state.spaceId !== spaceId
    const nextUnbound = isUnbound(state)
    const nextPending = isPending(state)
    if (next === current && nextPresentation === presentation && nextUnbound === unbound && nextPending === pending && !scopeChanged) return
    if (nextPresentation !== presentation || state.spaceId !== spaceId) presentationRevision++
    presentation = nextPresentation
    unbound = nextUnbound
    pending = nextPending
    accessVersion = state.memberAccessVersion
    spaceId = state.spaceId
    current = next
    authorization.abort()
    authorization = new AbortController()
    access.set({ signal: observed(), revision: access.getSnapshot().revision + 1, ...facts() })
  }
  const stops = [store.subscribe(refresh), ...localOwner === undefined ? [] : [localOwner.subscribe(refresh)]]
  return {
    getSnapshot: () => access.getSnapshot(),
    getIdentity: () => identity,
    subscribe: listener => access.subscribe(listener),
    dispose: () => {
      for (const stop of stops) stop()
      authorization.abort()
      identityEnd.abort()
      identity = undefined
      access.set({ signal: undefined, revision: access.getSnapshot().revision + 1 })
    },
  }
}

/** A {@link SpaceLocalOwnerBinding} whose source is attached after the Client mounts. */
export interface LocalOwnerSwitch extends SpaceLocalOwnerBinding {
  /**
   * Whether a {@link SpaceLocalOwnerBinding} is currently attached.
   * @returns true while an attached provider has not been disposed.
   */
  isAttached(): boolean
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
    isAttached: () => bound !== undefined,
    getSnapshot: spaceId => bound?.getSnapshot(spaceId),
    getPrincipalId: spaceId => bound?.getPrincipalId?.(spaceId),
    getIdentity: spaceId => bound?.getIdentity === undefined ? bound?.getSnapshot(spaceId) : bound.getIdentity(spaceId),
    getPresentation: spaceId => bound?.getPresentation?.(spaceId),
    isUnbound: () => bound?.isUnbound?.() ?? false,
    isPending: () => bound?.isPending?.() ?? false,
    selectSpace: spaceId => bound?.selectSpace?.(spaceId) ?? Promise.resolve(),
    refresh: () => { bound?.refresh?.() },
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
