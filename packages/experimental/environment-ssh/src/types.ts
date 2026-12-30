/**
 * Shared wire and domain types for dynamic SSH profiles, health probes,
 * `~/.ssh/config` imports, and the `sshProfiles` Remote namespace.
 * @module @moonweaveai/orsus-experimental-environment-ssh/types
 */

import type { SshProblem, SshRuntimeLimit, SshSetupProgress } from '@moonweaveai/orsus-ssh'
import type {} from '@moonweaveai/orsus-typert-protocol'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Repository prefix that marks an image reference as an SSH alias binding. */
export const SSH_IMAGE_REPOSITORY_PREFIX = 'ssh/'

/**
 * Digest pin carried by every SSH alias image reference. An SSH host has no OCI
 * image; the all-zero sha256 satisfies the service's digest-pin rule the same way
 * the `host` sentinel does.
 */
export const SSH_IMAGE_DIGEST = `sha256:${'0'.repeat(64)}`

/** Authentication strategy configured for an SSH profile. */
export type SshAuthMethod = 'agent' | 'key' | 'password' | 'ssh-config'

/** Host key verification policy configured for an SSH profile. */
export type SshHostKeyPolicy = 'yes' | 'accept-new'

/** Connection lifecycle state reported for an SSH profile's active link. */
export type SshProfileConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected'

/** Last measured health probe result stored on an SSH profile. */
export interface SshProfileHealth {
  /** Whether the SSH connection check succeeded. */
  readonly ok: boolean
  /** Round-trip latency in milliseconds. */
  readonly latencyMs: number
  /** Epoch milliseconds when the probe finished. */
  readonly checkedAt: number
  /** Remote OS and architecture banner (from `uname -sm`). */
  readonly remoteOs?: string | undefined
  /** Whether Node.js is installed on the remote host. */
  readonly hasNode?: boolean | undefined
  /** Whether a pre-installed remote helper binary/script was detected. */
  readonly hasHelper?: boolean | undefined
  /** Cause of a failed connection, for localized guidance. */
  readonly problem?: SshProblem | undefined
  /** Error diagnostic when `ok` is `false`. */
  readonly error?: string | undefined
}

/** Overlay network metadata (Tailscale or NetBird) associated with an SSH profile or candidate. */
export interface SshOverlayInfo {
  /** Overlay mesh provider. */
  readonly provider: 'tailscale' | 'netbird'
  /** Peer hostname or short display name on the overlay network. */
  readonly peerName?: string | undefined
  /** Primary overlay IP address (`100.x.y.z` or `fd7a:...`). */
  readonly ip?: string | undefined
  /** Whether the peer is currently reported online by the local overlay daemon. */
  readonly online?: boolean | undefined
  /** Whether the local overlay daemon itself is connected. */
  readonly daemonConnected?: boolean | undefined
}

/** Connectable online Tailscale or NetBird peer not yet saved as an SSH profile. */
export interface SshOverlayCandidate {
  /** Suggested OpenSSH alias derived from the peer name. */
  readonly alias: string
  /** Primary overlay IP address to connect to. */
  readonly host: string
  /** Human-readable peer label. */
  readonly label?: string | undefined
  /** Structured overlay metadata for UI badges and online status. */
  readonly overlay: SshOverlayInfo
}

/** Durable SSH connection profile persisted without plaintext secrets. */
export interface SshProfile {
  /** Stable unique profile identifier. */
  readonly id: string
  /** OpenSSH alias used in `ssh/<alias>` environment image refs. */
  readonly alias: string
  /** Target hostname, IP address, or OpenSSH `Host` alias. */
  readonly host: string
  /** SSH TCP port (1..65535, default `22`). */
  readonly port: number
  /** Name the person gave the entry; the alias stays the identity of the host. */
  readonly label?: string | undefined
  /** A host of the OpenSSH config file the person removed from the list; the file is not changed. */
  readonly hidden?: boolean | undefined
  /** Remote SSH username (empty string defers to OpenSSH default / `~/.ssh/config`). */
  readonly username: string
  /** Authentication mechanism. */
  readonly authMethod: SshAuthMethod
  /** Optional path to a local private key file (`-i`). */
  readonly identityFile?: string | undefined
  /**
   * Vault entry in `ctx.credentials` of the passphrase or password, written only by Orsus and bound to this
   * profile's server, login and sign-in; never holds plaintext.
   */
  readonly credentialRef?: string | undefined
  /** Optional OpenSSH ProxyJump bastion target (`-J`). */
  readonly proxyJump?: string | undefined
  /** Optional OpenSSH ProxyCommand preserved from `~/.ssh/config` for overlay detection and probe skipping. */
  readonly proxyCommand?: string | undefined
  /** Optional default remote working directory. */
  readonly remoteWorkdir?: string | undefined
  /** Optional pre-installed remote helper path. */
  readonly helperPath?: string | undefined
  /** Optional SHA-256 hex digest of the pre-installed remote helper. */
  readonly helperHash?: string | undefined
  /** Display metadata only. OpenSSH verifies the host key against known_hosts. */
  readonly knownHostFingerprint?: string | undefined
  /** OpenSSH `StrictHostKeyChecking` policy (`'yes'` or `'accept-new'`). */
  readonly strictHostKeyChecking: SshHostKeyPolicy
  /** Whether to enable SSH agent forwarding (`ForwardAgent=yes`). */
  readonly forwardAgent?: boolean | undefined
  /** Optional SSH keepalive interval in seconds (`ServerAliveInterval`). */
  readonly keepaliveSeconds?: number | undefined
  /** Whether transient drops trigger exponential-backoff auto-reconnect (default `true`). */
  readonly autoReconnect: boolean
  /** Most recent health check result, when probed. */
  readonly lastHealth?: SshProfileHealth | undefined
  /** Origin tag indicating how the profile was created. */
  readonly source?: 'manual' | 'ssh-config' | 'static' | undefined
  /** Epoch milliseconds when created. */
  readonly createdAt: number
  /** Epoch milliseconds when last updated. */
  readonly updatedAt: number
}

/** Sanitized SSH profile representation returned over the `sshProfiles` Remote API. */
export interface SshProfileView extends Omit<SshProfile, 'credentialRef'> {
  /** Whether a secret for this profile's server and login is stored or held in memory. */
  readonly hasCredential: boolean
  /** Whether that secret is kept in the credential vault. */
  readonly remembered: boolean
  /** Current live link state when an environment using this profile is connected. */
  readonly connectionState: SshProfileConnectionState
  /** The step a connection being opened is at. */
  readonly setup?: SshSetupProgress | undefined
  /** Why the open connection serves files only. */
  readonly limit?: SshRuntimeLimit | undefined
  /** Structured Tailscale or NetBird overlay metadata when detected from live peers or heuristics. */
  readonly overlay?: SshOverlayInfo | undefined
}

/** Input payload for creating or updating an SSH profile via `sshProfiles.upsertProfile`. */
export interface SshProfileUpsertInput {
  /** Existing profile id to update, or omit to generate a new id. */
  readonly id?: string | undefined
  /** Unique alias matching `SSH_ALIAS_PATTERN`. */
  readonly alias: string
  /** Target hostname, IP address, or OpenSSH host alias. */
  readonly host: string
  /** SSH TCP port; defaults to `22`. */
  readonly port?: number | undefined
  /** Remote username; defaults to `''`. */
  readonly username?: string | undefined
  /** Authentication mechanism; defaults to `'agent'`. */
  readonly authMethod?: SshAuthMethod | undefined
  /** Optional local private key path; `null` removes the saved one. */
  readonly identityFile?: string | null | undefined
  /**
   * Transient passphrase or password stored directly into `ctx.credentials` and immediately
   * discarded from the profile record; never written to profile storage.
   */
  readonly secret?: string | undefined
  /** `false` keeps `secret` in memory until the Host ends instead of storing it in the credential vault. */
  readonly remember?: boolean | undefined
  /** Optional OpenSSH ProxyJump bastion target; `null` removes the saved one. */
  readonly proxyJump?: string | null | undefined
  /** Optional OpenSSH ProxyCommand metadata; `null` removes the saved one. */
  readonly proxyCommand?: string | null | undefined
  /** Optional default remote working directory; `null` removes the saved one. */
  readonly remoteWorkdir?: string | null | undefined
  /** Optional pre-installed helper path. */
  readonly helperPath?: string | undefined
  /** Optional SHA-256 hex digest of `helperPath`. */
  readonly helperHash?: string | undefined
  /** Optional known host fingerprint metadata. */
  readonly knownHostFingerprint?: string | undefined
  /** Host key verification policy; defaults to `'yes'`. */
  readonly strictHostKeyChecking?: SshHostKeyPolicy | undefined
  /** Optional SSH agent forwarding toggle. */
  readonly forwardAgent?: boolean | undefined
  /** Optional keepalive interval in seconds. */
  readonly keepaliveSeconds?: number | undefined
  /** Auto-reconnect toggle; defaults to `true`. */
  readonly autoReconnect?: boolean | undefined
  /** Optional creation origin tag. */
  readonly source?: 'manual' | 'ssh-config' | 'static' | undefined
}

/** Parsed concrete host block extracted from `~/.ssh/config`. */
export interface ParsedSshConfigEntry {
  /** Concrete OpenSSH `Host` alias (wildcard patterns excluded). */
  readonly alias: string
  /** Resolved `HostName`, or `alias` when `HostName` was omitted. */
  readonly host: string
  /** Resolved `Port` (default `22`). */
  readonly port: number
  /** Resolved `User`, or empty string when omitted. */
  readonly username: string
  /** Resolved `IdentityFile` with `~/` expanded when present. */
  readonly identityFile?: string | undefined
  /** Resolved `ProxyJump` when present. */
  readonly proxyJump?: string | undefined
  /** Resolved `ProxyCommand` metadata when present in `~/.ssh/config`. */
  readonly proxyCommand?: string | undefined
  /** Resolved `ForwardAgent` when explicitly specified. */
  readonly forwardAgent?: boolean | undefined
  /** Resolved `ServerAliveInterval` in seconds when specified. */
  readonly keepaliveSeconds?: number | undefined
  /** Resolved `StrictHostKeyChecking` when `'yes'` or `'accept-new'`. */
  readonly strictHostKeyChecking?: SshHostKeyPolicy | undefined
}

/** Options accepted by `sshProfiles.importSshConfig`. */
export interface SshConfigImportOptions {
  /** Import only this named host when connecting from the device picker. */
  readonly alias?: string | undefined
  /** Explicit SSH config file path; defaults to `~/.ssh/config`. */
  readonly configPath?: string | undefined
  /** Whether to update existing profiles matching an imported alias; defaults to `false`. */
  readonly overwrite?: boolean | undefined
}

/** Structured warning produced when `~/.ssh/config` contains ignored execution or invalid directives. */
export interface SshConfigWarning {
  /** 1-based line number in the OpenSSH config file. */
  readonly line: number
  /** Lowercased directive keyword (for example `'localcommand'`, `'proxycommand'`, or `'match'`). */
  readonly directive: string
  /** Reason the directive was omitted or rejected. */
  readonly reason: string
}

/** Outcome returned by `sshProfiles.importSshConfig`. */
export interface SshConfigImportResult {
  /** Profiles newly created or updated during the import. */
  readonly imported: readonly SshProfileView[]
  /** Aliases skipped because a profile with that alias already existed and `overwrite` was false. */
  readonly skipped: readonly string[]
  /** Resolved path of the SSH config file that was read. */
  readonly sourcePath: string
  /** Structured warnings for ignored execution directives or rejected invalid fields. */
  readonly warnings?: readonly SshConfigWarning[] | undefined
}

/** Connection options a request supplies for a host that has no saved profile. */
export interface SshAdHocOptions {
  /** Ad-hoc port (default `22`). */
  readonly port?: number | undefined
  /** Ad-hoc username. */
  readonly username?: string | undefined
  /** Ad-hoc identity file path. */
  readonly identityFile?: string | undefined
  /** Ad-hoc ProxyJump specification. */
  readonly proxyJump?: string | undefined
  /**
   * Saved profile whose secret may be used, only while this request names the server, port, login, sign-in and
   * key file the secret was stored for.
   */
  readonly secretOf?: string | undefined
  /** Password or key passphrase for this request only; it is not stored and goes before `secretOf`. */
  readonly secret?: string | undefined
  /** Sign-in the person chose for this request. */
  readonly authMethod?: SshAuthMethod | undefined
  /** Ad-hoc host key policy (`'yes'` or `'accept-new'`). */
  readonly strictHostKeyChecking?: SshHostKeyPolicy | undefined
  /** Ad-hoc SSH agent forwarding toggle. */
  readonly forwardAgent?: boolean | undefined
}

/** Request payload accepted by `sshProfiles.testConnection`. */
export interface SshTestConnectionInput extends SshAdHocOptions {
  /** Saved profile id or alias to test; updates `lastHealth` when provided. */
  readonly profileId?: string | undefined
  /** Ad-hoc host to probe when `profileId` is omitted. */
  readonly host?: string | undefined
  /** Ad-hoc keepalive interval in seconds. */
  readonly keepaliveSeconds?: number | undefined
  /** Ad-hoc pre-installed helper path to check. */
  readonly helperPath?: string | undefined
  /** Longest silence of the check in milliseconds; the sign-in has its own limit. */
  readonly timeoutMs?: number | undefined
  /** Fingerprint from `hostKey` that the person accepted; the server's key is stored before the test. */
  readonly trustFingerprint?: string | undefined
}

/** Outcome of `sshProfiles.testConnection`. */
export interface SshTestConnectionResult extends SshProfileHealth {
  /** Key of a server this computer does not know yet, for the person to accept or reject. */
  readonly hostKey?: {
    /** Server name as OpenSSH prints it. */
    readonly host: string
    /** Key type, for example `ED25519`. */
    readonly keyType: string
    /** `SHA256:` fingerprint. */
    readonly fingerprint: string
  } | undefined
}

/** Parsed quick-paste SSH connection command or URI extracted by {@link parseSshCommandString}. */
export interface ParsedSshCommand {
  /** Sanitized OpenSSH alias matching `SSH_ALIAS_PATTERN`. */
  readonly alias: string
  /** Target hostname or IP address. */
  readonly host: string
  /** SSH TCP port (1..65535, default `22`). */
  readonly port: number
  /** Remote SSH username, or empty string when omitted. */
  readonly username: string
  /** Suggested authentication strategy (`'key'` when an identity file is present, otherwise `'agent'`). */
  readonly authMethod: SshAuthMethod
  /** Optional expanded local private key path (`-i`). */
  readonly identityFile?: string | undefined
  /** Optional ProxyJump bastion target (`-J`). */
  readonly proxyJump?: string | undefined
  /** Optional remote working directory parsed from `host:/path` or `ssh://.../path`. */
  readonly remoteWorkdir?: string | undefined
  /** Whether SSH agent forwarding (`-A`) was requested. */
  readonly forwardAgent?: boolean | undefined
}

/** Request payload accepted by `sshProfiles.listRemoteDirectories`. */
export interface SshBrowseDirectoriesInput extends SshAdHocOptions {
  /** Saved profile id or alias to browse; falls back to ad-hoc host fields when omitted. */
  readonly profileId?: string | undefined
  /** Ad-hoc target host when `profileId` is omitted. */
  readonly host?: string | undefined
  /** Remote directory path to inspect; defaults to remote `$HOME`. */
  readonly path?: string | undefined
  /** Time for the command after the sign-in in milliseconds; defaults to `10_000`. */
  readonly timeoutMs?: number | undefined
}

/** One direct subdirectory entry returned by `sshProfiles.listRemoteDirectories`. */
export interface SshRemoteDirectoryEntry {
  /** Subdirectory basename. */
  readonly name: string
  /** Canonical absolute POSIX path of the subdirectory. */
  readonly path: string
}

/** Result returned by `sshProfiles.listRemoteDirectories`. */
export interface SshBrowseDirectoriesResult {
  /** Canonical absolute POSIX path of the listed remote directory. */
  readonly path: string
  /** Parent directory path, or `undefined` when `path` is `/`. */
  readonly parentPath?: string | undefined
  /** Direct child subdirectories sorted lexicographically by name. */
  readonly entries: readonly SshRemoteDirectoryEntry[]
}

/** Result returned by `sshProfiles.bindSessionToSsh`. */
export interface SshSessionBindingResult {
  /** Session identifier that was bound or queued for rebinding. */
  readonly sessionId: SessionId
  /** Bound SSH profile id. */
  readonly profileId: string
  /** Bound SSH profile alias. */
  readonly alias: string
  /** Whether the binding took effect immediately or was queued for the next turn boundary. */
  readonly status: 'applied' | 'queued'
  /** Active environment id when applied immediately. */
  readonly environmentId?: string | undefined
}

/** Result returned by `sshProfiles.unbindSessionSsh`. */
export interface SshSessionUnbindResult {
  /** Session identifier that was unbound from SSH. */
  readonly sessionId: SessionId
  /** Whether unbinding applied immediately, queued for next turn, or was already not SSH-bound. */
  readonly status: 'applied' | 'queued' | 'already-unbound'
}

/** Category of change reported by `sshProfiles` when profiles, config hosts, health, or overlay peers update. */
export type SshProfilesChangeKind =
  | 'upserted'
  | 'deleted'
  | 'removed'
  | 'restored'
  | 'renamed'
  | 'imported'
  | 'health'
  | 'overlay'
  | 'config-hosts'
  | 'connection'

/** Change notification emitted when SSH profile or discovery state updates in memory. */
export interface SshProfilesChangeEvent {
  /** What changed in `sshProfiles`. */
  readonly kind: SshProfilesChangeKind
  /** Affected durable profile id when specific to one profile. */
  readonly profileId?: string | undefined
  /** Affected SSH host alias when specific to one host. */
  readonly alias?: string | undefined
}

/** Stream frame emitted by `sshProfiles.follow`. */
export type SshProfilesFollowFrame =
  | { readonly kind: 'ready' }
  | { readonly kind: 'changed'; readonly change: SshProfilesChangeEvent }

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The requested SSH profile id or alias does not exist. */
    'ssh-profiles/not-found': { readonly profileId: string }
    /** Profile input failed validation or attempted to persist forbidden plaintext secrets. */
    'ssh-profiles/invalid-input': { readonly field?: string; readonly message: string }
    /** The profile alias conflicts with an existing SSH profile. */
    'ssh-profiles/duplicate-alias': { readonly alias: string }
    /** A request named a vault reference; SSH uses only the secrets it stored itself. */
    'ssh-profiles/secret-reference-refused': { readonly message: string }
    /** A credential vault operation failed because `ctx.credentials` is unavailable. */
    'ssh-profiles/credentials-unavailable': { readonly message: string }
    /** Binding a session requires `ctx.environmentBindings` and the `ssh` provider. */
    'ssh-profiles/binding-unavailable': { readonly message: string }
    /** A saved entry already reaches the same server with the same login. */
    'ssh-profiles/duplicate-host': { readonly name: string }
    /** A conversation is using the server, so it cannot be removed now. */
    'ssh-profiles/in-use': { readonly alias: string }
    /** A code hosting service gives no shell. */
    'ssh-profiles/code-host': { readonly host: string }
    /** OpenSSH or the remote helper could not connect; `reason` holds the client's own words. */
    'ssh-profiles/connect-failed': { readonly alias: string; readonly problem: SshProblem; readonly reason: string }
    /** Listing remote directories over SSH failed. */
    'ssh-profiles/browse-failed': { readonly message: string }
  }
}
