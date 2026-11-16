/** Optional exchange for the current Space member sign-in. */

/** Capabilities scoped to the verified member on this Connection. */
export interface SpaceMemberPeerLease {
  /** Aborted when this binding ends. */
  readonly signal: AbortSignal
  /**
   * Find matching pages in the bound Space.
   * @param query - search terms.
   * @param signal - cancellation for a superseded search.
   * @returns display keys for authorized matching pages.
   */
  search(query: string, signal: AbortSignal): Promise<ReadonlySet<string>>
}

/** Bind a successful Space login to its permitted RPC routes. */
export interface SpaceMemberPeerBinding {
  /**
   * Use the sign-in credential for one connection exchange.
   * @param token - ephemeral Space login returned by the Host.
   * @param signal - member sign-in lifetime, aborted on identity change and disposal.
   * @returns the lease for the active binding.
   */
  bind(token: string, signal: AbortSignal): Promise<SpaceMemberPeerLease>
}

/**
 * Lifetime of the Space owner member that the Host binds to this Connection without a sign-in.
 * Provided by an optional adapter; the lease ends when the Host reports no binding or the Connection generation changes.
 */
export interface SpaceLocalOwnerBinding {
  /**
   * Read the current lease.
   * @returns the lease signal while the Host reports a local owner binding; undefined otherwise.
   */
  getSnapshot(): AbortSignal | undefined
  /**
   * Observe changes of the lease.
   * @param listener - notified after the lease changes.
   * @returns a disposer for the observer.
   */
  subscribe(listener: () => void): () => void
}

/** Active member authorization for browser surfaces that retain protected content. */
export interface SpaceMemberAccess {
  /** Current access lifetime, aborted on a permission change or lease end. Absent without a verified sign-in or local owner binding. */
  readonly signal: AbortSignal | undefined
  /** Changes whenever the lease or source access changes. */
  readonly revision: number
}

/** Observable authorization for the active Space. */
export interface UiSpaceMemberAccess {
  /** @returns the current immutable access state. */
  getSnapshot(): SpaceMemberAccess
  /**
   * Observe changes in member identity or source access.
   * @param listener - notified after replacing the current state.
   * @returns a disposer for the observer.
   */
  subscribe(listener: () => void): () => void
}
