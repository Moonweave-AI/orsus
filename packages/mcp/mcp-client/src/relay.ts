/**
 * Port forwarding for MCP servers that listen on loopback inside an environment: each connection runs a small
 * relay process in the environment that copies its stdio to the server's TCP port, and a fetch adapter speaks HTTP
 * over that pipe. Nothing listens on the Host.
 *
 * @module
 */

import { request as httpRequest } from 'node:http'
import { Duplex, Readable } from 'node:stream'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { FetchLike } from '@modelcontextprotocol/client'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { asError } from './subprocess-transport.ts'

/** Protocol constant: the program the relay command runs (`<command> -e <source> <host> <port>`). */
export const RELAY_SOURCE = [
  "const net=require('node:net');",
  'const [host,port]=process.argv.slice(1);',
  'const s=net.connect({host,port:Number(port)});',
  "s.once('connect',()=>{process.stdin.pipe(s);s.pipe(process.stdout)});",
  "s.on('error',e=>{process.stderr.write('relay: '+(e.code||e.message));process.exit(1)});",
  "s.on('close',()=>{process.stdin.destroy();process.stdout.end()});",
].join('')

/** Longest relay diagnostic kept for an error message. */
const MAX_DIAGNOSTIC_CHARS = 200

/** Where the relay connects, from the environment's point of view. */
export interface RelayEndpoint {
  /** Loopback host name or address. */
  readonly host: string
  /** TCP port. */
  readonly port: number
}

/** Inputs of one {@link RelayTunnel}. */
export interface RelayTunnelOptions {
  /** Runtime that starts relay processes in the environment. */
  readonly runtime: SubprocessRuntime
  /** Executable inside the environment that runs the relay source (`node`). */
  readonly relayCommand: string
  /** Working directory inside the environment. */
  readonly cwd: string
  /** Server address inside the environment. */
  readonly endpoint: RelayEndpoint
  /** Milliseconds a relay may take to exit before it is terminated. */
  readonly graceMs: number
  /** Maximum simultaneously open relay processes. */
  readonly maxConnections: number
}

/** Duplex stream over the stdio of one relay process; destroying it terminates the process. */
export class RelaySocket extends Duplex {
  /** Resolves once the relay process is gone. */
  readonly gone: Promise<void>
  private diagnostic = ''

  /**
   * @param handle - the relay process.
   * @param graceMs - milliseconds to wait for the process to exit after it is terminated.
   * @param endpoint - server address, named in failure messages.
   */
  constructor(private readonly handle: SubprocessHandle, private readonly graceMs: number, endpoint: RelayEndpoint) {
    super()
    handle.stdout?.on('data', (chunk: Buffer) => { if (!this.push(chunk)) handle.stdout?.pause() })
    // Ending the readable first would hide a non-zero exit behind a bare "socket hang up".
    handle.stdout?.on('end', () => { void this.gone.finally(() => this.push(null)) })
    handle.stdout?.on('error', (error) => { this.destroy(error) })
    handle.stdin?.on('error', (error) => { this.destroy(error) })
    handle.stderr?.on('data', (chunk: Buffer) => {
      this.diagnostic = (this.diagnostic + chunk.toString('utf8')).slice(0, MAX_DIAGNOSTIC_CHARS)
    })
    this.gone = handle.done.then(
      (outcome) => {
        if (outcome.exitCode !== 0) {
          this.destroy(new Error(`port forward to ${endpoint.host}:${endpoint.port} failed${this.diagnostic === '' ? '' : `: ${this.diagnostic}`}`))
        }
      },
      (error: unknown) => { this.destroy(asError(error)) },
    )
  }

  /**
   * Socket option the HTTP client sets; a pipe has none, so this is a no-op.
   * @returns this stream.
   */
  setNoDelay(): this { return this }
  /**
   * Socket option the HTTP client sets; a pipe has none, so this is a no-op.
   * @returns this stream.
   */
  setKeepAlive(): this { return this }
  /**
   * Socket option the HTTP client sets; a pipe has none, so this is a no-op.
   * @returns this stream.
   */
  setTimeout(): this { return this }
  /**
   * Socket option the HTTP client sets; a pipe has none, so this is a no-op.
   * @returns this stream.
   */
  ref(): this { return this }
  /**
   * Socket option the HTTP client sets; a pipe has none, so this is a no-op.
   * @returns this stream.
   */
  unref(): this { return this }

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
    Promise.race([this.handle.waitForExit(), new Promise<boolean>(resolve => setTimeout(resolve, this.graceMs, false))])
      .then(() => { callback(error) }, (waitError: unknown) => { callback(error ?? asError(waitError)) })
  }
}

/** The set of relay processes serving one MCP connection generation. */
export class RelayTunnel {
  private readonly sockets = new Set<RelaySocket>()
  private closed = false

  /**
   * @param options - runtime, command, endpoint, grace period, and connection cap.
   */
  constructor(private readonly options: RelayTunnelOptions) {}

  /**
   * Start one relay process connected to the server port.
   * @param signal - cancels the connection.
   * @returns a duplex stream carrying the TCP connection.
   * @throws when the tunnel is closed or the connection cap is reached.
   */
  open(signal: AbortSignal): RelaySocket {
    signal.throwIfAborted()
    if (this.closed) throw new Error('port forward is closed')
    const { runtime, relayCommand, cwd, endpoint, graceMs, maxConnections } = this.options
    if (this.sockets.size >= maxConnections) throw new Error(`port forward is at its limit of ${maxConnections} connections`)
    const handle = runtime.spawn({
      argv: [relayCommand, '-e', RELAY_SOURCE, endpoint.host, String(endpoint.port)],
      cwd, env: {}, graceMs, signal,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    const socket = new RelaySocket(handle, graceMs, endpoint)
    this.sockets.add(socket)
    void socket.gone.finally(() => { this.sockets.delete(socket) })
    return socket
  }

  /**
   * Destroy every relay and wait until their processes report an outcome. A process whose exit cannot be
   * observed ends its stream with an error instead.
   */
  async close(): Promise<void> {
    this.closed = true
    const open = [...this.sockets]
    for (const socket of open) socket.destroy()
    await Promise.all(open.map(socket => socket.gone))
  }
}

const BODILESS_STATUSES = new Set([101, 204, 205, 304])

/**
 * Build a fetch that sends each request over its own relay connection to the endpoint's origin.
 * @param tunnel - relay processes in the environment.
 * @param origin - the only origin the adapter reaches.
 * @returns the adapter passed to the Streamable HTTP transport.
 */
export function createForwardedFetch(tunnel: RelayTunnel, origin: URL): FetchLike {
  return async (input, init) => {
    const request = new Request(input, init)
    const target = new URL(request.url)
    if (target.origin !== origin.origin) throw new Error(`port forward reaches only ${origin.origin}`)
    const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer())
    const socket = tunnel.open(request.signal)
    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => { headers[name] = value })
    headers.host = target.host
    if (body !== undefined) headers['content-length'] = String(body.length)
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = httpRequest(
        { createConnection: () => socket, method: request.method, path: `${target.pathname}${target.search}`, headers },
        (incoming) => {
          const responseHeaders = new Headers()
          for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
            responseHeaders.append(incoming.rawHeaders[index] as string, incoming.rawHeaders[index + 1] as string)
          }
          // Node always sets the status of a client response.
          const status = incoming.statusCode as number
          resolve(new Response(BODILESS_STATUSES.has(status) ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>, {
            status, statusText: incoming.statusMessage as string, headers: responseHeaders,
          }))
        },
      )
      const abort = (): void => { outgoing.destroy(request.signal.reason as Error) }
      request.signal.addEventListener('abort', abort, { once: true })
      outgoing.once('close', () => { request.signal.removeEventListener('abort', abort) })
      outgoing.on('error', reject)
      outgoing.end(body)
    })
  }
}

/** Inputs of one {@link ForwardedHttpTransport}. */
export interface ForwardedHttpOptions {
  /** Relay processes that carry the connections. */
  readonly tunnel: RelayTunnel
  /** Server URL as seen from inside the environment. */
  readonly url: URL
  /** Static headers sent with every request. */
  readonly headers: Readonly<Record<string, string>>
  /** Release everything the placement holds; runs once after the relays are gone. */
  release(): Promise<void>
  /** Settles when the placement ends on its own. */
  readonly lost: Promise<void>
}

/** Streamable HTTP transport whose connections run through an environment relay. */
export class ForwardedHttpTransport extends StreamableHTTPClientTransport {
  private shutdown: Promise<void> | undefined

  /**
   * @param options - tunnel, URL, headers, and placement release.
   */
  constructor(private readonly forwarded: ForwardedHttpOptions) {
    super(forwarded.url, {
      requestInit: { headers: { ...forwarded.headers } },
      fetch: createForwardedFetch(forwarded.tunnel, forwarded.url),
    })
    void forwarded.lost.then(() => this.closeReporting(), () => this.closeReporting())
  }

  /**
   * Close the HTTP session, end every relay process, and release the placement.
   * @throws an `AggregateError` when the relays or the placement could not be released.
   */
  override close(): Promise<void> {
    this.shutdown ??= this.closeAll()
    return this.shutdown
  }

  /** Close on the placement's own initiative, where no caller awaits the result. */
  private closeReporting(): Promise<void> {
    return this.close().catch((error: unknown) => { this.onerror?.(asError(error)) })
  }

  private async closeAll(): Promise<void> {
    const failures: unknown[] = []
    try {
      await super.close()
    } catch (error) {
      failures.push(error)
    }
    try {
      await this.forwarded.tunnel.close()
    } catch (error) {
      failures.push(error)
    }
    try {
      await this.forwarded.release()
    } catch (error) {
      failures.push(error)
    }
    if (failures.length > 0) throw new AggregateError(failures, 'MCP server connection could not be released')
  }
}
