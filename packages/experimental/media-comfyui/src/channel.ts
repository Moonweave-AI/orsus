/**
 * Channel to the ComfyUI server: the environment world, a relay tunnel into it, and the HTTP transport over the tunnel.
 * @module @moonweaveai/dsh-experimental-media-comfyui/channel
 */

import { RelayTunnel } from '@moonweaveai/dsh-mcp-client/src/relay.ts'
import { assertLoopbackHost, type Config } from './config.ts'
import { tunnelTransport, type ComfyTransport } from './transport.ts'
import type { WorldOpener } from './world.ts'

/** An open path to the server; the owner closes it when its job ends. */
export interface ComfyChannel {
  /** Sends HTTP requests to the server. */
  readonly transport: ComfyTransport
  /**
   * End every relay process, then release the environment world.
   * @returns resolution once everything is released.
   */
  close(): Promise<void>
}

/**
 * Open a channel for one job.
 * @param signal - cancels the opening.
 * @returns the channel.
 */
export type ChannelOpener = (signal: AbortSignal) => Promise<ComfyChannel>

/** Settings the default channel uses. */
export type ChannelSettings = Pick<Config, 'host' | 'port' | 'relayCommand' | 'relayGraceMs' | 'maxConnections' | 'requestTimeoutMs' | 'maxOutputBytes'>

/**
 * Build the default channel opener: relay processes in the environment connect to the server's port.
 * @param open - acquires the environment world.
 * @param settings - server address, relay command, limits, and timeout.
 * @returns the opener.
 * @throws Error if the server address is outside the environment's loopback.
 */
export function relayChannelOpener(open: WorldOpener, settings: ChannelSettings): ChannelOpener {
  assertLoopbackHost(settings.host)
  return async (signal) => {
    const world = await open(signal)
    const tunnel = new RelayTunnel({
      runtime: world.subprocess, relayCommand: settings.relayCommand, cwd: world.workspace,
      endpoint: { host: settings.host, port: settings.port }, graceMs: settings.relayGraceMs, maxConnections: settings.maxConnections,
    })
    return {
      transport: tunnelTransport({
        connect: tunnelSignal => tunnel.open(tunnelSignal), host: settings.host, port: settings.port,
        requestTimeoutMs: settings.requestTimeoutMs, maxResponseBytes: settings.maxOutputBytes,
      }),
      close: async () => {
        try {
          await tunnel.close()
        } finally {
          await world.close()
        }
      },
    }
  }
}
