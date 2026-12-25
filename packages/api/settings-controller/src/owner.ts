/**
 * Owner-session check shared by the Remote namespaces that edit the Host's profile or its connections.
 *
 * @module @moonweaveai/orsus-api-settings-controller/src/owner.ts
 */

import type { Context } from '@moonweaveai/cordis'
import { principalOf, RemoteError } from '@moonweaveai/orsus-typert-protocol'

/**
 * Refuse a caller that is not the owner session. Peers outside the owner reach a Remote only through the Peer
 * endpoint allowlist, which these namespaces are deliberately absent from; this check keeps them closed if an
 * allowlist ever names them.
 * @param ctx - the controller's context, carrying the current invocation.
 * @param code - the namespace's `forbidden` code.
 * @param message - the refusal shown to the caller.
 * @throws RemoteError with `code` when a non-owner principal is calling.
 */
export function requireOwner(ctx: Context, code: 'mcp/forbidden' | 'plugin-config/forbidden' | 'skill-folders/forbidden', message: string): void {
  if (principalOf(ctx.invocation) !== undefined) throw new RemoteError(code, message, {})
}
