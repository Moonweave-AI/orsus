/** `exec-stdio` HelperTransport: RPC over an exec session's stdio, data streams over a bind-mounted Unix socket directory. */

import { createConnection, type Socket } from 'node:net'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, resolve, sep } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { SshStreamEndpoint } from '../schemas.ts'
import type { HelperChannel, HelperTransport } from '../transport.ts'
import { ChannelCore, awaitConnected, requireDeadlineMs } from './channel.ts'

/** Guest directory where the provider bind-mounts the host socket directory. */
export const EXEC_STDIO_GUEST_SOCKET_DIRECTORY = '/run/cantilune-helper'

/** One exec session a provider opened inside the environment, running the helper with its stdio attached. */
export interface ExecSession {
  /** Helper stdout carrying framed RPC responses. */
  readonly input: Readable
  /** Helper stdin carrying framed RPC requests. */
  readonly output: Writable
  /** Settles when the exec session has ended for any reason, including a helper crash. */
  readonly exited: Promise<void>
  /**
   * Ask the environment to end the exec session.
   * @returns after the session has ended; safe to call repeatedly.
   */
  terminate(): Promise<void>
}

/** Unresolved deployment settings for {@link ExecStdioTransport}. */
export interface ExecStdioTransportRequest {
  /**
   * Opens one exec session running the helper; the provider owns Engine API or CLI control.
   * The signal cancels opening only; the returned session must not observe it afterwards.
   */
  readonly openExec: (signal: AbortSignal) => Promise<ExecSession>
  /** Absolute host directory bind-mounted into the environment. */
  readonly socketDirectory: string
  /** Absolute mount point inside the environment; defaults to {@link EXEC_STDIO_GUEST_SOCKET_DIRECTORY}. */
  readonly guestSocketDirectory?: string
  /** Deadline in milliseconds for the exec session to end during teardown. */
  readonly requestTimeoutMs: number
}

/** Validated settings for {@link ExecStdioTransport}. */
export interface ExecStdioTransportSpec {
  /** Opens one exec session running the helper. */
  readonly openExec: (signal: AbortSignal) => Promise<ExecSession>
  /** Absolute host directory bind-mounted into the environment, without a trailing separator. */
  readonly socketDirectory: string
  /** Absolute POSIX mount point inside the environment, without a trailing slash. */
  readonly guestSocketDirectory: string
  /** Deadline in milliseconds for the exec session to end during teardown. */
  readonly requestTimeoutMs: number
}

/**
 * Apply defaults and validate an exec-stdio request.
 * @param request - unresolved deployment settings.
 * @returns settings with every field explicit.
 * @throws when a directory is not absolute or the deadline is not a valid timer delay.
 */
export function resolveExecStdioTransportConfig(request: ExecStdioTransportRequest): ExecStdioTransportSpec {
  if (!isAbsolute(request.socketDirectory)) throw new Error('exec-stdio socketDirectory must be an absolute host path')
  const guest = posix.normalize(request.guestSocketDirectory ?? EXEC_STDIO_GUEST_SOCKET_DIRECTORY).replace(/\/+$/u, '')
  if (!guest.startsWith('/') || guest.length === 0 || guest.includes('\0')) {
    throw new Error('exec-stdio guestSocketDirectory must be an absolute POSIX path other than "/"')
  }
  return {
    openExec: request.openExec,
    socketDirectory: resolve(request.socketDirectory),
    guestSocketDirectory: guest,
    requestTimeoutMs: requireDeadlineMs('exec-stdio requestTimeoutMs', request.requestTimeoutMs),
  }
}

/**
 * Map a helper-published guest socket path to its host path under the bind-mounted directory.
 * @param spec - validated transport settings.
 * @param guestPath - endpoint path in the environment's namespace.
 * @returns the host path of the socket.
 * @throws when the path is outside the guest directory or contains `.`, `..`, empty or NUL segments.
 */
export function hostSocketPath(spec: ExecStdioTransportSpec, guestPath: string): string {
  const prefix = `${spec.guestSocketDirectory}/`
  if (!guestPath.startsWith(prefix) || guestPath.includes('\0')) {
    throw new Error('exec-stdio helper returned a stream path outside the shared socket directory')
  }
  const segments = guestPath.slice(prefix.length).split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('exec-stdio helper returned a non-canonical stream path')
  }
  return join(spec.socketDirectory, ...segments)
}

/** Carrier that runs the helper through a provider-opened exec session and dials Unix sockets in a shared directory. */
export class ExecStdioTransport implements HelperTransport {
  /** Transport kind identifier registered for exec sessions. */
  readonly kind = 'exec-stdio'
  private readonly core = new ChannelCore()
  private session: ExecSession | undefined
  private opened = false
  private detachOpenAbort: (() => void) | undefined
  private transportClosing: Promise<void> | undefined

  /**
   * Create a transport for one non-reconnecting exec session.
   * @param spec - settings from {@link resolveExecStdioTransportConfig}.
   */
  constructor(private readonly spec: ExecStdioTransportSpec) {}

  /**
   * Open the exec session and return its channel.
   * @param signal - cancellation of startup and of pending stream establishment.
   * @returns the channel carrying RPC over the session stdio and Unix-socket dialing.
   * @throws when called twice or when the session cannot be opened.
   */
  async open(signal?: AbortSignal): Promise<HelperChannel> {
    if (this.opened) throw new Error('exec-stdio transport opens one channel per instance')
    this.opened = true
    if (signal !== undefined) {
      const onAbort = (): void => { this.core.lifetime.abort(signal.reason) }
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.detachOpenAbort = () => { signal.removeEventListener('abort', onAbort) }
      }
    }
    const session = await this.spec.openExec(this.core.lifetime.signal)
    this.session = session
    if (this.core.isClosing || this.core.lifetime.signal.aborted) {
      await session.terminate()
      throw new Error('exec-stdio connection closed before startup')
    }
    void session.exited.then(() => {
      this.core.reportLoss(new Error('exec-stdio helper session ended; remote outcomes and cleanup are unknown'))
    })
    return {
      input: session.input,
      output: session.output,
      openStream: (endpoint, streamSignal) => this.core.operations.track(this.openSocket(endpoint, streamSignal)),
      onClose: listener => this.core.onClose(listener),
      close: () => this.closeChannel(),
    }
  }

  /**
   * Release the exec session and any open data sockets.
   * @returns after the session has ended and establishment has settled.
   */
  close(): Promise<void> {
    this.transportClosing ??= this.closeChannel()
    return this.transportClosing
  }

  private closeChannel(): Promise<void> {
    return this.core.close(async () => {
      this.detachOpenAbort?.()
      this.detachOpenAbort = undefined
      const session = this.session
      if (session === undefined) return
      session.output.end()
      const deadline = AbortSignal.timeout(this.spec.requestTimeoutMs)
      const expired = new Promise<never>((_resolve, reject) => {
        deadline.addEventListener('abort', () => { reject(new Error('exec-stdio helper session did not end before the deadline')) }, { once: true })
      })
      await Promise.race([Promise.all([session.terminate(), session.exited]), expired])
    })
  }

  private async openSocket(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const combined = signal === undefined ? this.core.lifetime.signal : AbortSignal.any([signal, this.core.lifetime.signal])
    combined.throwIfAborted()
    const path = hostSocketPath(this.spec, endpoint.path)
    await this.assertSocketInsideDirectory(path)
    combined.throwIfAborted()
    const socket = this.core.adopt(createConnection({ path, allowHalfOpen: true }))
    return awaitConnected(socket, combined)
  }

  // The environment can write the shared directory; a planted symlink must not redirect the dial
  // to another host socket. TLS-PSK authentication rejects any non-helper peer that is still reached.
  private async assertSocketInsideDirectory(path: string): Promise<void> {
    const [root, parent, entry] = await Promise.all([
      realpath(this.spec.socketDirectory), realpath(dirname(path)), lstat(path),
    ])
    if (parent !== root && !parent.startsWith(`${root}${sep}`)) throw new Error('exec-stdio stream path resolves outside the shared socket directory')
    if (!entry.isSocket()) throw new Error('exec-stdio stream path is not a Unix socket')
  }
}
