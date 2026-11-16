/** Client lease of the Space owner member that the Host binds to this Connection without a sign-in. */

import type { SpaceLocalOwnerBinding } from '@moonweaveai/dsh-client-ui-space/src/client/member-peer.ts'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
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

/**
 * Follow the Host's local owner binding: ask once per Connection generation and hold a lease while the Host answers
 * with an owner. A generation change, a refused or failed lookup, or the end of `lifetime` ends the lease; a failed
 * lookup is logged with its Remote code and leaves the user signed out.
 * @param generation - the Client Connection's generation state.
 * @param remote - the generated Space owner lookup.
 * @param lifetime - ends the binding and every pending lookup.
 * @returns the binding for the Space client's member access.
 */
export function createLocalOwnerBinding(
  generation: LocalOwnerGeneration, remote: LocalOwnerRemote, lifetime: AbortSignal,
): SpaceLocalOwnerBinding {
  const listeners = new Set<() => void>()
  let lookup: AbortController | undefined
  let lease: AbortSignal | undefined
  const notify = (): void => { for (const listener of [...listeners]) listener() }
  const end = (): void => {
    const held = lease
    lookup?.abort()
    lookup = undefined
    lease = undefined
    if (held !== undefined) notify()
  }
  const resolve = (): void => {
    end()
    if (lifetime.aborted || generation.getSnapshot() === undefined) return
    const own = new AbortController()
    lookup = own
    void remote.localOwner(AbortSignal.any([own.signal, lifetime])).then((result) => {
      if (own.signal.aborted || lifetime.aborted) return
      if (!result.ok) {
        console.error(`[space-peer-auth] local owner lookup refused: ${result.error.code}`, result.error)
        return
      }
      if (result.value.owner === null) return
      lease = own.signal
      notify()
    }, (error: unknown) => {
      if (own.signal.aborted || lifetime.aborted) return
      console.error('[space-peer-auth] local owner lookup failed', error)
    })
  }
  if (!lifetime.aborted) {
    const stop = generation.subscribe(resolve)
    lifetime.addEventListener('abort', () => { stop(); end() }, { once: true })
    resolve()
  }
  return {
    getSnapshot: () => lease,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
