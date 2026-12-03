/**
 * SSH alias bindings: configuration of one bound alias and the image reference
 * that names the alias on an environment record.
 * @module @moonweaveai/dsh-experimental-environment-ssh/alias
 */

import { ImageRef } from '@moonweaveai/dsh-experimental-environment'
import type { Config as SshConnectionConfig } from '@moonweaveai/dsh-ssh'

/**
 * Deployment-owned SSH identity and installed helper for one alias. These are the
 * `@moonweaveai/dsh-ssh` connection fields except `host`, which is the alias itself.
 */
export type SshAliasConfig = Omit<SshConnectionConfig, 'host'>

/** Repository prefix that marks an image reference as an SSH alias binding. */
export const SSH_IMAGE_REPOSITORY_PREFIX = 'ssh/'

/**
 * Digest pin carried by every SSH alias image reference. An SSH host has no OCI
 * image; the all-zero sha256 satisfies the service's digest-pin rule the same way
 * the `host` sentinel does.
 */
export const SSH_IMAGE_DIGEST = `sha256:${'0'.repeat(64)}`

/**
 * Pattern accepted for an alias: the OpenSSH host alias syntax of `@moonweaveai/dsh-ssh`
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
