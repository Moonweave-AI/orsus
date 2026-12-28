/**
 * Where OpenSSH connects for one saved profile.
 * @module @moonweaveai/orsus-experimental-environment-ssh/profile-target
 */

import type { Config as SshConnectionConfig } from '@moonweaveai/orsus-ssh'
import { secretTargetOf } from './secret-binding.ts'
import type { SshProfile } from './types.ts'

/** Client settings that belong to the deployment rather than to a profile. */
export interface SshClientFiles {
  /** Deployment-owned known_hosts file, which makes OpenSSH read no configuration. */
  readonly knownHostsFile?: string | undefined
  /** OpenSSH client config file read instead of the person's default one. */
  readonly sshConfigFile?: string | undefined
}

/** The fields of an OpenSSH connection that say where it goes and how it signs in. */
export type SshTarget = Pick<SshConnectionConfig,
  'host' | 'port' | 'username' | 'identityFile' | 'proxyJump' | 'authentication' | 'sshConfigFile' | 'knownHostsFile'>

/**
 * Name the destination of a profile. A host taken from the OpenSSH config file is addressed by its alias, so
 * that the client applies the whole host entry itself. Every other profile gives its own fields; a profile
 * that leaves sign-in to the configuration does not override its port with the default.
 * @param profile - saved profile.
 * @param files - deployment-owned client files.
 * @returns destination fields of an OpenSSH connection.
 */
export function sshTargetOf(profile: SshProfile, files: SshClientFiles): SshTarget {
  const configured = files.knownHostsFile !== undefined || files.sshConfigFile === undefined
    ? {}
    : { sshConfigFile: files.sshConfigFile }
  const hostKeys = files.knownHostsFile === undefined ? {} : { knownHostsFile: files.knownHostsFile }
  // A chosen method travels with its secret, so that a passphrase is never offered as a password.
  const chosen = profile.authMethod === 'password' || profile.authMethod === 'key' ? { authentication: profile.authMethod } : {}
  if (profile.source === 'ssh-config' && files.knownHostsFile === undefined) {
    return { host: profile.alias, ...chosen, ...configured }
  }
  return {
    host: profile.host,
    ...(profile.authMethod === 'ssh-config' && profile.port === 22 ? {} : { port: profile.port }),
    ...(profile.username.length === 0 ? {} : { username: profile.username }),
    ...(profile.identityFile === undefined ? {} : { identityFile: profile.identityFile }),
    ...(profile.proxyJump === undefined ? {} : { proxyJump: profile.proxyJump }),
    ...chosen,
    ...configured,
    ...hostKeys,
  }
}

/**
 * Name one destination and sign-in of a profile, under which a signed-in SSH client is kept. It begins with
 * the profile id and a line break, so that every kept client of a profile can be ended together.
 * @param profile - saved profile.
 * @returns the key; it changes with any field that changes who connects where and how.
 */
export function sshSessionKey(profile: SshProfile): string {
  return `${profile.id}\n${JSON.stringify([secretTargetOf(profile), profile.credentialRef, profile.strictHostKeyChecking,
    profile.forwardAgent, profile.keepaliveSeconds, profile.remoteWorkdir, profile.helperPath, profile.helperHash,
    profile.autoReconnect])}`
}
