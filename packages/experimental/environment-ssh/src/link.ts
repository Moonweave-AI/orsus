/**
 * Helper links: the SSH runtime seam of the provider and its default
 * `@moonweaveai/cantilune-ssh` implementation.
 * @module @moonweaveai/cantilune-experimental-environment-ssh/link
 */

import { Context } from '@moonweaveai/cordis'
import type { RemoteHelperConnection } from '@moonweaveai/cantilune-remote-helper'
import { SshConnection } from '@moonweaveai/cantilune-ssh'
import type { SshAliasConnectionConfig } from './alias.ts'

/** One live, non-reconnecting helper session to an SSH host. */
export interface SshHelperLink {
  /**
   * Verified helper connection over the session. Requests, process observation, stream forwarding,
   * and PTC launch coordinates all use this one connection; the link owns it, so callers must not
   * `dispose()` it.
   */
  readonly connection: RemoteHelperConnection
  /**
   * Run remote helper cleanup, then release the SSH session; idempotent.
   * @returns resolution once the session is released.
   */
  dispose(): Promise<void>
}

/** Opens helper links; the provider owns every link it opens. */
export interface SshHelperLinkFactory {
  /**
   * Connect to the helper of one alias and verify its identity.
   * @param alias - OpenSSH host alias.
   * @param config - deployment-owned helper coordinates for `alias`.
   * @param signal - cancels the attempt; the SSH process is stopped and the call rejects without waiting for the handshake deadline.
   * @returns a verified link.
   */
  open(alias: string, config: SshAliasConnectionConfig, signal?: AbortSignal): Promise<SshHelperLink>
}

/**
 * Link factory over `@moonweaveai/cantilune-ssh`: each link owns one `SshConnection` in its own
 * Cordis context, so aliases never share the `ctx.ssh` slot of the Host context.
 */
export const sshConnectionLinks: SshHelperLinkFactory = {
  async open(alias, config, signal) {
    signal?.throwIfAborted()
    // Disposing a Cordis fiber waits for its startup to settle, so a cancelled handshake is stopped
    // through the connection itself: disposing it kills the SSH process and fails the startup.
    let connection: SshConnection | undefined
    const adopt = (owned: SshConnection): void => { connection = owned }
    class OwnedSshConnection extends SshConnection {
      constructor(ctx: Context, owned: ConstructorParameters<typeof SshConnection>[1]) {
        super(ctx, owned)
        adopt(this)
      }
    }
    const root = new Context()
    const fiber = root.plugin(OwnedSshConnection, { host: alias, ...config })
    const cancelled = Promise.withResolvers<never>()
    const onAbort = (): void => { cancelled.reject(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([fiber, cancelled.promise])
    } catch (error: unknown) {
      await connection?.dispose()
      await fiber.dispose()
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
    return {
      connection: root.ssh,
      dispose: () => fiber.dispose(),
    }
  },
}
