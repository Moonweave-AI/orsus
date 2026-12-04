/** Helper `stream-bridge` mode: connects a process's stdio to one helper data-stream Unix socket. */

import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Readable, Writable } from 'node:stream'

/** Command word that selects bridge mode when it is the helper executable's only argument. */
export const STREAM_BRIDGE_COMMAND = 'stream-bridge'

/** Failure to validate or reach the socket a bridge was asked to connect. */
export class StreamBridgeError extends Error {
  /** @param message - the failure, which names no more than the requested guest path. */
  constructor(message: string) {
    super(message)
    this.name = 'StreamBridgeError'
  }
}

/**
 * Select bridge mode from the helper executable's arguments.
 * @param args - arguments after the executable path (`process.argv.slice(1)` for a single-executable helper).
 * @returns the validated socket path in bridge mode, or `undefined` when `args` is empty (administrative mode).
 * @throws {StreamBridgeError} when `args` is anything other than empty or `stream-bridge <path>`, or the path is
 *   not an absolute canonical POSIX path free of `:`, CR, LF, and NUL.
 */
export function parseBridgeArguments(args: readonly string[]): string | undefined {
  if (args.length === 0) return undefined
  const [command, path, ...rest] = args
  if (command !== STREAM_BRIDGE_COMMAND || path === undefined || rest.length > 0) {
    throw new StreamBridgeError(`Helper arguments must be empty or "${STREAM_BRIDGE_COMMAND} <socket path>"`)
  }
  // The path reaches `ssh -L` specs elsewhere, which split on ':'; both carriers accept the same paths.
  const segments = path.slice(1).split('/')
  if (!path.startsWith('/') || /[:\r\n\0]/u.test(path) || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new StreamBridgeError('Stream bridge needs an absolute canonical socket path without ":", line breaks, or NUL')
  }
  return path
}

/** Streams and lifetime of one bridge. */
export interface StreamBridgeIo {
  /** Bytes to send to the socket; its end half-closes the socket. */
  readonly input: Readable
  /** Receives every byte the socket sends; never ended by the bridge. */
  readonly output: Writable
  /** Destroys the socket when aborted. */
  readonly signal: AbortSignal
}

/**
 * Connect `io` to the stream socket at `path` and copy bytes both ways without interpreting them.
 * @param path - socket path from {@link parseBridgeArguments}.
 * @param io - stdio of the bridge process and its cancellation.
 * @returns after the socket has closed and its last byte reached `io.output`.
 * @throws {StreamBridgeError} when the path is not a socket owned by the current user, or the socket cannot be reached.
 */
export async function runStreamBridge(path: string, io: StreamBridgeIo): Promise<void> {
  const info = await lstat(path).catch((_missing: unknown) => undefined)
  if (info === undefined || !info.isSocket() || (process.getuid !== undefined && info.uid !== process.getuid())) {
    throw new StreamBridgeError(`Stream bridge path "${path}" is not a socket owned by the helper user`)
  }
  const socket = createConnection({ path, allowHalfOpen: true })
  const closed = Promise.withResolvers<void>()
  const abort = (): void => { socket.destroy() }
  io.signal.addEventListener('abort', abort, { once: true })
  socket.once('error', (error: Error) => { closed.reject(new StreamBridgeError(`Stream bridge could not use "${path}": ${error.message}`)) })
  socket.once('close', () => { closed.resolve() })
  // The peer going away ends the stream; later chunks have nowhere to go.
  io.input.once('close', () => { socket.end() })
  io.input.pipe(socket)
  socket.pipe(io.output, { end: false })
  try {
    await closed.promise
    await new Promise<void>((resolve) => { io.output.write('', () => { resolve() }) })
  } finally {
    io.signal.removeEventListener('abort', abort)
    io.input.unpipe(socket)
    socket.destroy()
  }
}
