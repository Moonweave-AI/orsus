/**
 * Per-environment Unix socket directory of an egress attachment: the forward proxy, DNS forwarder, and credential
 * gateway listen only on sockets in it, and the provider mounts the directory into the environment.
 * @module @moonweaveai/dsh-experimental-environment-egress/sockets
 */

import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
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
  return {
    gateway: join(directory, GATEWAY_SOCKET_FILE),
    proxy: join(directory, PROXY_SOCKET_FILE),
    dns: join(directory, DNS_SOCKET_FILE),
  }
}

/**
 * Host socket paths of one environment. The directory name is a fixed-length digest of the environment id so the
 * path length does not depend on the id length.
 * @param socketRoot - Host directory holding per-environment socket directories.
 * @param environmentId - environment identifier.
 * @returns the environment's directory and socket paths.
 */
export function environmentSocketPaths(socketRoot: string, environmentId: string): EnvironmentSocketPaths {
  const key = createHash('sha256').update(environmentId).digest('hex').slice(0, SOCKET_DIRECTORY_KEY_BYTES)
  const directory = join(socketRoot, key)
  return { directory, ...socketFilesIn(directory) }
}

/**
 * Create the environment's socket directory, reusing an existing one so a container that already mounts it keeps
 * seeing the sockets of a later attachment. The root must be private to the Host user. The directory allows other
 * users to traverse it (`0o711`) and nobody else to add or remove entries, so the container user can connect to its
 * sockets but cannot replace them.
 * @param socketRoot - Host directory holding per-environment socket directories.
 * @param directory - the environment's directory under `socketRoot`.
 * @returns resolution once the directory exists with its mode.
 * @throws EgressError `EGRESS_UPSTREAM_ERROR` when the root is not a private directory.
 */
export async function prepareSocketDirectory(socketRoot: string, directory: string): Promise<void> {
  await mkdir(socketRoot, { recursive: true, mode: 0o700 })
  const root = await lstat(socketRoot)
  if (!root.isDirectory() || (root.mode & 0o077) !== 0) {
    throw new EgressError(
      'The egress `socketRoot` must be a directory that only the Host user can access.',
      'EGRESS_UPSTREAM_ERROR',
    )
  }
  await mkdir(directory, { recursive: true, mode: 0o711 })
  await chmod(directory, 0o711)
}
