/**
 * Reaches the VNC server on the environment's loopback without a Host listener: a relay process in the environment
 * copies its stdio to the server's port, and the Host reads and writes the RFB byte stream through it.
 * @module @moonweaveai/cantilune-experimental-client-ui-environment-view/vnc
 */

import type { Duplex } from 'node:stream'
import type { WorldOpener } from '@moonweaveai/cantilune-experimental-browser-use-env'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { RelayTunnel } from '@moonweaveai/cantilune-mcp-client'

/** Address the VNC server listens on inside the environment; the server binds loopback only. */
const LOOPBACK_HOST = '127.0.0.1'

/** One open byte channel to the environment's VNC server. */
export interface VncChannel {
  /** Duplex byte stream of the RFB protocol; destroying it ends the relay process. */
  readonly socket: Duplex
  /**
   * Destroy the stream, wait for the relay process to end, and release the environment lease. Idempotent.
   * @returns resolution once the process is gone and the lease is released.
   */
  close(): Promise<void>
}

/**
 * Open a byte channel to the VNC server of one environment.
 * @param environmentId - environment whose desktop to reach.
 * @param workspace - working directory inside the environment.
 * @param signal - cancels the open.
 * @returns the open channel; the caller closes it exactly once.
 */
export type VncOpener = (environmentId: EnvironmentId, workspace: string, signal: AbortSignal) => Promise<VncChannel>

/** Settings of {@link relayVncOpener}. */
export interface RelayVncOptions {
  /** Executable inside the environment that runs the relay source (`node`). */
  readonly relayCommand: string
  /** VNC server port on the environment's loopback. */
  readonly port: number
  /** Milliseconds a relay process may take to exit before it is abandoned. */
  readonly graceMs: number
}

/**
 * Build the opener that leases the environment through a world opener and forwards the VNC port through a relay process.
 * @param openWorld - acquires the execution world of an environment.
 * @param options - relay command, port, and grace period.
 * @returns the opener.
 */
export function relayVncOpener(openWorld: WorldOpener, options: RelayVncOptions): VncOpener {
  return async (environmentId, workspace, signal) => {
    const world = await openWorld({ environmentId, workspace, signal })
    const tunnel = new RelayTunnel({
      runtime: world.subprocess, relayCommand: options.relayCommand, cwd: world.workspace,
      endpoint: { host: LOOPBACK_HOST, port: options.port }, graceMs: options.graceMs, maxConnections: 1,
    })
    let socket: Duplex
    try {
      socket = tunnel.open(signal)
    } catch (error) {
      await world.close()
      throw error
    }
    let closing: Promise<void> | undefined
    return {
      socket,
      close: () => closing ??= (async () => {
        try {
          socket.destroy()
          await tunnel.close()
        } finally {
          await world.close()
        }
      })(),
    }
  }
}
