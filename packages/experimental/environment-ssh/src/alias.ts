/**
 * SSH alias bindings: configuration of one bound alias and the image reference
 * that names the alias on an environment record.
 * @module @moonweaveai/cantilune-experimental-environment-ssh/alias
 */

import { ImageRef } from '@moonweaveai/cantilune-experimental-environment'
import type { Config as SshConnectionConfig } from '@moonweaveai/cantilune-ssh'

/**
 * Connection fields of one alias: the `@moonweaveai/cantilune-ssh` connection fields except `host`,
 * which is the alias itself. This is what a helper link receives.
 */
export type SshAliasConnectionConfig = Omit<SshConnectionConfig, 'host'>

/**
 * Deployment-owned SSH identity, installed helper, and compute offer for one alias.
 */
export type SshAliasConfig = SshAliasConnectionConfig & {
  /**
   * GPUs the remote host offers to the environments bound to this alias; absent means none. An
   * environment may request at most this many, and the provider refuses a larger request when
   * the environment is created. The host's GPUs are shared by every environment bound to the alias.
   */
  gpus?: number
}

/**
 * Split the connection fields out of an alias configuration.
 * @param config - alias configuration as loaded.
 * @returns the fields a helper link needs, without the compute offer.
 */
export function aliasConnectionOf(config: SshAliasConfig): SshAliasConnectionConfig {
  const { gpus: _gpus, ...connection } = config
  return connection
}

/** Repository prefix that marks an image reference as an SSH alias binding. */
export const SSH_IMAGE_REPOSITORY_PREFIX = 'ssh/'

/**
 * Digest pin carried by every SSH alias image reference. An SSH host has no OCI
 * image; the all-zero sha256 satisfies the service's digest-pin rule the same way
 * the `host` sentinel does.
 */
export const SSH_IMAGE_DIGEST = `sha256:${'0'.repeat(64)}`

/**
 * Pattern accepted for an alias: the OpenSSH host alias syntax of `@moonweaveai/cantilune-ssh`
 * without `@`, which delimits the digest in an image reference.
 */
export const SSH_ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

const SSH_IMAGE_PATTERN = new RegExp(`^${SSH_IMAGE_REPOSITORY_PREFIX}([a-zA-Z0-9][a-zA-Z0-9_.-]*)@${SSH_IMAGE_DIGEST}$`)

/**
 * Build the image reference that binds an environment to an SSH alias. Pass it as
 * `EnvironmentRequest.image` with `provider: 'ssh'`.
 * @param alias - configured SSH alias.
 * @returns a digest-pinned `ssh/<alias>@sha256:0…0` image reference.
 */
export function sshImageRef(alias: string): ImageRef {
  return ImageRef(`${SSH_IMAGE_REPOSITORY_PREFIX}${alias}@${SSH_IMAGE_DIGEST}`)
}

/**
 * Read the alias out of an SSH alias image reference.
 * @param image - image reference of an environment spec or record.
 * @returns the alias, or `undefined` when `image` is not an SSH alias reference.
 */
export function sshAliasOfImage(image: string): string | undefined {
  return SSH_IMAGE_PATTERN.exec(image)?.[1]
}
