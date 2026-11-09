# Proposed Space peer authentication amendment

The owner selected a Space identity bound to the RPC peer. The [existing proposal](resident-profile-auth-proposed.md) requires each binding to end when its source login expires or is revoked. [Space `whoami(token)`](../../../../../packages/workspace/space/src/index.ts) returns a principal but neither the login's expiry nor a verifier that can check it without keeping the raw token. The current work package excludes `packages/workspace/space`, which U1-1 owns. Implementation waits for an approved Space-owned reader and a non-overlapping work sequence.

## Space login reader

Add a Host-only `resolvePeerLogin(token)` method on the Space registry. It resolves the existing token hash and returns `{ spaceId, principalId, expiresAt, isCurrent }` only for a live login whose credential and active human membership belong to that Space. A human principal has kind `local-user` or `account`. Use the stored absolute expiry, including the same legacy expiry calculation as `whoami`. The verifier captures the login hash and the expected identity and expiry. On each invocation it re-reads the login, credential, principal, and membership and refuses an expired, missing, changed, or inactive binding. A password change currently leaves Space login rows valid. Any change to that policy requires its own decision.

Keep token hashing and login-table access in the Space registry. Add this reader as an independent, narrowly scoped change under `packages/workspace/space` and serialize it with U1-1.

## Peer binding

The optional `experimental/space-peer-auth` plugin exposes owner-authenticated `POST /api/space-peer.bind` and `POST /api/space-peer.unbind` routes through the existing Connection Host/Origin and browser authentication checks. The bind route accepts the Space login token in its Authorization header and returns a fresh high-entropy connection proof. The Host retains only a hash of the proof, the original expiry, the revocation verifier, and a distinct Peer with immutable `{ kind: 'space-member', spaceId, principalId }` and interactions disabled. Each bind creates a separate Peer. The shared browser owner Peer is never relabeled or used as a Space binding key.

Add an opt-in unary Peer resolver to the Connection shared Fetch dispatcher. For registered resident-profile endpoints it validates the connection proof from a dedicated header, checks the login verifier, and sends the bound Peer to Gateway. Missing, forged, expired, or revoked proofs fail closed on that endpoint. Unrelated calls keep their original transport Peer. The Gateway access policy admits only the registered profile operations for the new principal kind. The controller still verifies the persona's Space, active human membership, and current page permission at the operation and mutation staging points. Profile RPC arguments contain no actor id or credential.

Expiry, verifier refusal, explicit unbind, and plugin disposal remove the binding and dispose its Peer. Rejoining a Space requires a new bind after a binding has been revoked. Join bound unary request cancellation with the bound Peer's signal. Leave owner request cancellation semantics intact.

## Client and carrier scope

The existing Space login obtains the source token but its Client store discards it after selecting the actor. U1-5 will use the result of that existing login for the bind exchange and retain only the new connection proof in the active in-memory Client identity scope. It attaches the proof only to profile unary requests through the Connection adapter. Sign-out, actor or Space switch, and Client disposal clear the proof and unbind. An obsolete bind response must never replace the current identity. Coordinate any addition to `client/ui-space` with U1-1.

The shared Fetch dispatcher is used by the native Web HTTP bridge and the browser Worker direct Fetch tunnel. The proof is supported on profile unary calls on both. Stream and raw Gateway carriers receive no Space identity through this resolver. A carrier that cannot supply the proof must surface the profile operation as unavailable.

## Credential handling and verification

Treat both the login token and connection proof as secrets. Keep them out of URLs, Typert method arguments, log records, Session data, diagnostics, and persisted Client state. Keep the source token only for the exchange. Reject invalid input without echoing it. Verify the native Web and Worker unary paths with sentinel credentials and assert absence from logs, inspection events, and error responses. Browser-native network debugging can observe its own requests. A supported adapter that captures request headers or responses must omit the bind and unbind exchanges and the scoped proof header before it publishes or retains observations.

Exercise separate logins on the same owner transport, forged and expired proofs, login and membership removal, unbind, teardown, denied unrelated endpoints, and successful delivery of trusted Space identity to the controller. Check that an already admitted scoped request observes Peer cancellation and that ordinary owner RPCs still use their original identity.

The protocol package on disk is `packages/typert/protocol`. Declare the Space member principal through its existing `PrincipalMap` extension in the opt-in plugin. Keep shared carrier changes in `packages/client/connection` and use `packages/api/gateway` only where needed to preserve the existing Remote access and cancellation rules.
