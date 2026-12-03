/** `vsock` HelperTransport: framed RPC and data streams over virtio-vsock connections to a microVM or Apple Virtualization guest. */

import { createConnection, type Socket } from 'node:net'
import type { SshStreamEndpoint } from '../schemas.ts'
import type { HelperChannel, HelperTransport } from '../transport.ts'
import { ChannelCore, awaitConnected, requireDeadlineMs } from './channel.ts'

/** Highest vsock port number (32 bits). */
const MAX_VSOCK_PORT = 0xffff_ffff

/** Dials guest vsock ports; the provider supplies the hypervisor-specific connection. */
export interface VsockDialer {
  /**
   * Connect to one guest port.
   * @param port - guest vsock port.
   * @param signal - cancellation of establishment only; the dialer must stop observing it once the socket is returned.
   * @returns a connected, unauthenticated raw socket.
   */
  dial(port: number, signal: AbortSignal): Promise<Socket>
}

/** Unresolved deployment settings for {@link VsockTransport}. */
export interface VsockTransportRequest {
  /** Hypervisor-specific dialer owned by the provider. */
  readonly dialer: VsockDialer
  /** Guest port where the helper accepts its administrative channel. */
  readonly adminPort: number
  /** Deadline in milliseconds for the administrative socket to close during teardown. */
  readonly requestTimeoutMs: number
}

/** Validated settings for {@link VsockTransport}. */
export interface VsockTransportSpec extends VsockTransportRequest {}

/**
 * Validate a vsock transport request.
 * @param request - unresolved deployment settings.
 * @returns settings with every field validated.
 * @throws when a port is outside 1..4294967295 or the deadline is not a valid timer delay.
 */
export function resolveVsockTransportConfig(request: VsockTransportRequest): VsockTransportSpec {
  requirePort('vsock adminPort', request.adminPort)
  return {
    dialer: request.dialer,
    adminPort: request.adminPort,
    requestTimeoutMs: requireDeadlineMs('vsock requestTimeoutMs', request.requestTimeoutMs),
  }
}

function requirePort(name: string, port: number): number {
  if (!Number.isInteger(port) || port < 1 || port > MAX_VSOCK_PORT) throw new Error(`${name} must be an integer from 1 to ${MAX_VSOCK_PORT}`)
  return port
}

/**
 * Read the guest port from a helper-published stream path.
 * @param path - endpoint path whose final segment is `vsock-<port>`.
 * @returns the guest vsock port.
 * @throws when the final segment is not `vsock-<port>` with a valid port.
 */
export function vsockPortFromEndpointPath(path: string): number {
  const match = /\/vsock-([1-9][0-9]{0,9})$/u.exec(path)
  if (match === null) throw new Error('vsock helper returned a stream path without a vsock port')
  return requirePort('vsock stream port', Number(match[1]))
}

/**
 * Create a dialer for hypervisors that expose guest vsock through a host Unix socket with a text handshake
 * (Firecracker and Cloud Hypervisor): `CONNECT <port>\n` answered by `OK <host-port>\n`.
 * @param socketPath - absolute host Unix socket path of the guest's vsock device.
 * @param handshakeMs - deadline in milliseconds for the `OK` reply.
 * @returns a dialer whose sockets are positioned after the reply line.
 */
export function hybridVsockDialer(socketPath: string, handshakeMs: number): VsockDialer {
  requireDeadlineMs('vsock handshakeMs', handshakeMs)
  return {
    async dial(port, signal) {
      const socket = createConnection({ path: socketPath, allowHalfOpen: true })
      await awaitConnected(socket, signal)
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(handshakeMs)])
      try {
        await new Promise<void>((resolve, reject) => {
          let buffered = Buffer.alloc(0)
          const cleanup = (): void => {
            deadline.removeEventListener('abort', aborted)
            socket.off('data', onData)
            socket.off('error', failed)
            socket.off('close', closed)
          }
          const failed = (error: Error): void => { cleanup(); reject(error) }
          const closed = (): void => { failed(new Error('vsock host socket closed during handshake')) }
          const aborted = (): void => { failed(deadline.reason instanceof Error ? deadline.reason : new Error(String(deadline.reason))) }
          const onData = (chunk: Buffer): void => {
            buffered = Buffer.concat([buffered, chunk])
            const end = buffered.indexOf(0x0a)
            if (end < 0) {
              if (buffered.length > 64) failed(new Error('vsock handshake reply is too long'))
              return
            }
            const reply = buffered.subarray(0, end).toString('utf8')
            cleanup()
            socket.pause()
            if (!/^OK( [0-9]+)?$/u.test(reply)) { reject(new Error('vsock guest refused the connection')); return }
            const rest = buffered.subarray(end + 1)
            if (rest.length > 0) socket.unshift(rest)
            resolve()
          }
          socket.on('data', onData)
          socket.once('error', failed)
          socket.once('close', closed)
          deadline.addEventListener('abort', aborted, { once: true })
          socket.write(`CONNECT ${port}\n`)
        })
      } catch (error) { socket.destroy(); throw error }
      return socket
    },
  }
}

/** Carrier that dials guest vsock ports for the administrative channel and every data stream. */
export class VsockTransport implements HelperTransport {
  /** Transport kind identifier registered for guest vsock connections. */
  readonly kind = 'vsock'
  private readonly core = new ChannelCore()
  private admin: Socket | undefined
  private opened = false
  private detachOpenAbort: (() => void) | undefined
  private transportClosing: Promise<void> | undefined

  /**
   * Create a transport for one non-reconnecting guest helper.
   * @param spec - settings from {@link resolveVsockTransportConfig}.
   */
  constructor(private readonly spec: VsockTransportSpec) {}

  /**
   * Dial the administrative port and return its channel.
   * @param signal - cancellation of startup and of pending stream establishment.
   * @returns the channel carrying RPC over the administrative socket and vsock dialing.
   * @throws when called twice or when the guest does not accept the connection.
   */
  async open(signal?: AbortSignal): Promise<HelperChannel> {
    if (this.opened) throw new Error('vsock transport opens one channel per instance')
    this.opened = true
    if (signal !== undefined) {
      const onAbort = (): void => { this.core.lifetime.abort(signal.reason) }
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.detachOpenAbort = () => { signal.removeEventListener('abort', onAbort) }
      }
    }
    const admin = this.core.adopt(await this.spec.dialer.dial(this.spec.adminPort, this.core.lifetime.signal))
    this.admin = admin
    if (this.core.isClosing || this.core.lifetime.signal.aborted) {
      admin.destroy()
      throw new Error('vsock connection closed before startup')
    }
    admin.once('close', () => {
      this.core.reportLoss(new Error('vsock helper disconnected; remote outcomes and cleanup are unknown'))
    })
    return {
      input: admin,
      output: admin,
      openStream: (endpoint, streamSignal) => this.core.operations.track(this.dialStream(endpoint, streamSignal)),
      onClose: listener => this.core.onClose(listener),
      close: () => this.closeChannel(),
    }
  }

  /**
   * Release the administrative socket and any open data sockets.
   * @returns after every socket has closed and establishment has settled.
   */
  close(): Promise<void> {
    this.transportClosing ??= this.closeChannel()
    return this.transportClosing
  }

  private closeChannel(): Promise<void> {
    return this.core.close(async () => {
      this.detachOpenAbort?.()
      this.detachOpenAbort = undefined
      const admin = this.admin
      if (admin === undefined || admin.closed) return
      const closed = new Promise<void>((resolve) => { admin.once('close', () => { resolve() }) })
      const deadline = AbortSignal.timeout(this.spec.requestTimeoutMs)
      const expired = new Promise<never>((_resolve, reject) => {
        deadline.addEventListener('abort', () => { reject(new Error('vsock administrative socket did not close before the deadline')) }, { once: true })
      })
      admin.destroy()
      await Promise.race([closed, expired])
    })
  }

  private async dialStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const combined = signal === undefined ? this.core.lifetime.signal : AbortSignal.any([signal, this.core.lifetime.signal])
    combined.throwIfAborted()
    const port = vsockPortFromEndpointPath(endpoint.path)
    if (port === this.spec.adminPort) throw new Error('vsock helper returned the administrative port as a stream port')
    const socket = await this.spec.dialer.dial(port, combined)
    this.core.adopt(socket)
    if (combined.aborted) { socket.destroy(); combined.throwIfAborted() }
    return socket
  }
}
