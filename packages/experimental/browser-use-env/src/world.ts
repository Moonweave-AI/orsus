/** Opens the execution world of an environment for the browser runtime. @module */

import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import RemoteHelperSubprocessRuntime from '@moonweaveai/orsus-subprocess-remote-helper'
import type { BrowserWorld } from './chromium.ts'
import { BrowserEnvironmentError } from './errors.ts'
import type {} from '@moonweaveai/orsus-remote-helper'

/** What a world opener is asked for. */
export interface WorldRequest {
  /** Environment the browser runs in. */
  readonly environmentId: EnvironmentId
  /** Working directory inside the environment. */
  readonly workspace: string
  /** Cancels the request. */
  readonly signal: AbortSignal
}

/**
 * Acquire the execution world of one environment.
 * @param request - environment, workspace, and cancellation.
 * @returns the world; the caller closes it exactly once.
 * @throws BrowserEnvironmentError `BROWSER_ENV_UNSUPPORTED` when the environment is the Host's own world.
 */
export type WorldOpener = (request: WorldRequest) => Promise<BrowserWorld>

/** Options customizing {@link leasedWorldOpener}. */
export interface LeasedWorldOpenerOptions {
  /** When `true`, accept Host (`same-world`) connections that supply a local subprocess runtime. */
  readonly allowHostWorld?: boolean | undefined
}

/**
 * Build the opener that leases the environment and mounts a remote-helper subprocess runtime over its connection.
 * @param ctx - Host context supplying environments and the remote-helper registry.
 * @param label - names the lease and connection of this consumer; defaults to the browser runtime's.
 * @param options - optional Host-world support toggle.
 * @returns the opener.
 */
export function leasedWorldOpener(ctx: Context, label = 'browser', options: LeasedWorldOpenerOptions = {}): WorldOpener {
  let sequence = 0
  return async ({ environmentId, workspace, signal }) => {
    const lease = await ctx.environments.lease(environmentId, { id: `${label}:${environmentId}`, kind: 'system', priority: 'work' }, signal)
    const { connection } = lease
    if (connection.kind === 'host' && options.allowHostWorld === true && connection.providers.subprocess !== undefined) {
      let closing: Promise<void> | undefined
      return {
        subprocess: connection.providers.subprocess,
        workspace,
        hostWorld: true,
        close: () => closing ??= lease.release(),
      }
    }
    if (connection.kind !== 'remote-helper') {
      await lease.release()
      throw new BrowserEnvironmentError(
        'The browser runs only inside an isolated environment; the Agent is bound to the Host environment.',
        'BROWSER_ENV_UNSUPPORTED',
      )
    }
    const name = `${label}-use-env:${environmentId}:${++sequence}`
    const unregister = ctx.remoteHelper.registerConnection(name, connection.connection)
    const realm = ctx.isolate('subprocess')
    const fiber = realm.plugin(RemoteHelperSubprocessRuntime, { connection: name })
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= (async () => {
      try {
        await fiber.dispose()
      } finally {
        try {
          await unregister()
        } finally {
          await lease.release()
        }
      }
    })()
    try {
      await fiber
    } catch (error) {
      await close()
      throw error
    }
    // A plugin-scoped `ctx` cannot read the isolated service as a property; `get` resolves it through the realm.
    const subprocess = realm.get('subprocess')
    /* v8 ignore next 4 -- the plugin awaited above provides the service. */
    if (subprocess === undefined) {
      await close()
      throw new BrowserEnvironmentError('The remote-helper subprocess runtime did not mount.', 'BROWSER_ENV_UNSUPPORTED')
    }
    let display: string | undefined
    let attachExisting = false
    const gui = typeof ctx.environments.guiStatus === 'function' ? ctx.environments.guiStatus(environmentId) : undefined
    if (gui !== undefined && (gui.running || gui.services.includes('browser'))) {
      display = ':99'
      attachExisting = true
    }
    return {
      subprocess,
      workspace,
      ...(display === undefined ? {} : { display }),
      ...(attachExisting ? { attachExisting: true } : {}),
      close,
    }
  }
}
