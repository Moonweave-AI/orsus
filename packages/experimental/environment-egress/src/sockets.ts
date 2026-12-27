/**
 * Per-environment Unix socket directory of an egress attachment: the forward proxy, DNS forwarder, and credential
 * gateway listen only on sockets in it, and the provider mounts the directory into the environment.
 * @module @moonweaveai/orsus-experimental-environment-egress/sockets
 */

import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { EgressError } from './errors.ts'

const GATEWAY_SOCKET_FILE = 'g.sock'
const PROXY_SOCKET_FILE = 'p.sock'
const DNS_SOCKET_FILE = 'd.sock'
const SOCKET_DIRECTORY_KEY_BYTES = 16

/** Longest Unix socket path that fits `sun_path` on macOS (104 bytes) and Linux (108 bytes), leaving room for the terminator. */
export const MAX_UNIX_SOCKET_PATH_BYTES = 103

/** Socket files an environment's attachment listens on, shared by the Host paths and the in-container paths. */
export interface SocketFiles {
  /** Credential gateway socket. */
  readonly gateway: string
  /** Forward proxy socket. */
  readonly proxy: string
  /** DNS forwarder socket (RFC 1035 length-prefixed stream framing). */
  readonly dns: string
}

/** Host directory of one environment's sockets and the paths of the sockets in it. */
export interface EnvironmentSocketPaths extends SocketFiles {
  /** Absolute Host directory. */
  readonly directory: string
}

/**
 * Name the sockets of a directory.
 * @param directory - absolute directory, on the Host or inside the environment.
 * @returns the three socket paths in `directory`.
 */
export function socketFilesIn(directory: string): SocketFiles {
  // Environment paths are POSIX on every Host.
  const within = (name: string): string => directory.startsWith('/') ? posix.join(directory, name) : join(directory, name)
  return {
    gateway: within(GATEWAY_SOCKET_FILE),
    proxy: within(PROXY_SOCKET_FILE),
    dns: within(DNS_SOCKET_FILE),
  }
}

/**
 * Host socket paths of one environment. The directory name is a fixed-length digest of the environment id so the
 * path length does not depend on the id length.
 * @param socketRoot - Host directory holding per-environment socket directories.
 * @param environmentId - environment identifier.
 * @param platform - Host platform; Windows listens on named pipes because Node binds no socket files there.
 * @returns the environment's directory and socket paths.
 */
export function environmentSocketPaths(
  socketRoot: string, environmentId: string, platform: NodeJS.Platform = process.platform,
): EnvironmentSocketPaths {
  const key = createHash('sha256').update(environmentId).digest('hex').slice(0, SOCKET_DIRECTORY_KEY_BYTES)
  const directory = join(socketRoot, key)
  if (platform !== 'win32') return { directory, ...socketFilesIn(directory) }
  const pipeKey = createHash('sha256').update(socketRoot).update('\0').update(environmentId).digest('hex').slice(0, SOCKET_DIRECTORY_KEY_BYTES)
  const pipe = `\\\\.\\pipe\\orsus-egress-${pipeKey}`
  return { directory, gateway: `${pipe}-gateway`, proxy: `${pipe}-proxy`, dns: `${pipe}-dns` }
}

/**
 * Create the environment's socket directory, reusing an existing one so a container that already mounts it keeps
 * seeing the sockets of a later attachment. Both `socketRoot` and `directory` must be real directories owned by the
 * Host effective user (never symlinks), and `socketRoot` must be accessible only to that user. The directory is set
 * to `0o711` and mounted read-only into the container so container processes can connect to sockets but cannot unlink
 * or replace them even when the container UID matches the Host UID.
 * @param socketRoot - Host directory holding per-environment socket directories.
 * @param directory - the environment's directory under `socketRoot`.
 * @param expectedUid - effective POSIX user id expected to own both directories; defaults to `process.geteuid?.()`.
 * @param platform - Host platform; Windows directory access follows the profile's ACL, which POSIX modes do not report.
 * @returns resolution once the directory exists with its mode.
 * @throws EgressError `EGRESS_UPSTREAM_ERROR` when either path is a symlink, owned by another user, or not a private root.
 */
export async function prepareSocketDirectory(
  socketRoot: string,
  directory: string,
  expectedUid: number | undefined = process.geteuid?.(),
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await mkdir(socketRoot, { recursive: true, mode: 0o700 })
  const root = await lstat(socketRoot)
  if (!root.isDirectory() || (platform !== 'win32' && (root.mode & 0o077) !== 0) || (expectedUid !== undefined && root.uid !== expectedUid)) {
    throw new EgressError(
      'The egress `socketRoot` must be a directory owned by and accessible only to the Host user.',
      'EGRESS_UPSTREAM_ERROR',
    )
  }
  await mkdir(directory, { recursive: true, mode: 0o711 })
  const entry = await lstat(directory)
  if (!entry.isDirectory() || (expectedUid !== undefined && entry.uid !== expectedUid)) {
    throw new EgressError(
      'The egress environment socket directory must be a directory owned by the Host user.',
      'EGRESS_UPSTREAM_ERROR',
    )
  }
  await chmod(directory, 0o711)
}

/**
 * Set permissions on a bound Unix domain socket after verifying with `lstat` that the path is a real socket
 * rather than a symlink or another file type.
 * @param socketPath - absolute Host path of the bound socket.
 * @param mode - permission bits to apply; defaults to `0o666`.
 * @returns resolution once the permissions are applied.
 * @throws EgressError `EGRESS_UPSTREAM_ERROR` when `socketPath` is not a Unix domain socket.
 */
export async function chmodUnixSocket(socketPath: string, mode: number = 0o666): Promise<void> {
  // A Windows named pipe has no file mode.
  if (socketPath.startsWith('\\\\.\\pipe\\')) return
  const info = await lstat(socketPath)
  if (!info.isSocket()) {
    throw new EgressError(
      'Expected a Unix domain socket before setting socket permissions.',
      'EGRESS_UPSTREAM_ERROR',
    )
  }
  await chmod(socketPath, mode)
}

/**
 * Unlink a Unix domain socket file while leaving Windows kernel named pipes untouched.
 * @param socketPath - absolute Host socket path or Windows named pipe path.
 * @returns resolution once any Unix socket file has been removed.
 */
export async function removeUnixSocket(socketPath: string): Promise<void> {
  if (socketPath.startsWith('\\\\.\\pipe\\')) return
  await rm(socketPath, { force: true })
}
