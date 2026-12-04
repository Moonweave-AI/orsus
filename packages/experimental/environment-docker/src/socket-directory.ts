/**
 * Per-environment Host directories that carry helper stream sockets into a container.
 * @module @moonweaveai/dsh-experimental-environment-docker/socket-directory
 */

import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { EnvironmentError, type EnvironmentId } from '@moonweaveai/dsh-experimental-environment'

/**
 * Create the directory bind-mounted at `/run/cantilune-helper` of one environment.
 * Both `root` and the per-environment directory must be non-symlink directories owned by the Host effective user,
 * and `root` must be accessible only to its owner (`0o700`). The environment directory is writable by every user
 * so the container's mapped user can create sockets in it, and stays unreachable to other Host users through the root.
 * @param root - configured `socketRoot`.
 * @param id - environment id.
 * @param expectedUid - effective POSIX user id expected to own both directories; defaults to `process.geteuid?.()`.
 * @returns the absolute environment directory.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when either directory is a symlink, owned by another
 * user, or cannot be written.
 */
export async function prepareSocketDirectory(
  root: string,
  id: EnvironmentId,
  expectedUid: number | undefined = process.geteuid?.(),
): Promise<string> {
  const directory = join(root, id)
  await (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const stat = await lstat(root)
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (expectedUid !== undefined && stat.uid !== expectedUid)) {
      throw new Error('socket root is not a private directory owned by the Host user')
    }
    await mkdir(directory, { recursive: true })
    const entry = await lstat(directory)
    if (!entry.isDirectory() || (expectedUid !== undefined && entry.uid !== expectedUid)) {
      throw new Error('environment socket directory is not a directory owned by the Host user')
    }
    await chmod(directory, 0o777)
  })().catch((cause: unknown) => {
    throw new EnvironmentError(
      'Helper socket directory is not usable; `socketRoot` must be a directory owned by and accessible only to the Host user.',
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, cause },
    )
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
