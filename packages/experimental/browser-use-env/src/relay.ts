/**
 * Reaches the browser's loopback debugging port from the Host without a Host listener on it: each connection runs a
 * small relay process in the environment that copies its stdio to the port.
 * @module
 */

import { request as httpRequest } from 'node:http'
import { RelayTunnel, type RelaySocket } from '@moonweaveai/dsh-mcp-client/src/relay.ts'
import type { SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import { WebSocket, type RawData } from 'ws'

/** Address the browser's debugging port listens on inside the environment. */
const LOOPBACK_HOST = '127.0.0.1'

/**
 * Text of one WebSocket message. `ws` delivers `nodebuffer` data unless `binaryType` is changed, and no socket here changes it.
 * @param data - the message payload.
 * @returns its UTF-8 text.
 */
export function frameText(data: RawData): string {
  return (data as Buffer).toString('utf8')
}

/** Inputs of one {@link Relays}. */
export interface RelaysOptions {
  /** Runtime that starts relay processes in the environment. */
  readonly runtime: SubprocessRuntime
  /** Executable inside the environment that runs the relay source. */
  readonly relayCommand: string
  /** Working directory inside the environment. */
  readonly cwd: string
  /** Debugging port inside the environment. */
  readonly port: number
  /** Milliseconds a relay may take to exit after termination. */
  readonly graceMs: number
  /** Maximum simultaneously open relay processes. */
  readonly maxRelays: number
}

/** The relay processes serving one environment browser. */
export class Relays {
  private readonly tunnel: RelayTunnel
  /** Never aborts: the tunnel's `close` ends every relay, and callers bound each connection themselves. */
  private readonly signal = new AbortController().signal
  private readonly port: number

  /** @param options - runtime, command, port, grace period, and process cap. */
  constructor(options: RelaysOptions) {
    this.port = options.port
    this.tunnel = new RelayTunnel({
      runtime: options.runtime, relayCommand: options.relayCommand, cwd: options.cwd,
      endpoint: { host: LOOPBACK_HOST, port: options.port }, graceMs: options.graceMs, maxConnections: options.maxRelays,
    })
  }

  /**
   * Start one relay process connected to the debugging port.
   * @returns a duplex stream carrying the TCP connection.
   * @throws when the set is closed or its cap is reached.
   */
  open(): RelaySocket {
    return this.tunnel.open(this.signal)
  }

  /**
   * Destroy every relay and wait until their processes report an outcome.
   * @returns resolution once no relay process remains.
   */
  close(): Promise<void> {
    return this.tunnel.close()
  }

  /**
   * Fetch one JSON document from the browser's HTTP debugging interface.
   * @param path - request path such as `/json/version`.
   * @param signal - cancels both the request and its relay.
   * @returns the parsed body.
   * @throws when the browser does not answer 200 with JSON.
   */
  getJson(path: string, signal: AbortSignal = this.signal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = this.tunnel.open(signal)
      const fail = (error: Error): void => { socket.destroy(); reject(error) }
      const request = httpRequest({ createConnection: () => socket, host: LOOPBACK_HOST, port: this.port, path, method: 'GET', signal }, (response) => {
        const chunks: Buffer[] = []
        response.on('error', fail)
        response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        response.on('end', () => {
          socket.destroy()
          if (response.statusCode !== 200) {
            reject(new Error(`browser answered HTTP ${String(response.statusCode)} for ${path}`))
            return
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (error) {
            reject(new Error(`browser answered ${path} with invalid JSON`, { cause: error }))
          }
        })
      })
      request.on('error', fail)
      request.end()
    })
  }

  /**
   * Open a WebSocket to the browser's debugging interface.
   * @param path - WebSocket path from `/json/version`.
   * @param maxPayload - largest message accepted, in bytes.
   * @returns the connecting socket; closing it ends its relay process.
   */
  connect(path: string, maxPayload: number): WebSocket {
    const socket = this.open()
    const ws = new WebSocket(`ws://${LOOPBACK_HOST}:${this.port}${path}`, { createConnection: () => socket, maxPayload, perMessageDeflate: false })
    ws.once('close', () => { socket.destroy() })
    return ws
  }
}
