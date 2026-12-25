import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentError,
  ImageRef,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Config,
  createEnvironmentDockerPlugin,
  DockerEnvironmentProvider,
  resolveDockerSpec,
  type DockerSnapshotMetadata,
  type EgressAttachment,
  type EgressSeam,
  type HostFacts,
} from '../src/index.ts'
import { FakeEngine, type FakeContainer } from './support/fake-engine.ts'

const IMAGE = ImageRef(`orsus/env-gui@sha256:${'a'.repeat(64)}`)
const OWNER: EnvironmentOwner = { kind: 'resident', id: 'resident-p2' }
const HOST: HostFacts = { dockerHost: undefined, homeDir: '/tmp', platform: 'linux' }

function createMockEgress(): { readonly seam: EgressSeam; readonly attaches: number[] } {
  const attaches: number[] = []
  const seam: EgressSeam = {
    attach: async () => {
      attaches.push(Date.now())
      const attachment: EgressAttachment = {
        env: { HTTP_PROXY: 'http://127.0.0.1:8080' },
        extraHosts: ['gateway.orsus.internal:127.0.0.1'],
        mounts: [],
        relays: [],
        connect: () => { throw new Error('unused in mock') },
        release: async () => undefined,
      }
      return attachment
    },
  }
  return { seam, attaches }
}

describe('Docker 4-layer Sandbox Manager lifecycle', () => {
  let ctx: Context
  let engine: FakeEngine
  let root: string

  beforeEach(async () => {
    engine = await FakeEngine.start()
    engine.images.add(IMAGE)
    root = await mkdtemp('/tmp/orsus-p2-life-')
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-07T00:00:00Z')) }), EnvironmentConfig({
      providers: ['docker'],
      defaultImage: IMAGE,
      defaultMemoryMiB: 1024,
      defaultCpus: 2,
    }))
    await ctx.plugin(createEnvironmentDockerPlugin({ host: HOST }), Config({
      socketPath: engine.socketPath,
      socketRoot: root,
      dataStreams: 'admin-only',
      namePrefix: 'p2test',
      pidsLimit: 512,
      fallbackBridgeNetwork: 'bridge',
    }))
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    await engine.close()
    await rm(root, { recursive: true, force: true })
  })

  it('runs createEnv -> startEnv -> executeAction -> snapshotEnv -> mutate -> restoreEnv -> getEnvStats -> stopEnv -> destroyEnv', async () => {
    const volumeState = new Map<string, Record<string, string>>()
    const archiveState = new Map<string, Record<string, Record<string, string>>>()

    engine.onContainerStart = (container: FakeContainer) => {
      type FakeHostConfig = { Mounts?: readonly { Source?: string; Target?: string; ReadOnly?: boolean }[] }
      const hostConfig = container.body.HostConfig as FakeHostConfig | undefined
      const mounts = hostConfig?.Mounts ?? []
      const snapMount = mounts.find(mount => mount.Target === '/snap')
      if (snapMount?.Source === undefined) return
      const archiveName = snapMount.Source
      const dataMounts = mounts.filter(mount => mount.Target !== '/snap' && mount.Source !== undefined)
      if (snapMount.ReadOnly === false) {
        const archived: Record<string, Record<string, string>> = {}
        for (const mount of dataMounts) {
          const sourceName = mount.Source ?? ''
          archived[sourceName] = { ...(volumeState.get(sourceName) ?? {}) }
        }
        archiveState.set(archiveName, archived)
      } else {
        const archived = archiveState.get(archiveName) ?? {}
        for (const mount of dataMounts) {
          const sourceName = mount.Source ?? ''
          volumeState.set(sourceName, { ...(archived[sourceName] ?? {}) })
        }
      }
    }

    const created = await ctx.environments.createEnv({
      owner: OWNER,
      desktopProfile: 'gui',
      request: { network: { posture: 'disabled' } },
      persistentVolumes: true,
      autoStart: false,
    })
    expect(created.runtimeStatus).toBe('ready')
    expect(created.record.provider).toBe('docker')
    expect(created.record.state).toBe('stopped')

    const envId = created.record.id
    const instanceId = created.record.providerInstanceId ?? ''
    const workspaceVolume = `p2test-vol-${envId}-workspace`
    const profileVolume = `p2test-vol-${envId}-chromium-profile`
    expect(engine.volumes.has(workspaceVolume)).toBe(true)
    expect(engine.volumes.has(profileVolume)).toBe(true)

    const started = await ctx.environments.startEnv(envId)
    expect(started.state).toBe('running')
    expect(engine.containers.get(instanceId)?.running).toBe(true)

    engine.execOutcome = (exec) => {
      if (exec.cmd[0] === 'sh') return { exitCode: 0, stdout: '', stderr: '' }
      if (exec.cmd[0] === 'write-file') {
        const key = exec.cmd[1] ?? ''
        const val = exec.cmd[2] ?? ''
        const cur = volumeState.get(workspaceVolume) ?? {}
        cur[key] = val
        volumeState.set(workspaceVolume, cur)
        return { exitCode: 0, stdout: `wrote ${key}\n`, stderr: '' }
      }
      if (exec.cmd[0] === 'read-file') {
        const key = exec.cmd[1] ?? ''
        const cur = volumeState.get(workspaceVolume) ?? {}
        return { exitCode: 0, stdout: cur[key] ?? '', stderr: '' }
      }
      return { exitCode: 0, stdout: 'ok', stderr: '' }
    }

    volumeState.set(profileVolume, { 'Cookies': 'session-v1' })
    const writeBefore = await ctx.environments.executeAction(envId, {
      kind: 'exec',
      command: ['write-file', 'notes.txt', 'v1-baseline'],
    })
    expect(writeBefore).toMatchObject({ environmentId: envId, ok: true, exitCode: 0, stdout: 'wrote notes.txt\n' })

    const snapshot = await ctx.environments.snapshotEnv(envId, { label: 'before-mutation' })
    expect(snapshot.environmentId).toBe(envId)
    expect(snapshot.label).toBe('before-mutation')
    expect(ctx.environments.getSnapshot(snapshot.id)).toEqual(snapshot)
    expect(engine.commits).toHaveLength(1)

    const meta = JSON.parse(snapshot.providerSnapshotRef) as DockerSnapshotMetadata
    expect(meta.version).toBe(1)
    expect(meta.archiveVolume).toBe(`p2test-snap-${envId}-${meta.snapId}`)
    expect(engine.volumes.has(meta.archiveVolume)).toBe(true)
    expect(meta.volumes.map(vol => vol.mountPath)).toContain('/workspace')
    expect(meta.volumes.map(vol => vol.mountPath)).toContain('/workspace/.chromium-profile')

    // Mutate both /workspace and /workspace/.chromium-profile after taking the snapshot.
    await ctx.environments.executeAction(envId, {
      kind: 'exec',
      command: ['write-file', 'notes.txt', 'v2-corrupted'],
    })
    volumeState.set(profileVolume, { 'Cookies': 'session-v2-corrupted' })
    const mutatedRead = await ctx.environments.executeAction(envId, { kind: 'exec', command: ['read-file', 'notes.txt'] })
    expect(mutatedRead.stdout).toBe('v2-corrupted')

    // Restore from snapshot and confirm rollback + preserved container resource quotas.
    const restored = await ctx.environments.restoreEnv(envId, snapshot.id, { approved: true })
    expect(restored.state).toBe('running')
    const recreated = engine.containers.get(instanceId)
    expect(recreated?.running).toBe(true)
    expect(recreated?.body.Image).toBe(meta.imageRef)
    expect(recreated?.body.HostConfig).toMatchObject({
      Memory: 1024 * 1024 * 1024,
      NanoCpus: 2 * 1e9,
      PidsLimit: 512,
      NetworkMode: `p2test-net-${envId}`,
    })

    const afterRestoreRead = await ctx.environments.executeAction(envId, { kind: 'exec', command: ['read-file', 'notes.txt'] })
    expect(afterRestoreRead.stdout).toBe('v1-baseline')
    expect(volumeState.get(profileVolume)).toEqual({ 'Cookies': 'session-v1' })

    // Verify rich resource stats from GET /containers/:id/stats?stream=false.
    engine.stats = {
      memory_stats: {
        usage: 450 * 1024 * 1024,
        limit: 1024 * 1024 * 1024,
        stats: { inactive_file: 50 * 1024 * 1024 },
      },
      cpu_stats: {
        cpu_usage: { total_usage: 5_000_000_000 },
        system_cpu_usage: 20_000_000_000,
        online_cpus: 2,
      },
      precpu_stats: {
        cpu_usage: { total_usage: 3_000_000_000 },
        system_cpu_usage: 10_000_000_000,
      },
      pids_stats: { current: 27 },
      storage_stats: { size_rw: 64 * 1024 * 1024 },
    }
    const stats = await ctx.environments.getEnvStats(envId)
    expect(stats).toEqual({
      environmentId: envId,
      running: true,
      cpuPercent: 40,
      cpuSeconds: 5,
      memoryUsedMiB: 400,
      memoryLimitMiB: 1024,
      pids: 27,
      diskUsageMiB: 64,
    })

    // Stream URLs resolve cleanly for desktop and browser surfaces.
    const desktopStream = await ctx.environments.getStreamUrl(envId, 'desktop')
    expect(desktopStream).toMatchObject({ surface: 'desktop', protocol: 'novnc', port: 6080 })
    const browserStream = await ctx.environments.getStreamUrl(envId, 'browser')
    expect(browserStream).toMatchObject({ surface: 'browser', protocol: 'cdp', port: 9222 })

    const stopped = await ctx.environments.stopEnv(envId)
    expect(stopped.state).toBe('suspended')
    expect(engine.containers.get(instanceId)?.running).toBe(false)

    const destroyed = await ctx.environments.destroyEnv(envId, { keepVolumes: false })
    expect(destroyed.state).toBe('destroyed')
    expect(engine.containers.size).toBe(0)
    expect(engine.networks.size).toBe(0)
    expect(engine.volumes.size).toBe(0)
  })

  it('uses fallbackBridgeNetwork for balanced posture without ctx.egress, rejects strict, and prefers mounted egress', async () => {
    const warnings: string[] = []
    const spec = resolveDockerSpec(Config({
      socketPath: engine.socketPath,
      dataStreams: 'admin-only',
      namePrefix: 'fbtest',
      fallbackBridgeNetwork: 'bridge',
    }), HOST)

    const fallbackProvider = new DockerEnvironmentProvider({
      spec,
      warn: (message) => { warnings.push(message) },
    })

    const balancedSpec = await ctx.environments.resolve({
      provider: 'docker',
      image: IMAGE,
      network: { posture: 'balanced' },
    })
    const balancedId = (await ctx.environments.createEnv({
      owner: OWNER,
      request: { network: { posture: 'disabled' } },
    })).record.id
    await ctx.environments.destroyEnv(balancedId)

    const created = await fallbackProvider.create(balancedSpec, balancedId)
    expect(
      warnings.some(msg => msg.includes('fallbackBridgeNetwork') || msg.includes('configured bridge network \'bridge\'')),
    ).toBe(true)
    expect(engine.containers.get(created.instanceId)?.body.HostConfig).toMatchObject({ NetworkMode: 'bridge' })
    await fallbackProvider.start(created.instanceId)
    await fallbackProvider.remove(created.instanceId, false)

    const strictSpec = await ctx.environments.resolve({
      provider: 'docker',
      image: IMAGE,
      network: { posture: 'strict' },
    })
    await expect(fallbackProvider.create(strictSpec, balancedId)).rejects.toMatchObject({
      code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    })
    await fallbackProvider.dispose()

    const mockEgress = createMockEgress()
    const egressProvider = new DockerEnvironmentProvider({
      spec,
      egress: mockEgress.seam,
      warn: vi.fn(),
    })
    const withEgress = await egressProvider.create(balancedSpec, balancedId)
    expect(mockEgress.attaches).toHaveLength(1)
    expect(engine.containers.get(withEgress.instanceId)?.body.HostConfig).toMatchObject({
      NetworkMode: `fbtest-net-${balancedId}`,
    })
    await egressProvider.remove(withEgress.instanceId, false)
    await egressProvider.dispose()
  })
})

describe('Dynamic Docker socket re-probing without restart', () => {
  let socketDir: string
  let lateEngine: FakeEngine | undefined

  beforeEach(async () => {
    socketDir = await mkdtemp('/tmp/orsus-p2-dyn-')
    lateEngine = undefined
  })

  afterEach(async () => {
    await lateEngine?.close()
    await rm(socketDir, { recursive: true, force: true })
  })

  it('starts unavailable when no socket exists and unlocks provisioning once a Docker Engine socket appears', async () => {
    const candidateSocket = join(socketDir, 'docker.sock')
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }), EnvironmentConfig({
        providers: ['docker'],
        defaultImage: IMAGE,
      }))
      await ctx.plugin(createEnvironmentDockerPlugin({
        host: HOST,
        socketCandidates: () => [candidateSocket],
      }), Config({
        socketPath: '',
        dataStreams: 'admin-only',
        namePrefix: 'dyntest',
      }))

      // Before Docker starts, probe reports unavailable and runtime availability degrades cleanly to host.
      const before = await ctx.environments.probeRuntimeAvailability()
      expect(before.runtimeStatus).toBe('degraded-host')
      expect(before.isolatedAvailable).toBe(false)
      expect(before.providers.find(provider => provider.kind === 'docker')?.available).toBe(false)

      // Docker Engine starts later at the candidate socket without restarting Orsus.
      lateEngine = await FakeEngine.start(candidateSocket)
      lateEngine.images.add(IMAGE)

      const after = await ctx.environments.probeRuntimeAvailability()
      expect(after.runtimeStatus).toBe('ready')
      expect(after.isolatedAvailable).toBe(true)
      expect(after.preferredIsolatedProvider).toBe('docker')

      const provisioned = await ctx.environments.createEnv({
        owner: OWNER,
        request: { network: { posture: 'disabled' } },
        autoStart: true,
      })
      expect(provisioned.record.provider).toBe('docker')
      expect(provisioned.record.state).toBe('running')

      await ctx.environments.destroyEnv(provisioned.record.id)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('DockerEnvironmentProvider snapshot error boundaries', () => {
  it('rejects malformed snapshot metadata before touching the container', async () => {
    const engine = await FakeEngine.start()
    engine.images.add(IMAGE)
    const spec = resolveDockerSpec(Config({
      socketPath: engine.socketPath,
      dataStreams: 'admin-only',
      namePrefix: 'errtest',
    }), HOST)
    const provider = new DockerEnvironmentProvider({ spec })
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }), EnvironmentConfig({
        providers: ['docker'],
        defaultImage: IMAGE,
      }))
      ctx.environments.registerProvider(provider)
      const resolved = await ctx.environments.resolve({ provider: 'docker', image: IMAGE, network: { posture: 'disabled' } })
      const envId = (await ctx.environments.createEnv({ owner: OWNER, request: { provider: 'host' } })).record.id
      const created = await provider.create(resolved, envId)
      await expect(provider.restore(created.instanceId, 'not-json')).rejects.toBeInstanceOf(EnvironmentError)
      await expect(provider.restore(created.instanceId, JSON.stringify({ version: 1 }))).rejects.toMatchObject({
        code: 'ENVIRONMENT_INPUT_INVALID',
      })
      await provider.remove(created.instanceId, false)
    } finally {
      await provider.dispose()
      await ctx.fiber.dispose()
      await engine.close()
    }
  })
})
