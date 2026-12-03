/** `vsock` HelperTransport: framed RPC and data streams over virtio-vsock connections to a microVM or Apple Virtualization guest. */

import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { dirname, isAbsolute, parse, resolve } from 'node:path'
import { RemoteHelperTransportError } from '../protocol.ts'
import type { SshStreamEndpoint } from '../schemas.ts'
import type { HelperChannel, HelperTransport } from '../transport.ts'
import {
  ChannelCore,
  assertPrivateDirectory,
  awaitConnected,
  destroySocketBounded,
  requireDeadlineMs,
  withCombinedSignal,
  wrapHostIoError,
} from './channel.ts'

/** Highest vsock port number (32 bits). */
const MAX_VSOCK_PORT = 0xffff_ffff

/** Maximum byte length of a hybrid-vsock `OK <host-port>` handshake reply line (excluding `\n`). */
const MAX_HANDSHAKE_REPLY_BYTES = 64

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
  if (match === null) {
    throw new RemoteHelperTransportError(
      'vsock helper returned a stream path without a vsock port',
      'TRANSPORT_INVALID_PATH',
    )
  }
  return requirePort('vsock stream port', Number(match[1]))
}

async function assertPrivateVsockSocket(socketPath: string): Promise<void> {
  await assertPrivateDirectory(dirname(socketPath), 'vsock host socket directory')
  let info: Stats
  try {
    info = await lstat(socketPath)
  } catch (error) {
    throw wrapHostIoError('vsock host socket', error)
  }
  if (!info.isSocket()) {
    throw new RemoteHelperTransportError('vsock host socket path is not a Unix socket', 'TRANSPORT_INVALID_PATH')
  }
  if (process.getuid !== undefined && info.uid !== process.getuid()) {
    throw new RemoteHelperTransportError('vsock host socket must be owned by the current user', 'TRANSPORT_INVALID_PATH')
  }
}

/**
 * Create a dialer for hypervisors that expose guest vsock through a host Unix socket with a text handshake
 * (Firecracker and Cloud Hypervisor): `CONNECT <port>\n` answered by `OK <host-port>\n`.
 * @param socketPath - absolute non-root host Unix socket path of the guest's vsock device.
 * @param handshakeMs - deadline in milliseconds for the `OK` reply.
 * @returns a dialer whose sockets are positioned after the reply line.
 * @throws when `socketPath` is invalid or `handshakeMs` is not a valid timer delay.
 */
export function hybridVsockDialer(socketPath: string, handshakeMs: number): VsockDialer {
  if (socketPath.includes('\0') || !isAbsolute(socketPath)) {
    throw new Error('vsock socketPath must be an absolute host path')
  }
  const resolvedPath = resolve(socketPath)
  if (resolvedPath === parse(resolvedPath).root) {
    throw new Error('vsock socketPath must be an absolute host path other than "/"')
  }
  requireDeadlineMs('vsock handshakeMs', handshakeMs)
  return {
    async dial(port, signal) {
      requirePort('vsock port', port)
      signal.throwIfAborted()
      await assertPrivateVsockSocket(resolvedPath)
      signal.throwIfAborted()
      const socket = createConnection({ path: resolvedPath, allowHalfOpen: true })
      // Guard the raw socket until close so an async reset cannot raise an uncaught 'error'.
      const guardError = (): void => {}
      socket.on('error', guardError)
      socket.once('close', () => { socket.off('error', guardError) })
      try {
        await awaitConnected(socket, signal, 'vsock host socket closed before connecting')
      } catch (error) {
        socket.destroy()
        if (signal.aborted) throw error
        throw wrapHostIoError('vsock host socket', error)
      }
      signal.throwIfAborted()
      try {
        await new Promise<void>((resolveHandshake, rejectHandshake) => {
          let buffered = Buffer.alloc(0)
          let settled = false
          const cleanup = (): void => {
            clearTimeout(timer)
            signal.removeEventListener('abort', aborted)
            socket.off('data', onData)
            socket.off('error', failed)
            socket.off('close', closed)
          }
          const fail = (error: Error): void => {
            if (settled) return
            settled = true
            cleanup()
            rejectHandshake(error)
          }
          const failed = (error: Error): void => { fail(wrapHostIoError('vsock host socket', error)) }
          const closed = (): void => {
            fail(new RemoteHelperTransportError('vsock host socket closed during handshake', 'TRANSPORT_STREAM_FAILED'))
          }
          const aborted = (): void => {
            fail(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
          }
          const timer = setTimeout(() => {
            fail(new RemoteHelperTransportError('vsock handshake timed out', 'TRANSPORT_TIMEOUT'))
          }, handshakeMs)
          const onData = (chunk: Buffer): void => {
            buffered = Buffer.concat([buffered, chunk])
            const end = buffered.indexOf(0x0a)
            if (end > MAX_HANDSHAKE_REPLY_BYTES || (end < 0 && buffered.length > MAX_HANDSHAKE_REPLY_BYTES)) {
              fail(new RemoteHelperTransportError('vsock handshake reply is too long', 'TRANSPORT_PROTOCOL_ERROR'))
              return
            }
            if (end < 0) return
            const reply = buffered.subarray(0, end).toString('utf8')
            settled = true
            cleanup()
            socket.pause()
            if (!/^OK( [0-9]+)?$/u.test(reply)) {
              rejectHandshake(new RemoteHelperTransportError('vsock guest refused the connection', 'TRANSPORT_STREAM_FAILED'))
              return
            }
            const rest = buffered.subarray(end + 1)
            if (rest.length > 0) socket.unshift(rest)
            resolveHandshake()
          }
          socket.on('data', onData)
          socket.once('error', failed)
          socket.once('close', closed)
          signal.addEventListener('abort', aborted, { once: true })
          if (signal.aborted) {
            aborted()
            return
          }
          socket.write(`CONNECT ${port}\n`)
        })
      } catch (error) {
        socket.destroy()
        throw error
      }
      return socket
    },
  }
}

/** Carrier that dials guest vsock ports for the administrative channel and every data stream. */
export class VsockTransport implements HelperTransport {
  /** Transport kind identifier registered for guest vsock connections. */
  readonly kind = 'vsock'
  private readonly core: ChannelCore
  private admin: Socket | undefined

  /**
   * Create a transport for one non-reconnecting guest helper.
   * @param spec - settings from {@link resolveVsockTransportConfig}.
   */
  constructor(private readonly spec: VsockTransportSpec) {
    this.core = new ChannelCore(this.kind, spec.requestTimeoutMs)
  }

  /**
   * Dial the administrative port and return its channel.
   * @param signal - cancellation of channel establishment only; detached once `open` settles.
   * @returns the channel carrying RPC over the administrative socket and vsock dialing.
   * @throws when called twice, already closed, cancelled, or when the guest does not accept the connection.
   */
  open(signal?: AbortSignal): Promise<HelperChannel> {
    return this.core.runOpen(signal, async (openSignal) => {
      const admin = await this.spec.dialer.dial(this.spec.adminPort, openSignal)
      if (this.core.isClosing || openSignal.aborted) {
        await destroySocketBounded(
          admin,
          this.spec.requestTimeoutMs,
          'vsock administrative socket did not close before the deadline',
        )
        throw new RemoteHelperTransportError('vsock connection closed before startup', 'TRANSPORT_DISCONNECTED')
      }
      this.admin = admin
      const onAdminError = (error: Error): void => {
        this.core.reportLoss(new RemoteHelperTransportError(
          'vsock helper connection failed; remote outcomes and cleanup are unknown',
          'TRANSPORT_DISCONNECTED',
          { cause: error },
        ))
        admin.destroy()
      }
      admin.on('error', onAdminError)
      admin.once('close', () => {
        admin.off('error', onAdminError)
        this.core.reportLoss(new RemoteHelperTransportError(
          'vsock helper disconnected; remote outcomes and cleanup are unknown',
          'TRANSPORT_DISCONNECTED',
        ))
      })
      return this.core.createChannel(
        { input: admin, output: admin },
        (endpoint, streamSignal) => this.dialStream(endpoint, streamSignal),
        () => this.releaseAdmin(),
      )
    })
  }

  /**
   * Release the administrative socket and any open data sockets.
   * @returns after every socket has closed and establishment has settled.
   */
  close(): Promise<void> {
    return this.core.close(() => this.releaseAdmin())
  }

  private async releaseAdmin(): Promise<void> {
    const admin = this.admin
    if (admin === undefined) return
    await destroySocketBounded(
      admin,
      this.spec.requestTimeoutMs,
      'vsock administrative socket did not close before the deadline',
    )
  }

  private dialStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    return withCombinedSignal(signal, this.core.lifetime.signal, async (combined) => {
      combined.throwIfAborted()
      const port = vsockPortFromEndpointPath(endpoint.path)
      if (port === this.spec.adminPort) {
        throw new RemoteHelperTransportError(
          'vsock helper returned the administrative port as a stream port',
          'TRANSPORT_INVALID_PATH',
        )
      }
      const socket = await this.spec.dialer.dial(port, combined)
      if (combined.aborted) {
        await destroySocketBounded(
          socket,
          this.spec.requestTimeoutMs,
          'vsock data socket did not close before the deadline',
        ).catch((_closeError: unknown) => { /* Preserve the cancellation reason on aborted stream dial. */ })
        combined.throwIfAborted()
      }
      return this.core.adopt(socket)
    })
  }
}
