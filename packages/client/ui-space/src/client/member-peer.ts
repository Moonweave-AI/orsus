/** Optional exchange for the current Space member sign-in. */

/** Bind a successful Space login to its permitted RPC routes. */
export interface SpaceMemberPeerBinding {
  /**
   * Use the sign-in credential for one connection exchange.
   * @param token - ephemeral Space login returned by the Host.
   * @param signal - member sign-in lifetime, aborted on identity change and disposal.
   * @returns completion after the binding is active.
   */
  bind(token: string, signal: AbortSignal): Promise<void>
}
