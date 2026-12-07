/**
 * Leases the GPU environment and mounts a subprocess runtime over its connection, so relay processes run inside it.
 * @module @moonweaveai/cantilune-experimental-media-comfyui/world
 */

import { Context } from '@moonweaveai/cordis'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { MediaError } from '@moonweaveai/cantilune-experimental-media'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import RemoteHelperSubprocessRuntime from '@moonweaveai/cantilune-subprocess-remote-helper'
import type {} from '@moonweaveai/cantilune-remote-helper'

/** The execution world of the environment: where its processes run, held until closed. */
export interface ComfyWorld {
  /** Starts processes inside the environment. */
  readonly subprocess: SubprocessRuntime
  /** Working directory of started processes: the helper's workspace in an isolated environment, the Host process directory otherwise. */
  readonly workspace: string
  /**
   * Stop the runtime, drop the connection name, and release the lease. Safe to call more than once.
   * @returns resolution once everything is released.
   */
  close(): Promise<void>
}

/**
 * Acquire the execution world of the configured environment.
 * @param signal - cancels the acquisition.
 * @returns the world; the caller closes it exactly once.
 * @throws MediaError `MEDIA_PROVIDER_NOT_CONFIGURED` when the Host environment has no subprocess runtime mounted.
 */
export type WorldOpener = (signal: AbortSignal) => Promise<ComfyWorld>

/**
 * Build the opener that leases the environment. An isolated environment runs processes through its remote-helper
 * connection; the Host environment uses its mounted subprocess runtime.
 * @param ctx - context supplying environments and the remote-helper registry.
 * @param environment - environment that runs the ComfyUI server.
 * @returns the opener.
 */
export function leasedWorldOpener(ctx: Context, environment: EnvironmentId): WorldOpener {
  let sequence = 0
  return async (signal) => {
    const name = `media-comfyui:${environment}:${++sequence}`
    const lease = await ctx.environments.lease(environment, { id: name, kind: 'system', priority: 'work' }, signal)
    let stop: () => Promise<void> = () => Promise.resolve()
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => closing ??= (async () => {
      try {
        await stop()
      } finally {
        await lease.release()
      }
    })()
    try {
      const { connection } = lease
      if (connection.kind === 'host') {
        const subprocess = connection.providers.subprocess
        if (subprocess === undefined) {
          throw new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', `Environment "${environment}" is the Host world and has no subprocess runtime mounted.`)
        }
        return { subprocess, workspace: process.cwd(), close }
      }
      // The job owns this runtime and needs it for cancellation while the provider fiber unloads.
      const realm = new Context()
      stop = () => realm.fiber.dispose()
      realm.provide('remoteHelper', ctx.remoteHelper)
      realm.remoteHelper.registerConnection(name, connection.connection)
      const fiber = realm.plugin(RemoteHelperSubprocessRuntime, { connection: name })
      stop = async () => {
        try {
          await fiber.dispose()
        } finally {
          await realm.fiber.dispose()
        }
      }
      await fiber
      const subprocess = realm.get('subprocess')
      /* v8 ignore next 3 -- the plugin awaited above provides the service. */
      if (subprocess === undefined) {
        throw new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', 'The remote-helper subprocess runtime did not mount.')
      }
      return { subprocess, workspace: (await connection.connection.ready).workspace, close }
    } catch (error) {
      await close()
      throw error
    }
  }
}
