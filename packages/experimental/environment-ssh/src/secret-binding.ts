/**
 * Which vault entry holds the secret of an SSH profile. An entry belongs to one profile and to the server,
 * login and sign-in it was typed for, and only Orsus names it: its reference has a random part that no
 * caller is told, and ends with a digest of that target.
 * @module @moonweaveai/orsus-experimental-environment-ssh/secret-binding
 */

import { createHash, randomBytes } from 'node:crypto'
import type { SshProfile } from './types.ts'

const BOUND_PREFIX = 'ORSUS_SSH_BOUND_'
/** References of profiles saved before secrets were bound to a target: random, and written by Orsus. */
const UNBOUND_PREFIX = 'ORSUS_SSH_SECRET_'

/** The fields of a profile a secret is typed for. */
export type SshSecretTarget = Pick<SshProfile,
  'id' | 'alias' | 'host' | 'port' | 'username' | 'authMethod' | 'identityFile' | 'source'>

/**
 * Digest the target of a secret. A password names no key file; a passphrase names its key file. A host that
 * follows the OpenSSH config file is reached by its alias, so the alias belongs to the target.
 * @param target - profile fields.
 * @returns hexadecimal digest.
 */
export function secretTargetOf(target: SshSecretTarget): string {
  const fields = [
    target.id,
    target.source === 'ssh-config' ? target.alias : null,
    target.host,
    target.port,
    target.username,
    target.authMethod,
    target.authMethod === 'password' ? null : target.identityFile ?? null,
  ]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32)
}

/**
 * Name a new vault entry for the secret of one target.
 * @param target - profile fields.
 * @returns vault reference name.
 */
export function newSecretRef(target: SshSecretTarget): string {
  return `${BOUND_PREFIX}${randomBytes(8).toString('hex')}_${secretTargetOf(target)}`
}

/**
 * Whether a saved reference holds the secret of the profile as it is now.
 * @param ref - reference saved with the profile.
 * @param target - profile fields.
 * @returns whether the entry may be given to this target.
 */
export function isSecretRefOf(ref: string | undefined, target: SshSecretTarget): boolean {
  return ref !== undefined && ref.startsWith(BOUND_PREFIX) && ref.endsWith(`_${secretTargetOf(target)}`)
}

/**
 * Whether Orsus wrote the reference before targets were bound, so that its secret can be bound once.
 * @param ref - reference saved with the profile.
 * @returns whether the entry is an unbound one of Orsus's own.
 */
export function isUnboundSecretRef(ref: string): boolean {
  return ref.startsWith(UNBOUND_PREFIX)
}

/**
 * Whether Orsus owns the vault entry, so that it may remove it once no profile names it.
 * @param ref - reference name.
 * @returns whether the entry is an SSH secret Orsus stored.
 */
export function isOwnedSecretRef(ref: string): boolean {
  return ref.startsWith(BOUND_PREFIX) || ref.startsWith(UNBOUND_PREFIX)
}
