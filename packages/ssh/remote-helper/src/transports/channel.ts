/** Channel lifecycle shared by the exec-stdio and vsock transports. */

import type { Socket } from 'node:net'
import { PendingOperations } from '../connection.ts'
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
    const closed = (): void => { failed(new Error(closedMessage)) }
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
 * Race an asynchronous teardown step against a fixed deadline.
 * @param promise - teardown work that must settle before `timeoutMs`.
 * @param timeoutMs - deadline in milliseconds.
 * @param message - error message rejected when the deadline expires first.
 * @returns the resolved value of `promise` when it settles in time.
 * @throws when `promise` rejects or `timeoutMs` elapses first.
 */
export function raceDeadline<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  const deadline = AbortSignal.timeout(timeoutMs)
  const expired = new Promise<never>((_resolve, reject) => {
    deadline.addEventListener('abort', () => { reject(new Error(message)) }, { once: true })
  })
  return Promise.race([promise, expired])
}

/** Raw-socket ownership, close notification, and idempotent teardown for one transport channel. */
export class ChannelCore {
  /** Aborted when the channel closes; bounds every in-flight stream establishment. */
  readonly lifetime = new AbortController()
  /** Establishment operations that teardown awaits. */
  readonly operations = new PendingOperations()
  private readonly sockets = new Set<Socket>()
  private readonly listeners = new Set<(error: Error) => void>()
  private opened = false
  private detachOpenAbort: (() => void) | undefined
  private closing: Promise<void> | undefined

  /** True once teardown has started; later carrier failures are expected and not reported. */
  get isClosing(): boolean {
    return this.closing !== undefined
  }

  /**
   * Enforce single-open semantics and forward an optional open-time abort signal to {@link lifetime}.
   * @param kind - transport kind used in the duplicate-open failure message.
   * @param signal - optional cancellation signal active until the channel closes.
   * @throws when called more than once on the same channel core.
   */
  beginOpen(kind: string, signal?: AbortSignal): void {
    if (this.opened) throw new Error(`${kind} transport opens one channel per instance`)
    this.opened = true
    if (signal === undefined) return
    const onAbort = (): void => { this.lifetime.abort(signal.reason) }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    this.detachOpenAbort = () => { signal.removeEventListener('abort', onAbort) }
  }

  /**
   * Build a {@link HelperChannel} bound to this core's operation tracker, close listeners, and teardown.
   * @param io - framed RPC streams carried by the channel.
   * @param openStream - carrier-specific stream opener tracked until teardown drains.
   * @param release - carrier release invoked once on channel close.
   * @returns the {@link HelperChannel} exposed by the transport.
   */
  createChannel(
    io: Pick<HelperChannel, 'input' | 'output'>,
    openStream: (endpoint: SshStreamEndpoint, signal?: AbortSignal) => Promise<Socket>,
    release: () => Promise<void>,
  ): HelperChannel {
    return {
      input: io.input,
      output: io.output,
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
   * Report unexpected carrier loss to every listener unless teardown already started.
   * @param error - the loss; its message must state that remote outcomes are unconfirmed.
   */
  reportLoss(error: Error): void {
    if (this.isClosing) return
    for (const listener of [...this.listeners]) listener(error)
  }

  /**
   * Own a raw data socket until it closes or the channel closes.
   * @param socket - connected or connecting raw socket.
   * @returns the same socket.
   */
  adopt(socket: Socket): Socket {
    this.sockets.add(socket)
    socket.once('close', () => { this.sockets.delete(socket) })
    return socket
  }

  /**
   * Destroy owned sockets, run the carrier-specific release once, and await in-flight establishment.
   * @param release - carrier release awaited after sockets are destroyed.
   * @returns after every owned socket and operation has settled; repeated calls share one teardown.
   */
  close(release: () => Promise<void>): Promise<void> {
    this.closing ??= (async () => {
      this.lifetime.abort(new Error('Helper channel is closing'))
      this.detachOpenAbort?.()
      this.detachOpenAbort = undefined
      const closed = [...this.sockets].reverse().map(socket => new Promise<void>((resolve) => {
        if (socket.closed) resolve()
        else { socket.once('close', () => { resolve() }); socket.destroy() }
      }))
      try { await release() } finally {
        await Promise.all(closed)
        await this.operations.drain()
      }
    })()
    return this.closing
  }
}
