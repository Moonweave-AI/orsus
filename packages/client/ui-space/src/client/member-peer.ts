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
   * Read the Host's local owner lease for the selected Space.
   * @param spaceId - active Space whose protected views require access.
   * @returns the lease signal if the Host's owner belongs to that Space.
   */
  getSnapshot(spaceId: string): AbortSignal | undefined
  /**
   * Identify the verified local owner only while the live lease remains valid.
   * @param spaceId - Space associated with the binding.
   * @returns The principal ID, if the binding exposes one.
   */
  getPrincipalId?(spaceId: string): string | undefined
  /**
   * Follow who the local owner is across lease renewals. Without this method the lease itself is the identity.
   * @param spaceId - Space associated with the binding.
   * @returns A signal aborted when the owner or Space changes, the Connection generation changes, or the binding is lost.
   */
  getIdentity?(spaceId: string): AbortSignal | undefined
  /**
   * Identify a render that can remain mounted through transport loss. This token grants no RPC access.
   * @param spaceId - Space whose last authorized data can remain on screen.
   * @returns An identity token discarded before authorizing a replacement generation.
   */
  getPresentation?(spaceId: string): object | undefined
  /**
   * Tell an answered lookup without an owner from one that has no answer yet.
   * @returns whether the Host's last answer bound no owner or refused the lookup.
   */
  isUnbound?(): boolean
  /**
   * Tell a lookup that is still running from a finished one.
   * @returns true from the first lookup of a Connection until the Host answers or the lookup fails.
   */
  isPending?(): boolean
  /** Ask the Host again for the owner it binds; the page on screen stays until the answer. */
  refresh?(): void
  /**
   * Request the Host to switch the local or account owner lease to the selected Space.
   * @param spaceId - active Space id chosen or created by the user.
   * @returns resolves after the Host updates the binding and the client refreshes its lease.
   */
  selectSpace?(spaceId: string): Promise<void>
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
  /**
   * Local owner render identity, independent of the live RPC lease. Changes with the Space or the owner the Host binds.
   * Other permission changes keep it, so a page keeps its cursor and unsaved input while its data follows them.
   */
  readonly presentationRevision?: number
  /** Space this access belongs to; null while none is selected. */
  readonly spaceId?: string | null
  /** The Host answered that it binds no owner to this Client. False while signed in and while no answer is available. */
  readonly unbound?: boolean
  /** True while the Host has not yet answered who this Client acts as or while the first Space list loads; absent otherwise. */
  readonly pending?: true
}

/** Observable authorization for the active Space. */
export interface UiSpaceMemberAccess {
  /** @returns the current immutable access state. */
  getSnapshot(): SpaceMemberAccess
  /**
   * Follow only who is signed in: the Space, the member, and the lease. Permission refreshes keep it. It grants no
   * access to protected content.
   * @returns the same signal until sign-out, a member, Space or lease change, or a connection reset aborts it.
   */
  getIdentity?(): AbortSignal | undefined
  /**
   * Observe changes in member identity or source access.
   * @param listener - notified after replacing the current state.
   * @returns a disposer for the observer.
   */
  subscribe(listener: () => void): () => void
}
