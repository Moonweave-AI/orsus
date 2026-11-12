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
