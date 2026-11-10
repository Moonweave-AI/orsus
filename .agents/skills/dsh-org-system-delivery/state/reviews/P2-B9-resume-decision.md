# Watchdog SDK transport and authority

The existing SDK owns a child process over stdio. The draft monitor instead uses a bespoke loopback bridge that bypasses the typed Gateway and accepts owner authority. Its role also widens persisted Session principal types.

Add an opt-in SDK unary Host transport using the typed Gateway. Authenticate only a separate, revocable watchdog proof on the exact permitted endpoint. Keep the verified role out of persisted Session principal types, deny owner and general endpoints on this lane, and guard cancellation with the observed turn identity.

The existing worktree remains isolated. Independent package work can continue while the owner decides this scope.
