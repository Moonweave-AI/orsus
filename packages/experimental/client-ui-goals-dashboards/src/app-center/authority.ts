/**
 * Host-owner check for app center reads and writes.
 * A Space member peer also carries principal kind `owner`, and is refused when space-peer-auth has bound it.
 */

/** Why a caller may not use the app center. */
export type OwnerDenial = 'missing-invocation' | 'ended-peer' | 'principal' | 'verifier-absent' | 'space-member'

/** The peer facts this check reads. */
export interface OwnerPeer {
  /** Caller identity fixed when the peer was created. */
  readonly principal: { readonly kind: string }
  /** Aborted when the peer connection ends. */
  readonly signal: AbortSignal
}

/**
 * Decide whether this peer is the local Host owner.
 * @param peer - the invocation peer, when the call has one.
 * @param verifier - space-peer-auth's member lookup, when that plugin is mounted.
 * @param member - the binding `verifier` returned for this peer.
 * @returns a denial, or undefined when the peer is the unbound Host owner.
 */
export function ownerDenial(
  peer: OwnerPeer | undefined,
  verifier: unknown,
  member: unknown,
): OwnerDenial | undefined {
  if (peer === undefined) return 'missing-invocation'
  if (peer.signal.aborted) return 'ended-peer'
  if (peer.principal.kind !== 'owner') return 'principal'
  if (typeof verifier !== 'function') return 'verifier-absent'
  if (member !== undefined) return 'space-member'
  return undefined
}
