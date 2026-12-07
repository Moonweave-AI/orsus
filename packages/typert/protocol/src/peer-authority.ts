/** In-process unary authority attached to an exact Peer instance. */

import type { PeerScope } from './types.ts'

const unaryRestriction = Symbol.for('@moonweaveai/cantilune-typert-protocol/peer-unary-restriction.v1')

interface RestrictedPeerScope extends PeerScope {
  readonly [unaryRestriction]?: (endpoint: string) => boolean
}

/**
 * Fix the unary endpoints an in-process Peer may use through an authenticated carrier.
 * @param peer - the Peer being created.
 * @param endpoints - exact allowed endpoint names, copied at registration.
 * @throws Error when this Peer already has a restriction.
 */
export function restrictPeerToUnary(peer: PeerScope, endpoints: readonly string[]): void {
  if (Object.hasOwn(peer, unaryRestriction)) throw new Error('typert: Peer unary authority is already fixed')
  const allowed = new Set(endpoints)
  Object.defineProperty(peer, unaryRestriction, { value: (endpoint: string) => allowed.has(endpoint) })
}

/**
 * Read the unary restriction of the exact in-process Peer.
 * @param peer - the carrier's Peer instance.
 * @returns an endpoint test for a restricted Peer, or undefined for an ordinary Peer.
 */
export function peerUnaryRestriction(peer: PeerScope): ((endpoint: string) => boolean) | undefined {
  return Object.hasOwn(peer, unaryRestriction) ? (peer as RestrictedPeerScope)[unaryRestriction] : undefined
}
