/** Tests for {@link EnvironmentLocationResolver}: isolated remote service mounting, SSH target filtering, and kept directory listings. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalFileSystem } from '@moonweaveai/orsus-fs-local'
import { RemoteHelperFileSystem } from '@moonweaveai/orsus-fs-remote-helper'
import { RemoteHelperService, RemoteOperationError, SSH_PROTOCOL_VERSION, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { RemoteHelperSubprocessRuntime } from '@moonweaveai/orsus-subprocess-remote-helper'
import type { EnvironmentLease, EnvironmentService } from '../src/host-types.ts'
import { EnvironmentId, ImageRef } from '../src/ids.ts'
import { EnvironmentLocationResolver } from '../src/location-resolver.ts'
import type { EnvironmentRecord } from '../src/types.ts'

function createRecordingHelper(
  handleRequest?: (method: string, params: unknown) => Promise<unknown>,
): HelperConnection & { readonly requests: Array<{ readonly method: string; readonly params: unknown }> } {
  const requests: Array<{ readonly method: string; readonly params: unknown }> = []
  return {
    requests,
    ready: Promise.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    }),
    ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
    request: async <T>(method: string, params: unknown, result: { parse(value: unknown): T }): Promise<T> => {
      requests.push({ method, params })
      if (handleRequest !== undefined) {
        return result.parse(await handleRequest(method, params))
      }
      if (method === 'fs.resolve') {
        const path = (params as { path: string }).path
        return result.parse({ targetKey: path, displayPath: path })
      }
      throw new Error(`unexpected helper method ${method}`)
    },
    connectStream: () => Promise.reject(new Error('no streams in test helper')),
    dispose: () => Promise.resolve(),
  }
}

function createFakeEnvironmentService(
  helper: HelperConnection,
  onRelease: () => void,
  options: { readonly keepLeaseActive?: boolean } = {},
): EnvironmentService & { readonly records: EnvironmentRecord[] } {
  const records: EnvironmentRecord[] = []
  const now = new Date().toISOString()
  const fake: Partial<EnvironmentService> = {
    list: filter => records.filter(record => filter?.provider === undefined || record.provider === filter.provider),
    resolve: async request => ({
      provider: request.provider ?? 'ssh',
      image: request.image ?? 'ssh/test-host',
      isolation: 'remote',
      network: { posture: 'disabled', allow: [], deny: [] },
      volumes: [],
      resources: {},
      idleSuspendMinutes: 0,
      destroyAfterDays: 0,
      guiIdleStopMinutes: 0,
    } as never),
    provision: async (spec, owner) => {
      const record = {
        id: EnvironmentId(`env-${records.length + 1}`),
        provider: spec.provider,
        image: spec.image,
        isolation: 'remote',
        state: 'running',
        owner,
        workspacePath: '/workspace',
        volumes: [],
        network: { posture: 'disabled', allow: [], deny: [] },
        resources: {},
        revision: 1,
        createdAt: now,
        updatedAt: now,
      } as never as EnvironmentRecord
      records.push(record)
      return record
    },
    lease: async (id): Promise<EnvironmentLease> => {
      let active = options.keepLeaseActive === true
      return {
        environmentId: id,
        get active() { return active },
        connection: { kind: 'remote-helper', connection: helper },
        release: async () => {
          active = false
          onRelease()
        },
      } as never
    },
  }
  return Object.assign(fake as EnvironmentService, { records })
}

function dirEntry(dirPath: string, name: string, type: 'file' | 'directory' = 'directory', size?: number) {
  const childPath = `${dirPath === '/' ? '' : dirPath}/${name}`
  return {
    name,
    type,
    target: { targetKey: childPath, displayPath: childPath },
    version: `v1:${childPath}`,
    ...(size === undefined ? {} : { size }),
  }
}

describe('EnvironmentLocationResolver', () => {
  let ctx: Context

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: process.cwd() })
    await ctx.plugin(RemoteHelperService)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('resolves an SSH location in an isolated realm without colliding with root fs, subprocess, or sandboxPolicy', async () => {
    const helper = createRecordingHelper()
    let released = 0
    const environments = createFakeEnvironmentService(helper, () => { released++ })
    const resolver = new EnvironmentLocationResolver(ctx, environments)

    const rootFs = ctx.get('fs')
    const rootSubprocess = ctx.get('subprocess')
    expect(rootFs).toBeDefined()
    expect(rootSubprocess).toBeDefined()

    const resolved = await resolver.resolve({ kind: 'ssh', profileId: 'test-host' })
    expect(resolved.fs).toBeInstanceOf(RemoteHelperFileSystem)
    expect(resolved.subprocess).toBeInstanceOf(RemoteHelperSubprocessRuntime)
    expect(resolved.platform).toBe('linux')
    expect(resolved.defaultRootPath).toBe('/workspace')

    // Root services remain intact and the resolved fs routes through the remote helper.
    expect(ctx.get('fs')).toBeInstanceOf(LocalFileSystem)
    expect(ctx.get('subprocess')).toBeInstanceOf(LocalSubprocessRuntime)
    const target = await resolved.fs.resolve('/workspace/project')
    expect(target.displayPath).toBe('/workspace/project')
    expect(helper.requests.map(r => r.method)).toContain('fs.resolve')

    await resolved.release?.()
    expect(released).toBe(1)
    // Calling release a second time is idempotent.
    await resolved.release?.()
    expect(released).toBe(1)
  })

  it('cleans up lease and connection when the sole waiter aborts, while keeping open alive when another waiter remains', async () => {
    let resolveReady: ((value: Awaited<HelperConnection['ready']>) => void) | undefined
    const helper: HelperConnection = {
      ...createRecordingHelper(),
      ready: new Promise((resolve) => { resolveReady = resolve }),
    }
    let released = 0
    const firstLeased = Promise.withResolvers<undefined>()
    const baseEnvironments = createFakeEnvironmentService(helper, () => { released++ })
    const origLease = baseEnvironments.lease.bind(baseEnvironments)
    baseEnvironments.lease = async (...args) => {
      const l = await origLease(...args)
      firstLeased.resolve(undefined)
      return l
    }
    const resolver = new EnvironmentLocationResolver(ctx, baseEnvironments)

    const controller = new AbortController()
    const pending = resolver.resolve({ kind: 'ssh', profileId: 'slow-host' }, controller.signal)
    await firstLeased.promise
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    expect(released).toBe(1)
    resolveReady?.({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'a'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    })

    // Multi-caller: aborting caller A must NOT fail caller B waiting on the same single-flight open.
    let resolveSecondReady!: (value: Awaited<HelperConnection['ready']>) => void
    const secondHelper: HelperConnection = {
      ...createRecordingHelper(),
      ready: new Promise((resolve) => { resolveSecondReady = resolve }),
    }
    let secondReleased = 0
    const secondLeased = Promise.withResolvers<undefined>()
    const secondEnvs = createFakeEnvironmentService(secondHelper, () => { secondReleased++ }, { keepLeaseActive: true })
    const origSecondLease = secondEnvs.lease.bind(secondEnvs)
    secondEnvs.lease = async (...args) => {
      const l = await origSecondLease(...args)
      secondLeased.resolve(undefined)
      return l
    }
    const secondResolver = new EnvironmentLocationResolver(ctx, secondEnvs)

    const abortA = new AbortController()
    const callA = secondResolver.resolve({ kind: 'ssh', profileId: 'shared-host' }, abortA.signal)
    const callB = secondResolver.resolve({ kind: 'ssh', profileId: 'shared-host' })
    await secondLeased.promise
    abortA.abort(new Error('caller-a-left'))
    await expect(callA).rejects.toThrow('caller-a-left')
    expect(secondReleased).toBe(0)

    resolveSecondReady({
      protocol: SSH_PROTOCOL_VERSION,
      hash: 'b'.repeat(64),
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    })
    const resolvedB = await callB
    expect(resolvedB.defaultRootPath).toBe('/workspace')
    await resolvedB.release?.()
  })

  it('excludes shellless git hosting aliases and reports defaultPath and connection from memory in listTargets()', async () => {
    const helper = createRecordingHelper()
    const environments = createFakeEnvironmentService(helper, () => {})
    environments.records.push({
      id: EnvironmentId('env-vm-1'),
      provider: 'docker',
      image: ImageRef(`orsus/env-gui@sha256:${'a'.repeat(64)}`),
      isolation: 'container',
      state: 'running',
      owner: { kind: 'resident', id: 'res-1' },
      workspacePath: '/workspace/agent',
      volumes: [],
      network: { posture: 'balanced', allow: [], deny: [] },
      resources: { cpus: 2, memoryMiB: 2048, gpus: 0 },
      revision: 1,
      createdAt: Date.now(),
      createdBy: { kind: 'resident', id: 'res-1' },
      idleSuspendMinutes: 30,
      destroyAfterDays: 30,
      guiIdleStopMinutes: 10,
    })
    const sshProfiles = {
      listProfiles: async () => [
        { id: 'p-github', alias: 'gh-work', host: 'github.com', label: 'GitHub Work' },
        { id: 'p-dev', alias: 'devbox', host: '10.0.0.5', label: 'Dev Box', remoteWorkdir: '/srv/dev', connectionState: 'connected' },
        { id: 'p-offline', alias: 'downbox', host: '10.0.0.9', label: 'Down Box', lastHealth: { ok: false } },
        { id: 'p-shellless', alias: 'custom-git', host: 'git.internal', label: 'Custom Git' },
      ],
      listConfigHosts: async () => [
        'github.com',
        'ssh.github.com',
        'gist.github.com',
        'gitlab.com',
        'bitbucket.org',
        'codeberg.org',
        'test-host',
      ],
      isShelllessHost: (alias: string) => alias === 'custom-git',
      getProfile: (idOrAlias: string) => idOrAlias === 'gh-work'
        ? { id: 'p-github', alias: 'gh-work', host: 'github.com', label: 'GitHub Work' }
        : undefined,
    }
    ctx.provide('sshProfiles' as never, sshProfiles as never)
    ctx.provide('residents' as never, {
      get: (id: string) => (id === 'res-1' ? { name: 'Scout' } : undefined),
    } as never)

    const resolver = new EnvironmentLocationResolver(ctx, environments)
    const onChanged = vi.fn()
    const off = resolver.onTargetsChanged(onChanged)
    const targets = await resolver.listTargets()
    const labels = targets.map(target => target.label)

    expect(labels).toContain('Dev Box')
    expect(labels).toContain('Down Box')
    expect(labels).toContain('test-host')
    expect(labels).toContain("Scout's computer")
    expect(labels).not.toContain('github.com')
    expect(labels).not.toContain('ssh.github.com')
    expect(labels).not.toContain('gist.github.com')
    expect(labels).not.toContain('gitlab.com')
    expect(labels).not.toContain('bitbucket.org')
    expect(labels).not.toContain('codeberg.org')
    expect(labels).not.toContain('GitHub Work')
    expect(labels).not.toContain('Custom Git')

    expect(targets.find(t => t.label === 'Dev Box')).toMatchObject({
      defaultPath: '/srv/dev',
      connection: 'ready',
      online: true,
    })
    expect(targets.find(t => t.label === 'Down Box')).toMatchObject({
      connection: 'failed',
      online: false,
    })
    expect(targets.find(t => t.label === 'test-host')).toMatchObject({
      connection: 'unknown',
    })
    expect(targets.find(t => t.label === "Scout's computer")).toMatchObject({
      defaultPath: '/workspace/agent',
      connection: 'ready',
      online: true,
    })

    ;(ctx.root as Context & { emit(name: string, payload: unknown): void }).emit('ssh-profiles/changed', { kind: 'overlay' })
    expect(onChanged).toHaveBeenCalledTimes(1)
    off()
  })

  it('answers a kept listDirectory hit from memory in one microtask with zero transport calls, even when the transport never answers', async () => {
    const clock = createFakeClock(new Date('2026-12-30T00:00:00Z'))
    let transportMode: 'normal' | 'hang' | 'offline' = 'normal'
    let fsListCalls = 0
    const helper = createRecordingHelper(async (method, params) => {
      if (method !== 'fs.list') throw new Error(`unexpected method ${method}`)
      fsListCalls += 1
      if (transportMode === 'hang') {
        return await new Promise<never>(() => {})
      }
      if (transportMode === 'offline') {
        throw new RemoteOperationError('SSH connection dropped', 'FS_IO_ERROR')
      }
      const targetPath = (params as { target: { targetKey: string } }).target.targetKey
      return [
        dirEntry(targetPath, 'src', 'directory'),
        dirEntry(targetPath, 'README.md', 'file', 42),
      ]
    })
    const environments = createFakeEnvironmentService(helper, () => {}, { keepLeaseActive: true })
    const resolver = new EnvironmentLocationResolver(
      ctx,
      environments,
      { directoryCacheTtlMs: 10_000, readAheadChildDirectories: 0 },
      clock,
    )
    const sshLoc = { kind: 'ssh' as const, profileId: 'box-1' }

    // Cold miss: exactly ONE round trip (`fs.list` only — no `fs.resolve` or per-entry `fs.stat`).
    const primed = await resolver.listDirectory(sshLoc, '/workspace')
    expect(helper.requests.map(r => r.method)).toEqual(['fs.list'])
    expect(fsListCalls).toBe(1)
    expect(primed).toMatchObject({
      path: '/workspace',
      home: '/workspace',
      stale: false,
      fetchedAt: clock.now().getTime(),
      entries: [
        { name: 'README.md', type: 'file', path: '/workspace/README.md', size: 42 },
        { name: 'src', type: 'directory', path: '/workspace/src' },
      ],
    })

    // Fresh memory hit: switch transport to never-answering and count exact microtasks.
    transportMode = 'hang'
    helper.requests.length = 0
    let microtasksElapsed = 0
    let hitSettled = false
    const countTicks = async (): Promise<void> => {
      while (!hitSettled && microtasksElapsed < 20) {
        microtasksElapsed += 1
        await Promise.resolve()
      }
    }
    const counting = countTicks()
    const memoryHit = await resolver.listDirectory(sshLoc, '/workspace').then((res) => {
      hitSettled = true
      return res
    })
    await counting
    expect(helper.requests).toHaveLength(0)
    expect(microtasksElapsed).toBeLessThanOrEqual(2)
    expect(memoryHit.stale).toBe(false)
    expect(memoryHit.entries).toEqual(primed.entries)

    // Default-path (`undefined`) hit also answers from memory without transport calls.
    const defaultHit = await resolver.listDirectory(sshLoc, undefined)
    expect(helper.requests).toHaveLength(0)
    expect(defaultHit.path).toBe('/workspace')

    // Past TTL with a never-answering transport: still answers from memory immediately with `stale: true`
    // while kicking off exactly ONE shared single-flight background refresh!
    await clock.advance(15_000)
    let staleTicks = 0
    let staleSettled = false
    const countStale = (async () => {
      while (!staleSettled && staleTicks < 20) {
        staleTicks += 1
        await Promise.resolve()
      }
    })()
    const [staleA, staleB] = await Promise.all([
      resolver.listDirectory(sshLoc, '/workspace').then((res) => { staleSettled = true; return res }),
      resolver.listDirectory(sshLoc, '/workspace'),
    ])
    await countStale
    expect(staleTicks).toBeLessThanOrEqual(2)
    expect(staleA).toMatchObject({ stale: true, fetchedAt: primed.fetchedAt, entries: primed.entries })
    expect(staleB).toMatchObject({ stale: true, fetchedAt: primed.fetchedAt, entries: primed.entries })
    // Single-flight: only ONE background fs.list call was issued across both stale callers!
    expect(helper.requests.map(r => r.method)).toEqual(['fs.list'])
  })

  it('forgets a remembered folder as soon as the device says that it is gone', async () => {
    let deleted = false
    const helper = createRecordingHelper(async (method, params) => {
      if (method !== 'fs.list') throw new Error(`unexpected method ${method}`)
      const path = (params as { target: { targetKey: string } }).target.targetKey
      if (deleted) throw new RemoteOperationError('no such directory', 'FS_NOT_FOUND')
      return [dirEntry(path, 'index.ts', 'file', 10)]
    })
    const environments = createFakeEnvironmentService(helper, () => {}, { keepLeaseActive: true })
    const resolver = new EnvironmentLocationResolver(ctx, environments, { readAheadChildDirectories: 0 })
    const location = { kind: 'ssh' as const, profileId: 'p-1' }
    await resolver.listDirectory(location, '/workspace/site')
    deleted = true
    await expect(resolver.listDirectory(location, '/workspace/site', { fresh: true })).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    expect(resolver.peekDirectory(location, '/workspace/site')).toBeUndefined()
  })

  it('retains the last known listing with offline: true and fetchedAt when a refresh fails, and bounds LRU + read-ahead', async () => {
    const clock = createFakeClock(new Date('2026-12-30T01:00:00Z'))
    let failRemote = false
    const listedPaths: string[] = []
    const helper = createRecordingHelper(async (method, params) => {
      if (method !== 'fs.list') throw new Error(`unexpected method ${method}`)
      const targetPath = (params as { target: { targetKey: string } }).target.targetKey
      listedPaths.push(targetPath)
      if (failRemote) throw new RemoteOperationError('Network unreachable', 'FS_IO_ERROR')
      if (targetPath === '/workspace') {
        return [
          dirEntry('/workspace', 'alpha', 'directory'),
          dirEntry('/workspace', 'beta', 'directory'),
          dirEntry('/workspace', 'gamma', 'directory'),
        ]
      }
      return [dirEntry(targetPath, 'index.ts', 'file', 10)]
    })
    const environments = createFakeEnvironmentService(helper, () => {}, { keepLeaseActive: true })
    const resolver = new EnvironmentLocationResolver(
      ctx,
      environments,
      {
        directoryCacheTtlMs: 5_000,
        maxCachedDirectories: 3,
        maxDirectoryEntries: 10,
        readAheadChildDirectories: 2,
        readAheadConcurrency: 2,
      },
      clock,
    )
    const sshLoc = { kind: 'ssh' as const, profileId: 'p-1' }

    const root = await resolver.listDirectory(sshLoc, '/workspace')
    const initialFetchedAt = root.fetchedAt
    // Wait for background read-ahead of the first 2 child folders (`alpha` and `beta`; `gamma` is beyond the bound of 2).
    await vi.waitFor(() => {
      expect(listedPaths).toEqual(['/workspace', '/workspace/alpha', '/workspace/beta'])
    })

    // Accessing `/workspace/alpha` is now a zero-RPC memory hit!
    listedPaths.length = 0
    const alphaHit = await resolver.listDirectory(sshLoc, '/workspace/alpha')
    expect(listedPaths).toEqual([])
    expect(alphaHit.entries).toEqual([
      { name: 'index.ts', type: 'file', path: '/workspace/alpha/index.ts', size: 10, version: 'v1:/workspace/alpha/index.ts' },
    ])

    // Touch `/workspace` so `/workspace/beta` is the least-recently-used key, then list `/workspace/gamma`
    // (4th entry -> evicts `/workspace/beta`).
    await resolver.listDirectory(sshLoc, '/workspace')
    await resolver.listDirectory(sshLoc, '/workspace/gamma')
    expect(resolver.peekDirectory(sshLoc, '/workspace/beta')).toBeUndefined()
    expect(resolver.peekDirectory(sshLoc, '/workspace')).toBeDefined()

    // Go offline and request `fresh: true` on `/workspace`: returns kept entries with `offline: true`,
    // `stale: true`, and original `fetchedAt`.
    await clock.advance(10_000)
    failRemote = true
    const offlineResult = await resolver.listDirectory(sshLoc, '/workspace', { fresh: true })
    expect(offlineResult).toMatchObject({
      path: '/workspace',
      stale: true,
      offline: true,
      fetchedAt: initialFetchedAt,
    })
    expect(offlineResult.entries.map(e => e.name)).toEqual(['alpha', 'beta', 'gamma'])

    // Invalidation clears kept entries on mutation, profile update/removal, and environment destroy.
    resolver.invalidateDirectory(sshLoc, ['/workspace/alpha/new.ts'])
    expect(resolver.peekDirectory(sshLoc, '/workspace/alpha')).toBeUndefined()
    expect(resolver.peekDirectory(sshLoc, '/workspace')).toBeUndefined()
    expect(resolver.peekDirectory(sshLoc, '/workspace/gamma')).toBeDefined()

    ;(ctx.root as Context & { emit(name: string, payload: unknown): void }).emit('ssh-profiles/changed', {
      kind: 'upserted',
      profileId: 'p-1',
      alias: 'p-1',
    })
    expect(resolver.peekDirectory(sshLoc, '/workspace/gamma')).toBeUndefined()

    // Populate an environment bucket and verify `environment/lifecycle` (`destroyed`) clears it.
    failRemote = false
    const envId = environments.records[0]!.id
    const envLoc = { kind: 'environment' as const, environmentId: envId }
    await resolver.listDirectory(envLoc, '/workspace')
    expect(resolver.peekDirectory(envLoc, '/workspace')).toBeDefined()
    ctx.emit('environment/lifecycle', {
      kind: 'destroyed',
      environmentId: envId,
      owner: { kind: 'resident', id: 'r1' },
      reason: 'requested',
      keepVolumes: false,
      at: clock.now().getTime(),
    })
    expect(resolver.peekDirectory(envLoc, '/workspace')).toBeUndefined()
  })
})
