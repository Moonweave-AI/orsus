/**
 * Helper links: the SSH runtime seam of the provider and its default
 * `@moonweaveai/dsh-ssh` implementation.
 * @module @moonweaveai/dsh-experimental-environment-ssh/link
 */

import { Context } from '@moonweaveai/cordis'
import { SshConnection } from '@moonweaveai/dsh-ssh'
import { z } from 'zod'
import type { SshAliasConfig } from './alias.ts'

/** One live, non-reconnecting helper session to an SSH host. */
export interface SshHelperLink {
  /**
   * Send one helper RPC.
   * @param method - helper operation name.
   * @param params - JSON request fields validated by the helper.
   * @param signal - cancels the request; completed remote effects are not undone.
   * @returns the raw helper response for the caller to validate.
   */
  request(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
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
   * @param signal - cancels the attempt; the attempt settles within the connection's request timeout.
   * @returns a verified link.
   */
  open(alias: string, config: SshAliasConfig, signal?: AbortSignal): Promise<SshHelperLink>
}

/**
 * Link factory over `@moonweaveai/dsh-ssh`: each link owns one `SshConnection` in its own
 * Cordis context, so aliases never share the `ctx.ssh` slot of the Host context.
 */
export const sshConnectionLinks: SshHelperLinkFactory = {
  async open(alias, config, signal) {
    signal?.throwIfAborted()
    const root = new Context()
    const fiber = root.plugin(SshConnection, { host: alias, ...config })
    try {
      await fiber
      signal?.throwIfAborted()
    } catch (error: unknown) {
      await fiber.dispose()
      throw error
    }
    return {
      request: (method, params, requestSignal) => root.ssh.request(method, params, z.unknown(), requestSignal),
      dispose: () => fiber.dispose(),
    }
  },
}
