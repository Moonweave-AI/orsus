/** Client lease of the Space owner member that the Host binds to this Connection without a sign-in. */

import type { SpaceLocalOwnerBinding } from '@moonweaveai/orsus-client-ui-space/src/client/member-peer.ts'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { ConnectionHandle } from '@moonweaveai/orsus-client-connection/client'
import type { SpaceLocalOwnerResult } from '../protocol.ts'

/** The `spaceMemberSearch.localOwner` Remote call. */
export interface LocalOwnerRemote {
  /**
   * Ask the Host which owner member this Connection acts as.
   * @param signal - cancellation for a superseded lookup.
   * @returns the bound owner, or null when the Host or Peer has no automatic binding.
   */
  localOwner(signal: AbortSignal): Promise<RemoteResult<SpaceLocalOwnerResult>>
}

/** Connection generation facts the lease follows. */
export interface LocalOwnerGeneration {
  /** @returns the active generation, or undefined before readiness and while reconnecting. */
  getSnapshot(): unknown
  /**
   * Observe establishment, replacement, and loss of a generation.
   * @param listener - notified on each change.
   * @returns a disposer for the observer.
   */
  subscribe(listener: () => void): () => void
}

// `fetch` rejects with a TypeError when no Host was reached, and the Connection ends the requests of a dropped
// connection with ConnectionLostError. Neither says anything about who is signed in.
const unanswered = (cause: unknown): boolean =>
  cause instanceof Error && (cause.name === 'TypeError' || cause.name === 'ConnectionLostError')

/**
 * Verify the Host's local owner binding per Connection generation. A dropped generation ends the callable lease.
 * During recovery, only the presentation token remains. A fresh generation or an earlier failed ownership check
 * withdraws that token before a new owner can be shown; a check that reached no Host is not a failed one. After a
 * membership change on a live Connection the token stays until the Host answers, and beyond that only for the same
 * owner.
 * @param generation - the Client Connection's generation state.
 * @param remote - the generated Space owner lookup.
 * @param lifetime - ends the binding and every pending lookup.
 * @param watch - Observe changes to Space membership or the locally bound organization.
 * @param availability - Connection lifecycle used to revoke retained presentation when the transport stops.
 * @param requestSelectSpace - optional Host request that switches the active local or account owner Space binding.
 * @returns the binding for the Space client's member access.
 */
export function createLocalOwnerBinding(
  generation: LocalOwnerGeneration, remote: LocalOwnerRemote, lifetime: AbortSignal, watch?: (refresh: () => void) => () => void,
  availability?: ConnectionHandle['state'],
  requestSelectSpace?: (spaceId: string, signal: AbortSignal) => Promise<SpaceLocalOwnerResult | undefined>,
): SpaceLocalOwnerBinding {
  const listeners = new Set<() => void>()
  let lookup: AbortController | undefined
  let presentationCheck: AbortController | undefined
  let lease: { owner: NonNullable<SpaceLocalOwnerResult['owner']>; signal: AbortSignal } | undefined
  let presentation: { owner: NonNullable<SpaceLocalOwnerResult['owner']>; token: object } | undefined
  let identity: { owner: NonNullable<SpaceLocalOwnerResult['owner']>; end: AbortController } | undefined
  // The Host's last answer bound no owner or refused; a lookup without an answer says nothing.
  let unbound = false
  // No lookup has ended since the Client started or since the current lookup began.
  let pending = true
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  // A lease renewal keeps the identity until its lookup answers; a lost or different owner ends it.
  const forgetIdentity = (): void => {
    const held = identity
    identity = undefined
    held?.end.abort()
  }
  const confirmIdentity = (owner: NonNullable<SpaceLocalOwnerResult['owner']>): void => {
    if (identity?.owner.spaceId === owner.spaceId && identity.owner.principalId === owner.principalId) return
    forgetIdentity()
    identity = { owner, end: new AbortController() }
  }
  const end = (retainPresentation = false): void => {
    const held = lease
    const withdrawnPresentation = !retainPresentation && presentation !== undefined
    lookup?.abort()
    lookup = undefined
    presentationCheck?.abort()
    presentationCheck = undefined
    lease = undefined
    if (!retainPresentation) presentation = undefined
    if (held !== undefined || withdrawnPresentation) notify()
  }
  // The Host no longer confirms the owner whose page is on screen.
  const withdraw = (): void => {
    presentation = undefined
    forgetIdentity()
    notify()
  }
  const resolve = (retainPresentation = false, membersChanged = false): void => {
    const active = generation.getSnapshot() !== undefined
    if (active && !lifetime.aborted) pending = true
    // A new generation starts a new render; a membership change leaves the page until the Host's answer.
    end(active ? membersChanged : retainPresentation)
    if (lifetime.aborted || !active) return
    const own = new AbortController()
    lookup = own
    void remote.localOwner(AbortSignal.any([own.signal, lifetime])).then((result) => {
      if (own.signal.aborted || lifetime.aborted) return
      pending = false
      if (!result.ok) {
        console.error(`[space-peer-auth] local owner lookup refused: ${result.error.code}`, result.error)
        unbound = true
        withdraw()
        return
      }
      unbound = result.value.owner === null
      if (result.value.owner === null) {
        withdraw()
        return
      }
      confirmIdentity(result.value.owner)
      lease = { owner: result.value.owner, signal: own.signal }
      if (presentation?.owner.spaceId !== lease.owner.spaceId || presentation.owner.principalId !== lease.owner.principalId) {
        presentation = { owner: lease.owner, token: {} }
      }
      notify()
    }, (error: unknown) => {
      if (own.signal.aborted || lifetime.aborted) return
      pending = false
      console.error('[space-peer-auth] local owner lookup failed', error)
      withdraw()
    })
  }
  const observeAvailability = (): void => {
    const state = availability?.getSnapshot()
    if (state === undefined) {
      const waiting = pending
      pending = false
      forgetIdentity()
      end()
      // Without a lease or a page to withdraw, `end` tells no one that the wait is over.
      if (waiting) notify()
      return
    }
    if (state !== 'connecting') {
      presentationCheck?.abort()
      presentationCheck = undefined
      return
    }
    const retained = presentation
    if (retained === undefined || generation.getSnapshot() !== undefined) return
    presentationCheck?.abort()
    const check = new AbortController()
    presentationCheck = check
    const forget = (answered: boolean): void => {
      if (check.signal.aborted || presentation !== retained) return
      unbound = answered
      pending = false
      forgetIdentity()
      end()
    }
    // Reconnection can fail before the event stream establishes a new generation.
    void remote.localOwner(check.signal).then((result) => {
      if (!result.ok && unanswered(result.error.cause)) return
      if (!result.ok || result.value.owner?.spaceId !== retained.owner.spaceId
        || result.value.owner.principalId !== retained.owner.principalId) forget(true)
    }, () => { forget(false) }).finally(() => { if (presentationCheck === check) presentationCheck = undefined })
  }
  if (!lifetime.aborted) {
    const stop = generation.subscribe(() => { forgetIdentity(); resolve(true) })
    const stopAvailability = availability?.subscribe(observeAvailability)
    const unwatch = watch?.(() => { resolve(false, true) })
    lifetime.addEventListener('abort', () => {
      unwatch?.()
      stop()
      stopAvailability?.()
      forgetIdentity()
      end()
    }, { once: true })
    resolve()
  }
  const selectSpace = async (spaceId: string): Promise<void> => {
    if (lifetime.aborted || generation.getSnapshot() === undefined) return
    if (lease?.owner.spaceId === spaceId && !lease.signal.aborted) return
    if (requestSelectSpace === undefined) {
      resolve()
      return
    }
    const own = new AbortController()
    const combined = AbortSignal.any([own.signal, lifetime])
    try {
      const selected = await requestSelectSpace(spaceId, combined)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- abort can arrive while the request is awaited.
      if (own.signal.aborted || lifetime.aborted || generation.getSnapshot() === undefined) return
      if (selected?.owner != null) {
        end(false)
        unbound = false
        pending = false
        const nextLease = new AbortController()
        lookup = nextLease
        confirmIdentity(selected.owner)
        lease = { owner: selected.owner, signal: nextLease.signal }
        presentation = { owner: selected.owner, token: {} }
        notify()
        return
      }
    } catch (error: unknown) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- abort can arrive while the request is awaited.
      if (!own.signal.aborted && !lifetime.aborted) {
        console.error('[space-peer-auth] active Space switch failed', error)
      }
    }
    resolve()
  }
  return {
    getSnapshot: spaceId => lease?.owner.spaceId === spaceId ? lease.signal : undefined,
    getPrincipalId: spaceId => lease?.owner.spaceId === spaceId ? lease.owner.principalId : undefined,
    getIdentity: spaceId => identity?.owner.spaceId === spaceId ? identity.end.signal : undefined,
    getPresentation: spaceId => presentation?.owner.spaceId === spaceId ? presentation.token : undefined,
    isUnbound: () => unbound,
    isPending: () => pending,
    selectSpace,
    refresh: () => { resolve(false, true) },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
