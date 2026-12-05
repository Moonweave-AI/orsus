/**
 * Data streams for Engines that cannot deliver Unix sockets to the Host: each stream runs through an Engine exec.
 * @module @moonweaveai/dsh-experimental-environment-docker/admin-only
 */

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { abortErrorOf } from '@moonweaveai/dsh-experimental-environment'
import { RemoteHelperTransportError, STREAM_BRIDGE_COMMAND } from '@moonweaveai/dsh-remote-helper'
import type { ExecSession, HelperChannel, HelperTransport, SshStreamEndpoint } from '@moonweaveai/dsh-remote-helper'
import { bridgeCommandOf } from './bridge-script.ts'
import { EngineError } from './errors.ts'

/** What {@link withEngineStreams} needs from one environment's container. */
export interface EngineStreamOptions {
  /**
   * Start a command in the container with stdin and stdout attached.
   * @param command - program and arguments, run without a shell.
   * @param signal - cancels opening only.
   * @returns the running exec session.
   */
  readonly openExec: (command: readonly string[], signal: AbortSignal) => Promise<ExecSession>
  /** In-image helper path; its `stream-bridge` mode connects the exec's stdio to the stream socket. */
  readonly helperPath: string
  /** In-image Node executable that runs the built-in bridge script; empty runs the helper's `stream-bridge` mode instead. */
  readonly bridgeRuntime: string
  /** Deadline in milliseconds for an exec to end when its stream closes. */
  readonly requestTimeoutMs: number
  /** Host platform; Windows listens on a named pipe, other platforms on a socket in a private temporary directory. */
  readonly platform: NodeJS.Platform
}

/**
 * Local address one bridge listens on: a path in the private directory on POSIX Hosts, an unguessable named pipe on Windows.
 * @param platform - Host platform.
 * @param directory - owner-only directory of this transport; unused on Windows.
 * @param index - sequence number of the stream.
 * @returns the address to listen on and connect to.
 */
export function bridgeAddress(platform: NodeJS.Platform, directory: string, index: number): string {
  return platform === 'win32' ? `\\\\.\\pipe\\dsh-docker-${randomUUID()}` : join(directory, `b${index}`)
}

/** Create a connected pair of local sockets: the first goes to the caller, the second is fed by the exec. */
async function localPair(address: string, signal: AbortSignal): Promise<{ readonly near: Socket; readonly far: Socket }> {
  const accepted = Promise.withResolvers<Socket>()
  // Only the first connection is bridged; the directory (or the pipe name) is private to this transport.
  const server = createServer({ allowHalfOpen: true }, (socket) => { accepted.resolve(socket) })
  server.maxConnections = 1
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, () => { server.off('error', reject); resolve() })
    })
    const near = createConnection({ path: address, allowHalfOpen: true })
    const failed = new Promise<never>((_resolve, reject) => {
      near.once('error', reject)
      if (signal.aborted) reject(abortErrorOf(signal))
      else signal.addEventListener('abort', () => { reject(abortErrorOf(signal)) }, { once: true })
    })
    try {
      return { near, far: await Promise.race([accepted.promise, failed]) }
    } catch (error: unknown) {
      near.destroy()
      throw error
    }
  } finally {
    // Closing stops listening and removes the socket file; the accepted connection stays open.
    server.close()
  }
}

function invalidPath(): RemoteHelperTransportError {
  return new RemoteHelperTransportError('Docker helper returned an invalid stream path', 'TRANSPORT_INVALID_PATH')
}

/** Owns the exec sessions and local sockets of one transport's data streams. */
class StreamBridges {
  private readonly lifetime = new AbortController()
  private readonly live = new Set<Promise<void>>()
  private readonly sockets = new Set<Socket>()
  private directory: Promise<string> | undefined
  private next = 0

  constructor(private readonly options: EngineStreamOptions) {}

  async open(endpoint: SshStreamEndpoint, socketRoot: string | undefined, signal?: AbortSignal): Promise<Socket> {
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    combined.throwIfAborted()
    // The path becomes one argv element of a command run without a shell; the checks mirror the SSH transport's.
    const segments = endpoint.path.slice(1).split('/')
    if (!endpoint.path.startsWith('/') || /[:\r\n\0]/u.test(endpoint.path) || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
      throw invalidPath()
    }
    if (socketRoot !== undefined && !endpoint.path.startsWith(`${socketRoot}/`)) throw invalidPath()
    let session: ExecSession
    try {
      session = await this.options.openExec(this.bridgeCommand(endpoint.path), combined)
    } catch (error: unknown) {
      if (combined.aborted) throw error
      throw new RemoteHelperTransportError(
        error instanceof EngineError ? `Docker helper stream exec failed: ${error.message}` : 'Docker helper stream exec failed',
        'TRANSPORT_STREAM_FAILED',
        { cause: error },
      )
    }
    try {
      combined.throwIfAborted()
      return await this.attach(session, combined)
    } catch (error: unknown) {
      await this.end(session)
      throw error
    }
  }

  private bridgeCommand(path: string): readonly string[] {
    const { bridgeRuntime, helperPath } = this.options
    return bridgeRuntime === '' ? [helperPath, STREAM_BRIDGE_COMMAND, path] : bridgeCommandOf(bridgeRuntime, path)
  }

  /** Destroy every stream and wait for its exec to end. */
  async close(): Promise<void> {
    this.lifetime.abort(new Error('Docker helper streams are closing'))
    for (const socket of this.sockets) socket.destroy()
    await Promise.allSettled([...this.live])
    let directory: string | undefined
    try {
      directory = await this.directory
    } catch (_createFailed: unknown) {
      // The directory was never created, so there is nothing to remove; the failing stream open reported the error.
    }
    if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  }

  private async attach(session: ExecSession, signal: AbortSignal): Promise<Socket> {
    this.directory ??= mkdtemp(join(tmpdir(), 'dsh-bridge-'))
    const { near, far } = await localPair(bridgeAddress(this.options.platform, await this.directory, this.next++), signal)
    this.sockets.add(near)
    const released = Promise.withResolvers<void>()
    this.live.add(released.promise)
    // The exec ends the stream when the stream ends and vice versa; a failure on either side tears down both.
    let answered = false
    session.input.once('data', () => { answered = true })
    session.input.pipe(far)
    far.pipe(session.output)
    // A bridge that ends before sending a byte never reached the helper (its TLS server speaks first after the client
    // hello), so the stream fails with the bridge's own reason instead of an unexplained disconnect.
    session.input.once('end', () => {
      if (answered || near.destroyed) return
      const reason = session.diagnostic?.().trim() ?? ''
      near.destroy(new RemoteHelperTransportError(
        reason === '' ? 'Docker helper stream bridge ended before the helper answered' : `Docker helper stream bridge ended before the helper answered: ${reason}`,
        'TRANSPORT_STREAM_FAILED',
      ))
    })
    const destroyFar = (): void => { far.destroy() }
    far.on('error', destroyFar)
    session.input.on('error', destroyFar)
    session.output.on('error', destroyFar)
    near.once('close', () => {
      this.sockets.delete(near)
      far.destroy()
      void this.end(session).finally(() => {
        this.live.delete(released.promise)
        released.resolve()
      })
    })
    return near
  }

  private async end(session: ExecSession): Promise<void> {
    const timer = setTimeout(() => { session.output.destroy() }, this.options.requestTimeoutMs)
    try {
      await session.terminate()
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * Carry data streams through Engine execs: `openStream` starts `<helperPath> stream-bridge <path>` in the container,
 * which connects its stdio to the helper's stream socket, and exposes the exec's stdio as a local socket. The
 * administrative channel is unchanged. The helper's TLS-PSK authentication runs over the returned socket as for
 * any other carrier, so the Engine and the local socket are trusted only to move bytes.
 * @param transport - exec-stdio transport of one environment.
 * @param options - how to start a command in the container, which helper to run, and the teardown deadline.
 * @returns a transport whose channels open streams through execs; closing a channel or the transport destroys every
 *   stream, ends its exec, and removes the local socket directory.
 */
export function withEngineStreams(transport: HelperTransport, options: EngineStreamOptions): HelperTransport {
  const bridges = new StreamBridges(options)
  return {
    kind: transport.kind,
    open: async (signal) => {
      const channel = await transport.open(signal)
      const bridged: HelperChannel = {
        input: channel.input,
        output: channel.output,
        ...(channel.socketRoot === undefined ? {} : { socketRoot: channel.socketRoot }),
        openStream: (endpoint, streamSignal) => bridges.open(endpoint, channel.socketRoot, streamSignal),
        onClose: listener => channel.onClose(listener),
        close: async () => {
          await bridges.close()
          await channel.close()
        },
      }
      return bridged
    },
    close: async () => {
      await bridges.close()
      await transport.close()
    },
  }
}
