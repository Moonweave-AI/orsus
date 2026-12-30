/**
 * Bridges `ctx.environments` and optional `ctx.sshProfiles` to `ctx.workspaceLocationResolver`,
 * allowing Workspaces, directory pickers, file explorers, and terminals to operate on Host,
 * remote SSH hosts, and isolated Agent Computers uniformly.
 * @module @moonweaveai/orsus-experimental-environment/location-resolver
 */

import { homedir } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type {
  ResolvedWorkspaceLocation,
  WorkspaceLocation,
  WorkspaceLocationResolver,
  WorkspaceLocationTarget,
} from '@moonweaveai/orsus-workspace'
import { RemoteHelperFileSystem } from '@moonweaveai/orsus-fs-remote-helper'
import { RemoteHelperSubprocessRuntime } from '@moonweaveai/orsus-subprocess-remote-helper'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentService } from './host-types.ts'
import { EnvironmentId } from './ids.ts'
import SandboxWorld from './sandbox-world.ts'

const SSH_SENTINEL_DIGEST = `sha256:${'0'.repeat(64)}`
const SHELLLESS_GIT_HOST_PATTERN = /^(?:ssh\.)?(?:github\.com|gist\.github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)$/iu

async function awaitWithSignal<T>(promise: PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return await promise
  signal.throwIfAborted()
  return await new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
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
interface SshProfilesLookup {
  listProfiles?(signal?: AbortSignal): Promise<readonly {
    readonly id: string
    readonly alias: string
    readonly host: string
    readonly label?: string | undefined
    readonly hidden?: boolean | undefined
    readonly remoteWorkdir?: string | undefined
    readonly connectionState?: string | undefined
    readonly lastHealth?: { readonly ok: boolean } | undefined
    readonly overlay?: WorkspaceLocationTarget['overlay']
  }[]>
  listConfigHosts?(signal?: AbortSignal): Promise<readonly string[]>
  isShelllessHost?(alias: string): boolean
  importSshConfig?(options?: { readonly alias?: string }, signal?: AbortSignal): Promise<unknown>
  getProfile?(idOrAlias: string): {
    readonly id: string
    readonly alias: string
    readonly host: string
    readonly label?: string | undefined
    readonly remoteWorkdir?: string | undefined
  } | undefined
}

/** Duck-typed view of optional `ctx.residents` for friendly Agent Computer display names. */
interface ResidentsLookup {
  get?(id: string): {
    readonly name?: string | undefined
    readonly charter?: { readonly name?: string | undefined } | undefined
  } | undefined
}

const LOCATION_CACHE_IDLE_TTL_MS = 60_000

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

/**
 * {@link WorkspaceLocationResolver} implementation backed by `ctx.environments` and optional `ctx.sshProfiles`.
 */
export class EnvironmentLocationResolver implements WorkspaceLocationResolver {
  private sequence = 0
  private readonly cache = new Map<string, CachedLocationEntry>()
  private readonly inflight = new Map<string, Promise<CachedLocationEntry>>()
  private disposed = false

  /**
   * @param ctx - Host Cordis context carrying `fs`, optional `subprocess`, `remoteHelper`, and optional `sshProfiles`.
   * @param environments - live environment service.
   */
  constructor(
    private readonly ctx: Context,
    private readonly environments: EnvironmentService,
  ) {
    ctx.effect(() => async () => {
      this.disposed = true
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
  async listTargets(signal?: AbortSignal): Promise<readonly WorkspaceLocationTarget[]> {
    signal?.throwIfAborted()
    const targets: WorkspaceLocationTarget[] = []
    const sshProfiles = this.sshProfiles()
    const seenAliases = new Set<string>()
    if (sshProfiles?.listProfiles !== undefined) {
      const profiles = await sshProfiles.listProfiles(signal).catch(() => [])
      for (const profile of profiles) {
        if (profile.hidden === true) continue
        if (isNonDeviceSshTarget(profile.alias, profile.host, sshProfiles)) {
          seenAliases.add(profile.alias)
          continue
        }
        seenAliases.add(profile.alias)
        targets.push({
          location: { kind: 'ssh', profileId: profile.id, hostLabel: profile.label ?? profile.alias },
          label: profile.label ?? profile.alias,
          description: profile.host,
          ...(profile.overlay?.online !== undefined
            ? { online: profile.overlay.online }
            : profile.lastHealth !== undefined
              ? { online: profile.lastHealth.ok }
              : {}),
          ...(profile.overlay === undefined ? {} : { overlay: profile.overlay }),
        })
      }
    }
    if (sshProfiles?.listConfigHosts !== undefined) {
      const configHosts = await sshProfiles.listConfigHosts(signal).catch(() => [])
      for (const alias of configHosts) {
        if (seenAliases.has(alias)) continue
        seenAliases.add(alias)
        const profile = sshProfiles.getProfile?.(alias)
        if (isNonDeviceSshTarget(alias, profile?.host, sshProfiles)) continue
        targets.push({
          location: { kind: 'ssh', profileId: alias, hostLabel: alias },
          label: alias,
          description: '~/.ssh/config',
        })
      }
    }
    const residents = this.residents()
    for (const record of this.environments.list()) {
      if (record.state === 'destroyed' || record.provider === 'host' || record.provider === 'ssh') continue
      const resident = record.owner.kind === 'resident' ? residents?.get?.(record.owner.id) : undefined
      const ownerName = resident?.name?.trim() || resident?.charter?.name?.trim()
      const label = ownerName !== undefined && ownerName !== ''
        ? `${ownerName} 的电脑`
        : `${record.provider} (${record.id})`
      targets.push({
        location: { kind: 'environment', environmentId: record.id, label },
        label,
        description: `${record.provider} · ${record.state}`,
        online: record.state === 'running',
      })
    }
    return targets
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
    const alias = profile?.alias ?? location.profileId
    const image = `ssh/${alias}@${SSH_SENTINEL_DIGEST}`
    const owner = { kind: 'ssh-profile' as const, id: profile?.id ?? alias }
    const existing = this.environments.list({ provider: 'ssh' }).find(
      record => record.state !== 'destroyed' && record.image === image,
    )
    const record = existing ?? await this.environments.provision(
      await this.environments.resolve({ provider: 'ssh', image, network: { posture: 'disabled' } }),
      owner,
      { kind: 'system', id: 'workspace-location-resolver' },
      signal,
    )
    return this.resolveEnvironment(record.id, profile?.remoteWorkdir, signal)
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
      this.evictCached(cacheKey, cached)
    }
    const existingInflight = this.inflight.get(cacheKey)
    if (existingInflight !== undefined) {
      const entry = await awaitWithSignal(existingInflight, signal)
      if (entry.isActive()) return this.checkoutCached(cacheKey, entry, defaultRootOverride)
    }
    const openTask = this.openCachedEnvironment(environmentId, cacheKey, signal)
    this.inflight.set(cacheKey, openTask)
    try {
      const entry = await openTask
      return this.checkoutCached(cacheKey, entry, defaultRootOverride)
    } finally {
      if (this.inflight.get(cacheKey) === openTask) this.inflight.delete(cacheKey)
    }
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
        if (this.disposed || !entry.isActive() || this.cache.get(cacheKey) !== entry) {
          await this.evictCached(cacheKey, entry)
          return
        }
        entry.idleTimer = setTimeout(() => {
          if (entry.refCount === 0) void this.evictCached(cacheKey, entry)
        }, LOCATION_CACHE_IDLE_TTL_MS)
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
    let policyFiber: { dispose(): Promise<unknown> | unknown } | undefined
    let fsFiber: { dispose(): Promise<unknown> | unknown } | undefined
    let subFiber: { dispose(): Promise<unknown> | unknown } | undefined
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
          isActive: () => lease.active === true,
          dispose: cleanup,
          refCount: 0,
          idleTimer: undefined,
        }
        if (!this.disposed && lease.active === true) this.cache.set(cacheKey, entry)
        return entry
      }
      const helper = this.ctx.get('remoteHelper')
      if (helper === undefined) {
        throw new EnvironmentError('Cannot access remote environment without remoteHelper mounted.', 'ENVIRONMENT_INVALID_STATE')
      }
      const connectionName = `location:${environmentId}:${this.sequence}`
      const hello = await awaitWithSignal(lease.connection.connection.ready, signal)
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
        isActive: () => lease.active === true,
        dispose: cleanup,
        refCount: 0,
        idleTimer: undefined,
      }
      if (this.disposed) {
        await cleanup()
        throw new EnvironmentError('Workspace location resolver is disposed.', 'ENVIRONMENT_INVALID_STATE')
      }
      if (lease.active === true) this.cache.set(cacheKey, entry)
      return entry
    } catch (error) {
      await cleanup()
      throw error
    }
  }

  private optionalService<T>(name: string): T | undefined {
    const candidate = typeof this.ctx.get === 'function'
      ? (this.ctx as Context & { get(key: string): unknown }).get(name)
      : Reflect.get(this.ctx, name)
    return typeof candidate === 'object' && candidate !== null ? candidate as T : undefined
  }

  private sshProfiles(): SshProfilesLookup | undefined {
    return this.optionalService<SshProfilesLookup>('sshProfiles')
  }

  private residents(): ResidentsLookup | undefined {
    return this.optionalService<ResidentsLookup>('residents')
  }
}
