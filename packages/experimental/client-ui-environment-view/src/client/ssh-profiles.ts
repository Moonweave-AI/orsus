/**
 * Graceful Client adapter for the optional `sshProfiles` Remote namespace (P2-1 SSH Profile store).
 * Allows the Environment tab's SSH Profile Manager modal to list, create, update, delete, test,
 * and import `~/.ssh/config` profiles when mounted, without requiring a hard Cordis inject dependency.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/ssh-profiles
 */

import type { ExecutionTargetSummary } from '../types.ts'
import type { Context } from '@moonweaveai/cordis'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type { EnvironmentViewModel } from './model.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'

/** Authentication strategy configured for an SSH profile. */
export type SshAuthMethod = 'agent' | 'key' | 'password' | 'ssh-config'

/** Host-key verification mode configured for an SSH profile. */
export type SshStrictHostKeyChecking = 'accept-new' | 'yes'

/** One SSH connection profile managed in the Environment Control Plane. */
export interface SshProfileItem {
  /** Stable profile identifier. */
  readonly id: string
  /** Name the person gave the entry, shown instead of `name`. */
  readonly label?: string | undefined
  /** A removed host of the OpenSSH config file. */
  readonly hidden?: boolean | undefined
  /** OpenSSH alias or readable display name. */
  readonly name: string
  /** Hostname or IP address. */
  readonly host: string
  /** TCP port number; defaults to 22. */
  readonly port: number
  /** Remote login username. */
  readonly username: string
  /** Authentication strategy (`'key'`, `'password'`, `'agent'`, or `'ssh-config'`). */
  readonly authMethod?: SshAuthMethod | undefined
  /** Whether a password or key passphrase is stored in the credentials vault (secret value is never returned). */
  readonly hasSecret?: boolean | undefined
  /** Whether that secret is kept in the vault rather than only until Orsus ends. */
  readonly remembered?: boolean | undefined
  /** The step a connection being opened is at. */
  readonly setup?: ExecutionTargetSummary['setup']
  /** Optional path to private key file. */
  readonly identityFile?: string | undefined
  /** Optional OpenSSH ProxyJump bastion specification. */
  readonly proxyJump?: string | undefined
  /** Optional default remote workspace directory. */
  readonly workspace?: string | undefined
  /** Whether to forward the local SSH agent (`-A`). */
  readonly forwardAgent?: boolean | undefined
  /** Host key checking policy (`'accept-new'` or `'yes'`). */
  readonly strictHostKeyChecking?: SshStrictHostKeyChecking | undefined
}

/** Form payload submitted when creating or updating an SSH profile. */
export interface SshProfileInput {
  // `null` in `identityFile`, `proxyJump`, or `workspace` removes the saved value.
  /** Existing id when editing, omitted when creating. */
  readonly id?: string | undefined
  /** OpenSSH alias or display name. */
  readonly name: string
  /** Hostname or IP address. */
  readonly host: string
  /** TCP port number. */
  readonly port: number
  /** Remote username. */
  readonly username: string
  /** Authentication strategy (`'key'`, `'password'`, `'agent'`, or `'ssh-config'`). */
  readonly authMethod?: SshAuthMethod | undefined
  /** Transient password or key passphrase stored securely via `ctx.credentials`. */
  readonly secret?: string | undefined
  /** Whether `secret` is stored in the credentials vault; `false` keeps it until Orsus ends. */
  readonly remember?: boolean | undefined
  /** Optional private key path. */
  readonly identityFile?: string | null | undefined
  /** Optional ProxyJump target. */
  readonly proxyJump?: string | null | undefined
  /** Optional remote workspace directory. */
  readonly workspace?: string | null | undefined
  /** Whether to forward the local SSH agent (`-A`). */
  readonly forwardAgent?: boolean | undefined
  /** Host key checking policy (`'accept-new'` or `'yes'`). */
  readonly strictHostKeyChecking?: SshStrictHostKeyChecking | undefined
}

/** Why a connection failed; mirrors the Host's `SshProblem`. */
export type SshProblem = typeof SSH_PROBLEMS[number]

const SSH_PROBLEMS = ['unknown-host-key', 'changed-host-key', 'auth', 'key-file', 'unknown-host', 'refused', 'timeout',
  'no-route', 'no-client', 'old-node', 'vpn-down', 'fake-dns', 'slow', 'other'] as const

const isSshProblem = (value: unknown): value is SshProblem => SSH_PROBLEMS.some(problem => problem === value)

const isHostKey = (value: unknown): value is SshHostKey => typeof value === 'object' && value !== null
  && 'host' in value && typeof value.host === 'string' && 'keyType' in value && typeof value.keyType === 'string'
  && 'fingerprint' in value && typeof value.fingerprint === 'string'

/** A connection the Host could not make, with the SSH client's own words in `error`. */
export class SshConnectError extends Error {
  /**
   * @param message - Host diagnostic.
   * @param problem - cause named for localized guidance.
   * @param error - output of the SSH client.
   */
  constructor(message: string, readonly problem: SshProblem | undefined, readonly error: string | undefined) {
    super(message)
    this.name = 'SshConnectError'
  }
}

/** A server the Host did not remove because a conversation is using it. */
export class SshInUseError extends Error {
  /** @param message - Host diagnostic. */
  constructor(message: string) {
    super(message)
    this.name = 'SshInUseError'
  }
}

/** A profile name the Host refused: another profile has it, or it holds characters an alias cannot. */
export class SshNameError extends Error {
  /**
   * @param message - Host diagnostic.
   * @param reason - which refusal, for localized guidance.
   * @param subject - the saved entry or the server the guidance names.
   */
  constructor(message: string, readonly reason: 'taken' | 'invalid' | 'same-host' | 'code-host', readonly subject = '') {
    super(message)
    this.name = 'SshNameError'
  }
}

/**
 * Read a refused name out of a failed Remote result.
 * @param failure - error of the result.
 * @returns the refusal, or `undefined` for any other error.
 */
function sshNameErrorOf(
  failure: { readonly code?: unknown; readonly message: string; readonly details?: unknown },
): SshNameError | undefined {
  if (failure.code === 'ssh-profiles/duplicate-alias') return new SshNameError(failure.message, 'taken')
  const { details } = failure
  const named = (key: string): string => {
    const value = typeof details === 'object' && details !== null ? (details as Record<string, unknown>)[key] : undefined
    return typeof value === 'string' ? value : ''
  }
  if (failure.code === 'ssh-profiles/duplicate-host') return new SshNameError(failure.message, 'same-host', named('name'))
  if (failure.code === 'ssh-profiles/code-host') return new SshNameError(failure.message, 'code-host', named('host'))
  return failure.code === 'ssh-profiles/invalid-input' && typeof details === 'object' && details !== null
    && 'field' in details && details.field === 'alias' ? new SshNameError(failure.message, 'invalid') : undefined
}

/**
 * Read a connection failure out of a failed Remote result.
 * @param failure - error of the result.
 * @returns the connection failure, or `undefined` for any other error.
 */
export function sshConnectErrorOf(
  failure: { readonly code?: unknown; readonly message: string; readonly details?: unknown },
): SshConnectError | undefined {
  if (failure.code !== 'ssh-profiles/connect-failed') return undefined
  const details = typeof failure.details === 'object' && failure.details !== null ? failure.details as Record<string, unknown> : {}
  return new SshConnectError(
    failure.message,
    isSshProblem(details.problem) ? details.problem : undefined,
    typeof details.reason === 'string' ? details.reason : undefined,
  )
}

/** Result of testing connectivity to one SSH profile. */
export interface SshProfileTestResult {
  /** Whether the SSH handshake/probe succeeded. */
  readonly ok: boolean
  /** Measured round-trip latency in milliseconds when reachable. */
  readonly latencyMs?: number | undefined
  /** Detected remote operating system family when reported by the probe. */
  readonly remoteOs?: string | undefined
  /** Whether Node.js was detected on the remote host. */
  readonly hasNode?: boolean | undefined
  /** Whether the Orsus remote helper daemon is already deployed on the remote host. */
  readonly hasHelper?: boolean | undefined
  /** Optional diagnostic detail on failure. */
  readonly error?: string | undefined
  /** Cause of the failure, for localized guidance. */
  readonly problem?: SshProblem | undefined
  /** Key of a server this computer does not know yet. */
  readonly hostKey?: SshHostKey | undefined
}

/** Identity a server presented on first contact. */
export interface SshHostKey {
  /** Server name as OpenSSH prints it. */
  readonly host: string
  /** Key type, for example `ED25519`. */
  readonly keyType: string
  /** `SHA256:` fingerprint. */
  readonly fingerprint: string
}

/** One remote subdirectory returned by SSH remote directory browsing. */
export interface SshRemoteDirectoryEntry {
  /** Subdirectory basename. */
  readonly name: string
  /** Full remote absolute path. */
  readonly path: string
}

/** Connection fields used for one request without saving them. */
export interface SshDraftConnection {
  readonly host: string
  readonly port: number
  readonly username: string
  readonly identityFile?: string | undefined
  readonly proxyJump?: string | undefined
  readonly forwardAgent: boolean
  readonly strictHostKeyChecking: SshStrictHostKeyChecking
  /** Password or passphrase typed for this request; the Host does not store it. */
  readonly secret?: string | undefined
  /** Edited profile whose saved secret the Host may use, while these fields name what it was stored for. */
  readonly secretOf?: string | undefined
  /** Sign-in the person chose. */
  readonly authMethod?: SshAuthMethod | undefined
  /** Fingerprint the person accepted, stored before the connection test. */
  readonly trustFingerprint?: string | undefined
}

/** Input fields accepted when browsing remote directories over SSH. */
export interface SshBrowseDirectoriesInput extends Partial<SshDraftConnection> {
  /** Saved profile id when browsing an existing profile. */
  readonly profileId?: string | undefined
  /** Remote directory path to inspect; defaults to the remote home directory. */
  readonly path?: string | undefined
}

/** Directory listing returned by {@link SshProfilesRemote.browseDirectories}. */
export interface SshBrowseDirectoriesResult {
  /** Resolved remote directory path. */
  readonly path: string
  /** Parent directory path when not at filesystem root. */
  readonly parentPath?: string | undefined
  /** Child directory entries. */
  readonly entries: readonly SshRemoteDirectoryEntry[]
}

/** Structured fields extracted from a pasted OpenSSH command or `ssh://` URI. */
export interface ParsedSshCommand {
  /** Hostname or IP address. */
  readonly host: string
  /** Suggested profile alias derived from the host. */
  readonly alias: string
  /** TCP port when specified via `-p`, `:port`, or URI port. */
  readonly port?: number | undefined
  /** Remote login username when specified via `-l`, `user@host`, or URI user. */
  readonly username?: string | undefined
  /** Private key path when specified via `-i`. */
  readonly identityFile?: string | undefined
  /** ProxyJump bastion target when specified via `-J`. */
  readonly proxyJump?: string | undefined
  /** Remote directory path when specified as `host:/remote/path` or URI path. */
  readonly workspace?: string | undefined
  /** Whether SSH agent forwarding (`-A`) was present. */
  readonly forwardAgent?: boolean | undefined
}

/** Result of importing profiles from `~/.ssh/config`. */
export interface SshProfileImportResult {
  /** Number of newly imported or updated profiles. */
  readonly imported: number
  /** Resulting profile list when returned directly. */
  readonly profiles?: readonly SshProfileItem[] | undefined
}

/** Normalized client interface over P2-1's optional `sshProfiles` Remote service. */
export interface SshProfilesRemote {
  /**
   * List saved SSH profiles.
   * @param signal - cancels the request.
   * @returns list of SSH profiles.
   */
  list(signal?: AbortSignal): Promise<readonly SshProfileItem[]>
  /**
   * Create or update an SSH profile.
   * @param input - profile fields.
   * @param signal - cancels the request.
   * @returns saved profile record.
   */
  save(input: SshProfileInput, signal?: AbortSignal): Promise<SshProfileItem>
  /**
   * Names of hosts in the OpenSSH config file that are not saved.
   * @param signal - cancels the request.
   */
  configHosts?(signal?: AbortSignal): Promise<readonly string[]>
  /**
   * Give a host a name of the person's own.
   * @param nameOrId - profile id or config host.
   * @param label - new name; empty restores the original one.
   */
  rename?(nameOrId: string, label: string): Promise<void>
  /**
   * Show a removed config host again.
   * @param id - profile identifier.
   */
  restore?(id: string): Promise<void>
  /** Dial the saved hosts in the background to show which answer. */
  checkHosts?(): Promise<void>
  /**
   * Remove a host from the list.
   * @param id - profile identifier or config host.
   * @param signal - cancels the request.
   */
  remove(id: string, signal?: AbortSignal): Promise<void>
  /**
   * Probe SSH connectivity and measure latency.
   * @param id - profile identifier.
   * @param signal - cancels the probe.
   * @param trustFingerprint - server key the person accepted, stored before the probe.
   * @returns connectivity outcome and latency.
   */
  test(id: string, signal?: AbortSignal, trustFingerprint?: string): Promise<SshProfileTestResult>
  /**
   * Probe connection fields that are not saved, and leave every saved profile as it is.
   * @param connection - fields to connect with.
   * @param signal - cancels the probe.
   * @returns connectivity outcome and latency.
   */
  testDraft(connection: SshDraftConnection, signal?: AbortSignal): Promise<SshProfileTestResult>
  /**
   * Import host entries from the user's `~/.ssh/config`.
   * @param signal - cancels the import.
   * @returns count of imported profiles and optional updated list.
   */
  importConfig(signal?: AbortSignal): Promise<SshProfileImportResult>
  /** Import a single alias without overwriting an existing profile. */
  importAlias?(alias: string, signal?: AbortSignal): Promise<SshProfileItem | undefined>
  /**
   * List subdirectories on a saved or unsaved SSH host for remote workspace selection.
   * @param input - connection fields and optional starting remote directory path.
   * @param signal - cancels the listing.
   * @returns current remote path, optional parent path, and child directory entries.
   */
  browseDirectories?(input: SshBrowseDirectoriesInput, signal?: AbortSignal): Promise<SshBrowseDirectoriesResult>
  /** Cancel a connection still being opened, including a transfer of Node.js to the host. */
  cancelConnect?(profileIdOrAlias: string, signal?: AbortSignal): Promise<void>
  /**
   * Bind an active Session to an SSH profile by profile id or alias.
   * @param sessionId - Session identifier to bind.
   * @param profileIdOrAlias - saved profile id or alias.
   * @param signal - cancels the bind request.
   */
  bindSession?(sessionId: string, profileIdOrAlias: string, signal?: AbortSignal): Promise<void | 'queued'>
}

function tokenizeCommand(raw: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index]
    if (ch === undefined) break
    if (quote !== undefined) {
      if (ch === quote) quote = undefined
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

function aliasFromHost(host: string): string {
  const cleaned = host.replace(/^\[|\]$/gu, '').replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  if (cleaned === '') return 'ssh-host'
  return /^[A-Za-z0-9]/u.test(cleaned) ? cleaned : `h-${cleaned}`
}

function parseSshUri(
  uri: string,
  base: {
    port?: number | undefined
    username?: string | undefined
    identityFile?: string | undefined
    proxyJump?: string | undefined
    forwardAgent?: boolean | undefined
  },
): ParsedSshCommand | undefined {
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'ssh:' || parsed.hostname === '') return undefined
  const host = parsed.hostname.replace(/^\[|\]$/gu, '')
  const uriPort = parsed.port !== '' ? Number(parsed.port) : undefined
  const port = base.port ?? (uriPort !== undefined && Number.isInteger(uriPort) && uriPort >= 1 && uriPort <= 65535 ? uriPort : undefined)
  const uriUser = parsed.username !== '' ? decodeURIComponent(parsed.username) : undefined
  const username = base.username ?? uriUser
  const decodedPath = parsed.pathname !== '' && parsed.pathname !== '/' ? decodeURIComponent(parsed.pathname) : undefined
  return {
    host,
    alias: aliasFromHost(host),
    ...(port === undefined ? {} : { port }),
    ...(username === undefined ? {} : { username }),
    ...(base.identityFile === undefined ? {} : { identityFile: base.identityFile }),
    ...(base.proxyJump === undefined ? {} : { proxyJump: base.proxyJump }),
    ...(decodedPath === undefined ? {} : { workspace: decodedPath }),
    ...(base.forwardAgent === true ? { forwardAgent: true } : {}),
  }
}

/**
 * Parse a pasted OpenSSH command (`ssh [-p 2222] [-i key] [-J bastion] [-l user] [user@]host[:/path]`)
 * or `ssh://user@host:port/path` URI into structured connection fields.
 * @param raw - raw command line or SSH URI pasted by the user.
 * @returns parsed SSH fields, or `undefined` when no valid host destination is present.
 */
export function parseSshCommandString(raw: string): ParsedSshCommand | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  if (/^ssh:\/\//iu.test(trimmed)) return parseSshUri(trimmed, {})

  const tokens = tokenizeCommand(trimmed)
  if (tokens.length === 0) return undefined
  let cursor = tokens[0]?.toLowerCase() === 'ssh' ? 1 : 0

  let port: number | undefined
  let username: string | undefined
  let identityFile: string | undefined
  let proxyJump: string | undefined
  let forwardAgent = false
  let destination: string | undefined

  // The options of `ssh(1)` that take a value, which may be attached or be the next word.
  const flagsWithValue = 'BbcDEeFIiJLlmOoPpQRSWw'
  while (cursor < tokens.length) {
    const token = tokens[cursor]
    cursor += 1
    if (token === undefined) break
    if (token === '--') {
      destination ??= tokens[cursor]
      break
    }
    if (token.startsWith('-') && token.length > 1) {
      // Letters can be joined, as in `-Av` or `-tp2222`; the first that takes a value ends the group.
      for (let index = 1; index < token.length; index += 1) {
        const flag = token.charAt(index)
        if (flag === 'A') forwardAgent = true
        if (!flagsWithValue.includes(flag)) continue
        const inlineValue = token.slice(index + 1)
        const value = inlineValue === '' ? tokens[cursor] : inlineValue
        if (inlineValue === '') cursor += 1
        if (value === undefined) break
        if (flag === 'p') {
          const parsedPort = Number(value)
          if (Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535) port = parsedPort
        } else if (flag === 'i') {
          identityFile = value
        } else if (flag === 'J') {
          proxyJump = value
        } else if (flag === 'l') {
          username = value
        }
        break
      }
      continue
    }
    // Options may follow the destination; the next word after it starts the remote command.
    if (destination !== undefined) break
    destination = token
  }

  if (destination === undefined || destination.trim() === '') return undefined
  if (/^ssh:\/\//iu.test(destination)) {
    return parseSshUri(destination, { port, username, identityFile, proxyJump, forwardAgent })
  }

  let hostSpec = destination
  const atIndex = hostSpec.lastIndexOf('@')
  if (atIndex > 0) {
    const userPart = hostSpec.slice(0, atIndex)
    if (userPart !== '') username = username ?? userPart
    hostSpec = hostSpec.slice(atIndex + 1)
  }

  let workspace: string | undefined
  const pathSep = hostSpec.indexOf(':/')
  if (pathSep > 0) {
    workspace = hostSpec.slice(pathSep + 1)
    hostSpec = hostSpec.slice(0, pathSep)
  } else if (!hostSpec.startsWith('[')) {
    const colonIdx = hostSpec.lastIndexOf(':')
    if (colonIdx > 0) {
      const candidatePort = Number(hostSpec.slice(colonIdx + 1))
      if (Number.isInteger(candidatePort) && candidatePort >= 1 && candidatePort <= 65535) {
        port = port ?? candidatePort
        hostSpec = hostSpec.slice(0, colonIdx)
      }
    }
  } else {
    const bracketEnd = hostSpec.indexOf(']')
    if (bracketEnd > 0) {
      const after = hostSpec.slice(bracketEnd + 1)
      if (after.startsWith(':/')) {
        workspace = after.slice(1)
        hostSpec = hostSpec.slice(1, bracketEnd)
      } else if (after.startsWith(':')) {
        const candidatePort = Number(after.slice(1))
        if (Number.isInteger(candidatePort) && candidatePort >= 1 && candidatePort <= 65535) port = port ?? candidatePort
        hostSpec = hostSpec.slice(1, bracketEnd)
      } else {
        hostSpec = hostSpec.slice(1, bracketEnd)
      }
    }
  }

  const host = hostSpec.trim()
  if (host === '' || /\s/u.test(host)) return undefined
  return {
    host,
    alias: aliasFromHost(host),
    ...(port === undefined ? {} : { port }),
    ...(username === undefined ? {} : { username }),
    ...(identityFile === undefined ? {} : { identityFile }),
    ...(proxyJump === undefined ? {} : { proxyJump }),
    ...(workspace === undefined ? {} : { workspace }),
    ...(forwardAgent ? { forwardAgent: true } : {}),
  }
}

function unwrapResult(raw: unknown): unknown {
  if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
    const res = raw as RemoteResult<unknown>
    if (res.ok) return res.value
    if (res.error.code === 'ssh-profiles/in-use') throw new SshInUseError(res.error.message)
    throw sshConnectErrorOf(res.error) ?? sshNameErrorOf(res.error) ?? new Error(res.error.message)
  }
  return raw
}

const isSetup = (value: unknown): value is NonNullable<SshProfileItem['setup']> => typeof value === 'object'
  && value !== null && 'stage' in value && ['connect', 'examine', 'download', 'send', 'start'].some(stage => stage === value.stage)

function normalizeProfile(raw: unknown): SshProfileItem | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const obj = raw as Record<string, unknown>
  const id = typeof obj.id === 'string' && obj.id.length > 0
    ? obj.id
    : typeof obj.alias === 'string' ? obj.alias : typeof obj.name === 'string' ? obj.name : undefined
  const host = typeof obj.host === 'string' ? obj.host : typeof obj.hostname === 'string' ? obj.hostname : undefined
  if (id === undefined || host === undefined) return undefined
  const name = typeof obj.name === 'string' && obj.name.length > 0
    ? obj.name
    : typeof obj.alias === 'string' && obj.alias.length > 0 ? obj.alias : id
  const username = typeof obj.username === 'string'
    ? obj.username
    : typeof obj.user === 'string' ? obj.user : ''
  const port = typeof obj.port === 'number' && Number.isFinite(obj.port) && obj.port > 0 ? obj.port : 22
  const workspace = typeof obj.workspace === 'string' && obj.workspace !== ''
    ? obj.workspace
    : typeof obj.remoteWorkdir === 'string' && obj.remoteWorkdir !== '' ? obj.remoteWorkdir : undefined
  const authMethod = obj.authMethod === 'key' || obj.authMethod === 'password' || obj.authMethod === 'agent' || obj.authMethod === 'ssh-config'
    ? obj.authMethod
    : undefined
  const strictHostKeyChecking = obj.strictHostKeyChecking === 'yes' || obj.strictHostKeyChecking === 'accept-new'
    ? obj.strictHostKeyChecking
    : undefined
  return {
    id,
    name,
    host,
    port,
    username,
    ...(authMethod !== undefined ? { authMethod } : {}),
    ...(typeof obj.hasCredential === 'boolean'
      ? { hasSecret: obj.hasCredential }
      : typeof obj.hasSecret === 'boolean' ? { hasSecret: obj.hasSecret } : {}),
    ...(obj.remembered === true ? { remembered: true } : {}),
    ...(isSetup(obj.setup) ? { setup: obj.setup } : {}),
    ...(typeof obj.label === 'string' && obj.label !== '' ? { label: obj.label } : {}),
    ...(obj.hidden === true ? { hidden: true } : {}),
    ...(typeof obj.identityFile === 'string' && obj.identityFile !== '' ? { identityFile: obj.identityFile } : {}),
    ...(typeof obj.proxyJump === 'string' && obj.proxyJump !== '' ? { proxyJump: obj.proxyJump } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
    ...(typeof obj.forwardAgent === 'boolean' ? { forwardAgent: obj.forwardAgent } : {}),
    ...(strictHostKeyChecking !== undefined ? { strictHostKeyChecking } : {}),
  }
}

type AnyRemoteFn = (...args: unknown[]) => Promise<unknown>

function methodOf(
  target: Record<string, unknown>,
  names: readonly string[],
): { readonly name: string; readonly fn: AnyRemoteFn } | undefined {
  for (const name of names) {
    const candidate = target[name]
    if (typeof candidate === 'function') return { name, fn: candidate.bind(target) as AnyRemoteFn }
  }
  return undefined
}

function toUpsertProfilePayload(input: SshProfileInput): Record<string, unknown> {
  return {
    ...(input.id !== undefined && input.id.length > 0 ? { id: input.id } : {}),
    alias: input.name,
    host: input.host,
    port: input.port,
    username: input.username,
    ...(input.authMethod !== undefined ? { authMethod: input.authMethod } : {}),
    ...(input.secret !== undefined && input.secret.length > 0 ? { secret: input.secret } : {}),
    ...(input.remember === undefined ? {} : { remember: input.remember }),
    ...(input.identityFile !== undefined && input.identityFile !== '' ? { identityFile: input.identityFile } : {}),
    ...(input.proxyJump !== undefined && input.proxyJump !== '' ? { proxyJump: input.proxyJump } : {}),
    ...(input.workspace !== undefined && input.workspace !== '' ? { remoteWorkdir: input.workspace } : {}),
    ...(input.forwardAgent !== undefined ? { forwardAgent: input.forwardAgent } : {}),
    ...(input.strictHostKeyChecking !== undefined ? { strictHostKeyChecking: input.strictHostKeyChecking } : {}),
  }
}

/**
 * Adapt a dynamically discovered `remote.sshProfiles` namespace (mounted by P2-1) into {@link SshProfilesRemote}.
 * @param ctx - Client Cordis context.
 * @returns normalized `SshProfilesRemote` adapter, or `undefined` when `sshProfiles` is not mounted.
 */
export function resolveSshProfilesRemote(ctx: Context): SshProfilesRemote | undefined {
  const fromKey: unknown = ctx.get('remote.sshProfiles' as string)
  const remoteRoot: unknown = ctx.get('remote' as string)
  const fromRemote = typeof remoteRoot === 'object' && remoteRoot !== null && 'sshProfiles' in remoteRoot
    ? (remoteRoot as Record<string, unknown>).sshProfiles
    : undefined
  const raw = fromKey ?? fromRemote
  if (typeof raw !== 'object' || raw === null) return undefined
  const target = raw as Record<string, unknown>
  const listMethod = methodOf(target, ['listProfiles', 'list'])
  if (listMethod === undefined) return undefined
  const createMethod = methodOf(target, ['upsertProfile', 'create', 'add', 'save', 'upsert'])
  const updateMethod = methodOf(target, ['upsertProfile', 'update', 'save', 'upsert'])
  const deleteMethod = methodOf(target, ['removeHost', 'deleteProfile', 'delete', 'remove'])
  const configMethod = methodOf(target, ['listConfigHosts'])
  const renameMethod = methodOf(target, ['renameHost'])
  const restoreMethod = methodOf(target, ['restoreHost'])
  const checkMethod = methodOf(target, ['checkHosts'])
  const testMethod = methodOf(target, ['testConnection', 'test', 'probe'])
  const importMethod = methodOf(target, ['importSshConfig', 'importConfig', 'importFromConfig'])
  const browseMethod = methodOf(target, ['listRemoteDirectories', 'browseDirectories'])
  const bindMethod = methodOf(target, ['bindSessionToSsh', 'bindSession'])
  const cancelMethod = methodOf(target, ['cancelConnection'])
  const probe = async (
    subject: string | SshDraftConnection | { readonly profileId: string; readonly trustFingerprint: string },
    signal: AbortSignal | undefined,
  ): Promise<SshProfileTestResult> => {
    if (testMethod === undefined) throw new Error('SSH profile test is unavailable')
    const value = unwrapResult(await testMethod.fn(subject, signal))
    if (typeof value !== 'object' || value === null) return { ok: Boolean(value) }
    const obj = value as Record<string, unknown>
    return {
      ok: obj.ok === true || obj.reachable === true || obj.connected === true,
      ...(typeof obj.latencyMs === 'number' ? { latencyMs: obj.latencyMs } : {}),
      ...(typeof obj.remoteOs === 'string' ? { remoteOs: obj.remoteOs } : {}),
      ...(typeof obj.hasNode === 'boolean' ? { hasNode: obj.hasNode } : {}),
      ...(typeof obj.hasHelper === 'boolean' ? { hasHelper: obj.hasHelper } : {}),
      ...(typeof obj.error === 'string' ? { error: obj.error } : {}),
      ...(isSshProblem(obj.problem) ? { problem: obj.problem } : {}),
      ...(isHostKey(obj.hostKey) ? { hostKey: obj.hostKey } : {}),
    }
  }

  return {
    async list(signal) {
      const value = unwrapResult(await listMethod.fn(signal))
      const candidate = typeof value === 'object' && value !== null && 'profiles' in value
        ? (value as Record<string, unknown>).profiles
        : undefined
      const rows = Array.isArray(value) ? value : Array.isArray(candidate) ? candidate : []
      return rows.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
    },
    async save(input, signal) {
      const method = input.id !== undefined && updateMethod !== undefined ? updateMethod : createMethod
      if (method === undefined) throw new Error('SSH profile save is unavailable')
      let rawResult: unknown
      if (method.name === 'upsertProfile') {
        rawResult = await method.fn(toUpsertProfilePayload(input), signal)
      } else if (input.id !== undefined && method === updateMethod && updateMethod.name !== createMethod?.name) {
        rawResult = await method.fn(input.id, input, signal)
      } else {
        rawResult = await method.fn(input, signal)
      }
      const value = unwrapResult(rawResult)
      const normalized = normalizeProfile(value)
      if (normalized !== undefined) return normalized
      const { identityFile, proxyJump, workspace, secret: _secret, ...rest } = input
      return {
        ...rest,
        id: input.id ?? input.name,
        ...(identityFile ? { identityFile } : {}),
        ...(proxyJump ? { proxyJump } : {}),
        ...(workspace ? { workspace } : {}),
      }
    },
    ...(configMethod === undefined ? {} : {
      async configHosts(signal?: AbortSignal) {
        const value = unwrapResult(await configMethod.fn(signal))
        return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : []
      },
    }),
    ...(renameMethod === undefined ? {} : {
      async rename(nameOrId: string, label: string) { unwrapResult(await renameMethod.fn(nameOrId, label)) },
    }),
    ...(restoreMethod === undefined ? {} : {
      async restore(id: string) { unwrapResult(await restoreMethod.fn(id)) },
    }),
    ...(checkMethod === undefined ? {} : {
      async checkHosts() { unwrapResult(await checkMethod.fn()) },
    }),
    async remove(id, signal) {
      if (deleteMethod === undefined) throw new Error('SSH profile delete is unavailable')
      unwrapResult(await deleteMethod.fn(id, signal))
    },
    test: (id, signal, trustFingerprint) => probe(
      trustFingerprint === undefined ? id : { profileId: id, trustFingerprint }, signal),
    testDraft: (connection, signal) => probe(connection, signal),
    ...(importMethod?.name === 'importSshConfig' ? {
      async importAlias(alias: string, signal?: AbortSignal) {
        const lookup = async () => {
          const result = unwrapResult(await listMethod.fn(signal))
          return Array.isArray(result) ? result.map(normalizeProfile).find(profile => profile?.name === alias) : undefined
        }
        const saved = await lookup()
        if (saved !== undefined) return saved
        unwrapResult(await importMethod.fn({ alias }, signal))
        return await lookup()
      },
    } : {}),
    async importConfig(signal) {
      if (importMethod === undefined) throw new Error('SSH config import is unavailable')
      const rawResult = importMethod.name === 'importSshConfig'
        ? await importMethod.fn({}, signal)
        : await importMethod.fn(signal)
      const value = unwrapResult(rawResult)
      if (typeof value === 'number') return { imported: value }
      if (Array.isArray(value)) {
        const profiles = value.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
        return { imported: profiles.length, profiles }
      }
      if (typeof value === 'object' && value !== null) {
        const obj = value as Record<string, unknown>
        // `imported` holds only the newly added rows, so the caller reloads the whole list.
        if (Array.isArray(obj.imported)) return { imported: obj.imported.length }
        const list = Array.isArray(obj.profiles)
          ? obj.profiles.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
          : undefined
        const count = typeof obj.imported === 'number'
          ? obj.imported
          : typeof obj.count === 'number' ? obj.count : (list?.length ?? 0)
        return { imported: count, ...(list === undefined ? {} : { profiles: list }) }
      }
      return { imported: 0 }
    },
    ...(browseMethod === undefined ? {} : {
      async browseDirectories(input, signal) {
        const value = unwrapResult(await browseMethod.fn(input, signal))
        if (typeof value === 'object' && value !== null) {
          const obj = value as Record<string, unknown>
          const rawEntries = Array.isArray(obj.entries) ? obj.entries : []
          const entries: SshRemoteDirectoryEntry[] = rawEntries
            .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
            .map(entry => ({
              name: typeof entry.name === 'string' ? entry.name : '',
              path: typeof entry.path === 'string' ? entry.path : '',
            }))
            .filter(entry => entry.name !== '' && entry.path !== '')
          return {
            path: typeof obj.path === 'string' ? obj.path : (input.path ?? '/'),
            ...(typeof obj.parentPath === 'string' && obj.parentPath !== '' ? { parentPath: obj.parentPath } : {}),
            entries,
          }
        }
        return { path: input.path ?? '/', entries: [] }
      },
    }),
    ...(cancelMethod === undefined ? {} : {
      async cancelConnect(profileIdOrAlias: string, signal?: AbortSignal) {
        unwrapResult(await cancelMethod.fn(profileIdOrAlias, signal))
      },
    }),
    ...(bindMethod === undefined ? {} : {
      async bindSession(sessionId, profileIdOrAlias, signal) {
        const result = unwrapResult(await bindMethod.fn(sessionId, profileIdOrAlias, signal))
        if (typeof result === 'object' && result !== null && 'status' in result && result.status === 'queued') return 'queued' as const
        return undefined
      },
    }),
  }
}

/**
 * Connect a Session to a saved SSH profile and follow the connection until it stands.
 * @param model - the environment view of the Session.
 * @param profiles - the profile service; without its binding the control plane switches the target.
 * @param sessionId - the Session to connect.
 * @param profileId - the profile to use.
 * @param _t - the dictionary, kept for call-site compatibility.
 * @throws the reason why the Session is not connected.
 */
export async function connectSshProfile(
  model: Pick<EnvironmentViewModel, 'followSshConnect' | 'refreshControlPlane' | 'reload' | 'switchTarget'> & {
    readonly reportSwitchQueued?: () => void
  },
  profiles: SshProfilesRemote | undefined,
  sessionId: string,
  profileId: string,
  _t: EnvironmentTranslate,
): Promise<void> {
  if (profiles?.bindSession !== undefined) {
    const followed = model.followSshConnect()
    let queued = false
    try {
      queued = await profiles.bindSession(sessionId, profileId) === 'queued'
    } finally {
      void followed()
    }
    await model.refreshControlPlane(true)
    if (queued) {
      model.reportSwitchQueued?.()
      return
    }
    model.reload()
    return
  }
  const failure = await model.switchTarget(`ssh:${profileId}`)
  if (failure !== undefined) throw typeof failure === 'string' ? new Error(failure) : failure
}
