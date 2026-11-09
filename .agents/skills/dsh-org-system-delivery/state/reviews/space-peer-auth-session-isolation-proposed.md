# Space peer identity and Session persistence

The original [Space peer design](space-peer-auth-proposed.md) registered the human identity in Typert's PrincipalMap. Session messages also use that map. The generated persistence review flags widened declarations for `agent/inbox/spliced`, `developer/message`, `session/title-llm-request` and `user/message`. The four profile endpoints do not write any of these message origins.

The owner approved Host-only metadata. Keep the verified Space and human identifiers in Host-only metadata attached to the exact bound Peer. Expose a lookup for the profile controller that accepts only a live bound Peer. Apply the profile endpoint allowlist at Gateway so it covers any invocation with that Peer, including direct dispatch. Retain the original login expiry, hash-backed revocation, cancellation and persona-page permission checks from the approved design. Keep the persisted PrincipalMap unchanged.

Verify that the four profile methods see the bound human identity, ordinary owner calls keep their existing permissions, the bound Peer is denied outside the allowlist, and the generated Session catalog matches the existing declarations.
