/**
 * Request header that carries a scoped Peer proof outside the Remote envelope. A Host plugin that scopes unary
 * endpoints with `scopeUnaryPeer` verifies it; the shared handler refuses it on every endpoint without such a resolver.
 * @module @moonweaveai/cantilune-client-connection/src/peer-proof.ts
 */

/** Lowercase header name the Space peer client attaches to proof-bearing requests. */
export const PEER_PROOF_HEADER = 'x-dsh-space-peer-proof'
