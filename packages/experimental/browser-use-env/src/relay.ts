/**
 * Reaches the browser's loopback debugging port from the Host without a Host listener on it: each connection runs a
 * small relay process in the environment that copies its stdio to the port.
 * @module
 */

import { request as httpRequest } from 'node:http'
import { createConnection, type Socket } from 'node:net'
import { RelayTunnel, type RelaySocket } from '@moonweaveai/orsus-mcp-client'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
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
  /** When `true` (Host same-world browser), connect directly over local loopback without spawning a relay subprocess. */
  readonly directLoopback?: boolean | undefined
}

/** The relay processes serving one environment browser. */
export class Relays {
  private readonly tunnel: RelayTunnel | undefined
  private readonly directSockets = new Set<Socket>()
  private closed = false
  /** Never aborts: the tunnel's `close` ends every relay, and callers bound each connection themselves. */
  private readonly signal = new AbortController().signal
  private readonly port: number
  private readonly maxRelays: number

  /** @param options - runtime, command, port, grace period, and process cap. */
  constructor(options: RelaysOptions) {
    this.port = options.port
    this.maxRelays = options.maxRelays
    this.tunnel = options.directLoopback === true
      ? undefined
      : new RelayTunnel({
        runtime: options.runtime, relayCommand: options.relayCommand, cwd: options.cwd,
        endpoint: { host: LOOPBACK_HOST, port: options.port }, graceMs: options.graceMs, maxConnections: options.maxRelays,
      })
  }

  /**
   * Start one relay process (or direct loopback socket in Host mode) connected to the debugging port.
   * @param signal - cancels the open relay or direct loopback socket.
   * @returns a duplex stream carrying the TCP connection.
   * @throws when the set is closed or its cap is reached.
   */
  open(signal: AbortSignal = this.signal): RelaySocket | (Socket & { readonly gone: Promise<void> }) {
    if (this.tunnel !== undefined) return this.tunnel.open(signal)
    if (this.closed) throw new Error('browser relay pool is closed')
    if (this.directSockets.size >= this.maxRelays) throw new Error('browser relay limit reached')
    const socket = createConnection({ host: LOOPBACK_HOST, port: this.port })
    this.directSockets.add(socket)
    const gone = new Promise<void>((resolve) => {
      socket.once('close', () => {
        this.directSockets.delete(socket)
        resolve()
      })
    })
    if (signal.aborted) {
      socket.destroy()
    } else {
      const onAbort = (): void => { socket.destroy() }
      signal.addEventListener('abort', onAbort, { once: true })
      socket.once('close', () => { signal.removeEventListener('abort', onAbort) })
    }
    return Object.assign(socket, { gone })
  }

  /**
   * Destroy every relay and wait until their processes report an outcome.
   * @returns resolution once no relay process remains.
   */
  async close(): Promise<void> {
    this.closed = true
    if (this.tunnel !== undefined) {
      await this.tunnel.close()
      return
    }
    for (const socket of [...this.directSockets]) socket.destroy()
    this.directSockets.clear()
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
      const socket = this.open(signal)
      const fail = (error: Error): void => { socket.destroy(); reject(error) }
      // Keep `agent: undefined` with `createConnection` and `connection: close`: Node's ClientRequest bypasses
      // `http.globalAgent` only when `agent` is unset (whereas `agent: false` instantiates a fresh `Agent` that
      // ignores `options.createConnection` and skips the relay socket).
      const request = httpRequest({
        agent: undefined,
        createConnection: () => socket,
        host: LOOPBACK_HOST,
        port: this.port,
        path,
        method: 'GET',
        headers: { connection: 'close' },
        signal,
      }, (response) => {
        const chunks: Buffer[] = []
        response.on('error', fail)
        response.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        response.on('end', () => {
          socket.destroy()
          const bodyText = Buffer.concat(chunks).toString('utf8')
          if (response.statusCode !== 200) {
            const snippet = bodyText.trim().slice(0, 300)
            reject(new Error(snippet === ''
              ? `browser answered HTTP ${String(response.statusCode)} for ${path}`
              : `browser answered HTTP ${String(response.statusCode)} for ${path}: ${snippet}`))
            return
          }
          try {
            resolve(JSON.parse(bodyText))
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
