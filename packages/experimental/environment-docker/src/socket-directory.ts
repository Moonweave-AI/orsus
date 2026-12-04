/**
 * Per-environment Host directories that carry helper stream sockets into a container.
 * @module @moonweaveai/dsh-experimental-environment-docker/socket-directory
 */

import { lstatSync, type Stats } from 'node:fs'
import { lstat, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EnvironmentError, type EnvironmentId } from '@moonweaveai/dsh-experimental-environment'

/** Owner-only: no group or world permission bits. */
const OWNER_ONLY = 0o077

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
  const directory = join(root, id)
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
  await rm(join(root, id), { recursive: true, force: true })
}
