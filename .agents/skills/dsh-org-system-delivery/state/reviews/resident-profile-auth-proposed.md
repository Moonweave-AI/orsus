# Resident profile authentication decision

P1 requires the profile Host controller to resolve the human principal from an authenticated invocation before it checks persona-page access. Production Typert peers identify a Host owner and carry no Space member identity. The browser Host uses one shared owner peer. Space login can resolve a human with an existing Space token, and the current Space Client drops that token after login.

## Space-bound peer option

Bind the existing authenticated Space login to a per-login, Space-bound peer at transport admission. Carry the verified Space and human principal as trusted invocation metadata. Remove the binding when it expires or when the login is revoked. The controller rejects an absent or unsupported peer. It checks that the persona page belongs to the bound Space and the principal still has active human membership and the required current page action. The method accepts resident and action data without an actor identifier or bearer token. This requires a transport work package before the profile controller.

## Verified bearer option

Keep the authenticated Host peer as a transport prerequisite. Accept an existing Space login credential for the requested operation and resolve it through Space on each call. Require current active human membership, the matching persona Space, and the current page action. Specify which transport boundaries can inspect, log, or persist credentials before implementation. The existing typed unary RPC path has no Space credential header. Any route that carries a credential needs explicit no-capture or redaction semantics. The Client retains the credential only in the active login scope and releases it on sign-out, Space or actor switch, or disposal.

## Mutations shared by either option

A fact correction checks resident ownership and current validity inside the SQLite update, records the verified human and Host time, and returns the same error for missing, foreign, and inactive facts. Recheck the persona grant before staging the write. A charter draft records the verified human through the resident charter service, checks the expected base and current write permission before staging, and preserves the applied revision. The profile lists threads through a read-only projection.
