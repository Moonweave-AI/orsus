/**
 * Reaches the browser's loopback debugging port from the Host without a Host listener on it: each connection runs a
 * small relay process in the environment that copies its stdio to the port.
 * @module
 */

import { request as httpRequest } from 'node:http'
import { Duplex } from 'node:stream'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import { WebSocket, type RawData } from 'ws'

/** Protocol constant: the program the relay command runs (`<command> -e <source> <port>`). */
export const RELAY_SOURCE = [
  "const net=require('node:net');",
  "const s=net.connect({host:'127.0.0.1',port:Number(process.argv[1])});",
  "s.once('connect',()=>{process.stdin.pipe(s);s.pipe(process.stdout)});",
  "s.on('error',e=>{process.stderr.write('relay: '+(e.code||e.message));process.exit(1)});",
  "s.on('close',()=>{process.stdin.destroy();process.stdout.end()});",
].join('')

const MAX_DIAGNOSTIC_CHARS = 200

/**
 * Text of one WebSocket message. `ws` delivers `nodebuffer` data unless `binaryType` is changed, and no socket here changes it.
 * @param data - the message payload.
 * @returns its UTF-8 text.
 */
export function frameText(data: RawData): string {
  return (data as Buffer).toString('utf8')
}

/* jscpd:ignore-start */ // Same stdio relay as mcp-client's RelaySocket; sharing needs an export from that package.
/** Duplex stream over the stdio of one relay process; destroying it terminates the process. */
export class RelaySocket extends Duplex {
  private diagnostic = ''
  /** Resolves once the relay process is gone. */
  readonly gone: Promise<void>

  /**
   * @param handle - the relay process.
   * @param graceMs - milliseconds to wait for the process to exit after termination.
   * @param port - debugging port, named in failure messages.
   */
  constructor(private readonly handle: SubprocessHandle, private readonly graceMs: number, port: number) {
    super()
    handle.stdout?.on('data', (chunk: Buffer) => { if (!this.push(chunk)) handle.stdout?.pause() })
    handle.stdout?.on('end', () => { void this.gone.finally(() => this.push(null)) })
    handle.stdout?.on('error', (error) => { this.destroy(error) })
    handle.stdin?.on('error', (error) => { this.destroy(error) })
    handle.stderr?.on('data', (chunk: Buffer) => {
      this.diagnostic = (this.diagnostic + chunk.toString('utf8')).slice(0, MAX_DIAGNOSTIC_CHARS)
    })
    this.gone = handle.done.then(
      (outcome) => {
        if (outcome.exitCode !== 0) {
          this.destroy(new Error(`browser port ${port} is not reachable (relay exit code ${String(outcome.exitCode)}) ${this.diagnostic}`.trimEnd()))
        }
      },
      (error: unknown) => { this.destroy(error instanceof Error ? error : new Error(String(error))) },
    )
  }

  /**
   * Accepts the `net.Socket` option that a pipe does not have.
   * @returns this stream.
   */
  setNoDelay(): this { return this }
  /**
   * Accepts the `net.Socket` timeout that a pipe does not have.
   * @returns this stream.
   */
  setTimeout(): this { return this }

  override _read(): void {
    this.handle.stdout?.resume()
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.handle.stdin?.write(chunk, callback)
  }

  override _final(callback: (error?: Error | null) => void): void {
    const stdin = this.handle.stdin
    // A relay that already exited has closed its input; ending it would never call back.
    if (stdin?.writable === true) stdin.end(callback)
    else callback()
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.handle.terminate()
    const timer = setTimeout(callback, this.graceMs, error)
    void this.handle.waitForExit().then(() => { clearTimeout(timer); callback(error) }, () => { clearTimeout(timer); callback(error) })
  }
}
/* jscpd:ignore-end */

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
  private readonly sockets = new Set<RelaySocket>()
  private closed = false

  /** @param options - runtime, command, port, grace period, and process cap. */
  constructor(private readonly options: RelaysOptions) {}

  /* jscpd:ignore-start */
  /**
   * Start one relay process connected to the debugging port.
   * @returns a duplex stream carrying the TCP connection.
   * @throws when the set is closed or its cap is reached.
   */
  open(): RelaySocket {
    if (this.closed) throw new Error('browser port forward is closed')
    const { runtime, relayCommand, cwd, port, graceMs, maxRelays } = this.options
    if (this.sockets.size >= maxRelays) throw new Error(`browser port forward is at its limit of ${maxRelays} connections`)
    const handle = runtime.spawn({
      argv: [relayCommand, '-e', RELAY_SOURCE, String(port)],
      cwd, env: {}, graceMs,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    const socket = new RelaySocket(handle, graceMs, port)
    this.sockets.add(socket)
    void socket.gone.finally(() => { this.sockets.delete(socket) })
    return socket
  }

  /**
   * Destroy every relay and wait until their processes report an outcome.
   * @returns resolution once no relay process remains.
   */
  async close(): Promise<void> {
    this.closed = true
    const open = [...this.sockets]
    for (const socket of open) socket.destroy()
    await Promise.all(open.map(socket => socket.gone))
  }
  /* jscpd:ignore-end */

  /**
   * Fetch one JSON document from the browser's HTTP debugging interface.
   * @param path - request path such as `/json/version`.
   * @returns the parsed body.
   * @throws when the browser does not answer 200 with JSON.
   */
  getJson(path: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const socket = this.open()
      const request = httpRequest({ createConnection: () => socket, host: '127.0.0.1', port: this.options.port, path, method: 'GET' }, (response) => {
        const chunks: Buffer[] = []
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
      request.on('error', (error) => { socket.destroy(); reject(error) })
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
    const ws = new WebSocket(`ws://127.0.0.1:${this.options.port}${path}`, { createConnection: () => socket, maxPayload, perMessageDeflate: false })
    ws.once('close', () => { socket.destroy() })
    return ws
  }
}
