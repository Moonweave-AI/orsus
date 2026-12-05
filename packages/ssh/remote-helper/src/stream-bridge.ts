/** Helper `stream-bridge` mode: connects a process's stdio to one helper data-stream Unix socket. */

import { lstat } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Readable, Writable } from 'node:stream'

/** Command word that selects bridge mode when it is the helper executable's only argument. */
export const STREAM_BRIDGE_COMMAND = 'stream-bridge'

/** Newest timer delay Node accepts, in milliseconds. */
const MAX_LINGER_MS = 2_147_483_647

/** Failure to validate or reach the socket a bridge was asked to connect. */
export class StreamBridgeError extends Error {
  /** @param message - the failure, which names no more than the requested guest path. */
  constructor(message: string) {
    super(message)
    this.name = 'StreamBridgeError'
  }
}

/**
 * Names of the helper streams whose helper end is the only producer: the helper ending its socket ends the stream. The
 * Host half-close leaves these streams open for helper output. The other streams (`stdin`, `control`) carry Host
 * bytes after the helper ended its own side, so only the Host ends them.
 */
export const STREAMS_ENDED_BY_HELPER: readonly string[] = ['stdout', 'stderr', 'terminal']

/**
 * Whether the helper ending the socket at `path` ends the whole stream.
 * @param path - stream socket path; its last segment names the stream.
 * @returns `true` for a stream the helper alone produces.
 */
export function endsWithHelper(path: string): boolean {
  return STREAMS_ENDED_BY_HELPER.includes(path.slice(path.lastIndexOf('/') + 1))
}

/** A validated bridge invocation. */
export interface StreamBridgeRequest {
  /** Absolute canonical socket path. */
  readonly path: string
  /** Milliseconds to wait for the socket to close after a Host-written stream ends; `undefined` waits without a bound. */
  readonly lingerMs: number | undefined
}

/**
 * Select bridge mode from the helper executable's arguments.
 * @param args - arguments after the executable path (`process.argv.slice(1)` for a single-executable helper).
 * @returns the validated request in bridge mode, or `undefined` when `args` is empty (administrative mode).
 * @throws {StreamBridgeError} when `args` is anything other than empty or `stream-bridge <path> [<linger ms>]`, the
 *   path is not an absolute canonical POSIX path free of `:`, CR, LF, and NUL, or the linger is not a decimal
 *   integer from 1 to 2147483647.
 */
export function parseBridgeArguments(args: readonly string[]): StreamBridgeRequest | undefined {
  if (args.length === 0) return undefined
  const [command, path, linger, ...rest] = args
  if (command !== STREAM_BRIDGE_COMMAND || path === undefined || rest.length > 0) {
    throw new StreamBridgeError(`Helper arguments must be empty or "${STREAM_BRIDGE_COMMAND} <socket path> [<linger ms>]"`)
  }
  // The path reaches `ssh -L` specs elsewhere, which split on ':'; both carriers accept the same paths.
  const segments = path.slice(1).split('/')
  if (!path.startsWith('/') || /[:\r\n\0]/u.test(path) || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new StreamBridgeError('Stream bridge needs an absolute canonical socket path without ":", line breaks, or NUL')
  }
  if (linger === undefined) return { path, lingerMs: undefined }
  const lingerMs = Number(linger)
  if (!/^[0-9]{1,10}$/u.test(linger) || lingerMs < 1 || lingerMs > MAX_LINGER_MS) {
    throw new StreamBridgeError(`Stream bridge linger must be a decimal integer from 1 to ${String(MAX_LINGER_MS)}`)
  }
  return { path, lingerMs }
}

/** Streams and lifetime of one bridge. */
export interface StreamBridgeIo {
  /** Bytes to send to the socket; its end half-closes the socket. */
  readonly input: Readable
  /** Receives every byte the socket sends; never ended by the bridge. */
  readonly output: Writable
  /** Destroys the socket when aborted. */
  readonly signal: AbortSignal
  /** Milliseconds to wait for a Host-written stream to close after `input` ends; omitted waits without a bound. */
  readonly lingerMs?: number
}

/**
 * Connect `io` to the stream socket at `path` and copy bytes both ways without interpreting them. Half-close runs
 * both ways: when the socket's peer ends a stream that only the peer produces ({@link endsWithHelper}), the bridge
 * finishes once the bytes received so far reached `io.output` (the carrier reports the stream ended only when the
 * bridge process exits). When `io.input` ends, the bridge half-closes the socket. The linger applies to streams that
 * carry Host input. Streams produced only by the helper remain open for output until the helper ends them.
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
  const helperOutput = endsWithHelper(path)
  if (helperOutput) socket.once('end', () => { closed.resolve() })
  socket.once('close', () => { closed.resolve() })
  let inputDone = false
  let lingering: NodeJS.Timeout | undefined
  const inputEnded = (): void => {
    if (inputDone) return
    inputDone = true
    socket.end()
    if (!helperOutput && io.lingerMs !== undefined) lingering = setTimeout(() => { closed.resolve() }, io.lingerMs)
  }
  io.input.once('end', inputEnded)
  io.input.once('close', inputEnded)
  io.input.pipe(socket)
  socket.pipe(io.output, { end: false })
  try {
    await closed.promise
    await new Promise<void>((resolve) => { io.output.write('', () => { resolve() }) })
  } finally {
    clearTimeout(lingering)
    io.signal.removeEventListener('abort', abort)
    io.input.unpipe(socket)
    socket.destroy()
  }
}
