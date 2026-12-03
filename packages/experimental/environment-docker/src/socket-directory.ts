/**
 * Per-environment Host directories that carry helper stream sockets into a container.
 * @module @moonweaveai/dsh-experimental-environment-docker/socket-directory
 */

import { chmod, lstat, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EnvironmentError, type EnvironmentId } from '@moonweaveai/dsh-experimental-environment'

/**
 * Create the directory bind-mounted at `/run/cantilune-helper` of one environment.
 * The root is created (or must already be) accessible to its owner only; the environment directory
 * is writable by every user so the container's mapped user can create sockets in it, and stays
 * unreachable to other Host users through the root.
 * @param root - configured `socketRoot`.
 * @param id - environment id.
 * @returns the absolute environment directory.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the root is not a private directory or cannot be written.
 */
export async function prepareSocketDirectory(root: string, id: EnvironmentId): Promise<string> {
  const directory = join(root, id)
  await (async () => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const stat = await lstat(root)
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) throw new Error('socket root is not a private directory')
    await mkdir(directory, { recursive: true })
    await chmod(directory, 0o777)
  })().catch((cause: unknown) => {
    throw new EnvironmentError(
      'Helper socket directory is not usable; `socketRoot` must be a directory only its owner can access and write.',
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

/**
 * Let the container user connect to an egress gateway Unix socket that is bind-mounted into its container.
 * The gateway creates the socket `0o600` for the Host user, which a container user mapped to a different
 * uid cannot open, so the mode is widened to `0o666`. The access boundary is the socket's own per-environment
 * directory: it must be closed to group and others, so no other Host user can reach the socket, and only
 * this environment's container receives the path. A mount that is not a socket is left unchanged.
 * @param path - Host path of the mount source.
 * @param id - environment id.
 * @returns resolution once the socket is connectable by the container user.
 * @throws EnvironmentError `ENVIRONMENT_PROVIDER_UNAVAILABLE` when the socket's directory is open to other Host users
 *   or the socket cannot be changed.
 */
export async function openGatewaySocket(path: string, id: EnvironmentId): Promise<void> {
  await (async () => {
    if (!(await lstat(path)).isSocket()) return
    const parent = await lstat(dirname(path))
    if ((parent.mode & 0o077) !== 0) throw new Error('the socket directory is accessible to other Host users')
    await chmod(path, 0o666)
  })().catch((cause: unknown) => {
    throw new EnvironmentError(
      'The egress gateway socket cannot be opened to the container user; its directory must be accessible to the Host user only.',
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      { environmentId: id, cause },
    )
  })
}
