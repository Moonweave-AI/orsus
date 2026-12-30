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
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import {
  buildSshArgs,
  classifySshFailure,
  createAskpassSession,
  diagnoseSshRoute,
  execSshCommand,
  preferredAddressArgs,
  probeHost,
  readHostKey,
  quotePosixShellArg,
  reachSshServer,
  resolveSshRoute,
  SSH_CONNECT_TIMEOUT_SECONDS,
  SSH_SIGN_IN_MS,
  sshBinaryForPlatform,
  validateSshConnectionOptions,
  type SshAskpassSession,
  type SshCommandExecutor,
  type SshConnectionOptions,
  type SshHostProbeResult,
  type SshHostProbeTarget,
  type SshSecretResolver,
  type SshSessionPool,
} from '@moonweaveai/orsus-ssh'
import { Remote, RemoteError, TypertRemoteService, type RemoteErrorDetailsMap } from '@moonweaveai/orsus-typert-protocol'
import { z } from 'zod'
import { SSH_ALIAS_PATTERN, sshAliasOfImage, sshImageRef } from './alias.ts'
import { SshProfileStore, sshProfileSchema } from './profile-store.ts'
import { keyFaultOf, keyPathOf } from './key-file.ts'
import { destinationOf, isCodeHost } from './hosts.ts'
import { sshSessionKey, sshTargetOf } from './profile-target.ts'
import { isOwnedSecretRef, isSecretRefOf, isUnboundSecretRef, newSecretRef, secretTargetOf } from './secret-binding.ts'
import { OverlayPeerDiscovery } from './overlay-discovery.ts'
import type { SshEnvironmentProvider } from './provider.ts'
import { SshConfigCache } from './ssh-config-parser.ts'
import type {
  SshAdHocOptions,
  SshBrowseDirectoriesInput,
  SshBrowseDirectoriesResult,
  SshConfigImportOptions,
  SshConfigImportResult,
  SshOverlayCandidate,
  SshProfile,
  SshProfileHealth,
  SshProfilesChangeEvent,
  SshProfilesFollowFrame,
  SshProfileUpsertInput,
  SshProfileView,
  SshRemoteDirectoryEntry,
  SshSessionBindingResult,
  SshSessionUnbindResult,
  SshTestConnectionInput,
  SshTestConnectionResult,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Dynamic SSH connection profile manager and Typert Remote controller. */
    sshProfiles: SshProfilesService
  }

  interface Events {
    /**
     * Emitted whenever saved SSH profiles, parsed config hosts, overlay peer metadata,
     * connection states, or health probe results change in memory.
     * @param event - structured description of the SSH profile or discovery change.
     * @mode emit
     */
    'ssh-profiles/changed'(event: SshProfilesChangeEvent): void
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
  /** Keeps one signed-in client through checking, preparing and starting the helper. */
  readonly sessions?: SshSessionPool | undefined
  /** Injectable reachability check of {@link SshProfilesService.checkHosts}. */
  readonly reach?: typeof reachSshServer | undefined
  /** Injectable Tailscale/NetBird peer discovery instance for tests. */
  readonly overlayDiscovery?: OverlayPeerDiscovery | undefined
}

const BROWSE_START_MARKER = 'ORSUS_BROWSE_START'
const BROWSE_LIST_MARKER = 'ORSUS_BROWSE_LIST'
const DEFAULT_BROWSE_TIMEOUT_MS = 10_000
/** Hosts dialed at once while the list is open. */
const CHECKS_AT_ONCE = 4
/** A reachability result younger than this is not measured again. */
const CHECK_FRESH_MS = 60_000
const LABEL_LIMIT = 64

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
  const inner = `cd ${targetExpr} && printf '\\n${BROWSE_START_MARKER}\\n' && pwd && printf '${BROWSE_LIST_MARKER}\\n' && { for d in */; do [ -d "$d" ] && printf '%s\\n' "\${d%/}"; done; true; }`
  return `sh -c ${quotePosixShellArg(inner)}`
}

/** Refuse a vault reference from a caller: it would let the caller choose which stored secret a server is sent. */
function refuseSecretReference(input: object | undefined): void {
  if (input === undefined || !Object.hasOwn(input, 'credentialRef')) return
  const message = 'A vault reference cannot be given for SSH. Type the password or passphrase for this host.'
  throw new RemoteError('ssh-profiles/secret-reference-refused', message, { message })
}

const upsertInputSchema = z.object({
  id: z.string().min(1).optional(),
  alias: z.string().regex(SSH_ALIAS_PATTERN, 'alias must start with a letter or digit and contain only letters, digits, "_", ".", and "-"'),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).optional(),
  username: z.string().optional(),
  authMethod: z.enum(['agent', 'key', 'password', 'ssh-config']).optional(),
  identityFile: z.string().min(1).nullable().optional(),
  secret: z.string().optional(),
  remember: z.boolean().optional(),
  proxyJump: z.string().min(1).nullable().optional(),
  proxyCommand: z.string().min(1).nullable().optional(),
  remoteWorkdir: z.string().startsWith('/').nullable().optional(),
  helperPath: z.string().startsWith('/').optional(),
  helperHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  knownHostFingerprint: z.string().min(1).optional(),
  strictHostKeyChecking: z.enum(['yes', 'accept-new']).optional(),
  forwardAgent: z.boolean().optional(),
  keepaliveSeconds: z.number().int().min(1).max(3600).optional(),
  label: z.string().trim().max(LABEL_LIMIT).optional(),
  hidden: z.boolean().optional(),
  autoReconnect: z.boolean().optional(),
  source: z.enum(['manual', 'ssh-config', 'static']).optional(),
}).strict()

/**
 * Dynamic SSH profile registry and Typert `@Remote` controller exposed on `ctx.sshProfiles`.
 * Isolates SSH passphrases and passwords in `ctx.credentials`, each bound to its profile and target,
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
  private readonly sessions: SshSessionPool | undefined
  /** Set when commands run through the system client, so that the real network can be examined. */
  private readonly live: boolean
  /** Whether background overlay peer refresh is enabled on `listProfiles`. */
  private readonly backgroundOverlayEnabled: boolean
  private readonly reach: typeof reachSshServer
  private readonly overlayDiscovery: OverlayPeerDiscovery
  private readonly configCache = new SshConfigCache()
  private readonly changeListeners = new Set<(event: SshProfilesChangeEvent) => void>()
  private checking: Promise<{ readonly checked: number }> | undefined
  private opening: Promise<void> | undefined
  private loaded = false
  /** Secrets the person did not ask to store, by profile id, with the target each was typed for. */
  private readonly unsavedSecrets = new Map<string, { readonly target: string; readonly secret: string }>()
  private binding: Promise<void> | undefined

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
    this.live = options.probe === undefined && options.executor === undefined
    this.backgroundOverlayEnabled = this.live || options.overlayDiscovery !== undefined
    this.sessions = this.live ? options.sessions : undefined
    this.reach = options.reach ?? reachSshServer
    this.overlayDiscovery = options.overlayDiscovery ?? new OverlayPeerDiscovery()
    this.probeFn = options.probe ?? ((target, signal) => probeHost(target, signal, this.executor))
    const offOverlay = this.overlayDiscovery.onChanged(() => {
      this.emitChanged({ kind: 'overlay' })
    })
    ctx.effect(() => () => {
      offOverlay()
      this.overlayDiscovery.dispose()
      this.changeListeners.clear()
      return this.store.close()
    }, 'environment-ssh.profiles-store')
  }

  /**
   * Subscribe to in-memory SSH profile, config-host, health, connection, and overlay discovery changes.
   * @param listener - callback invoked after each state change.
   * @returns disposer removing `listener`.
   */
  onChanged(listener: (event: SshProfilesChangeEvent) => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  /**
   * Notify followers that an SSH alias's live connection state or setup progress changed.
   * @param alias - SSH alias whose link state changed.
   */
  notifyConnectionChanged(alias: string): void {
    this.emitChanged({ kind: 'connection', alias })
  }

  private emitChanged(event: SshProfilesChangeEvent): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(event)
      } catch (error: unknown) {
        this.ctx.logger.warn('environment-ssh: sshProfiles change listener failed', error)
      }
    }
    try {
      this.ctx.emit('ssh-profiles/changed', event)
    } catch (error: unknown) {
      this.ctx.logger.warn('environment-ssh: ssh-profiles/changed listener failed', error)
    }
  }

  /**
   * Ensure the durable profile store is hydrated and synced into {@link SshEnvironmentProvider}.
   * @returns resolution once stored profiles are loaded and registered.
   */
  ensureLoaded(): Promise<void> {
    // A store that could not be opened is opened again by the next call.
    this.opening ??= (async () => {
      await this.store.open()
      this.syncProfiles(this.store.list())
      this.loaded = true
    })().catch((error: unknown) => {
      this.opening = undefined
      throw error
    })
    return this.opening.then(() => this.bindSavedSecrets())
  }

  /**
   * Bind secrets that profiles saved without a target. An entry Orsus wrote and only one profile names is
   * moved to that profile's target; any other reference is removed from its profile, which asks again.
   */
  private bindSavedSecrets(): Promise<void> {
    this.binding ??= this.bindEach().finally(() => { this.binding = undefined })
    return this.binding
  }

  private async bindEach(): Promise<void> {
    const unbound = this.store.list().filter(profile =>
      profile.credentialRef !== undefined && !isSecretRefOf(profile.credentialRef, profile))
    const vault = this.ctx.get('credentials')
    if (unbound.length === 0 || vault === undefined) return
    const uses = new Map<string, number>()
    for (const { credentialRef: ref = '' } of this.store.list()) uses.set(ref, (uses.get(ref) ?? 0) + 1)
    for (const profile of unbound) {
      const { credentialRef: old = '', ...rest } = profile
      try {
        const value = isUnboundSecretRef(old) && uses.get(old) === 1 && isCredentialRefName(old)
          ? (await vault.resolve(credentialRef(old)))?.value : undefined
        const next = value === undefined || value === '' ? undefined : newSecretRef(profile)
        if (next !== undefined && value !== undefined) await vault.set(credentialRef(next), value)
        const saved = await this.store.put(next === undefined ? rest : { ...rest, credentialRef: next })
        await this.dropManagedSecret(old)
        this.syncProfileToProvider(saved)
      } catch (_vaultOrStoreFailed) {
        // The profile keeps its reference, which no connection is given; the next call tries again.
        this.ctx.logger.warn('environment-ssh: a saved SSH secret could not be bound to its host yet')
      }
    }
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
   * List all saved SSH profiles with credential-presence and live connection-state metadata.
   * Answers immediately from the last known overlay peer state and refreshes overlay discovery
   * in the background when stale, notifying followers when discovered peers change.
   * Never returns raw secret values.
   * @param signal - optional cancellation signal.
   * @returns sorted sanitized profile views.
   */
  @Remote
  async listProfiles(signal?: AbortSignal): Promise<readonly SshProfileView[]> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    if (this.backgroundOverlayEnabled && this.overlayDiscovery.isStale()) {
      void this.overlayDiscovery.refreshInBackground().catch(() => undefined)
    }
    const profiles = this.store.list()
    return Promise.all(profiles.map(profile => this.toView(profile)))
  }

  /**
   * Stream SSH profile, config-host, health, connection, and background overlay discovery updates.
   * @param signal - cancels the subscription.
   * @returns `ready` once subscribed, followed by `changed` frames whenever state updates.
   */
  @Remote({ mode: 'stream' })
  async *follow(signal: AbortSignal): AsyncIterable<SshProfilesFollowFrame> {
    signal.throwIfAborted()
    const queue: SshProfilesChangeEvent[] = []
    let wake: (() => void) | undefined
    const unsubscribe = this.onChanged((event) => {
      queue.push(event)
      wake?.()
    })
    const onAbort = (): void => {
      wake?.()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      yield { kind: 'ready' }
      while (!signal.aborted) {
        const next = queue.shift()
        if (next !== undefined) {
          yield { kind: 'changed', change: next }
          continue
        }
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
    }
  }

  /**
   * Discover online Tailscale and NetBird overlay peers not yet saved as SSH profiles or listed in `~/.ssh/config`.
   * @param options - set `force: true` to refresh cached overlay daemon queries.
   * @param signal - optional cancellation signal.
   * @returns deduplicated list of connectable overlay peer candidates.
   */
  @Remote
  async listOverlayCandidates(
    options?: { readonly force?: boolean },
    signal?: AbortSignal,
  ): Promise<readonly SshOverlayCandidate[]> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const peers = await this.overlayDiscovery.discover(options ?? {}, signal)
    const configHosts = await this.configEntries()
    return this.overlayDiscovery.candidatesNotIn(this.store.list(), configHosts, peers)
  }

  /**
   * Cancel a connection to a saved host that is still being opened, including a transfer of Node.js.
   * @param idOrAlias - profile id or OpenSSH alias.
   * @param signal - optional cancellation signal.
   * @returns whether a saved profile was named.
   */
  @Remote
  async cancelConnection(idOrAlias: string, signal?: AbortSignal): Promise<{ readonly cancelled: boolean }> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const alias = this.store.find(idOrAlias)?.alias ?? idOrAlias
    await this.provider?.cancelOpening(alias)
    return { cancelled: this.provider !== undefined }
  }

  /**
   * Create or update a durable SSH profile.
   * Any transient `secret` is stored exclusively in `ctx.credentials`, in an entry bound to the profile's
   * server, login and sign-in, and is never persisted to profile storage. Changing one of them needs the
   * secret again.
   * @param input - profile fields and optional transient `secret`.
   * @param signal - optional cancellation signal.
   * @returns the saved, sanitized profile view.
   */
  @Remote
  async upsertProfile(input: SshProfileUpsertInput, signal?: AbortSignal): Promise<SshProfileView> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    refuseSecretReference(input)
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
    const named = this.store.getByAlias(data.alias)
    // Adding a removed host again brings its entry back.
    const existing = data.id === undefined ? (named?.hidden === true ? named : undefined) : this.store.get(data.id)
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
    // An absent field keeps the saved value; `null` removes it.
    const identityFile = data.identityFile === undefined ? existing?.identityFile
      : data.identityFile === null ? undefined : keyPathOf(data.identityFile, this.homeDir)
    const proxyJump = data.proxyJump === undefined ? existing?.proxyJump : data.proxyJump ?? undefined
    const proxyCommand = data.proxyCommand === undefined ? existing?.proxyCommand : data.proxyCommand ?? undefined
    const remoteWorkdir = data.remoteWorkdir === undefined ? existing?.remoteWorkdir : data.remoteWorkdir ?? undefined
    const sameRoute = identityFile === existing?.identityFile
      && proxyJump === existing?.proxyJump
      && proxyCommand === existing?.proxyCommand
    if (existing === undefined && (data.source ?? 'manual') === 'manual') {
      this.refuseUnusableHost({ host: data.host, port: data.port ?? 22, username: data.username ?? '', proxyJump, identityFile })
    }
    const label = data.label ?? existing?.label
    const now = Date.now()
    const candidate: SshProfile = {
      id,
      ...(label === undefined || label === '' ? {} : { label }),
      ...(data.hidden === true || data.hidden === undefined && data.id !== undefined && existing?.hidden === true
        ? { hidden: true } : {}),
      alias: data.alias,
      host: data.host,
      port: data.port ?? existing?.port ?? 22,
      username: data.username ?? existing?.username ?? '',
      authMethod: data.authMethod ?? existing?.authMethod ?? (identityFile === undefined ? 'agent' : 'key'),
      ...(identityFile === undefined ? {} : { identityFile }),
      ...(proxyJump === undefined ? {} : { proxyJump }),
      ...(proxyCommand === undefined ? {} : { proxyCommand }),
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
      // A config host whose login a person changed here no longer follows the config file.
      source: data.source ?? (existing === undefined ? 'manual' : existing.source === 'ssh-config'
        && !(sameLogin && sameRoute) ? 'manual' : existing.source),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }

    const target = secretTargetOf(candidate)
    const sameTarget = existing !== undefined && target === secretTargetOf(existing)
    const typed = data.secret === '' ? undefined : data.secret
    const secret = typed ?? (sameTarget ? await this.movedSecret(existing, data.remember) : undefined)
    const unsaved = secret !== undefined && data.remember === false
    const keptUnsaved = secret === undefined && this.unsavedSecrets.get(id)?.target === target
    const keptRef = sameTarget && existing.credentialRef !== undefined
      && (isSecretRefOf(existing.credentialRef, existing) || isUnboundSecretRef(existing.credentialRef))
      ? existing.credentialRef : undefined
    const ref = secret === undefined ? keptRef
      : unsaved ? undefined
        : isSecretRefOf(keptRef, candidate) ? keptRef : newSecretRef(candidate)

    if (candidate.authMethod === 'password' && ref === undefined && !unsaved && !keptUnsaved) {
      const message = 'Enter the password for this SSH host and user before saving.'
      throw new RemoteError('ssh-profiles/invalid-input', message, { field: 'secret', message })
    }

    const validated = sshProfileSchema.safeParse(ref === undefined ? candidate : { ...candidate, credentialRef: ref })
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
    if (secret !== undefined && ref !== undefined) {
      if (credentials === undefined) {
        const message = 'Connect a credentials vault before saving SSH secrets.'
        throw new RemoteError('ssh-profiles/credentials-unavailable', message, { message })
      }
      await credentials.set(credentialRef(ref), secret)
    }
    let saved: SshProfile
    try {
      saved = await this.store.put(validated.data)
    } catch (error) {
      if (secret !== undefined) await this.dropManagedSecret(ref)
      throw error
    }
    const secretReplaced = secret !== undefined || this.unsavedSecrets.has(id) && !keptUnsaved
    if (unsaved) this.unsavedSecrets.set(id, { target, secret })
    else if (!keptUnsaved) this.unsavedSecrets.delete(id)
    if (existing !== undefined) {
      const staticAlias = this.provider?.hasStaticAlias(existing.alias)
      if (!staticAlias && existing.alias !== saved.alias) this.provider?.removeDynamicProfile(existing.alias)
      if (!sameLogin || secretReplaced || existing.alias !== saved.alias || existing.identityFile !== saved.identityFile
        || existing.proxyJump !== saved.proxyJump || existing.remoteWorkdir !== saved.remoteWorkdir
        || existing.credentialRef !== saved.credentialRef || existing.strictHostKeyChecking !== saved.strictHostKeyChecking
        || existing.forwardAgent !== saved.forwardAgent || existing.autoReconnect !== saved.autoReconnect
        || existing.keepaliveSeconds !== saved.keepaliveSeconds || existing.helperPath !== saved.helperPath
        || existing.helperHash !== saved.helperHash) {
        this.sessions?.drop(`${existing.id}\n`)
        if (!staticAlias) await this.provider?.forgetProfile(existing.alias, existing.id)
      }
      if (existing.credentialRef !== saved.credentialRef) await this.dropManagedSecret(existing.credentialRef)
    }
    this.syncProfileToProvider(saved)
    const view = await this.toView(saved)
    this.emitChanged({ kind: 'upserted', profileId: saved.id, alias: saved.alias })
    return view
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
    await this.removeEnvironments(existing.alias, signal, existing.id)
    const deleted = await this.store.delete(id)
    if (deleted) {
      this.unsavedSecrets.delete(id)
      if (!this.provider?.hasStaticAlias(existing.alias)) {
        this.provider?.removeDynamicProfile(existing.alias)
        await this.provider?.forgetProfile(existing.alias, existing.id)
      }
      this.sessions?.drop(`${id}\n`)
      await this.dropManagedSecret(existing.credentialRef)
      this.emitChanged({ kind: 'deleted', profileId: existing.id, alias: existing.alias })
    }
    return { deleted }
  }

  /**
   * Remove the computer records of a host that leaves the list, so that no list keeps showing it. Only a host
   * with a session turn actively running right now is refused; idle or failed records are detached and destroyed.
   * A host of the deployment configuration stays.
   */
  private async removeEnvironments(alias: string, signal?: AbortSignal, profileId?: string): Promise<void> {
    const environments = this.ctx.get('environments')
    if (environments === undefined || this.isStaticHost(alias)) return
    const records = environments.list({ provider: 'ssh' }).filter(record =>
      record.state !== 'destroyed'
      && (sshAliasOfImage(record.image) === alias
        || (record.owner.kind === 'ssh-profile'
          && (record.owner.id === alias || (profileId !== undefined && record.owner.id === profileId)))))
    const agents = this.ctx.get('agents')
    const bindings = this.ctx.get('environmentBindings')
    const recordIds = new Set(records.map(record => record.id))
    const idleBoundAgents: Agent[] = []
    for (const record of records) {
      if (record.state === 'failed') continue
      const activeLeases = environments.listLeases(record.id).filter(lease =>
        lease.state === 'active' && (lease.holder.kind === 'session' || lease.holder.kind === 'resident'))
      if (activeLeases.length === 0) continue
      if (agents === undefined) {
        const message = 'A conversation is using this server. Switch it to another computer, then remove the server.'
        throw new RemoteError('ssh-profiles/in-use', message, { alias })
      }
      for (const lease of activeLeases) {
        const agent = agents.get(lease.holder.id as Agent['id'])
        if (agent?.status === 'running') {
          const message = 'A conversation is using this server. Switch it to another computer, then remove the server.'
          throw new RemoteError('ssh-profiles/in-use', message, { alias })
        }
        if (agent !== undefined && bindings !== undefined && !idleBoundAgents.includes(agent)) {
          const current = bindings.current(agent)
          if (current !== undefined && recordIds.has(current.data.environmentId)) {
            idleBoundAgents.push(agent)
          }
        }
      }
    }
    for (const agent of idleBoundAgents) {
      const current = bindings?.current(agent)
      if (current !== undefined && recordIds.has(current.data.environmentId)) {
        await bindings?.rebind(agent, { mode: 'host' }, { source: 'command', residentId: current.residentId }, 'released')
      }
    }
    for (const record of records) {
      await environments.destroy(record.id, { kind: 'system', id: 'environment-ssh' }, { keepVolumes: false }, signal)
    }
  }

  /**
   * Whether a host is no longer in the list, so that records left by earlier connections are not shown.
   * @param alias - SSH alias.
   * @returns `false` until the saved hosts are loaded.
   */
  isRemovedHost(alias: string): boolean {
    if (!this.loaded || this.isStaticHost(alias)) return false
    const profile = this.store.getByAlias(alias)
    return profile === undefined || profile.hidden === true
  }

  /** The saved secret of a profile whose "Remember" changed without a new one, to move between memory and the vault. */
  private async movedSecret(profile: SshProfile, remember: boolean | undefined): Promise<string | undefined> {
    if (remember === true) return this.unsavedSecrets.get(profile.id)?.secret
    if (remember === false && isSecretRefOf(profile.credentialRef, profile)) return this.profileSecret(profile)?.()
    return undefined
  }

  private async dropManagedSecret(ref?: string): Promise<void> {
    if (ref === undefined || !isOwnedSecretRef(ref) || !isCredentialRefName(ref)) return
    if (this.store.list().some(profile => profile.credentialRef === ref)) return
    await this.ctx.get('credentials')?.unset(credentialRef(ref)).catch((_error: unknown) => {
      this.ctx.logger.warn('environment-ssh: could not remove an unused SSH credential from the vault')
    })
  }

  /** Refuse a code hosting service, and a second entry for a server that is already in the list. */
  private refuseUnusableHost(target: Parameters<typeof destinationOf>[0]): void {
    const { host } = target
    if (isCodeHost(host)) {
      throw new RemoteError('ssh-profiles/code-host', `${host} hosts code and gives no shell, so it cannot be a work device.`, { host })
    }
    const wanted = destinationOf(target)
    const same = this.store.list().find(profile => profile.hidden !== true && destinationOf(profile) === wanted)
    if (same !== undefined) {
      const name = same.label ?? same.alias
      throw new RemoteError('ssh-profiles/duplicate-host', `This server is already saved as "${name}".`, { name })
    }
  }

  /** The entry of a name or id, saving a host of the OpenSSH config file first. */
  private async entryOf(nameOrId: string, signal?: AbortSignal): Promise<SshProfile | undefined> {
    await this.ensureLoaded()
    const saved = this.store.find(nameOrId)
    if (saved !== undefined) return saved
    await this.importSshConfig({ alias: nameOrId }, signal)
    return this.store.getByAlias(nameOrId)
  }

  private async configEntries() {
    return (await this.configCache.read({ configPath: this.defaultSshConfigPath, homeDir: this.homeDir })).entries
  }

  /**
   * Whether the deployment configuration names this host.
   * @param alias - SSH alias.
   * @returns whether it is one of the static hosts.
   */
  isStaticHost(alias: string): boolean {
    return this.provider?.hasStaticAlias(alias) === true
  }

  /**
   * Whether a saved entry names a code hosting service, which gives no shell.
   * @param alias - SSH alias.
   * @returns whether the entry cannot be a work device.
   */
  isShelllessHost(alias: string): boolean {
    return isCodeHost(this.store.getByAlias(alias)?.host ?? alias)
  }

  /**
   * Remove a host from the list. Its connections close and a remembered password is deleted. A host that the
   * OpenSSH config file names is hidden and can be shown again; the file is never changed.
   * @param nameOrId - profile id, alias, or config host.
   * @param signal - optional cancellation signal.
   * @returns whether the host was hidden rather than deleted; `removed: false` when there was none.
   */
  @Remote
  async removeHost(nameOrId: string, signal?: AbortSignal): Promise<{ readonly removed: boolean; readonly hidden: boolean }> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const inConfig = async (alias: string): Promise<boolean> => (await this.configEntries()).some(entry => entry.alias === alias)
    const found = this.store.find(nameOrId)
    if (found === undefined && !await inConfig(nameOrId)) return { removed: false, hidden: false }
    if (found !== undefined && !await inConfig(found.alias)) {
      return { removed: (await this.deleteProfile(found.id, signal)).deleted, hidden: false }
    }
    const entry = found ?? await this.entryOf(nameOrId, signal)
    if (entry === undefined) return { removed: false, hidden: false }
    const { credentialRef: ref, ...kept } = entry
    await this.removeEnvironments(entry.alias, signal, entry.id)
    await this.store.put({ ...kept, hidden: true, updatedAt: Date.now() })
    this.unsavedSecrets.delete(entry.id)
    this.sessions?.drop(`${entry.id}\n`)
    if (!this.provider?.hasStaticAlias(entry.alias)) await this.provider?.forgetProfile(entry.alias, entry.id)
    await this.dropManagedSecret(ref)
    this.emitChanged({ kind: 'removed', profileId: entry.id, alias: entry.alias })
    return { removed: true, hidden: true }
  }

  /**
   * Show a hidden host in the list again.
   * @param nameOrId - profile id or alias.
   * @param signal - optional cancellation signal.
   * @returns whether a hidden entry was found.
   */
  @Remote
  async restoreHost(nameOrId: string, signal?: AbortSignal): Promise<{ readonly restored: boolean }> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const entry = this.store.find(nameOrId)
    if (entry?.hidden !== true) return { restored: false }
    const { hidden: _hidden, ...shown } = entry
    const saved = await this.store.put({ ...shown, updatedAt: Date.now() })
    this.syncProfileToProvider(saved)
    this.emitChanged({ kind: 'restored', profileId: saved.id, alias: saved.alias })
    return { restored: true }
  }

  /**
   * Give a host a name of the person's own, or take it away with an empty one. The host itself does not change.
   * @param nameOrId - profile id, alias, or config host.
   * @param label - new name.
   * @param signal - optional cancellation signal.
   * @returns whether the host was found.
   */
  @Remote
  async renameHost(nameOrId: string, label: string, signal?: AbortSignal): Promise<{ readonly renamed: boolean }> {
    signal?.throwIfAborted()
    const entry = await this.entryOf(nameOrId, signal)
    if (entry === undefined) return { renamed: false }
    const name = label.trim().slice(0, LABEL_LIMIT)
    const { label: _label, ...unnamed } = entry
    await this.store.put({ ...unnamed, ...(name === '' ? {} : { label: name }), updatedAt: Date.now() })
    this.emitChanged({ kind: 'renamed', profileId: entry.id, alias: entry.alias })
    return { renamed: true }
  }

  /**
   * Dial the saved hosts to show which answer, a few at a time. No sign-in is tried, so no password is used and
   * the server records no failed login. A host reached through another server is left as it is.
   * @param signal - optional cancellation signal.
   * @returns how many hosts were measured; calls made while a check runs share it.
   */
  @Remote
  checkHosts(signal?: AbortSignal): Promise<{ readonly checked: number }> {
    signal?.throwIfAborted()
    this.checking ??= this.checkEach().finally(() => { this.checking = undefined })
    return this.checking
  }

  private async checkEach(): Promise<{ readonly checked: number }> {
    await this.ensureLoaded()
    const due = this.store.list().filter(profile => profile.hidden !== true
      && profile.proxyJump === undefined
      && profile.proxyCommand === undefined
      && !isCodeHost(profile.host) && Date.now() - (profile.lastHealth?.checkedAt ?? 0) >= CHECK_FRESH_MS)
    let checked = 0
    const worker = async (): Promise<void> => {
      for (let profile = due.shift(); profile !== undefined; profile = due.shift()) {
        const connection = this.connectionOf(profile)
        const route = profile.source === 'ssh-config' ? await resolveSshRoute(connection)
          : { hostname: profile.host, port: profile.port, proxied: false }
        if (route === undefined || route.proxied) continue
        const reached = await this.reach(route.hostname, route.port)
        const { lastHealth } = profile
        await this.store.updateHealth(profile.id, {
          ok: reached.ok,
          latencyMs: reached.ok ? reached.roundTripMs : 0,
          checkedAt: Date.now(),
          ...(lastHealth?.remoteOs === undefined ? {} : { remoteOs: lastHealth.remoteOs }),
          ...(reached.ok ? {} : { problem: reached.problem }),
        }, profile)
        checked++
      }
    }
    await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, worker))
    if (checked > 0) this.emitChanged({ kind: 'health' })
    return { checked }
  }

  /**
   * Hosts of the configured OpenSSH config file, so a device list can offer them before they are saved.
   * @param signal - cancels the read.
   * @returns the alias of every concrete host that can be a work device and is not in the list already;
   *   empty when the file is missing.
   */
  @Remote
  async listConfigHosts(signal?: AbortSignal): Promise<readonly string[]> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const saved = this.store.list()
    const names = new Set(saved.map(profile => profile.alias))
    const destinations = new Set(saved.filter(profile => profile.hidden !== true).map(destinationOf))
    return (await this.configEntries())
      .filter(entry => !names.has(entry.alias) && !isCodeHost(entry.host)
        && !destinations.has(destinationOf({ ...entry, username: entry.username })))
      .map(entry => entry.alias)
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
    const read = await this.configCache.read({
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
        proxyCommand: entry.proxyCommand ?? null,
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

  /**
   * Secret of a request without a saved profile: the one it carries, or else the saved one of `secretOf`,
   * while the request names the server, login and sign-in that secret was stored for.
   */
  private adHocSecret(input: SshAdHocOptions, host: string): SshSecretResolver | undefined {
    const { secret, secretOf, authMethod } = input
    if (secret !== undefined && secret !== '') return () => Promise.resolve(secret)
    const saved = secretOf === undefined ? undefined : this.store.find(secretOf)
    if (saved !== undefined && authMethod !== undefined) {
      const identityFile = input.identityFile === undefined || input.identityFile === ''
        ? undefined : keyPathOf(input.identityFile, this.homeDir)
      const asked = secretTargetOf({
        id: saved.id,
        alias: saved.alias,
        host,
        port: input.port ?? 22,
        username: input.username ?? '',
        authMethod,
        identityFile,
        source: 'manual',
      })
      if (asked === secretTargetOf(saved)) return this.profileSecret(saved)
    }
    return askingResolver(authMethod)
  }

  /**
   * Secret of a saved profile: the unsaved one the person typed, else the vault's. The resolver gives nothing
   * once the profile names another target than the one the connection was built for.
   */
  private profileSecret(profile: SshProfile): SshSecretResolver | undefined {
    const target = secretTargetOf(profile)
    if (profile.credentialRef === undefined && this.unsavedSecrets.get(profile.id)?.target !== target) {
      return askingResolver(profile.authMethod)
    }
    return async () => {
      const typed = this.unsavedSecrets.get(profile.id)
      if (typed?.target === target) return typed.secret
      await this.bindSavedSecrets()
      const current = this.store.get(profile.id)
      const ref = current?.credentialRef
      if (current === undefined || ref === undefined || secretTargetOf(current) !== target
        || !isSecretRefOf(ref, current)) return undefined
      return (await this.ctx.get('credentials')?.resolve(credentialRef(ref)))?.value
    }
  }

  /** Connection fields of a request without a saved profile. */
  private adHocConnection(input: SshTestConnectionInput | SshBrowseDirectoriesInput, host: string) {
    const identityFile = input.identityFile === undefined || input.identityFile === ''
      ? undefined : keyPathOf(input.identityFile, this.homeDir)
    const { authMethod } = input
    return {
      host: host.trim(),
      port: input.port ?? 22,
      username: input.username !== undefined && input.username.length > 0 ? input.username : undefined,
      identityFile,
      ...(authMethod === 'password' || authMethod === 'key' ? { authentication: authMethod } : {}),
      proxyJump: input.proxyJump,
      knownHostsFile: this.knownHostsFile,
      strictHostKeyChecking: input.strictHostKeyChecking ?? 'yes',
      forwardAgent: input.forwardAgent,
      resolveSecret: this.adHocSecret(input, host.trim()),
      platform: this.platform,
    }
  }

  /** Connection options of a saved profile. */
  private connectionOf(profile: SshProfile) {
    return {
      ...sshTargetOf(profile, { knownHostsFile: this.knownHostsFile, sshConfigFile: this.defaultSshConfigPath }),
      strictHostKeyChecking: profile.strictHostKeyChecking,
      forwardAgent: profile.forwardAgent,
      keepaliveSeconds: profile.keepaliveSeconds,
      resolveSecret: this.profileSecret(profile),
      platform: this.platform,
      ...(this.sessions === undefined ? {} : { session: { pool: this.sessions, key: sshSessionKey(profile) } }),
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
  async testConnection(input: SshTestConnectionInput | string, signal?: AbortSignal): Promise<SshTestConnectionResult> {
    signal?.throwIfAborted()
    await this.ensureLoaded()
    const normalized: SshTestConnectionInput = typeof input === 'string' ? { profileId: input } : input
    refuseSecretReference(normalized)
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
        ...this.adHocConnection(normalized, normalized.host),
        keepaliveSeconds: normalized.keepaliveSeconds,
        helperPath: normalized.helperPath,
        timeoutMs: normalized.timeoutMs,
      }
    } else {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        'testConnection requires either profileId or host.',
        { field: 'host', message: 'profileId or host is required' },
      )
    }

    if (normalized.trustFingerprint !== undefined) {
      await readHostKey(target, normalized.trustFingerprint, signal, this.executor)
    }
    const probed = await this.probeFn(target, signal)
    const problem = this.live && !probed.ok ? await diagnoseSshRoute(target, probed.problem) : probed.problem
    const result = problem === undefined ? probed : { ...probed, problem }
    const hostKey = result.problem === 'unknown-host-key'
      ? await readHostKey(target, undefined, signal, this.executor) : undefined
    const error = result.ok ? result.error : await explainKeyFailure(target, result.problem, result.error)
    const health: SshProfileHealth = {
      ok: result.ok,
      latencyMs: result.latencyMs,
      checkedAt: result.checkedAt,
      ...(result.remoteOs === undefined ? {} : { remoteOs: result.remoteOs }),
      hasNode: result.hasNode,
      hasHelper: result.hasHelper,
      ...(error === undefined ? {} : { error }),
      ...(result.problem === undefined ? {} : { problem: result.problem }),
    }
    if (savedProfile !== undefined) {
      await this.store.updateHealth(savedProfile.id, health, savedProfile)
      this.emitChanged({ kind: 'health', profileId: savedProfile.id, alias: savedProfile.alias })
    }
    return hostKey === undefined ? health : { ...health, hostKey }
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
    refuseSecretReference(input)
    if (input.path !== undefined && /[\r\n\0]/u.test(input.path)) {
      throw new RemoteError(
        'ssh-profiles/invalid-input',
        'Remote path must not contain control characters.',
        { field: 'path', message: 'Remote path must not contain control characters' },
      )
    }

    let connection: SshConnectionOptions & { readonly session?: SshHostProbeTarget['session'] }
    if (input.profileId !== undefined && input.profileId.length > 0) {
      const savedProfile = this.requireProfile(input.profileId)
      connection = this.connectionOf(savedProfile)
    } else if (input.host !== undefined && input.host.trim().length > 0) {
      connection = this.adHocConnection(input, input.host)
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
        askpass = await createAskpassSession(connection.resolveSecret, { platform, connection })
      }
      // A saved host runs in its shared session, which limits the sign-in and then the silence of the command.
      const { session } = connection
      const run = session === undefined ? this.executor
        : session.pool.executor(session.key, this.executor, () => preferredAddressArgs({ ...connection, platform }))
      const args = buildSshArgs({
        ...connection,
        platform,
        useAskpass: askpass !== undefined,
        connectTimeoutSeconds: SSH_CONNECT_TIMEOUT_SECONDS,
        remoteCommand: buildBrowseDirectoriesCommand(input.path),
      })
      const output = await run(binary, [...askpass?.args ?? [], ...args], {
        timeoutMs: session === undefined ? SSH_SIGN_IN_MS + timeoutMs : timeoutMs, signal, ...askpass?.processOptions(),
      })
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
    return this.bindSessionToSshAtPath(agent, profileIdOrAlias, undefined, signal)
  }

  /**
   * Bind an active Session's Agent to an SSH profile together with its chosen remote `workspacePath` in a single step.
   * @param agent - target Session's Agent.
   * @param profileIdOrAlias - durable profile id or alias to bind.
   * @param workspacePath - optional absolute remote directory path inside the SSH host.
   * @param signal - optional cancellation signal.
   * @returns binding outcome (`'applied'` immediately when idle, or `'queued'` for the next turn boundary).
   */
  async bindSessionToSshAtPath(
    agent: Agent,
    profileIdOrAlias: string,
    workspacePath: string | undefined,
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
    const effectivePath = workspacePath !== undefined && workspacePath !== ''
      ? workspacePath
      : profile.remoteWorkdir
    const options = {
      source: 'command' as const,
      residentId: current?.residentId,
      owner: { kind: 'ssh-profile' as const, id: profile.id },
      ...(effectivePath === undefined ? {} : { workspacePath: effectivePath }),
    }
    const connecting = async <T>(operation: Promise<T>): Promise<T> => {
      try {
        return await operation
      } catch (error: unknown) {
        const failure = connectFailure(profile.alias, error)
        if (!this.live || !(failure instanceof RemoteError) || failure.code !== 'ssh-profiles/connect-failed') throw failure
        const details = failure.details as RemoteErrorDetailsMap['ssh-profiles/connect-failed']
        const problem = await diagnoseSshRoute(this.connectionOf(profile), details.problem)
        if (problem === undefined || problem === details.problem) throw failure
        throw new RemoteError('ssh-profiles/connect-failed', failure.message, { ...details, problem }, { cause: error })
      }
    }
    if (current === undefined && agent.status !== 'running') {
      const bound = await connecting(bindings.bind(agent, section, options))
      return {
        sessionId: agent.id,
        profileId: profile.id,
        alias: profile.alias,
        status: 'applied',
        environmentId: bound.data.environmentId,
      }
    }
    const outcome = await connecting(bindings.rebind(agent, section, options, 'command'))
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
    this.provider?.setDynamicProfile(profile, this.profileSecret(profile))
  }

  private async toView(profile: SshProfile): Promise<SshProfileView> {
    const { credentialRef: ref, ...shown } = profile
    const remembered = ref !== undefined && (isSecretRefOf(ref, profile) || isUnboundSecretRef(ref))
    let hasCredential = this.unsavedSecrets.get(profile.id)?.target === secretTargetOf(profile)
    if (!hasCredential && remembered && isCredentialRefName(ref)) {
      const credentials = this.ctx.get('credentials')
      if (credentials !== undefined) {
        const info = await credentials.describe(credentialRef(ref)).catch(() => undefined)
        hasCredential = info?.configured === true
      }
    }
    const connectionState = this.provider?.connectionStateOf(profile.alias) ?? 'disconnected'
    const setup = this.provider?.setupOf(profile.alias)
    const limit = this.provider?.limitOf(profile.alias)
    const overlay = this.overlayDiscovery.matchHost(profile.host, profile.proxyCommand)
    return {
      ...shown,
      hasCredential,
      remembered,
      connectionState,
      ...(setup === undefined ? {} : { setup }),
      ...(limit === undefined ? {} : { limit }),
      ...(overlay === undefined ? {} : { overlay }),
    }
  }
}

/**
 * A password or key sign-in with nothing saved still runs the askpass broker, so a question OpenSSH asks is
 * reported as such instead of failing as a silent refusal.
 */
function askingResolver(authMethod: SshProfile['authMethod'] | undefined): SshSecretResolver | undefined {
  return authMethod === 'password' || authMethod === 'key' ? () => Promise.resolve(undefined) : undefined
}

/** Put what the key file itself shows ahead of OpenSSH's words. */
async function explainKeyFailure(
  target: SshHostProbeTarget,
  problem: SshHostProbeResult['problem'],
  error: string | undefined,
): Promise<string | undefined> {
  if (target.identityFile === undefined || (problem !== 'auth' && problem !== 'key-file')) return error
  const fault = await keyFaultOf(target.identityFile)
  // U+001E marks a line of Orsus's own, which text from a server cannot begin with.
  return fault === undefined ? error : `\x1eorsus-ssh:key-${fault} ${target.identityFile}\n${error ?? ''}`
}

/** A connection the SSH client could not make, carried with its own words; any other failure passes through. */
function connectFailure(alias: string, error: unknown): unknown {
  if (!(error instanceof EnvironmentError) || error.code !== 'ENVIRONMENT_PROVIDER_UNAVAILABLE') return error
  let cause: Error = error
  while (cause.cause instanceof Error) cause = cause.cause
  const reason = cause.message.replace(/^SSH host "[^"]*" is unreachable: /u, '')
  return new RemoteError(
    'ssh-profiles/connect-failed',
    `Could not connect to SSH host "${alias}": ${reason}`,
    { alias, problem: classifySshFailure(reason), reason },
    { cause: error },
  )
}
