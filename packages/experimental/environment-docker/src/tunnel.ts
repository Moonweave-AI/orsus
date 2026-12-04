/**
 * Egress tunnel of an `admin-only` environment: the in-image relay runs in an Engine exec, each connection it accepts
 * becomes a framed sub-stream on the exec's stdio, and the Host opens the matching egress listener connection for it, so
 * policy, audit, credential injection, and taint see the same connection a Unix-socket relay would produce.
 * @module @moonweaveai/dsh-experimental-environment-docker/tunnel
 */

import { setTimeout as delay } from 'node:timers/promises'
import type { Duplex } from 'node:stream'
import { waitUnlessAborted } from '@moonweaveai/dsh-experimental-environment'
import type { ExecSession } from '@moonweaveai/dsh-remote-helper'
import { TunnelError } from './errors.ts'
import { encodeFrame, FRAME, FRAME_MAX_PAYLOAD_BYTES, FrameDecoder } from './tunnel-frames.ts'

/** What one {@link EgressTunnel} needs. */
export interface EgressTunnelOptions {
  /** Exec session running the relay in tunnel mode; the tunnel owns it and terminates it when it ends. */
  readonly session: ExecSession
  /** In-container socket path of each route, by the index the relay sends in OPEN. */
  readonly routes: readonly string[]
  /**
   * Open the Host side of a stream. The returned duplex must allow half-open use: an end from one side leaves the
   * other side writable.
   * @param socket - in-container socket path of the route.
   * @returns a connection to the egress listener serving that route.
   */
  readonly connect: (socket: string) => Duplex
  /** Maximum concurrent streams; an OPEN beyond it is answered with RESET. */
  readonly maxStreams: number
  /** Bytes of DATA each side may have outstanding per stream; at least {@link FRAME_MAX_PAYLOAD_BYTES}. */
  readonly windowBytes: number
  /** Deadline in milliseconds for the relay's READY frame. */
  readonly readyTimeoutMs: number
}

interface HostStream {
  readonly id: number
  readonly socket: Duplex
  /** Bytes the container still lets the Host send. */
  credit: number
  /** Bytes received from the container and not yet returned as credit. */
  held: number
  /** Bytes written to the socket and not yet returned as credit. */
  owed: number
  /** Socket data waiting for credit. */
  queue: Buffer[]
  /** The socket ended its readable side; END follows once `queue` is empty. */
  endQueued: boolean
  localEnded: boolean
  remoteEnded: boolean
  peerReset: boolean
  /** The socket closed while `queue` still held data; the stream is released once the queue drained. */
  socketClosed: boolean
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32BE(value, 0)
  return buffer
}

/**
 * One relay exec and the streams it carries. A protocol violation, an exec that ends, or a missed READY deadline ends
 * the tunnel and destroys every stream; nothing is retried here.
 */
export class EgressTunnel {
  /** Resolves when the relay reported every listener bound; rejects with the {@link TunnelError} that ended the tunnel first. */
  readonly ready: Promise<void>
  /** Resolves when the tunnel ended: with the failure, or `undefined` after {@link EgressTunnel.close}. Never rejects. */
  readonly ended: Promise<TunnelError | undefined>

  private readonly streams = new Map<number, HostStream>()
  private readonly decoder = new FrameDecoder()
  private readonly readySettled = Promise.withResolvers<void>()
  private readonly endedSettled = Promise.withResolvers<TunnelError | undefined>()
  private readonly readyTimer: NodeJS.Timeout
  private isReady = false
  private finished = false

  /**
   * @param options - exec session, routes, limits, and the connect function.
   */
  constructor(private readonly options: EgressTunnelOptions) {
    this.ready = this.readySettled.promise
    this.ended = this.endedSettled.promise
    // `ready` rejects only when somebody awaits it; the failure also reaches `ended`, so an unobserved rejection is harmless.
    this.ready.catch((_failure: unknown) => undefined)
    this.readyTimer = setTimeout(() => { this.end(new TunnelError('ready-timeout')) }, options.readyTimeoutMs)
    options.session.input.on('data', (chunk: Buffer) => {
      if (this.decoder.push(chunk, (type, id, payload) => { this.onFrame(type, id, payload) }) !== undefined) this.violation()
    })
    // The exec's own end reports every transport failure; the error events carry nothing more.
    options.session.input.on('error', () => undefined)
    options.session.output.on('error', () => undefined)
    void options.session.exited.then(() => { this.end(new TunnelError(this.isReady ? 'lost' : 'exited')) })
  }

  /**
   * End the tunnel: destroy every stream and terminate the exec.
   * @returns resolution once the exec session has ended; safe to call repeatedly.
   */
  async close(): Promise<void> {
    this.end(undefined)
    await this.options.session.terminate()
  }

  private end(failure: TunnelError | undefined): void {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.readyTimer)
    for (const stream of this.streams.values()) stream.socket.destroy()
    this.streams.clear()
    if (!this.isReady) this.readySettled.reject(failure ?? new TunnelError('exited'))
    this.endedSettled.resolve(failure)
    void this.options.session.terminate()
  }

  private violation(): void {
    this.end(new TunnelError('protocol'))
  }

  private send(type: number, id: number, payload?: Buffer): void {
    if (!this.finished) this.options.session.output.write(encodeFrame(type, id, payload))
  }

  private onFrame(type: number, id: number, payload: Buffer): void {
    if (this.finished) return
    if (!this.isReady) {
      if (type !== FRAME.READY || id !== 0 || payload.length !== 0) this.violation()
      else {
        this.isReady = true
        clearTimeout(this.readyTimer)
        this.readySettled.resolve()
      }
      return
    }
    if (type === FRAME.OPEN) this.open(id, payload)
    else if (type === FRAME.DATA) this.receive(id, payload)
    else if (type === FRAME.END) this.peerEnded(id)
    else if (type === FRAME.RESET) this.reset(id)
    else if (type === FRAME.WINDOW) this.credit(id, payload)
    else this.violation()
  }

  private open(id: number, payload: Buffer): void {
    const route = payload.length === 2 ? payload.readUInt16BE(0) : undefined
    const socketPath = route === undefined ? undefined : this.options.routes[route]
    if (id === 0 || this.streams.has(id) || socketPath === undefined) {
      this.violation()
      return
    }
    if (this.streams.size >= this.options.maxStreams) {
      this.send(FRAME.RESET, id)
      return
    }
    let socket: Duplex
    try {
      socket = this.options.connect(socketPath)
    } catch (_refused: unknown) {
      // The egress attachment is gone; the container sees a reset connection, which is how a closed listener looks.
      this.send(FRAME.RESET, id)
      return
    }
    const stream: HostStream = {
      id, socket, credit: this.options.windowBytes, held: 0, owed: 0, queue: [],
      endQueued: false, localEnded: false, remoteEnded: false, peerReset: false, socketClosed: false,
    }
    this.streams.set(id, stream)
    socket.on('data', (chunk: Buffer) => {
      stream.queue.push(chunk)
      this.pump(stream)
    })
    socket.on('end', () => {
      stream.endQueued = true
      this.pump(stream)
    })
    // A failed connection reports through `close`, which resets the stream.
    socket.on('error', () => undefined)
    socket.on('close', () => {
      stream.socketClosed = true
      if (!stream.endQueued || stream.queue.length === 0) this.release(stream)
    })
  }

  private receive(id: number, payload: Buffer): void {
    const stream = this.streams.get(id)
    if (stream === undefined) return
    stream.held += payload.length
    if (stream.held > this.options.windowBytes || stream.remoteEnded) {
      this.violation()
      return
    }
    stream.socket.write(payload, (error) => {
      if (error != null || this.streams.get(id) !== stream) return
      stream.owed += payload.length
      if (stream.owed * 2 < this.options.windowBytes) return
      stream.held -= stream.owed
      this.send(FRAME.WINDOW, id, u32(stream.owed))
      stream.owed = 0
    })
  }

  private credit(id: number, payload: Buffer): void {
    const stream = this.streams.get(id)
    if (payload.length !== 4) {
      this.violation()
      return
    }
    if (stream === undefined) return
    stream.credit += payload.readUInt32BE(0)
    if (stream.credit > this.options.windowBytes) {
      this.violation()
      return
    }
    this.pump(stream)
  }

  private peerEnded(id: number): void {
    const stream = this.streams.get(id)
    if (stream === undefined) return
    stream.remoteEnded = true
    stream.socket.end()
  }

  private reset(id: number): void {
    const stream = this.streams.get(id)
    if (stream === undefined) return
    stream.peerReset = true
    this.release(stream)
  }

  /** Send queued socket data within the stream's credit, then END; pause the socket while data waits for credit. */
  private pump(stream: HostStream): void {
    if (this.streams.get(stream.id) !== stream) return
    while (stream.queue.length > 0 && stream.credit > 0) {
      const head = stream.queue[0] as Buffer
      const size = Math.min(head.length, stream.credit, FRAME_MAX_PAYLOAD_BYTES)
      this.send(FRAME.DATA, stream.id, head.subarray(0, size))
      stream.credit -= size
      if (size === head.length) stream.queue.shift()
      else stream.queue[0] = head.subarray(size)
    }
    if (stream.queue.length > 0) {
      stream.socket.pause()
      return
    }
    if (stream.endQueued) {
      if (!stream.localEnded) this.send(FRAME.END, stream.id)
      stream.localEnded = true
      if (stream.socketClosed) this.release(stream)
    } else {
      stream.socket.resume()
    }
  }

  private release(stream: HostStream): void {
    if (this.streams.get(stream.id) !== stream) return
    this.streams.delete(stream.id)
    stream.socket.destroy()
    if (!stream.peerReset && !(stream.localEnded && stream.remoteEnded)) this.send(FRAME.RESET, stream.id)
  }
}

/** What one {@link EgressTunnelLease} needs. */
export interface EgressTunnelLeaseOptions extends Omit<EgressTunnelOptions, 'session'> {
  /**
   * Start the relay in the container with stdin and stdout attached.
   * @param signal - cancels opening only.
   * @returns the running exec session.
   */
  readonly openExec: (signal: AbortSignal) => Promise<ExecSession>
  /** Restarts attempted, one per delay, after the exec ends before the lease reports failure; also the retries of the first start. */
  readonly restarts: number
  /** Pause in milliseconds before each restart. */
  readonly restartDelayMs: number
  /**
   * Called once when the exec ended and every restart failed. The lease is then closed.
   * @param error - `lost`, with the last start failure as cause.
   */
  readonly onFailure: (error: TunnelError) => void
}

/**
 * The tunnel of one environment across relay restarts: it opens the relay, restarts it while the environment is leased,
 * and closes it on suspend and destroy.
 */
export class EgressTunnelLease {
  private readonly lifetime = new AbortController()
  private current: EgressTunnel | undefined
  private supervising: Promise<void> = Promise.resolve()

  private constructor(private readonly options: EgressTunnelLeaseOptions) {}

  /**
   * Start the relay and wait until it is ready, retrying up to `restarts` times.
   * @param options - exec, limits, and failure callback.
   * @param signal - cancels opening; the lease is closed then.
   * @returns the lease, supervising the relay until {@link EgressTunnelLease.close}.
   * @throws TunnelError `exec`, `exited`, `ready-timeout`, or `protocol` from the last attempt; the abort reason when cancelled.
   */
  static async open(options: EgressTunnelLeaseOptions, signal?: AbortSignal): Promise<EgressTunnelLease> {
    const lease = new EgressTunnelLease(options)
    try {
      const opening = signal === undefined ? lease.lifetime.signal : AbortSignal.any([signal, lease.lifetime.signal])
      lease.current = await lease.establish(options.restarts + 1, true, opening)
    } catch (error: unknown) {
      await lease.close()
      throw error
    }
    lease.watch(lease.current)
    return lease
  }

  /**
   * Stop supervising and end the relay.
   * @returns resolution once the relay's exec session has ended; safe to call repeatedly.
   */
  async close(): Promise<void> {
    this.lifetime.abort(new Error('The egress tunnel is closing.'))
    await this.current?.close()
    await this.supervising
    // A restart that finished just before the abort replaced `current`.
    await this.current?.close()
  }

  /** A method, not a property read, because closing happens while a restart is awaited. */
  private isClosed(): boolean {
    return this.lifetime.signal.aborted
  }

  private async establish(attempts: number, immediate: boolean, signal: AbortSignal): Promise<EgressTunnel> {
    let last: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0 || !immediate) await delay(this.options.restartDelayMs, undefined, { signal })
      signal.throwIfAborted()
      try {
        return await this.start(signal)
      } catch (error: unknown) {
        if (signal.aborted) throw error
        last = error
      }
    }
    throw last instanceof Error ? last : new TunnelError('lost')
  }

  private async start(signal: AbortSignal): Promise<EgressTunnel> {
    let session: ExecSession
    try {
      session = await this.options.openExec(signal)
    } catch (error: unknown) {
      if (signal.aborted) throw error
      throw new TunnelError('exec', { cause: error })
    }
    const tunnel = new EgressTunnel({ ...this.options, session })
    try {
      await waitUnlessAborted(tunnel.ready, signal)
      signal.throwIfAborted()
    } catch (error: unknown) {
      await tunnel.close()
      throw error
    }
    return tunnel
  }

  private watch(tunnel: EgressTunnel): void {
    this.supervising = tunnel.ended.then(async (reason) => {
      if (this.isClosed() || reason === undefined) return
      try {
        const next = await this.establish(this.options.restarts, false, this.lifetime.signal)
        this.current = next
        this.watch(next)
      } catch (error: unknown) {
        if (this.isClosed()) return
        this.options.onFailure(new TunnelError('lost', { cause: error }))
      }
    })
  }
}
