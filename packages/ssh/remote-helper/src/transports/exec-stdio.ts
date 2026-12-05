/** `exec-stdio` HelperTransport: RPC over an exec session's stdio, data streams over a bind-mounted Unix socket directory. */

import { createConnection, type Socket } from 'node:net'
import type { Stats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, posix, resolve, sep } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { RemoteHelperTransportError } from '../protocol.ts'
import type { SshStreamEndpoint } from '../schemas.ts'
import type { HelperChannel, HelperTransport } from '../transport.ts'
import {
  ChannelCore,
  assertPrivateDirectory,
  awaitConnected,
  destroySocketBounded,
  raceDeadline,
  requireDeadlineMs,
  withCombinedSignal,
  wrapHostIoError,
} from './channel.ts'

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
   * Tail of the command's standard error, for failure reports; absent when the provider does not capture it.
   * @returns the most recent diagnostic text, which can be empty.
   */
  readonly diagnostic?: () => string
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
 * @throws when a directory is invalid, root, contains NUL, or the deadline is not a valid timer delay.
 */
export function resolveExecStdioTransportConfig(request: ExecStdioTransportRequest): ExecStdioTransportSpec {
  if (request.socketDirectory.includes('\0') || !isAbsolute(request.socketDirectory)) {
    throw new Error('exec-stdio socketDirectory must be an absolute host path')
  }
  const socketDirectory = resolve(request.socketDirectory)
  if (socketDirectory === parse(socketDirectory).root) {
    throw new Error('exec-stdio socketDirectory must be an absolute host path other than "/"')
  }
  const guest = posix.normalize(request.guestSocketDirectory ?? EXEC_STDIO_GUEST_SOCKET_DIRECTORY).replace(/\/+$/u, '')
  if (!guest.startsWith('/') || guest.length === 0 || guest.includes('\0')) {
    throw new Error('exec-stdio guestSocketDirectory must be an absolute POSIX path other than "/"')
  }
  return {
    openExec: request.openExec,
    socketDirectory,
    guestSocketDirectory: guest,
    requestTimeoutMs: requireDeadlineMs('exec-stdio requestTimeoutMs', request.requestTimeoutMs),
  }
}

function hostSocketSegments(spec: ExecStdioTransportSpec, guestPath: string): { path: string; segments: string[] } {
  const prefix = `${spec.guestSocketDirectory}/`
  if (!guestPath.startsWith(prefix) || guestPath.includes('\0')) {
    throw new RemoteHelperTransportError(
      'exec-stdio helper returned a stream path outside the shared socket directory',
      'TRANSPORT_INVALID_PATH',
    )
  }
  const segments = guestPath.slice(prefix.length).split('/')
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new RemoteHelperTransportError(
      'exec-stdio helper returned a non-canonical stream path',
      'TRANSPORT_INVALID_PATH',
    )
  }
  return { path: join(spec.socketDirectory, ...segments), segments }
}

/**
 * Map a helper-published guest socket path to its host path under the bind-mounted directory.
 * @param spec - validated transport settings.
 * @param guestPath - endpoint path in the environment's namespace.
 * @returns the host path of the socket.
 * @throws when the path is outside the guest directory or contains `.`, `..`, empty or NUL segments.
 */
export function hostSocketPath(spec: ExecStdioTransportSpec, guestPath: string): string {
  return hostSocketSegments(spec, guestPath).path
}

/** Carrier that runs the helper through a provider-opened exec session and dials Unix sockets in a shared directory. */
export class ExecStdioTransport implements HelperTransport {
  /** Transport kind identifier registered for exec sessions. */
  readonly kind = 'exec-stdio'
  private readonly core: ChannelCore
  private session: ExecSession | undefined

  /**
   * Create a transport for one non-reconnecting exec session.
   * @param spec - settings from {@link resolveExecStdioTransportConfig}.
   */
  constructor(private readonly spec: ExecStdioTransportSpec) {
    this.core = new ChannelCore(this.kind, spec.requestTimeoutMs)
  }

  /**
   * Open the exec session and return its channel.
   * @param signal - cancellation of channel establishment only; detached once `open` settles.
   * @returns the channel carrying RPC over the session stdio and Unix-socket dialing.
   * @throws when called twice, already closed, cancelled, or when the session cannot be opened.
   */
  open(signal?: AbortSignal): Promise<HelperChannel> {
    return this.core.runOpen(signal, async (openSignal) => {
      const session = await this.spec.openExec(openSignal)
      if (this.core.isClosing || openSignal.aborted) {
        await this.terminateSession(session)
        throw new RemoteHelperTransportError('exec-stdio connection closed before startup', 'TRANSPORT_DISCONNECTED')
      }
      this.session = session
      void session.exited.then(
        () => {
          this.core.reportLoss(new RemoteHelperTransportError(
            'exec-stdio helper session ended; remote outcomes and cleanup are unknown',
            'TRANSPORT_DISCONNECTED',
          ))
        },
        (error: unknown) => {
          this.core.reportLoss(new RemoteHelperTransportError(
            'exec-stdio helper session failed; remote outcomes and cleanup are unknown',
            'TRANSPORT_DISCONNECTED',
            { cause: error },
          ))
        },
      )
      return this.core.createChannel(
        session,
        (endpoint, streamSignal) => this.openSocket(endpoint, streamSignal),
        () => this.releaseSession(),
        this.spec.guestSocketDirectory,
      )
    })
  }

  /**
   * Release the exec session and any open data sockets.
   * @returns after the session has ended and in-flight establishment has settled.
   */
  close(): Promise<void> {
    return this.core.close(() => this.releaseSession())
  }

  private async releaseSession(): Promise<void> {
    const session = this.session
    if (session === undefined) return
    await this.terminateSession(session)
  }

  private async terminateSession(session: ExecSession): Promise<void> {
    session.output.end()
    // Ignore an exit rejection caused by our own termination; terminate() owns teardown errors.
    const settledExit = session.exited.catch((_exitError: unknown) => { /* Teardown waits for exit settlement. */ })
    await raceDeadline(
      Promise.all([session.terminate(), settledExit]),
      this.spec.requestTimeoutMs,
      'exec-stdio helper session did not end before the deadline',
    )
  }

  private openSocket(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    return withCombinedSignal(signal, this.core.lifetime.signal, async (combined) => {
      combined.throwIfAborted()
      const { path, segments } = hostSocketSegments(this.spec, endpoint.path)
      await this.assertSocketInsideDirectory(path, segments, endpoint.path)
      combined.throwIfAborted()
      const socket = this.core.adopt(createConnection({ path, allowHalfOpen: true }))
      try {
        return await awaitConnected(socket, combined, 'exec-stdio connection closed before stream establishment')
      } catch (error) {
        await destroySocketBounded(
          socket,
          this.spec.requestTimeoutMs,
          'exec-stdio data socket did not close before the deadline',
        ).catch((_closeError: unknown) => { /* Keep the primary connect or abort error. */ })
        if (combined.aborted) throw error
        throw wrapHostIoError(`exec-stdio stream "${endpoint.path}"`, error)
      }
    })
  }

  // The environment can write the shared directory; verify ownership, non-group/world-writable
  // permissions, every intermediate directory, and the socket entry without leaking Host paths.
  private async assertSocketInsideDirectory(path: string, segments: readonly string[], guestPath: string): Promise<void> {
    await assertPrivateDirectory(this.spec.socketDirectory, 'exec-stdio socketDirectory')
    let current = this.spec.socketDirectory
    for (const segment of segments.slice(0, -1)) {
      current = join(current, segment)
      let info: Stats
      try {
        info = await lstat(current)
      } catch (error) {
        throw wrapHostIoError(`exec-stdio stream "${guestPath}"`, error)
      }
      if (info.isSymbolicLink()) {
        throw new RemoteHelperTransportError(
          'exec-stdio stream path resolves outside the shared socket directory',
          'TRANSPORT_INVALID_PATH',
        )
      }
      if (!info.isDirectory()) {
        throw new RemoteHelperTransportError(
          'exec-stdio stream path parent is not a directory',
          'TRANSPORT_INVALID_PATH',
        )
      }
      if (process.getuid !== undefined && info.uid !== process.getuid()) {
        throw new RemoteHelperTransportError(
          'exec-stdio stream directory must be owned by the current user',
          'TRANSPORT_INVALID_PATH',
        )
      }
      if ((info.mode & 0o022) !== 0) {
        throw new RemoteHelperTransportError(
          'exec-stdio stream directory must not be group- or world-writable',
          'TRANSPORT_INVALID_PATH',
        )
      }
    }
    let root: string
    let parent: string
    let entry: Stats
    try {
      ;[root, parent, entry] = await Promise.all([
        realpath(this.spec.socketDirectory), realpath(dirname(path)), lstat(path),
      ])
    } catch (error) {
      throw wrapHostIoError(`exec-stdio stream "${guestPath}"`, error)
    }
    if (parent !== root && !parent.startsWith(`${root}${sep}`)) {
      throw new RemoteHelperTransportError(
        'exec-stdio stream path resolves outside the shared socket directory',
        'TRANSPORT_INVALID_PATH',
      )
    }
    if (!entry.isSocket()) {
      throw new RemoteHelperTransportError('exec-stdio stream path is not a Unix socket', 'TRANSPORT_INVALID_PATH')
    }
  }
}
