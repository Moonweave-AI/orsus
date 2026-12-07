/**
 * Per-environment Host directories that carry helper stream sockets into a container.
 * @module @moonweaveai/cantilune-experimental-environment-docker/socket-directory
 */

import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, type Stats } from 'node:fs'
import { lstat, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EnvironmentError, type EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'

/** Owner-only: no group or world permission bits. */
const OWNER_ONLY = 0o077

/** Hex characters of an environment's directory name under `socketRoot`. */
const DIRECTORY_NAME_CHARACTERS = 12

/**
 * Bytes the helper adds below an environment directory in its longest stream socket path:
 * `/h-XXXXXX` (session root), `/<12 hex>` (process), and `/terminal` (longest stream name).
 */
const HELPER_SOCKET_SUFFIX_BYTES = 1 + 8 + 1 + 12 + 1 + 8

/** Longest Unix socket path in bytes, without the terminating NUL, by Host platform. */
function socketPathLimit(platform: NodeJS.Platform): number {
  return platform === 'darwin' ? 103 : 107
}

/**
 * Total bytes of the longest helper stream socket path below `socketRoot`.
 * @param root - absolute `socketRoot`.
 * @returns `root`, the environment directory, and the helper's longest suffix, in UTF-8 bytes.
 */
export function longestSocketPathBytes(root: string): number {
  return Buffer.byteLength(root) + 1 + DIRECTORY_NAME_CHARACTERS + HELPER_SOCKET_SUFFIX_BYTES
}

/**
 * Explain why `socketRoot` leaves no room for helper stream sockets under the Unix socket path limit.
 * @param root - absolute `socketRoot`.
 * @param platform - Host platform, which selects the limit.
 * @returns the actionable problem, or `undefined` when the longest generated path fits.
 */
export function socketRootLengthProblem(root: string, platform: NodeJS.Platform): string | undefined {
  const limit = socketPathLimit(platform)
  const longest = longestSocketPathBytes(root)
  if (longest <= limit) return undefined
  return `the socket root is ${Buffer.byteLength(root)} bytes, so helper stream sockets reach ${longest} bytes, over the ${limit}-byte Unix socket path limit; set a shorter \`socketRoot\` (at most ${limit - (longest - Buffer.byteLength(root))} bytes)`
}

/**
 * Name the Host directory of one environment's helper sockets. The name is a fixed-length hash of the id so the
 * sockets stay inside the Unix socket path limit.
 * @param root - configured `socketRoot`.
 * @param id - environment id.
 * @returns the absolute environment directory.
 */
export function socketDirectoryOf(root: string, id: EnvironmentId): string {
  return join(root, createHash('sha256').update(id).digest('hex').slice(0, DIRECTORY_NAME_CHARACTERS))
}

/**
 * Create the default `socketRoot` and its missing parents as owner-only (`0700`) directories at load.
 * Existing directories keep their mode; {@link assertSocketRootUsable} still rejects an unusable root afterwards.
 * @param root - the default `socketRoot` under the Host user's home directory.
 * @throws Error naming `socketRoot` when a directory cannot be created.
 */
export function createDefaultSocketRoot(root: string): void {
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 })
  } catch (cause) {
    // `mkdirSync` throws only Error values.
    throw new Error(`environment-docker: \`socketRoot\` is not usable: ${(cause as Error).message}`, { cause })
  }
}

function assertOwnerOnlyDirectory(stat: Stats, what: string, expectedUid: number | undefined): void {
  if (!stat.isDirectory()) throw new Error(`${what} is not a directory (a symbolic link is not accepted)`)
  if (expectedUid !== undefined && stat.uid !== expectedUid) throw new Error(`${what} is not owned by the Host user`)
  if ((stat.mode & OWNER_ONLY) !== 0) throw new Error(`${what} is group- or world-accessible; it must be owner-only (0700)`)
}

function unusable(cause: unknown, environmentId: EnvironmentId): EnvironmentError {
  return new EnvironmentError(
    'Helper socket directory is not usable; `socketRoot` must be a directory owned by and accessible only to the Host user.',
    'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    { environmentId, cause },
  )
}

/**
 * Check a configured `socketRoot` at load without creating it. An existing root must be an owner-only
 * non-symlink directory owned by the Host user; an absent root needs an existing parent directory.
 * @param root - absolute `socketRoot`.
 * @param expectedUid - effective POSIX user id expected to own the root; defaults to `process.geteuid?.()`.
 * @throws Error naming `socketRoot` when the root or its parent is unusable.
 */
export function assertSocketRootUsable(root: string, expectedUid: number | undefined = process.geteuid?.()): void {
  let stat: Stats | undefined
  try {
    stat = lstatSync(root, { throwIfNoEntry: false })
    if (stat === undefined) {
      if (!lstatSync(dirname(root)).isDirectory()) throw new Error('parent of the socket root is not a directory')
      return
    }
    assertOwnerOnlyDirectory(stat, 'socket root', expectedUid)
  } catch (cause) {
    // Only Error values are thrown above and by `lstatSync`.
    throw new Error(`environment-docker: \`socketRoot\` is not usable: ${(cause as Error).message}`, { cause })
  }
}

/**
 * Create the owner-only directory bind-mounted at `/run/cantilune-helper` of one environment.
 * Both `root` and the per-environment directory must be non-symlink directories owned by the Host effective
 * user with mode `0700`; the exec-stdio transport rejects anything wider before it dials a socket. The
 * container user creates sockets in the directory, so it must map to the Host user (same uid on Linux).
 * @param root - configured `socketRoot`.
 * @param id - environment id.
 * @param expectedUid - effective POSIX user id expected to own both directories; defaults to `process.geteuid?.()`.
 * @returns the absolute environment directory.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when either directory is a symlink, owned by another
 * user, accessible to others, or cannot be created.
 */
export async function prepareSocketDirectory(
  root: string,
  id: EnvironmentId,
  expectedUid: number | undefined = process.geteuid?.(),
): Promise<string> {
  const directory = socketDirectoryOf(root, id)
  await (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    assertOwnerOnlyDirectory(await lstat(root), 'socket root', expectedUid)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    assertOwnerOnlyDirectory(await lstat(directory), 'environment socket directory', expectedUid)
  })().catch((cause: unknown) => {
    throw unusable(cause, id)
  })
  return directory
}

/**
 * Remove an environment's socket directory; an absent directory is already removed.
 * @param root - configured `socketRoot`.
 * @param id - environment id.
 * @returns resolution once the directory is gone.
 */
export async function removeSocketDirectory(root: string, id: EnvironmentId): Promise<void> {
  await rm(socketDirectoryOf(root, id), { recursive: true, force: true })
}
