/** Subprocess runtime and environment lease for an attached desktop. @module */

import type { Context } from '@moonweaveai/cordis'
import type { WorldOpener } from '@moonweaveai/cantilune-experimental-browser-use-env'
import RemoteHelperSubprocessRuntime from '@moonweaveai/cantilune-subprocess-remote-helper'
import { EnvironmentViewError } from './errors.ts'

/**
 * Build the desktop world opener. Failed setup disposes every acquired resource before rejecting.
 * @param ctx - Host context with environment leases and the remote-helper registry.
 * @returns an opener that owns its subprocess runtime until its caller closes it.
 */
export function leasedDesktopWorld(ctx: Context): WorldOpener {
  let sequence = 0
  return async ({ environmentId, workspace, signal }) => {
    const helper = ctx.get('remoteHelper')
    if (helper === undefined) {
      throw new EnvironmentViewError('Mount the remote helper to connect the desktop relay.', 'VIEW_CONNECT')
    }
    const name = `environment-view:${environmentId}:${++sequence}`
    const lease = await ctx.environments.lease(environmentId, { id: name, kind: 'system', priority: 'work' }, signal)
    let unregister: (() => void | Promise<void>) | undefined
    let fiber: ReturnType<Context['plugin']> | undefined
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= (async () => {
      try {
        await fiber?.dispose()
      } finally {
        try {
          await unregister?.()
        } finally {
          await lease.release()
        }
      }
    })()
    try {
      signal.throwIfAborted()
      if (lease.connection.kind !== 'remote-helper') {
        throw new EnvironmentViewError('The desktop relay requires a remote-helper environment.', 'VIEW_UNSUPPORTED')
      }
      unregister = helper.registerConnection(name, lease.connection.connection)
      const realm = ctx.isolate('subprocess')
      fiber = realm.plugin(RemoteHelperSubprocessRuntime, { connection: name })
      await fiber
      signal.throwIfAborted()
      const subprocess = realm.get('subprocess')
      if (subprocess === undefined) throw new EnvironmentViewError('The remote subprocess runtime did not mount.', 'VIEW_CONNECT')
      return { subprocess, workspace, close }
    } catch (error) {
      try {
        await close()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Desktop relay setup and cleanup failed.')
      }
      throw error
    }
  }
}
