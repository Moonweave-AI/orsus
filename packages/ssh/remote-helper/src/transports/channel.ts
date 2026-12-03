/** Channel lifecycle, signal composition, socket ownership, and Host-path safety shared by transports. */

import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { PendingOperations } from '../connection.ts'
import { RemoteHelperTransportError } from '../protocol.ts'
import type { SshStreamEndpoint } from '../schemas.ts'
import type { HelperChannel } from '../transport.ts'

/** Largest timer delay Node accepts, in milliseconds. */
const MAX_TIMER_MS = 2_147_483_647

/**
 * Validate a deadline field of a transport request.
 * @param name - config field name used in the failure message.
 * @param value - candidate deadline in milliseconds.
 * @returns the validated deadline.
 * @throws when `value` is not a positive integer Node can use as a timer delay.
 */
export function requireDeadlineMs(name: string, value: number): number {
  if (!Number.isInteger(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new Error(`${name} must be a positive integer of at most ${MAX_TIMER_MS} milliseconds`)
  }
  return value
}

/**
 * Wrap a Host filesystem or socket error so model-visible messages omit Host filesystem paths.
 * @param subject - guest-side or transport-side subject name safe for model-visible errors.
 * @param error - underlying Node or validation error.
 * @returns a typed {@link RemoteHelperTransportError} retaining `error` as its `cause`.
 */
export function wrapHostIoError(subject: string, error: unknown): RemoteHelperTransportError {
  if (error instanceof RemoteHelperTransportError) return error
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
  return new RemoteHelperTransportError(
    `${subject} failed${code === undefined ? '' : ` (${code})`}`,
    'TRANSPORT_STREAM_FAILED',
    { cause: error },
  )
}

/**
 * Verify that a Host directory exists as a real directory owned by the current user and is not
 * group- or world-writable, without exposing the Host path in the thrown message.
 * @param dirPath - absolute Host directory path to inspect via `lstat`.
 * @param subject - transport-side subject name used in failure messages.
 * @returns the `lstat` metadata of the verified directory.
 * @throws {RemoteHelperTransportError} when the entry is missing, a symlink, not a directory,
 * owned by another user, or group/world-writable.
 */
export async function assertPrivateDirectory(dirPath: string, subject: string): Promise<Stats> {
  let info: Stats
  try {
    info = await lstat(dirPath)
  } catch (error) {
    throw wrapHostIoError(subject, error)
  }
  if (!info.isDirectory()) {
    throw new RemoteHelperTransportError(`${subject} must be a non-symlink directory`, 'TRANSPORT_INVALID_PATH')
  }
  if (process.getuid !== undefined && info.uid !== process.getuid()) {
    throw new RemoteHelperTransportError(`${subject} must be owned by the current user`, 'TRANSPORT_INVALID_PATH')
  }
  if ((info.mode & 0o022) !== 0) {
    throw new RemoteHelperTransportError(`${subject} must not be group- or world-writable`, 'TRANSPORT_INVALID_PATH')
  }
  return info
}

/**
 * Run an operation under a signal that aborts whenever either `first` or `second` aborts,
 * detaching both listeners as soon as `work` settles.
 * @param first - optional caller cancellation signal.
 * @param second - transport lifetime cancellation signal.
 * @param work - asynchronous work receiving the combined signal.
 * @returns the settled result of `work`.
 */
export async function withCombinedSignal<T>(
  first: AbortSignal | undefined,
  second: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (first === undefined) return work(second)
  const controller = new AbortController()
  const forward = (source: AbortSignal): (() => void) => {
    const onAbort = (): void => { controller.abort(source.reason) }
    if (source.aborted) {
      onAbort()
      return () => {}
    }
    source.addEventListener('abort', onAbort, { once: true })
    return () => { source.removeEventListener('abort', onAbort) }
  }
  const detachFirst = forward(first)
  const detachSecond = forward(second)
  try {
    return await work(controller.signal)
  } finally {
    detachFirst()
    detachSecond()
  }
}

/**
 * Wait until a socket created by the caller is connected, destroying it when `signal` aborts first.
 * @param socket - a socket that is connecting or already connected.
 * @param signal - cancellation of establishment.
 * @param closedMessage - error message when the socket closes before connecting.
 * @returns the same socket once it is connected.
 * @throws when the socket errors, closes or `signal` aborts before it connects.
 */
export async function awaitConnected(
  socket: Socket,
  signal: AbortSignal,
  closedMessage = 'Helper transport closed before stream establishment',
): Promise<Socket> {
  if (signal.aborted) {
    socket.destroy()
    signal.throwIfAborted()
  }
  if ('connecting' in socket && !socket.connecting && !socket.destroyed) return socket
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      signal.removeEventListener('abort', aborted)
      socket.off('connect', connected)
      socket.off('error', failed)
      socket.off('close', closed)
    }
    const connected = (): void => { cleanup(); resolve() }
    const failed = (error: Error): void => { cleanup(); reject(error) }
    const closed = (): void => { failed(new RemoteHelperTransportError(closedMessage, 'TRANSPORT_STREAM_FAILED')) }
    const aborted = (): void => {
      socket.destroy(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
    }
    socket.once('connect', connected)
    socket.once('error', failed)
    socket.once('close', closed)
    signal.addEventListener('abort', aborted, { once: true })
  })
  return socket
}

/**
 * Race an asynchronous teardown step against a fixed deadline, clearing the timer on settlement.
 * @param promise - teardown work that must settle before `timeoutMs`.
 * @param timeoutMs - deadline in milliseconds.
 * @param message - error message rejected when the deadline expires first.
 * @returns the resolved value of `promise` when it settles in time.
 * @throws when `promise` rejects or `timeoutMs` elapses first.
 */
export async function raceDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  // Prevent an unhandled rejection if the deadline expires before `promise` settles.
  void promise.catch(() => {})
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new RemoteHelperTransportError(message, 'TRANSPORT_TIMEOUT')) }, timeoutMs)
  })
  try {
    return await Promise.race([promise, expired])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Destroy a socket and await its `'close'` event within `timeoutMs`, attaching a passive `'error'`
 * listener so destruction cannot raise an uncaught socket error.
 * @param socket - socket to destroy.
 * @param timeoutMs - deadline in milliseconds.
 * @param message - error message when the socket does not emit `'close'` before `timeoutMs`.
 * @returns once `'close'` fires or `socket.closed` is already true.
 */
export async function destroySocketBounded(socket: Socket, timeoutMs: number, message: string): Promise<void> {
  if (socket.closed) return
  const guardError = (): void => {}
  socket.on('error', guardError)
  const closed = new Promise<void>((resolve) => {
    socket.once('close', () => {
      socket.off('error', guardError)
      resolve()
    })
  })
  socket.destroy()
  await raceDeadline(closed, timeoutMs, message)
}

/** Raw-socket ownership, close notification, and bounded idempotent teardown for one transport channel. */
export class ChannelCore {
  /** Aborted when the channel closes; bounds every in-flight stream establishment. */
  readonly lifetime = new AbortController()
  /** Establishment operations (including `open` and `openStream`) that teardown awaits. */
  readonly operations = new PendingOperations()
  private readonly sockets = new Set<Socket>()
  private readonly listeners = new Set<(error: Error) => void>()
  private opened = false
  private lost = false
  private closing: Promise<void> | undefined

  /**
   * Create channel lifecycle state for one transport instance.
   * @param kind - transport kind identifier used in diagnostics.
   * @param requestTimeoutMs - deadline in milliseconds bounding teardown quiescence.
   */
  constructor(
    private readonly kind: string,
    private readonly requestTimeoutMs: number,
  ) {}

  /** True once teardown has started; later carrier failures are expected and not reported. */
  get isClosing(): boolean {
    return this.closing !== undefined
  }

  /**
   * Run single-open establishment tracked by {@link operations}, cancelling on either `signal` or
   * channel close and detaching `signal` as soon as `open` settles.
   * @param signal - optional establishment-only cancellation signal.
   * @param work - carrier establishment logic receiving the combined open-time signal.
   * @returns the opened channel.
   * @throws when already opened, already closed, or cancelled before opening.
   */
  runOpen<T>(signal: AbortSignal | undefined, work: (openSignal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.opened) return Promise.reject(new Error(`${this.kind} transport opens one channel per instance`))
    if (this.isClosing) return Promise.reject(new RemoteHelperTransportError(`${this.kind} transport is closed`, 'TRANSPORT_DISCONNECTED'))
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
    }
    this.opened = true
    return this.operations.track(withCombinedSignal(signal, this.lifetime.signal, work))
  }

  /**
   * Build a {@link HelperChannel} bound to this core's operation tracker, close listeners, and teardown.
   * @param io - framed RPC streams carried by the channel.
   * @param openStream - carrier-specific stream opener tracked until teardown drains.
   * @param release - carrier release invoked once on channel close.
   * @param socketRoot - optional guest directory negotiated during `hello`.
   * @returns the {@link HelperChannel} exposed by the transport.
   */
  createChannel(
    io: Pick<HelperChannel, 'input' | 'output'>,
    openStream: (endpoint: SshStreamEndpoint, signal?: AbortSignal) => Promise<Socket>,
    release: () => Promise<void>,
    socketRoot?: string,
  ): HelperChannel {
    return {
      input: io.input,
      output: io.output,
      ...(socketRoot === undefined ? {} : { socketRoot }),
      openStream: (endpoint, streamSignal) => this.operations.track(openStream(endpoint, streamSignal)),
      onClose: listener => this.onClose(listener),
      close: () => this.close(release),
    }
  }

  /**
   * Register a listener for unexpected carrier loss.
   * @param listener - callback receiving the loss.
   * @returns a disposer removing the listener.
   */
  onClose(listener: (error: Error) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Report unexpected carrier loss at most once to every listener unless teardown already started.
   * Exceptions from individual listeners are contained so sibling observers still run.
   * @param error - the loss; its message must state that remote outcomes are unconfirmed.
   */
  reportLoss(error: Error): void {
    if (this.isClosing || this.lost) return
    this.lost = true
    for (const listener of [...this.listeners]) {
      try {
        listener(error)
      } catch (listenerError) {
        console.warn(`${this.kind} close listener failed`, listenerError)
      }
    }
  }

  /**
   * Own a raw data socket until it closes or the channel closes, guarding against unhandled `'error'` events.
   * @param socket - connected or connecting raw socket.
   * @returns the same socket.
   */
  adopt(socket: Socket): Socket {
    this.sockets.add(socket)
    // Prevent unhandled 'error' crashes in the gap between connect and TLS wrapping.
    const guardError = (): void => {}
    socket.on('error', guardError)
    socket.once('close', () => {
      socket.off('error', guardError)
      this.sockets.delete(socket)
    })
    return socket
  }

  /**
   * Destroy owned data sockets, run the carrier-specific release once, and await quiescence bounded by
   * `requestTimeoutMs`.
   * @param release - carrier release awaited alongside socket and operation shutdown.
   * @returns after owned sockets and in-flight operations have settled; repeated calls share one teardown.
   */
  close(release: () => Promise<void>): Promise<void> {
    this.closing ??= (async () => {
      this.lifetime.abort(new RemoteHelperTransportError(`${this.kind} channel is closing`, 'TRANSPORT_DISCONNECTED'))
      const destroyAdopted = (): Promise<void> => Promise.all(
        [...this.sockets].reverse().map(socket => new Promise<void>((resolve) => {
          if (socket.closed) resolve()
          else { socket.once('close', () => { resolve() }); socket.destroy() }
        })),
      ).then(() => undefined)
      const initialSocketsClosed = destroyAdopted()
      let releaseError: unknown
      let hasReleaseError = false
      try {
        await release()
      } catch (error) {
        releaseError = error
        hasReleaseError = true
      }
      let cleanupError: unknown
      let hasCleanupError = false
      try {
        await raceDeadline(
          Promise.all([initialSocketsClosed, this.operations.drain()]).then(() => destroyAdopted()),
          this.requestTimeoutMs,
          `${this.kind} transport teardown did not reach quiescence before the deadline`,
        )
      } catch (error) {
        cleanupError = error
        hasCleanupError = true
      }
      if (hasReleaseError) throw releaseError
      if (hasCleanupError) throw cleanupError
    })()
    return this.closing
  }
}
