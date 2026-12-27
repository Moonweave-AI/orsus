/**
 * `ctx.sshProfiles` service and Typert `@Remote` controller managing dynamic SSH profiles,
 * vault-isolated credentials, `~/.ssh/config` imports, live health probes, and Session bindings.
 * @module @moonweaveai/orsus-experimental-environment-ssh/profiles-service
 */

import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { credentialRef, isCredentialRefName } from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-experimental-environment'
import {
  buildSshArgs,
  createAskpassSession,
  execSshCommand,
  probeHost,
  quotePosixShellArg,
  sshBinaryForPlatform,
  validateSshConnectionOptions,
  type SshAskpassSession,
  type SshCommandExecutor,
  type SshConnectionOptions,
  type SshHostProbeResult,
  type SshHostProbeTarget,
  type SshSecretResolver,
} from '@moonweaveai/orsus-ssh'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { z } from 'zod'
import { SSH_ALIAS_PATTERN, sshImageRef } from './alias.ts'
import { SshProfileStore, sshProfileSchema } from './profile-store.ts'
import type { SshEnvironmentProvider } from './provider.ts'
import { importLocalSshConfig } from './ssh-config-parser.ts'
import type {
  SshAdHocOptions,
  SshBrowseDirectoriesInput,
  SshBrowseDirectoriesResult,
  SshConfigImportOptions,
  SshConfigImportResult,
  SshProfile,
  SshProfileHealth,
  SshProfileUpsertInput,
  SshProfileView,
  SshRemoteDirectoryEntry,
  SshSessionBindingResult,
  SshSessionUnbindResult,
  SshTestConnectionInput,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Dynamic SSH connection profile manager and Typert Remote controller. */
    sshProfiles: SshProfilesService
  }
}

/** Injectable dependencies for testing {@link SshProfilesService} deterministically. */
export interface SshProfilesServiceOptions {
  /** Backing durable profile store. */
  readonly store: SshProfileStore
  /** Registered `ssh` environment provider synced with dynamic profiles. */
  readonly provider?: SshEnvironmentProvider | undefined
  /** Default path to `~/.ssh/config` for imports. */
  readonly defaultSshConfigPath?: string | undefined
  /** Optional deployment-owned known_hosts file for probes and browsing. */
  readonly knownHostsFile?: string | undefined
  /** Default home directory for `~/.ssh/config` path expansion. */
  readonly homeDir?: string | undefined
  /** Injectable host probe implementation for unit testing. */
  readonly probe?: ((target: SshHostProbeTarget, signal?: AbortSignal) => Promise<SshHostProbeResult>) | undefined
  /** Injectable SSH command executor passed to default {@link probeHost}. */
  readonly executor?: SshCommandExecutor | undefined
  /** Client platform override. */
  readonly platform?: NodeJS.Platform | undefined
}

const MANAGED_REF_PREFIX = 'ORSUS_SSH_SECRET_'
const BROWSE_START_MARKER = 'ORSUS_BROWSE_START'
const BROWSE_LIST_MARKER = 'ORSUS_BROWSE_LIST'
const DEFAULT_BROWSE_TIMEOUT_MS = 10_000

function buildBrowseDirectoriesCommand(targetPath?: string): string {
  const trimmed = targetPath?.trim()
  let targetExpr: string
  if (trimmed === undefined || trimmed.length === 0 || trimmed === '~') {
    targetExpr = '"$HOME"'
  } else if (trimmed.startsWith('~/')) {
    targetExpr = `"$HOME"/${quotePosixShellArg(trimmed.slice(2))}`
  } else {
    targetExpr = quotePosixShellArg(trimmed)
  }
  const inner = `cd ${targetExpr} && printf '${BROWSE_START_MARKER}\\n' && pwd && printf '${BROWSE_LIST_MARKER}\\n' && { for d in */; do [ -d "$d" ] && printf '%s\\n' "\${d%/}"; done; true; }`
  return `sh -c ${quotePosixShellArg(inner)}`
}

function managedCredentialRefFor(profileId: string): string {
  const normalized = profileId.replace(/[^A-Za-z0-9]/gu, '_').toUpperCase().slice(0, 48)
  return `${MANAGED_REF_PREFIX}${normalized || 'PROFILE'}`
}

const upsertInputSchema = z.object({
  id: z.string().min(1).optional(),
  alias: z.string().regex(SSH_ALIAS_PATTERN, 'alias must start with a letter or digit and contain only letters, digits, "_", ".", and "-"'),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().optional(),
  authMethod: z.enum(['agent', 'key', 'password', 'ssh-config']).optional(),
  identityFile: z.string().min(1).nullable().optional(),
  credentialRef: z.string().optional(),
  secret: z.string().optional(),
  proxyJump: z.string().min(1).nullable().optional(),
  remoteWorkdir: z.string().startsWith('/').nullable().optional(),
  helperPath: z.string().startsWith('/').optional(),
  helperHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  knownHostFingerprint: z.string().min(1).optional(),
  strictHostKeyChecking: z.enum(['yes', 'accept-new']).optional(),
  forwardAgent: z.boolean().optional(),
  keepaliveSeconds: z.number().int().min(1).max(3600).optional(),
  autoReconnect: z.boolean().optional(),
  source: z.enum(['manual', 'ssh-config', 'static']).optional(),
}).strict()

/**
 * Dynamic SSH profile registry and Typert `@Remote` controller exposed on `ctx.sshProfiles`.
 * Isolates SSH passphrases and passwords in `ctx.credentials` (storing only `credentialRef`),
 * syncs live profiles into {@link SshEnvironmentProvider}, and binds Sessions to SSH targets.
 */
export class SshProfilesService extends TypertRemoteService {
  private readonly store: SshProfileStore
  private readonly provider: SshEnvironmentProvider | undefined
  private readonly knownHostsFile: string | undefined
  private readonly defaultSshConfigPath: string | undefined
  private readonly homeDir: string | undefined
  private readonly probeFn: (target: SshHostProbeTarget, signal?: AbortSignal) => Promise<SshHostProbeResult>
  private readonly executor: SshCommandExecutor
  private readonly platform: NodeJS.Platform | undefined
  private opening: Promise<void> | undefined

  /**
   * @param ctx - Host Cordis context carrying optional `credentials`, `environments`, and `environmentBindings`.
   * @param options - durable store, provider handle, and optional probe/config overrides.
   */
  constructor(ctx: Context, options: SshProfilesServiceOptions) {
    super(ctx, 'sshProfiles', { namespace: 'sshProfiles' })
    this.store = options.store
    this.provider = options.provider
    this.knownHostsFile = options.knownHostsFile
    this.defaultSshConfigPath = options.defaultSshConfigPath
    this.homeDir = options.homeDir
    this.platform = options.platform
    this.executor = options.executor ?? execSshCommand
    this.probeFn = options.probe ?? ((target, signal) => probeHost(target, signal, this.executor))
    ctx.effect(() => () => this.store.close(), 'environment-ssh.profiles-store')
  }

  /**
   * Ensure the durable profile store is hydrated and synced into {@link SshEnvironmentProvider}.
   * @returns resolution once stored profiles are loaded and registered.
   */
  ensureLoaded(): Promise<void> {
    this.opening ??= (async () => {
      await this.store.open()
      this.syncProfiles(this.store.list())
    })()
    return this.opening
  }

  /**
   * Register a batch of hydrated profiles with {@link SshEnvironmentProvider}.
   * @param profiles - profiles hydrated from durable storage.
   */
  syncProfiles(profiles: readonly SshProfile[]): void {
    for (const profile of profiles) {
      this.syncProfileToProvider(profile)
    }
  }

  /**
   * Look up one stored SSH profile in-process by id or alias without modifying state.
   * @param idOrAlias - profile id or OpenSSH alias.
   * @returns stored profile record, or `undefined` when absent.
   */
  getProfile(idOrAlias: string): SshProfile | undefined {
    return this.store.find(idOrAlias)
  }

  /**
   * Build a lazy secret resolver backed by `ctx.credentials` for a profile's `credentialRef`.
   * @param refName - optional credential reference name.
   * @returns resolver returning the current vault secret, or `undefined` when no reference is configured.
   */
  secretResolverFor(refName?: string): SshSecretResolver | undefined {
    if (refName === undefined || !isCredentialRefName(refName)) return undefined
    const ref = credentialRef(refName)
    return async () => {
      const credentials = this.ctx.get('credentials')
      if (credentials === undefined) return undefined
      const resolved = await credentials.resolve(ref)
      return resolved?.value
    }
  }

  /**
   * List all saved SSH profiles with credential-presence and live connection-state metadata.
   * Never returns raw secret values.
   * @param signal - optional cancellation signal.
   * @returns sorted sanitized profile views.
   */
  @Remote
  async listProfiles(signal?: AbortSignal): Promise<readonly SshProfileView[]> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const profiles = this.store.list()
    return Promise.all(profiles.map(profile => this.toView(profile)))
  }

  /**
   * Create or update a durable SSH profile.
   * Any transient `secret` is stored exclusively in `ctx.credentials` under a `credentialRef`
   * and is never persisted to profile storage.
   * @param input - profile fields and optional transient `secret`.
   * @param signal - optional cancellation signal.
   * @returns the saved, sanitized profile view.
   */
  @Remote
  async upsertProfile(input: SshProfileUpsertInput, signal?: AbortSignal): Promise<SshProfileView> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const parsed = upsertInputSchema.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue?.path.join('.')
      const message = issue?.message ?? 'Invalid SSH profile input'
      throw new RemoteError('ssh-profiles/invalid-input', message, {
        ...(field === undefined || field === '' ? {} : { field }),
        message,
      })
    }
    const data = parsed.data
    const existing = data.id === undefined ? undefined : this.store.get(data.id)
    const aliasConflict = this.store.getByAlias(data.alias)
    if (this.provider?.hasStaticAlias(data.alias) || (aliasConflict !== undefined && aliasConflict.id !== existing?.id)) {
      throw new RemoteError(
        'ssh-profiles/duplicate-alias',
        `SSH profile alias "${data.alias}" is already in use.`,
        { alias: data.alias },
      )
    }

    const id = existing?.id ?? data.id ?? `ssh-${randomUUID().slice(0, 8)}`
    const sameLogin = existing !== undefined && data.host === existing.host
      && (data.port ?? existing.port) === existing.port && (data.username ?? existing.username) === existing.username
      && (data.authMethod ?? existing.authMethod) === existing.authMethod
    const secret = data.secret === '' ? undefined : data.secret
    const resolvedCredRef = data.credentialRef ?? (secret === undefined
      ? sameLogin ? existing.credentialRef : undefined
      : managedCredentialRefFor(randomUUID()))
    if (resolvedCredRef !== undefined && !isCredentialRefName(resolvedCredRef)) {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        `credentialRef "${resolvedCredRef}" must be a valid POSIX identifier`,
        { field: 'credentialRef', message: 'Invalid credentialRef identifier' },
      )
    }

    if ((data.authMethod ?? existing?.authMethod) === 'password' && resolvedCredRef === undefined) {
      const message = 'Enter the password for this SSH host and user before saving.'
      throw new RemoteError('ssh-profiles/invalid-input', message, { field: 'secret', message })
    }

    // An absent field keeps the saved value; `null` removes it.
    const identityFile = data.identityFile === undefined ? existing?.identityFile : data.identityFile ?? undefined
    const proxyJump = data.proxyJump === undefined ? existing?.proxyJump : data.proxyJump ?? undefined
    const remoteWorkdir = data.remoteWorkdir === undefined ? existing?.remoteWorkdir : data.remoteWorkdir ?? undefined
    const now = Date.now()
    const candidate: SshProfile = {
      id,
      alias: data.alias,
      host: data.host,
      port: data.port ?? existing?.port ?? 22,
      username: data.username ?? existing?.username ?? '',
      authMethod: data.authMethod ?? existing?.authMethod ?? (identityFile === undefined ? 'agent' : 'key'),
      ...(identityFile === undefined ? {} : { identityFile }),
      ...(resolvedCredRef === undefined ? {} : { credentialRef: resolvedCredRef }),
      ...(proxyJump === undefined ? {} : { proxyJump }),
      ...(remoteWorkdir === undefined ? {} : { remoteWorkdir }),
      ...(data.helperPath !== undefined
        ? { helperPath: data.helperPath }
        : existing?.helperPath !== undefined ? { helperPath: existing.helperPath } : {}),
      ...(data.helperHash !== undefined
        ? { helperHash: data.helperHash }
        : existing?.helperHash !== undefined ? { helperHash: existing.helperHash } : {}),
      ...(data.knownHostFingerprint !== undefined
        ? { knownHostFingerprint: data.knownHostFingerprint }
        : existing?.knownHostFingerprint !== undefined ? { knownHostFingerprint: existing.knownHostFingerprint } : {}),
      strictHostKeyChecking: data.strictHostKeyChecking ?? existing?.strictHostKeyChecking ?? 'yes',
      ...(data.forwardAgent !== undefined
        ? { forwardAgent: data.forwardAgent }
        : existing?.forwardAgent !== undefined ? { forwardAgent: existing.forwardAgent } : {}),
      ...(data.keepaliveSeconds !== undefined
        ? { keepaliveSeconds: data.keepaliveSeconds }
        : existing?.keepaliveSeconds !== undefined ? { keepaliveSeconds: existing.keepaliveSeconds } : {}),
      autoReconnect: data.autoReconnect ?? existing?.autoReconnect ?? true,
      source: data.source ?? existing?.source ?? 'manual',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }

    const validated = sshProfileSchema.safeParse(candidate)
    if (!validated.success) {
      const issue = validated.error.issues[0]
      const field = issue?.path.join('.')
      const message = issue?.message ?? 'Invalid SSH profile'
      throw new RemoteError('ssh-profiles/invalid-input', message, {
        ...(field === undefined || field === '' ? {} : { field }),
        message,
      })
    }

    const credentials = this.ctx.get('credentials')
    if (secret !== undefined && resolvedCredRef !== undefined) {
      if (credentials === undefined) {
        const message = 'Connect a credentials vault before saving SSH secrets.'
        throw new RemoteError('ssh-profiles/credentials-unavailable', message, { message })
      }
      await credentials.set(credentialRef(resolvedCredRef), secret)
    }
    let saved: SshProfile
    try {
      saved = await this.store.put(validated.data)
    } catch (error) {
      if (secret !== undefined && data.credentialRef === undefined) await this.dropManagedSecret(resolvedCredRef)
      throw error
    }
    if (existing !== undefined) {
      const staticAlias = this.provider?.hasStaticAlias(existing.alias)
      if (!staticAlias && existing.alias !== saved.alias) this.provider?.removeDynamicProfile(existing.alias)
      if (!sameLogin || existing.alias !== saved.alias || existing.identityFile !== saved.identityFile
        || existing.proxyJump !== saved.proxyJump || existing.remoteWorkdir !== saved.remoteWorkdir
        || existing.credentialRef !== saved.credentialRef || existing.strictHostKeyChecking !== saved.strictHostKeyChecking
        || existing.forwardAgent !== saved.forwardAgent || existing.autoReconnect !== saved.autoReconnect
        || existing.keepaliveSeconds !== saved.keepaliveSeconds || existing.helperPath !== saved.helperPath
        || existing.helperHash !== saved.helperHash) {
        if (!staticAlias) await this.provider?.releaseAlias(existing.alias)
      }
      if (existing.credentialRef !== saved.credentialRef) await this.dropManagedSecret(existing.credentialRef)
    }
    this.syncProfileToProvider(saved)
    return this.toView(saved)
  }

  /**
   * Delete a durable SSH profile by id and remove its managed vault secret if applicable.
   * @param id - profile identifier to remove.
   * @param signal - optional cancellation signal.
   * @returns `{ deleted: true }` when removed, `{ deleted: false }` when absent.
   */
  @Remote
  async deleteProfile(id: string, signal?: AbortSignal): Promise<{ readonly deleted: boolean }> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const existing = this.store.get(id)
    if (existing === undefined) return { deleted: false }
    const deleted = await this.store.delete(id)
    if (deleted) {
      if (!this.provider?.hasStaticAlias(existing.alias)) {
        this.provider?.removeDynamicProfile(existing.alias)
        await this.provider?.releaseAlias(existing.alias)
      }
      await this.dropManagedSecret(existing.credentialRef)
    }
    return { deleted }
  }

  private async dropManagedSecret(ref?: string): Promise<void> {
    if (ref === undefined || !ref.startsWith(MANAGED_REF_PREFIX) || !isCredentialRefName(ref)) return
    if (this.store.list().some(profile => profile.credentialRef === ref)) return
    await this.ctx.get('credentials')?.unset(credentialRef(ref)).catch((_error: unknown) => {
      this.ctx.logger.warn('environment-ssh: could not remove an unused SSH credential from the vault')
    })
  }

  /**
   * Hosts of the configured OpenSSH config file, so a device list can offer them before they are saved.
   * @param signal - cancels the read.
   * @returns the alias of every concrete host; empty when the file is missing.
   */
  async listConfigHosts(signal?: AbortSignal): Promise<readonly string[]> {
    signal?.throwIfAborted()
    const read = await importLocalSshConfig({ configPath: this.defaultSshConfigPath, homeDir: this.homeDir })
    return read.entries.map(entry => entry.alias)
  }

  /**
   * Import concrete `Host` entries from the local `~/.ssh/config` into durable SSH profiles.
   * Wildcard-only entries such as `Host *` are never imported as profiles.
   * @param options - optional config file path override and overwrite policy.
   * @param signal - optional cancellation signal.
   * @returns imported profile views, skipped existing aliases, and the source path read.
   */
  @Remote
  async importSshConfig(
    options?: SshConfigImportOptions,
    signal?: AbortSignal,
  ): Promise<SshConfigImportResult> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const opts = options ?? {}
    const read = await importLocalSshConfig({
      configPath: opts.configPath ?? this.defaultSshConfigPath,
      homeDir: this.homeDir,
    })
    const imported: SshProfileView[] = []
    const skipped: string[] = []
    for (const entry of read.entries) {
      if (opts.alias !== undefined && entry.alias !== opts.alias) continue
      signal?.throwIfAborted()
      const existing = this.store.getByAlias(entry.alias)
      if (existing !== undefined && opts.overwrite !== true) {
        skipped.push(entry.alias)
        continue
      }
      const saved = await this.upsertProfile({
        ...(existing === undefined ? {} : { id: existing.id }),
        alias: entry.alias,
        host: entry.host,
        port: entry.port,
        username: entry.username,
        authMethod: entry.identityFile !== undefined ? 'key' : 'ssh-config',
        // The file is the whole description of its host, so what it no longer names is removed from a replaced profile.
        identityFile: entry.identityFile ?? null,
        proxyJump: entry.proxyJump ?? null,
        forwardAgent: entry.forwardAgent ?? false,
        ...(entry.keepaliveSeconds === undefined ? {} : { keepaliveSeconds: entry.keepaliveSeconds }),
        strictHostKeyChecking: entry.strictHostKeyChecking ?? 'yes',
        autoReconnect: true,
        source: 'ssh-config',
      }, signal)
      imported.push(saved)
    }
    return {
      imported,
      skipped,
      sourcePath: read.sourcePath,
      ...(read.warnings === undefined || read.warnings.length === 0 ? {} : { warnings: read.warnings }),
    }
  }

  /** A saved profile, or the `ssh-profiles/not-found` failure. */
  private requireProfile(profileId: string): SshProfile {
    const profile = this.store.find(profileId)
    if (profile === undefined) {
      throw new RemoteError('ssh-profiles/not-found', `SSH profile "${profileId}" was not found.`, { profileId })
    }
    return profile
  }

  /** Secret of a request without a saved profile: the one it carries, or else its vault reference. */
  private adHocSecret({ secret, credentialRef: refName }: SshAdHocOptions): SshSecretResolver | undefined {
    return secret === undefined || secret === '' ? this.secretResolverFor(refName) : () => Promise.resolve(secret)
  }

  /** Connection options of a saved profile. */
  private connectionOf(profile: SshProfile) {
    return {
      host: profile.host,
      port: profile.port,
      username: profile.username.length > 0 ? profile.username : undefined,
      identityFile: profile.identityFile,
      proxyJump: profile.proxyJump,
      knownHostsFile: this.knownHostsFile,
      strictHostKeyChecking: profile.strictHostKeyChecking,
      forwardAgent: profile.forwardAgent,
      keepaliveSeconds: profile.keepaliveSeconds,
      resolveSecret: this.secretResolverFor(profile.credentialRef),
      platform: this.platform,
    }
  }

  /**
   * Execute a lightweight real SSH health check against a saved profile or ad-hoc connection target.
   * Updates `lastHealth` in the profile store when testing a saved profile.
   * @param input - saved `profileId` (or alias) or ad-hoc connection parameters.
   * @param signal - optional cancellation signal.
   * @returns measured reachability, latency, remote OS, Node availability, and helper presence.
   */
  @Remote
  async testConnection(input: SshTestConnectionInput | string, signal?: AbortSignal): Promise<SshProfileHealth> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const normalized: SshTestConnectionInput = typeof input === 'string' ? { profileId: input } : input
    let savedProfile: SshProfile | undefined
    let target: SshHostProbeTarget

    if (normalized.profileId !== undefined && normalized.profileId.length > 0) {
      savedProfile = this.requireProfile(normalized.profileId)
      target = {
        ...this.connectionOf(savedProfile),
        helperPath: savedProfile.helperPath,
        timeoutMs: normalized.timeoutMs,
      }
    } else if (normalized.host !== undefined && normalized.host.trim().length > 0) {
      target = {
        host: normalized.host.trim(),
        port: normalized.port ?? 22,
        username: normalized.username !== undefined && normalized.username.length > 0 ? normalized.username : undefined,
        identityFile: normalized.identityFile,
        proxyJump: normalized.proxyJump,
        knownHostsFile: this.knownHostsFile,
        strictHostKeyChecking: normalized.strictHostKeyChecking ?? 'yes',
        forwardAgent: normalized.forwardAgent,
        keepaliveSeconds: normalized.keepaliveSeconds,
        helperPath: normalized.helperPath,
        resolveSecret: this.adHocSecret(normalized),
        timeoutMs: normalized.timeoutMs,
        platform: this.platform,
      }
    } else {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        'testConnection requires either profileId or host.',
        { field: 'host', message: 'profileId or host is required' },
      )
    }

    const result = await this.probeFn(target, signal)
    const health: SshProfileHealth = {
      ok: result.ok,
      latencyMs: result.latencyMs,
      checkedAt: result.checkedAt,
      ...(result.remoteOs === undefined ? {} : { remoteOs: result.remoteOs }),
      hasNode: result.hasNode,
      hasHelper: result.hasHelper,
      ...(result.error === undefined ? {} : { error: result.error }),
      ...(result.problem === undefined ? {} : { problem: result.problem }),
    }
    if (savedProfile !== undefined) {
      await this.store.updateHealth(savedProfile.id, health, savedProfile)
    }
    return health
  }

  /**
   * List direct child subdirectories of a remote path over SSH for remote working-directory browsing.
   * Resolves a stored profile and its vault secret when `profileId` is given, or uses ad-hoc host fields.
   * Runs a read-only POSIX shell command over OpenSSH with optional `SSH_ASKPASS` support.
   * @param input - saved `profileId` (or alias) or ad-hoc connection fields, plus optional target `path`.
   * @param signal - optional cancellation signal.
   * @returns canonical remote directory path, optional parent path, and sorted child directory entries.
   */
  @Remote
  async listRemoteDirectories(
    input: SshBrowseDirectoriesInput,
    signal?: AbortSignal,
  ): Promise<SshBrowseDirectoriesResult> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    if (input.path !== undefined && /[\r\n\0]/u.test(input.path)) {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        'Remote path must not contain control characters.',
        { field: 'path', message: 'Remote path must not contain control characters' },
      )
    }

    let connection: SshConnectionOptions
    if (input.profileId !== undefined && input.profileId.length > 0) {
      const savedProfile = this.requireProfile(input.profileId)
      connection = this.connectionOf(savedProfile)
    } else if (input.host !== undefined && input.host.trim().length > 0) {
      connection = {
        host: input.host.trim(),
        port: input.port ?? 22,
        username: input.username !== undefined && input.username.length > 0 ? input.username : undefined,
        identityFile: input.identityFile,
        proxyJump: input.proxyJump,
        knownHostsFile: this.knownHostsFile,
        strictHostKeyChecking: input.strictHostKeyChecking ?? 'yes',
        forwardAgent: input.forwardAgent,
        resolveSecret: this.adHocSecret(input),
        platform: this.platform,
      }
    } else {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        'listRemoteDirectories requires either profileId or host.',
        { field: 'host', message: 'profileId or host is required' },
      )
    }

    try {
      validateSshConnectionOptions(connection)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new RemoteError('ssh-profiles/invalid-input', message, { message })
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_BROWSE_TIMEOUT_MS
    const platform = connection.platform ?? process.platform
    const binary = sshBinaryForPlatform(platform, connection.sshBinary)
    let askpass: SshAskpassSession | undefined
    try {
      if (connection.resolveSecret !== undefined) {
        askpass = await createAskpassSession(connection.resolveSecret, { platform })
      }
      const connectTimeoutSeconds = Math.max(1, Math.ceil(timeoutMs / 1000))
      const args = buildSshArgs({
        ...connection,
        platform,
        useAskpass: askpass !== undefined,
        connectTimeoutSeconds,
        remoteCommand: buildBrowseDirectoriesCommand(input.path),
      })
      const env = askpass === undefined ? undefined : { ...process.env, ...askpass.env }
      const output = await this.executor(binary, args, { timeoutMs, signal, env })
      const lines = output.stdout.split(/\r?\n/u)
      const startIndex = lines.indexOf(BROWSE_START_MARKER)
      const listIndex = startIndex === -1 ? -1 : lines.indexOf(BROWSE_LIST_MARKER, startIndex + 1)
      if (output.exitCode !== 0 || startIndex === -1 || listIndex === -1) {
        const detail = output.stderr.trim() || `SSH exited with code ${String(output.exitCode)}`
        throw new RemoteError('ssh-profiles/browse-failed', detail, { message: detail })
      }
      const resolvedPath = (lines[startIndex + 1] ?? '').trim()
      if (!resolvedPath.startsWith('/')) {
        const detail = `Unexpected remote directory path: "${resolvedPath}"`
        throw new RemoteError('ssh-profiles/browse-failed', detail, { message: detail })
      }
      const normalizedPath = posix.normalize(resolvedPath)
      const parentPath = normalizedPath === '/' ? undefined : posix.dirname(normalizedPath)
      const names = lines
        .slice(listIndex + 1)
        .map(line => line.trim())
        .filter(name => name.length > 0 && name !== '.' && name !== '..' && !name.includes('/'))
        .sort((a, b) => a.localeCompare(b))
      const uniqueNames = [...new Set(names)]
      const entries: SshRemoteDirectoryEntry[] = uniqueNames.map(name => ({
        name,
        path: posix.join(normalizedPath, name),
      }))
      return {
        path: normalizedPath,
        ...(parentPath === undefined ? {} : { parentPath }),
        entries,
      }
    } finally {
      await askpass?.close().catch((_closeError: unknown) => {
        // Temporary askpass files may already be cleaned up when the SSH command exits.
      })
    }
  }

  /**
   * Bind an active Session's Agent to an SSH profile so its tools, terminal, and file explorer
   * execute over that remote SSH host.
   * @param agent - target Session's Agent resolved by Typert Gateway (enforces `session` access control).
   * @param profileIdOrAlias - durable profile id or alias to bind.
   * @param signal - optional cancellation signal.
   * @returns binding outcome (`'applied'` immediately when idle, or `'queued'` for the next turn boundary).
   */
  @Remote
  async bindSessionToSsh(
    agent: Agent,
    profileIdOrAlias: string,
    signal?: AbortSignal,
  ): Promise<SshSessionBindingResult> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const profile = this.store.find(profileIdOrAlias)
    if (profile === undefined) {
      throw new RemoteError(
        'ssh-profiles/not-found',
        `SSH profile "${profileIdOrAlias}" was not found.`,
        { profileId: profileIdOrAlias },
      )
    }
    const bindings = this.ctx.get('environmentBindings')
    if (bindings === undefined) {
      throw new RemoteError(
        'ssh-profiles/binding-unavailable',
        'Cannot bind Session to SSH because environmentBindings is not mounted.',
        { message: 'environmentBindings is not mounted' },
      )
    }
    if (this.provider?.hasStaticAlias(profile.alias)) {
      throw new RemoteError('ssh-profiles/duplicate-alias', 'Rename the profile to avoid a configured SSH alias.', { alias: profile.alias })
    }
    this.syncProfileToProvider(profile)
    const section = {
      mode: 'own' as const,
      request: {
        provider: 'ssh',
        image: sshImageRef(profile.alias),
      },
    }
    const current = bindings.current(agent)
    const options = { source: 'command' as const, residentId: current?.residentId }
    if (current === undefined && agent.status !== 'running') {
      const bound = await bindings.bind(agent, section, options)
      return {
        sessionId: agent.id,
        profileId: profile.id,
        alias: profile.alias,
        status: 'applied',
        environmentId: bound.data.environmentId,
      }
    }
    const outcome = await bindings.rebind(agent, section, options, 'command')
    const after = bindings.current(agent)
    return {
      sessionId: agent.id,
      profileId: profile.id,
      alias: profile.alias,
      status: outcome,
      ...(after === undefined ? {} : { environmentId: after.data.environmentId }),
    }
  }

  /**
   * Unbind an active Session from its SSH environment and return execution to the Host world.
   * @param agent - target Session's Agent resolved by Typert Gateway (enforces `session` access control).
   * @param signal - optional cancellation signal.
   * @returns unbind status (`'applied'`, `'queued'`, or `'already-unbound'`).
   */
  @Remote
  async unbindSessionSsh(agent: Agent, signal?: AbortSignal): Promise<SshSessionUnbindResult> {
    signal?.throwIfAborted()
    const bindings = this.ctx.get('environmentBindings')
    if (bindings === undefined) {
      throw new RemoteError(
        'ssh-profiles/binding-unavailable',
        'Cannot unbind SSH session because environmentBindings is not mounted.',
        { message: 'environmentBindings is not mounted' },
      )
    }
    const current = bindings.current(agent)
    if (current === undefined || current.data.provider !== 'ssh') {
      return { sessionId: agent.id, status: 'already-unbound' }
    }
    const outcome = await bindings.rebind(
      agent,
      { mode: 'host' },
      { source: 'command', residentId: current.residentId },
      'released',
    )
    return { sessionId: agent.id, status: outcome }
  }

  private syncProfileToProvider(profile: SshProfile): void {
    if (this.provider?.hasStaticAlias(profile.alias)) return
    this.provider?.setDynamicProfile(profile, this.secretResolverFor(profile.credentialRef))
  }

  private async toView(profile: SshProfile): Promise<SshProfileView> {
    let hasCredential = false
    if (profile.credentialRef !== undefined && isCredentialRefName(profile.credentialRef)) {
      const credentials = this.ctx.get('credentials')
      if (credentials !== undefined) {
        const info = await credentials.describe(credentialRef(profile.credentialRef)).catch(() => undefined)
        hasCredential = info?.configured === true
      }
    }
    const connectionState = this.provider?.connectionStateOf(profile.alias) ?? 'disconnected'
    return { ...profile, hasCredential, connectionState }
  }
}
