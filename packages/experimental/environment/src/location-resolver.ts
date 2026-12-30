/**
 * Bridges `ctx.environments` and optional `ctx.sshProfiles` to `ctx.workspaceLocationResolver`,
 * allowing Workspaces, directory pickers, file explorers, and terminals to operate on Host,
 * remote SSH hosts, and isolated Agent Computers uniformly with memory-kept target and directory listings.
 * @module @moonweaveai/orsus-experimental-environment/location-resolver
 */

import { homedir } from 'node:os'
import { posix, resolve as resolveHostPath, win32 } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { FileSystem, FsDirEntry } from '@moonweaveai/orsus-fs'
import type { RemoteHelperFileSystem } from '@moonweaveai/orsus-fs-remote-helper'
import { HarnessError } from '@moonweaveai/orsus-llm'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { untilAborted } from '@moonweaveai/orsus-timeout'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { asError } from '@moonweaveai/orsus-util-values'
import type {
  ListedWorkspaceLocationTarget,
  ResolvedWorkspaceLocation,
  WorkspaceLocation,
  WorkspaceLocationDirectoryEntry,
  WorkspaceLocationDirectoryListing,
  WorkspaceLocationListDirectoryOptions,
  WorkspaceLocationResolver,
  WorkspaceLocationTarget,
  WorkspaceLocationTargetConnection,
} from '@moonweaveai/orsus-workspace'
import z from '@moonweaveai/schemastery'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentService } from './host-types.ts'
import { EnvironmentId } from './ids.ts'
import { activeEnvironmentLocale, ENVIRONMENT_LOCALES } from './locales.ts'
import SandboxWorld from './sandbox-world.ts'
import type { EnvironmentRecord } from './types.ts'

const SSH_SENTINEL_DIGEST = `sha256:${'0'.repeat(64)}`
const SHELLLESS_GIT_HOST_PATTERN = /^(?:ssh\.)?(?:github\.com|gist\.github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)$/iu

/** Validated bounds and TTL settings of {@link EnvironmentLocationResolver}. */
export interface LocationResolverConfig {
  /** Idle milliseconds a resolved remote connection lease stays open before automatic release. */
  idleLeaseTtlMs: number
  /** Milliseconds a kept directory listing stays fresh before a memory hit triggers a background refresh. */
  directoryCacheTtlMs: number
  /** Maximum number of directories kept in the in-memory LRU cache across all locations. */
  maxCachedDirectories: number
  /** Maximum direct entries retained per cached directory listing. */
  maxDirectoryEntries: number
  /** Maximum direct child directories prepared in the background when listing an already-connected folder (`0` disables read-ahead). */
  readAheadChildDirectories: number
  /** Maximum concurrent background read-ahead requests per listing. */
  readAheadConcurrency: number
}

/** Input accepted when configuring {@link EnvironmentLocationResolver}; omitted fields take schema defaults. */
export type LocationResolverConfigInput = Partial<LocationResolverConfig>

/** Validated configuration schema for {@link EnvironmentLocationResolver}. */
export const LocationResolverConfig: z<LocationResolverConfigInput, LocationResolverConfig> = z.object({
  idleLeaseTtlMs: z.natural().min(0).default(60_000),
  directoryCacheTtlMs: z.natural().min(0).default(30_000),
  maxCachedDirectories: z.natural().min(1).default(512),
  maxDirectoryEntries: z.natural().min(1).default(2_000),
  readAheadChildDirectories: z.natural().min(0).default(8),
  readAheadConcurrency: z.natural().min(1).default(2),
})

function asAbortError(reason: unknown): Error {
  return asError(reason, 'Operation aborted')
}

async function awaitWithSignal<T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return await promise
  return await untilAborted(promise, signal, {
    aborted: asAbortError,
    failed: error => asError(error, 'Operation failed'),
  })
}

function isFullyQualifiedPath(path: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? win32.isAbsolute(path) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/u.test(path)
    : posix.isAbsolute(path)
}

function normalizePathForPlatform(path: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return resolveHostPath(path)
  const normalized = posix.normalize(path)
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function isNonDeviceSshTarget(
  alias: string,
  host: string | undefined,
  sshProfiles: SshProfilesLookup | undefined,
): boolean {
  if (sshProfiles?.isShelllessHost?.(alias) === true) return true
  if (SHELLLESS_GIT_HOST_PATTERN.test(alias)) return true
  if (host !== undefined && SHELLLESS_GIT_HOST_PATTERN.test(host)) return true
  return false
}

/** Duck-typed view of optional `ctx.sshProfiles` so `environment` stays free of a circular dependency on `environment-ssh`. */
interface SshProfileSummaryLike {
  readonly id: string
  readonly alias: string
  readonly host: string
  readonly label?: string | undefined
  readonly hidden?: boolean | undefined
  readonly remoteWorkdir?: string | undefined
  readonly connectionState?: string | undefined
  readonly lastHealth?: { readonly ok: boolean } | undefined
  readonly overlay?: WorkspaceLocationTarget['overlay']
}

interface SshProfilesLookup {
  listProfiles?(signal?: AbortSignal): Promise<readonly SshProfileSummaryLike[]>
  listConfigHosts?(signal?: AbortSignal): Promise<readonly string[]>
  isShelllessHost?(alias: string): boolean
  importSshConfig?(options?: { readonly alias?: string }, signal?: AbortSignal): Promise<unknown>
  getProfile?(idOrAlias: string): SshProfileSummaryLike | undefined
}

/** Duck-typed view of optional `ctx.residents` for friendly Agent Computer display names. */
interface ResidentsLookup {
  get?(id: string): {
    readonly name?: string | undefined
    readonly charter?: { readonly name?: string | undefined } | undefined
  } | undefined
}

function isSshProfilesLookup(value: unknown): value is SshProfilesLookup {
  return typeof value === 'object' && value !== null
}

function isResidentsLookup(value: unknown): value is ResidentsLookup {
  return typeof value === 'object' && value !== null
}

interface CachedLocationEntry {
  readonly fs: FileSystem
  readonly subprocess: SubprocessRuntime
  readonly platform: NodeJS.Platform
  readonly defaultRootPath: string
  readonly isActive: () => boolean
  readonly dispose: () => Promise<void>
  refCount: number
  idleTimer: ReturnType<typeof setTimeout> | undefined
}

interface SharedOpenFlight {
  join(signal?: AbortSignal): Promise<CachedLocationEntry>
}

interface CachedDirectoryRecord {
  readonly bucket: string
  readonly path: string
  readonly home: string
  readonly platform: NodeJS.Platform
  readonly entries: readonly WorkspaceLocationDirectoryEntry[]
  readonly truncated: boolean
  fetchedAt: number
  offline: boolean
  readAheadDone: boolean
}

/** The device answered that this folder cannot be listed, so a remembered listing of it is no longer true. */
function isFolderRefusal(error: unknown): boolean {
  return error instanceof HarnessError
    && (error.code === 'FS_NOT_FOUND' || error.code === 'FS_NOT_DIRECTORY' || error.code === 'FS_PERMISSION_DENIED')
}

/** A file system of a connected device lists a path in one request; the file system of this computer resolves it first. */
function listsInOneRequest(fs: FileSystem): fs is FileSystem & Pick<RemoteHelperFileSystem, 'listDirectoryPath'> {
  return 'listDirectoryPath' in fs
}

function makeCacheKey(bucket: string, path: string): string {
  return `${bucket}\0${path}`
}

/**
 * {@link WorkspaceLocationResolver} implementation backed by `ctx.environments` and optional `ctx.sshProfiles`.
 */
export class EnvironmentLocationResolver implements WorkspaceLocationResolver {
  private sequence = 0
  private readonly config: LocationResolverConfig
  private readonly cache = new Map<string, CachedLocationEntry>()
  private readonly inflight = new Map<string, SharedOpenFlight>()
  private readonly sshProvisionInflight = new Map<string, Promise<EnvironmentRecord>>()
  private readonly directoryCache = new Map<string, CachedDirectoryRecord>()
  private readonly directoryPathAliases = new Map<string, string>()
  private readonly directoryInflight = new Map<string, Promise<CachedDirectoryRecord>>()
  private readonly homeByBucket = new Map<string, string>()
  private readonly aliasToProfileId = new Map<string, string>()
  private readonly profileIdToAlias = new Map<string, string>()
  private readonly targetsListeners = new Set<() => void>()
  private readonly lifetime = new AbortController()
  private disposed = false

  /**
   * @param ctx - Host Cordis context carrying `fs`, optional `subprocess`, `remoteHelper`, and optional `sshProfiles`.
   * @param environments - live environment service.
   * @param config - optional validated cache/TTL/read-ahead bounds.
   * @param clock - clock stamping directory cache entries; defaults to `systemClock`.
   */
  constructor(
    private readonly ctx: Context,
    private readonly environments: EnvironmentService,
    config?: LocationResolverConfigInput,
    private readonly clock: Clock = systemClock,
  ) {
    this.config = LocationResolverConfig(config ?? {})
    const rootBus = ctx.root as Context & {
      on(name: string, listener: (payload: unknown) => void): () => void
    }
    const offLifecycle = ctx.on('environment/lifecycle', (event) => {
      if (event.kind === 'destroyed' || event.kind === 'restored') {
        this.clearBucket(`env:${event.environmentId}`)
        if (event.owner.kind === 'ssh-profile') {
          this.clearSshIdentity(event.owner.id, this.profileIdToAlias.get(event.owner.id))
        }
        const existing = this.cache.get(String(event.environmentId))
        if (existing !== undefined) {
          void this.evictCached(String(event.environmentId), existing)
        }
      }
      this.notifyTargetsChanged()
    })
    const offBound = ctx.on('environment/bound', () => { this.notifyTargetsChanged() })
    const offChanged = ctx.on('environment/changed', () => { this.notifyTargetsChanged() })
    const offSshProfiles = rootBus.on('ssh-profiles/changed', (raw) => {
      if (typeof raw === 'object' && raw !== null) {
        const payload = raw as { readonly kind?: unknown; readonly profileId?: unknown; readonly alias?: unknown }
        const kind = typeof payload.kind === 'string' ? payload.kind : ''
        const profileId = typeof payload.profileId === 'string' ? payload.profileId : undefined
        const alias = typeof payload.alias === 'string' ? payload.alias : undefined
        if (kind === 'upserted' || kind === 'deleted' || kind === 'removed' || kind === 'imported') {
          if (profileId !== undefined || alias !== undefined) {
            this.clearSshIdentity(profileId, alias)
            if (kind === 'deleted' || kind === 'removed' || kind === 'upserted') {
              this.evictSshEnvironmentCache(profileId, alias)
            }
          } else {
            this.clearAllSshBuckets()
          }
        }
      }
      this.notifyTargetsChanged()
    })
    ctx.effect(() => async () => {
      this.disposed = true
      this.lifetime.abort(new Error('Workspace location resolver is disposed.'))
      offLifecycle()
      offBound()
      offChanged()
      offSshProfiles()
      this.targetsListeners.clear()
      this.directoryCache.clear()
      this.directoryPathAliases.clear()
      this.directoryInflight.clear()
      this.homeByBucket.clear()
      const entries = [...this.cache.values()]
      this.cache.clear()
      this.inflight.clear()
      await Promise.allSettled(entries.map((entry) => {
        if (entry.idleTimer !== undefined) clearTimeout(entry.idleTimer)
        return entry.dispose()
      }))
    }, 'environment-location-resolver.cache')
  }

  /** @inheritdoc */
  onTargetsChanged(listener: () => void): () => void {
    this.targetsListeners.add(listener)
    return () => { this.targetsListeners.delete(listener) }
  }

  private notifyTargetsChanged(): void {
    if (this.disposed) return
    for (const listener of [...this.targetsListeners]) {
      try {
        listener()
      } catch (_listenerErr: unknown) {
        // Contain listener failures so all remaining subscribers still run.
      }
    }
  }

  /** @inheritdoc */
  async listTargets(signal?: AbortSignal): Promise<readonly ListedWorkspaceLocationTarget[]> {
    signal?.throwIfAborted()
    const targets: ListedWorkspaceLocationTarget[] = []
    const sshProfiles = this.sshProfiles()
    const [profiles, configHosts] = await Promise.all([
      sshProfiles?.listProfiles !== undefined
        ? sshProfiles.listProfiles(signal).catch(() => [] as readonly SshProfileSummaryLike[])
        : Promise.resolve([] as readonly SshProfileSummaryLike[]),
      sshProfiles?.listConfigHosts !== undefined
        ? sshProfiles.listConfigHosts(signal).catch(() => [] as readonly string[])
        : Promise.resolve([] as readonly string[]),
    ])
    signal?.throwIfAborted()
    const envRecords = this.environments.list()
    const sshRecordsByAlias = new Map<string, EnvironmentRecord[]>()
    for (const record of envRecords) {
      if (record.state === 'destroyed' || record.provider !== 'ssh') continue
      const match = /^ssh\/([^@]+)@/u.exec(record.image)
      const alias = match?.[1]
      if (alias !== undefined) {
        const list = sshRecordsByAlias.get(alias)
        if (list === undefined) sshRecordsByAlias.set(alias, [record])
        else list.push(record)
      }
    }

    const seenAliases = new Set<string>()
    for (const profile of profiles) {
      this.rememberSshAlias(profile.id, profile.alias)
      if (profile.hidden === true) continue
      if (isNonDeviceSshTarget(profile.alias, profile.host, sshProfiles)) {
        seenAliases.add(profile.alias)
        continue
      }
      seenAliases.add(profile.alias)
      const matchingRecords = sshRecordsByAlias.get(profile.alias) ?? []
      const bucket = `ssh:${profile.id}`
      const defaultPath = profile.remoteWorkdir ?? this.homeByBucket.get(bucket)
      const connection = this.sshTargetConnection(profile, matchingRecords)
      targets.push({
        location: { kind: 'ssh', profileId: profile.id, hostLabel: profile.label ?? profile.alias },
        label: profile.label ?? profile.alias,
        description: profile.host,
        ...(defaultPath === undefined ? {} : { defaultPath }),
        connection,
        ...(profile.overlay?.online !== undefined
          ? { online: profile.overlay.online }
          : profile.lastHealth !== undefined
            ? { online: profile.lastHealth.ok }
            : connection === 'ready'
              ? { online: true }
              : {}),
        ...(profile.overlay === undefined ? {} : { overlay: profile.overlay }),
      })
    }

    for (const alias of configHosts) {
      if (seenAliases.has(alias)) continue
      seenAliases.add(alias)
      const profile = sshProfiles?.getProfile?.(alias)
      if (profile !== undefined) this.rememberSshAlias(profile.id, profile.alias)
      if (isNonDeviceSshTarget(alias, profile?.host, sshProfiles)) continue
      const matchingRecords = sshRecordsByAlias.get(alias) ?? []
      const bucket = `ssh:${profile?.id ?? alias}`
      const defaultPath = profile?.remoteWorkdir ?? this.homeByBucket.get(bucket)
      const connection = this.sshTargetConnection(profile, matchingRecords)
      targets.push({
        location: { kind: 'ssh', profileId: alias, hostLabel: alias },
        label: alias,
        description: '~/.ssh/config',
        ...(defaultPath === undefined ? {} : { defaultPath }),
        connection,
      })
    }

    const residents = this.residents()
    for (const record of envRecords) {
      if (record.state === 'destroyed' || record.provider === 'host' || record.provider === 'ssh') continue
      const resident = record.owner.kind === 'resident' ? residents?.get?.(record.owner.id) : undefined
      const ownerName = resident?.name?.trim() || resident?.charter?.name?.trim()
      const label = ownerName !== undefined && ownerName !== ''
        ? this.formatOwnerComputerLabel(ownerName)
        : `${record.provider} (${record.id})`
      const bucket = `env:${record.id}`
      const defaultPath = this.homeByBucket.get(bucket) ?? (record.workspacePath || '/workspace')
      const connection = this.environmentTargetConnection(record)
      targets.push({
        location: { kind: 'environment', environmentId: record.id, label },
        label,
        description: `${record.provider} · ${record.state}`,
        online: record.state === 'running',
        defaultPath,
        connection,
      })
    }
    return targets
  }

  /** @inheritdoc */
  peekDirectory(location: WorkspaceLocation, path?: string): WorkspaceLocationDirectoryListing | undefined {
    const bucket = this.bucketOf(location)
    const record = this.findCachedDirectory(location, bucket, path, false)
    if (record === undefined) return undefined
    const stale = record.offline || this.clock.now().getTime() - record.fetchedAt >= this.config.directoryCacheTtlMs
    return this.toDirectoryListing(record, stale)
  }

  /** @inheritdoc */
  listDirectory(
    location: WorkspaceLocation,
    path?: string,
    options?: WorkspaceLocationListDirectoryOptions,
  ): Promise<WorkspaceLocationDirectoryListing> {
    if (options?.signal?.aborted === true) {
      return Promise.reject(asAbortError(options.signal.reason))
    }
    if (this.disposed) {
      return Promise.reject(new EnvironmentError('Workspace location resolver is disposed.', 'ENVIRONMENT_INVALID_STATE'))
    }
    const platformHint = this.platformHintOf(location)
    if (path !== undefined && !isFullyQualifiedPath(path, platformHint)) {
      return Promise.reject(new EnvironmentError(`cannot list "${path}": not a fully qualified path`, 'ENVIRONMENT_INPUT_INVALID'))
    }

    const bucket = this.bucketOf(location)
    if (options?.fresh !== true) {
      const hit = this.findCachedDirectory(location, bucket, path, true)
      if (hit !== undefined) {
        const stale = hit.offline || this.clock.now().getTime() - hit.fetchedAt >= this.config.directoryCacheTtlMs
        if (stale) {
          void this.refreshDirectory(location, bucket, hit.path, false).catch(() => undefined)
        } else if (!hit.readAheadDone && this.isConnectionUp(location)) {
          hit.readAheadDone = true
          this.scheduleReadAhead(location, hit)
        }
        return Promise.resolve(this.toDirectoryListing(hit, stale))
      }
    }

    return this.loadFreshDirectory(location, bucket, path, options?.signal)
  }

  private async loadFreshDirectory(
    location: WorkspaceLocation,
    bucket: string,
    path: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<WorkspaceLocationDirectoryListing> {
    const normalizedPath = path === undefined ? undefined : normalizePathForPlatform(path, this.platformHintOf(location))
    const prior = this.findCachedDirectory(location, bucket, normalizedPath, false)
    try {
      const refreshed = await awaitWithSignal(this.refreshDirectory(location, bucket, normalizedPath, true), signal)
      return this.toDirectoryListing(refreshed, false)
    } catch (error: unknown) {
      if (signal?.aborted === true) throw asAbortError(signal.reason)
      if (isFolderRefusal(error)) throw error
      const fallback = prior ?? this.findCachedDirectory(location, bucket, normalizedPath, false)
      if (fallback !== undefined) {
        fallback.offline = true
        return this.toDirectoryListing(fallback, true)
      }
      throw error
    }
  }

  private refreshDirectory(
    location: WorkspaceLocation,
    bucket: string,
    normalizedPath: string | undefined,
    allowReadAhead: boolean,
  ): Promise<CachedDirectoryRecord> {
    const flightKey = makeCacheKey(bucket, normalizedPath ?? '@default')
    const existing = this.directoryInflight.get(flightKey)
    if (existing !== undefined) return existing

    const task = this.fetchAndStoreDirectory(location, bucket, normalizedPath, allowReadAhead)
      .catch((error: unknown) => {
        const prior = this.findCachedDirectory(location, bucket, normalizedPath, false)
        if (prior !== undefined) {
          if (isFolderRefusal(error)) this.directoryCache.delete(makeCacheKey(bucket, prior.path))
          else prior.offline = true
        }
        throw error
      })
      .finally(() => {
        if (this.directoryInflight.get(flightKey) === task) {
          this.directoryInflight.delete(flightKey)
        }
      })
    this.directoryInflight.set(flightKey, task)
    return task
  }

  private async fetchAndStoreDirectory(
    location: WorkspaceLocation,
    bucket: string,
    normalizedPath: string | undefined,
    allowReadAhead: boolean,
  ): Promise<CachedDirectoryRecord> {
    const resolved = await this.resolve(location, this.lifetime.signal)
    try {
      const platform = resolved.platform
      const home = normalizePathForPlatform(resolved.defaultRootPath, platform)
      const requested = normalizedPath ?? home
      if (!isFullyQualifiedPath(requested, platform)) {
        throw new EnvironmentError(`cannot list "${requested}": not a fully qualified path`, 'ENVIRONMENT_INPUT_INVALID')
      }

      let listedPath: string
      let rawEntries: FsDirEntry[]
      if (location.kind !== 'host' && listsInOneRequest(resolved.fs)) {
        // Single RPC round trip (`fs.list`) returning names, kinds, sizes, and version/mtime tokens together.
        listedPath = normalizePathForPlatform(requested, platform)
        rawEntries = await resolved.fs.listDirectoryPath(listedPath, this.lifetime.signal)
      } else {
        const fsTarget = await resolved.fs.resolve(requested, { signal: this.lifetime.signal })
        listedPath = normalizePathForPlatform(resolved.fs.processPath(fsTarget), platform)
        rawEntries = await resolved.fs.listDir(fsTarget, this.lifetime.signal)
      }

      const sorted = [...rawEntries].sort((left, right) => left.name.localeCompare(right.name))
      const truncated = sorted.length > this.config.maxDirectoryEntries
      const pathApi = platform === 'win32' ? win32 : posix
      const entries: WorkspaceLocationDirectoryEntry[] = sorted
        .slice(0, this.config.maxDirectoryEntries)
        .map((child) => {
          return {
            name: child.name,
            type: child.type,
            path: pathApi.join(listedPath, child.name),
            ...(child.size === undefined ? {} : { size: child.size }),
            ...(child.version === undefined ? {} : { version: String(child.version) }),
          }
        })

      const fetchedAt = this.clock.now().getTime()
      const record: CachedDirectoryRecord = {
        bucket,
        path: listedPath,
        home,
        platform,
        entries,
        truncated,
        fetchedAt,
        offline: false,
        readAheadDone: false,
      }
      if (!this.disposed) {
        this.homeByBucket.set(bucket, home)
        this.storeLru(makeCacheKey(bucket, listedPath), record)
        if (normalizedPath !== undefined && normalizedPath !== listedPath) {
          this.directoryPathAliases.set(makeCacheKey(bucket, normalizedPath), listedPath)
        }
        if (allowReadAhead && this.config.readAheadChildDirectories > 0 && this.isConnectionUp(location)) {
          record.readAheadDone = true
          this.scheduleReadAhead(location, record)
        }
      }
      return record
    } finally {
      await resolved.release?.().catch(() => undefined)
    }
  }

  private scheduleReadAhead(location: WorkspaceLocation, parent: CachedDirectoryRecord): void {
    if (this.disposed || this.config.readAheadChildDirectories <= 0) return
    const childDirs = parent.entries
      .filter(entry => entry.type === 'directory' && !entry.name.startsWith('.'))
      .concat(parent.entries.filter(entry => entry.type === 'directory' && entry.name.startsWith('.')))
      .slice(0, this.config.readAheadChildDirectories)
      .filter((entry) => {
        const key = makeCacheKey(parent.bucket, entry.path)
        const existing = this.directoryCache.get(key)
        if (existing !== undefined && !existing.offline
          && this.clock.now().getTime() - existing.fetchedAt < this.config.directoryCacheTtlMs) {
          return false
        }
        return !this.directoryInflight.has(key)
      })
    if (childDirs.length === 0) return

    queueMicrotask(() => {
      if (this.disposed || !this.isConnectionUp(location)) return
      const queue = [...childDirs]
      const concurrency = Math.min(this.config.readAheadConcurrency, queue.length)
      const worker = async (): Promise<void> => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          if (this.disposed || !this.isConnectionUp(location)) return
          await this.refreshDirectory(location, parent.bucket, next.path, false).catch(() => undefined)
        }
      }
      for (let idx = 0; idx < concurrency; idx++) {
        void worker()
      }
    })
  }

  /** @inheritdoc */
  invalidateDirectory(location: WorkspaceLocation, paths?: readonly string[]): void {
    const bucket = this.bucketOf(location)
    if (paths === undefined) {
      this.clearBucket(bucket)
      return
    }
    const platform = this.platformHintOf(location)
    const pathApi = platform === 'win32' ? win32 : posix
    const sep = platform === 'win32' ? '\\' : '/'
    const targetsToClear = new Set<string>()
    for (const rawPath of paths) {
      if (!isFullyQualifiedPath(rawPath, platform)) continue
      const norm = normalizePathForPlatform(rawPath, platform)
      let cursor = norm
      for (;;) {
        targetsToClear.add(cursor)
        const parent = pathApi.dirname(cursor)
        if (parent === cursor) break
        cursor = parent
      }
      // Also clear cached descendants of a renamed or deleted directory.
      const prefix = norm.endsWith(sep) ? norm : `${norm}${sep}`
      for (const record of this.directoryCache.values()) {
        if (record.bucket === bucket && record.path.startsWith(prefix)) {
          targetsToClear.add(record.path)
        }
      }
    }
    for (const targetPath of targetsToClear) {
      const key = makeCacheKey(bucket, targetPath)
      const aliased = this.directoryPathAliases.get(key)
      this.directoryPathAliases.delete(key)
      this.directoryCache.delete(key)
      if (aliased !== undefined) {
        this.directoryCache.delete(makeCacheKey(bucket, aliased))
      }
    }
    for (const [aliasKey, destPath] of this.directoryPathAliases) {
      if (aliasKey.startsWith(`${bucket}\0`) && targetsToClear.has(destPath)) {
        this.directoryPathAliases.delete(aliasKey)
      }
    }
  }

  private findCachedDirectory(
    location: WorkspaceLocation,
    bucket: string,
    path: string | undefined,
    touch: boolean,
  ): CachedDirectoryRecord | undefined {
    const platform = this.platformHintOf(location)
    const candidatePath = path !== undefined
      ? normalizePathForPlatform(path, platform)
      : (this.homeByBucket.get(bucket) ?? this.defaultPathFromMetadata(location, platform))
    if (candidatePath === undefined) return undefined
    const directKey = makeCacheKey(bucket, candidatePath)
    const aliasedPath = this.directoryPathAliases.get(directKey)
    const resolvedKey = aliasedPath !== undefined
      ? makeCacheKey(bucket, aliasedPath)
      : directKey
    const found = this.directoryCache.get(resolvedKey)
    if (found === undefined) return undefined
    if (touch) {
      this.directoryCache.delete(resolvedKey)
      this.directoryCache.set(resolvedKey, found)
    }
    return found
  }

  private storeLru(key: string, record: CachedDirectoryRecord): void {
    if (this.directoryCache.has(key)) {
      this.directoryCache.delete(key)
    }
    this.directoryCache.set(key, record)
    while (this.directoryCache.size > this.config.maxCachedDirectories) {
      const oldestKey = this.directoryCache.keys().next().value
      if (oldestKey === undefined) break
      this.directoryCache.delete(oldestKey)
    }
  }

  private toDirectoryListing(record: CachedDirectoryRecord, stale: boolean): WorkspaceLocationDirectoryListing {
    return {
      path: record.path,
      home: record.home,
      platform: record.platform,
      entries: record.entries,
      truncated: record.truncated,
      stale,
      fetchedAt: record.fetchedAt,
      ...(record.offline ? { offline: true } : {}),
    }
  }

  private clearBucket(bucket: string): void {
    const prefix = `${bucket}\0`
    for (const key of [...this.directoryCache.keys()]) {
      if (key.startsWith(prefix)) this.directoryCache.delete(key)
    }
    for (const key of [...this.directoryPathAliases.keys()]) {
      if (key.startsWith(prefix)) this.directoryPathAliases.delete(key)
    }
    for (const key of [...this.directoryInflight.keys()]) {
      if (key.startsWith(prefix)) this.directoryInflight.delete(key)
    }
    this.homeByBucket.delete(bucket)
  }

  private clearSshIdentity(profileId: string | undefined, alias: string | undefined): void {
    const resolvedAlias = alias ?? (profileId === undefined ? undefined : this.profileIdToAlias.get(profileId))
    const resolvedId = profileId ?? (alias === undefined ? undefined : this.aliasToProfileId.get(alias))
    if (resolvedId !== undefined) this.clearBucket(`ssh:${resolvedId}`)
    if (resolvedAlias !== undefined) this.clearBucket(`ssh:${resolvedAlias}`)
  }

  private clearAllSshBuckets(): void {
    for (const key of [...this.directoryCache.keys()]) {
      if (key.startsWith('ssh:')) this.directoryCache.delete(key)
    }
    for (const key of [...this.directoryPathAliases.keys()]) {
      if (key.startsWith('ssh:')) this.directoryPathAliases.delete(key)
    }
    for (const key of [...this.homeByBucket.keys()]) {
      if (key.startsWith('ssh:')) this.homeByBucket.delete(key)
    }
  }

  private evictSshEnvironmentCache(profileId: string | undefined, alias: string | undefined): void {
    const resolvedAlias = alias ?? (profileId === undefined ? undefined : this.profileIdToAlias.get(profileId))
    for (const record of this.environments.list({ provider: 'ssh' })) {
      const matchesOwner = record.owner.kind === 'ssh-profile'
        && ((profileId !== undefined && record.owner.id === profileId)
          || (resolvedAlias !== undefined && record.owner.id === resolvedAlias))
      const matchesImage = resolvedAlias !== undefined && record.image === `ssh/${resolvedAlias}@${SSH_SENTINEL_DIGEST}`
      if (matchesOwner || matchesImage) {
        const key = String(record.id)
        const cached = this.cache.get(key)
        if (cached !== undefined) void this.evictCached(key, cached)
      }
    }
  }

  private rememberSshAlias(profileId: string, alias: string): void {
    this.aliasToProfileId.set(alias, profileId)
    this.profileIdToAlias.set(profileId, alias)
  }

  private bucketOf(location: WorkspaceLocation): string {
    if (location.kind === 'host') return 'host'
    if (location.kind === 'environment') return `env:${location.environmentId}`
    const profile = this.sshProfiles()?.getProfile?.(location.profileId)
    if (profile !== undefined) {
      this.rememberSshAlias(profile.id, profile.alias)
      return `ssh:${profile.id}`
    }
    const mappedId = this.aliasToProfileId.get(location.profileId)
    return `ssh:${mappedId ?? location.profileId}`
  }

  private platformHintOf(location: WorkspaceLocation): NodeJS.Platform {
    if (location.kind === 'host') return process.platform
    if (location.kind === 'environment') {
      return this.cache.get(location.environmentId)?.platform ?? 'linux'
    }
    const envId = this.findExistingSshEnvironmentId(location.profileId)
    if (envId !== undefined) {
      const cached = this.cache.get(String(envId))
      if (cached !== undefined) return cached.platform
    }
    return 'linux'
  }

  private defaultPathFromMetadata(location: WorkspaceLocation, platform: NodeJS.Platform): string | undefined {
    if (location.kind === 'host') return normalizePathForPlatform(homedir(), platform)
    if (location.kind === 'environment') {
      const cached = this.cache.get(location.environmentId)
      if (cached !== undefined) return normalizePathForPlatform(cached.defaultRootPath, platform)
      const record = this.environments.list().find(item => item.id === location.environmentId && item.state !== 'destroyed')
      return record?.workspacePath !== undefined ? normalizePathForPlatform(record.workspacePath, platform) : undefined
    }
    const profile = this.sshProfiles()?.getProfile?.(location.profileId)
    if (profile?.remoteWorkdir !== undefined) return normalizePathForPlatform(profile.remoteWorkdir, platform)
    const envId = this.findExistingSshEnvironmentId(location.profileId)
    if (envId !== undefined) {
      const cached = this.cache.get(String(envId))
      if (cached !== undefined) return normalizePathForPlatform(cached.defaultRootPath, platform)
    }
    return undefined
  }

  private findExistingSshEnvironmentId(profileIdOrAlias: string): EnvironmentId | undefined {
    const profile = this.sshProfiles()?.getProfile?.(profileIdOrAlias)
    const alias = profile?.alias ?? this.profileIdToAlias.get(profileIdOrAlias) ?? profileIdOrAlias
    const image = `ssh/${alias}@${SSH_SENTINEL_DIGEST}`
    return this.environments.list({ provider: 'ssh' }).find(
      record => record.state !== 'destroyed' && record.image === image,
    )?.id
  }

  private isConnectionUp(location: WorkspaceLocation): boolean {
    if (location.kind === 'host') return this.ctx.get('fs') !== undefined
    if (location.kind === 'environment') {
      const cached = this.cache.get(location.environmentId)
      return cached !== undefined && cached.isActive()
    }
    const envId = this.findExistingSshEnvironmentId(location.profileId)
    if (envId === undefined) return false
    const cached = this.cache.get(String(envId))
    return cached !== undefined && cached.isActive()
  }

  private sshTargetConnection(
    profile: { readonly connectionState?: string | undefined; readonly lastHealth?: { readonly ok: boolean } | undefined } | undefined,
    records: readonly EnvironmentRecord[],
  ): WorkspaceLocationTargetConnection {
    if (profile?.connectionState === 'connected') return 'ready'
    if (profile?.connectionState === 'connecting' || profile?.connectionState === 'reconnecting') return 'connecting'
    if (records.some((record) => {
      const cached = this.cache.get(String(record.id))
      return (cached !== undefined && cached.isActive()) || (profile?.connectionState === undefined && record.state === 'running')
    })) {
      return 'ready'
    }
    if (records.some(record => this.inflight.has(String(record.id)) || record.state === 'provisioning')) {
      return 'connecting'
    }
    if (records.some(record => record.state === 'failed') || profile?.lastHealth?.ok === false) {
      return 'failed'
    }
    if (profile?.lastHealth?.ok === true) return 'ready'
    return 'unknown'
  }

  private environmentTargetConnection(record: EnvironmentRecord): WorkspaceLocationTargetConnection {
    const key = String(record.id)
    const cached = this.cache.get(key)
    if ((cached !== undefined && cached.isActive()) || record.state === 'running') return 'ready'
    if (this.inflight.has(key) || record.state === 'provisioning') return 'connecting'
    if (record.state === 'failed') return 'failed'
    return 'unknown'
  }

  private formatOwnerComputerLabel(ownerName: string): string {
    return ENVIRONMENT_LOCALES[activeEnvironmentLocale(this.ctx)].ownerComputer(ownerName)
  }

  /** @inheritdoc */
  async resolve(location: WorkspaceLocation, signal?: AbortSignal): Promise<ResolvedWorkspaceLocation> {
    signal?.throwIfAborted()
    if (location.kind === 'host') {
      const fs = this.ctx.get('fs')
      if (fs === undefined) {
        throw new EnvironmentError('Host filesystem service is not mounted.', 'ENVIRONMENT_INVALID_STATE')
      }
      return {
        fs,
        subprocess: this.ctx.get('subprocess'),
        platform: process.platform,
        defaultRootPath: homedir(),
      }
    }

    if (location.kind === 'environment') {
      return this.resolveEnvironment(EnvironmentId(location.environmentId), undefined, signal)
    }

    const sshProfiles = this.sshProfiles()
    let profile = sshProfiles?.getProfile?.(location.profileId)
    if (profile === undefined && sshProfiles?.importSshConfig !== undefined) {
      await sshProfiles.importSshConfig({ alias: location.profileId }, signal).catch(() => undefined)
      profile = sshProfiles.getProfile?.(location.profileId)
    }
    if (profile !== undefined) this.rememberSshAlias(profile.id, profile.alias)
    const alias = profile?.alias ?? location.profileId
    const image = `ssh/${alias}@${SSH_SENTINEL_DIGEST}`
    const owner = { kind: 'ssh-profile' as const, id: profile?.id ?? alias }
    const record = await this.ensureSshRecord(image, owner, signal)
    return this.resolveEnvironment(record.id, profile?.remoteWorkdir, signal)
  }

  private async ensureSshRecord(
    image: string,
    owner: { readonly kind: 'ssh-profile'; readonly id: string },
    signal?: AbortSignal,
  ): Promise<EnvironmentRecord> {
    const existing = this.environments.list({ provider: 'ssh' }).find(
      record => record.state !== 'destroyed' && record.image === image,
    )
    if (existing !== undefined) return existing
    let pending = this.sshProvisionInflight.get(image)
    if (pending === undefined) {
      pending = (async () => {
        const spec = await this.environments.resolve(
          { provider: 'ssh', image, network: { posture: 'disabled' } },
          this.lifetime.signal,
        )
        const rechecked = this.environments.list({ provider: 'ssh' }).find(
          record => record.state !== 'destroyed' && record.image === image,
        )
        if (rechecked !== undefined) return rechecked
        return await this.environments.provision(
          spec,
          owner,
          { kind: 'system', id: 'workspace-location-resolver' },
          this.lifetime.signal,
        )
      })().finally(() => {
        if (this.sshProvisionInflight.get(image) === pending) {
          this.sshProvisionInflight.delete(image)
        }
      })
      this.sshProvisionInflight.set(image, pending)
    }
    return await awaitWithSignal(pending, signal)
  }

  private async resolveEnvironment(
    environmentId: EnvironmentId,
    defaultRootOverride: string | undefined,
    signal?: AbortSignal,
  ): Promise<ResolvedWorkspaceLocation> {
    if (this.disposed) {
      throw new EnvironmentError('Workspace location resolver is disposed.', 'ENVIRONMENT_INVALID_STATE')
    }
    const cacheKey = String(environmentId)
    const cached = this.cache.get(cacheKey)
    if (cached !== undefined) {
      if (cached.isActive()) {
        return this.checkoutCached(cacheKey, cached, defaultRootOverride)
      }
      await this.evictCached(cacheKey, cached)
    }
    const existingFlight = this.inflight.get(cacheKey)
    if (existingFlight !== undefined) {
      const entry = await existingFlight.join(signal)
      return this.checkoutCached(cacheKey, entry, defaultRootOverride)
    }
    const flight = this.createSharedOpenFlight(environmentId, cacheKey)
    this.inflight.set(cacheKey, flight)
    const entry = await flight.join(signal)
    return this.checkoutCached(cacheKey, entry, defaultRootOverride)
  }

  private createSharedOpenFlight(environmentId: EnvironmentId, cacheKey: string): SharedOpenFlight {
    const flightController = new AbortController()
    const openSignal = AbortSignal.any([this.lifetime.signal, flightController.signal])
    let waiters = 0
    let settled = false
    const flightRef: SharedOpenFlight = {
      join: (callerSignal?: AbortSignal): Promise<CachedLocationEntry> => {
        if (callerSignal?.aborted === true) {
          const reason = asAbortError(callerSignal.reason)
          if (waiters === 0 && !settled) {
            flightController.abort(reason)
            return task.then(
              () => Promise.reject(reason),
              () => Promise.reject(reason),
            )
          }
          return Promise.reject(reason)
        }
        waiters += 1
        return new Promise<CachedLocationEntry>((resolve, reject) => {
          let finished = false
          const onCallerAbort = (): void => {
            if (finished) return
            finished = true
            waiters = Math.max(0, waiters - 1)
            const reason = asAbortError(callerSignal?.reason)
            if (waiters === 0 && !settled) {
              flightController.abort(reason)
              void task.then(() => { reject(reason) }, () => { reject(reason) })
              return
            }
            reject(reason)
          }
          callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
          task.then(
            (entry) => {
              if (finished) return
              finished = true
              callerSignal?.removeEventListener('abort', onCallerAbort)
              waiters = Math.max(0, waiters - 1)
              resolve(entry)
            },
            (error: unknown) => {
              if (finished) return
              finished = true
              callerSignal?.removeEventListener('abort', onCallerAbort)
              waiters = Math.max(0, waiters - 1)
              reject(asError(error, 'Operation failed'))
            },
          )
        })
      },
    }
    const task = this.openCachedEnvironment(environmentId, cacheKey, openSignal).finally(() => {
      settled = true
      if (this.inflight.get(cacheKey) === flightRef) {
        this.inflight.delete(cacheKey)
      }
    })
    // Prevent unhandled rejection when all waiters aborted and awaited cleanup via their own promise.
    void task.catch(() => undefined)
    return flightRef
  }

  private checkoutCached(
    cacheKey: string,
    entry: CachedLocationEntry,
    defaultRootOverride: string | undefined,
  ): ResolvedWorkspaceLocation {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    entry.refCount += 1
    let released = false
    return {
      fs: entry.fs,
      subprocess: entry.subprocess,
      platform: entry.platform,
      defaultRootPath: defaultRootOverride ?? entry.defaultRootPath,
      release: async () => {
        if (released) return
        released = true
        entry.refCount = Math.max(0, entry.refCount - 1)
        if (entry.refCount > 0) return
        if (this.disposed || !entry.isActive() || this.cache.get(cacheKey) !== entry || this.config.idleLeaseTtlMs <= 0) {
          await this.evictCached(cacheKey, entry)
          return
        }
        entry.idleTimer = setTimeout(() => {
          if (entry.refCount === 0) void this.evictCached(cacheKey, entry)
        }, this.config.idleLeaseTtlMs)
        entry.idleTimer.unref()
      },
    }
  }

  private evictCached(cacheKey: string, entry: CachedLocationEntry): Promise<void> {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = undefined
    }
    if (this.cache.get(cacheKey) === entry) this.cache.delete(cacheKey)
    return entry.dispose().catch(() => undefined)
  }

  private async openCachedEnvironment(
    environmentId: EnvironmentId,
    cacheKey: string,
    signal?: AbortSignal,
  ): Promise<CachedLocationEntry> {
    const lease = await this.environments.lease(
      environmentId,
      { id: `location-resolver-${++this.sequence}`, kind: 'system', priority: 'work' },
      signal,
    )
    let unregister: (() => Promise<void> | void) | undefined
    let policyFiber: { dispose(): unknown } | undefined
    let fsFiber: { dispose(): unknown } | undefined
    let subFiber: { dispose(): unknown } | undefined
    let cleanupPromise: Promise<void> | undefined
    const cleanup = (): Promise<void> => {
      cleanupPromise ??= (async () => {
        await Promise.resolve().then(() => fsFiber?.dispose()).catch(() => undefined)
        await Promise.resolve().then(() => subFiber?.dispose()).catch(() => undefined)
        await Promise.resolve().then(() => policyFiber?.dispose()).catch(() => undefined)
        await Promise.resolve().then(() => unregister?.()).catch(() => undefined)
        await Promise.resolve().then(() => lease.release()).catch(() => undefined)
      })()
      return cleanupPromise
    }
    try {
      if (lease.connection.kind === 'host') {
        const fs = this.ctx.get('fs')
        const subprocess = this.ctx.get('subprocess')
        if (fs === undefined || subprocess === undefined) {
          throw new EnvironmentError('Host filesystem or subprocess service is not mounted.', 'ENVIRONMENT_INVALID_STATE')
        }
        const entry: CachedLocationEntry = {
          fs,
          subprocess,
          platform: process.platform,
          defaultRootPath: homedir(),
          isActive: () => lease.active,
          dispose: cleanup,
          refCount: 0,
          idleTimer: undefined,
        }
        if (!this.disposed && lease.active) this.cache.set(cacheKey, entry)
        return entry
      }
      const helper = this.ctx.get('remoteHelper')
      if (helper === undefined) {
        throw new EnvironmentError('Cannot access remote environment without remoteHelper mounted.', 'ENVIRONMENT_INVALID_STATE')
      }
      const connectionName = `location:${environmentId}:${this.sequence}`
      // Both packages are optional peers: only a connection to another device loads them, while its handshake runs.
      const [hello, { RemoteHelperFileSystem }, { RemoteHelperSubprocessRuntime }] = await Promise.all([
        awaitWithSignal(lease.connection.connection.ready, signal),
        import('@moonweaveai/orsus-fs-remote-helper'),
        import('@moonweaveai/orsus-subprocess-remote-helper'),
      ])
      signal?.throwIfAborted()
      unregister = helper.registerConnection(connectionName, lease.connection.connection)
      const isolatedCtx = this.ctx.isolate('fs').isolate('subprocess').isolate('sandboxPolicy')
      const policyHandle = isolatedCtx.plugin(SandboxWorld, { workspacePath: hello.workspace })
      policyFiber = policyHandle
      await awaitWithSignal(policyHandle, signal)
      const fsHandle = isolatedCtx.plugin(RemoteHelperFileSystem, { connection: connectionName })
      fsFiber = fsHandle
      const subHandle = isolatedCtx.plugin(RemoteHelperSubprocessRuntime, { connection: connectionName })
      subFiber = subHandle
      await awaitWithSignal(Promise.all([fsHandle, subHandle]), signal)
      signal?.throwIfAborted()
      const fs: FileSystem | undefined = isolatedCtx.get('fs')
      const subprocess: SubprocessRuntime | undefined = isolatedCtx.get('subprocess')
      if (fs === undefined || subprocess === undefined) {
        throw new EnvironmentError('Remote environment filesystem or subprocess service failed to initialize.', 'ENVIRONMENT_INVALID_STATE')
      }
      const entry: CachedLocationEntry = {
        fs,
        subprocess,
        platform: hello.platform,
        defaultRootPath: hello.workspace,
        isActive: () => lease.active,
        dispose: cleanup,
        refCount: 0,
        idleTimer: undefined,
      }
      if (this.disposed) {
        await cleanup()
        throw new EnvironmentError('Workspace location resolver is disposed.', 'ENVIRONMENT_INVALID_STATE')
      }
      if (lease.active) {
        this.cache.set(cacheKey, entry)
        this.homeByBucket.set(`env:${environmentId}`, hello.workspace)
      }
      return entry
    } catch (error) {
      await cleanup()
      throw error
    }
  }

  private optionalService(name: string): unknown {
    const candidate: unknown = typeof this.ctx.get === 'function'
      ? (this.ctx as Context & { get(key: string): unknown }).get(name)
      : Reflect.get(this.ctx, name)
    return candidate
  }

  private sshProfiles(): SshProfilesLookup | undefined {
    const candidate = this.optionalService('sshProfiles')
    return isSshProfilesLookup(candidate) ? candidate : undefined
  }

  private residents(): ResidentsLookup | undefined {
    const candidate = this.optionalService('residents')
    return isResidentsLookup(candidate) ? candidate : undefined
  }
}
