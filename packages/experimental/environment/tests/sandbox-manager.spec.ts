import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type { Charter, ResidentCharterAttachment, ResidentView } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it, vi } from 'vitest'
import {
  Config,
  createEnvironmentPlugin,
  EnvironmentBindingConfig,
  EnvironmentBindings,
  environmentBindingProjection,
  EnvironmentId,
  ImageRef,
  normalizeDockerSocketSpecifier,
  probeDynamicRuntimeAvailability,
  standardDockerSocketCandidates,
  type EnvironmentBindingState,
  type EnvironmentBoundData,
  type EnvironmentChangedData,
  type EnvironmentProvider,
  type EnvironmentRecord,
  type EnvironmentSpec,
  type ProbeResult,
} from '../src/index.ts'
import { bindResidentEnvironment } from '../src/resident-binding.ts'
import type { EnvironmentBindingSection } from '../src/binding-types.ts'
import { createFakeHelperConnection } from './support.ts'

const GUI_IMAGE = ImageRef(`orsus/env-gui@sha256:${'b'.repeat(64)}`)
const CORE_IMAGE = ImageRef(`orsus/env-core@sha256:${'c'.repeat(64)}`)

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

function createStubDockerProvider(initialAvailable: boolean): {
  readonly provider: EnvironmentProvider
  setAvailable(next: boolean): void
  readonly snapshots: Map<string, string>
  readonly restoredRefs: string[]
} {
  let available = initialAvailable
  let counter = 0
  const running = new Set<string>()
  const snapshots = new Map<string, string>()
  const restoredRefs: string[] = []
  const provider: EnvironmentProvider = {
    kind: 'docker',
    isolation: 'container',
    probe: async (): Promise<ProbeResult> => (
      available
        ? { available: true, isolation: 'container', runtime: 'Docker Desktop 27.1' }
        : { available: false, isolation: 'container', reason: 'Docker socket unavailable' }
    ),
    create: async (_spec: EnvironmentSpec, id: EnvironmentId) => ({
      instanceId: `docker-${id}-${++counter}`,
      workspacePath: '/workspace',
    }),
    start: async (id: string) => { running.add(id) },
    stop: async (id: string) => { running.delete(id) },
    remove: async (id: string) => { running.delete(id) },
    connect: async () => ({
      kind: 'remote-helper',
      transport: 'exec-stdio',
      connection: createFakeHelperConnection(),
      close: async () => undefined,
    }),
    snapshot: async (id: string, label: string) => {
      const ref = `snap:${id}:${label}:${snapshots.size + 1}`
      snapshots.set(ref, label)
      return ref
    },
    restore: async (_id: string, ref: string) => {
      restoredRefs.push(ref)
    },
    stats: async (id: string) => ({
      memoryMiB: running.has(id) ? 256 : 0,
      memoryLimitMiB: 2048,
      cpuSeconds: running.has(id) ? 4.2 : 0,
      cpuPercent: running.has(id) ? 12.5 : 0,
      pids: running.has(id) ? 14 : 0,
      diskMiB: 32,
      running: running.has(id),
    }),
    exec: async (_id: string, command: readonly string[]) => ({
      exitCode: 0,
      stdout: `ran:${command.join(' ')}`,
      stderr: '',
    }),
  }
  return {
    provider,
    setAvailable: (next: boolean) => { available = next },
    snapshots,
    restoredRefs,
  }
}

function createStubSshProvider(): EnvironmentProvider {
  return {
    kind: 'ssh',
    isolation: 'remote',
    probe: async () => ({ available: true, isolation: 'remote', runtime: 'ssh' }),
    create: async (_spec, id) => ({ instanceId: `ssh-${id}`, workspacePath: '/remote/work' }),
    start: async () => undefined,
    stop: async () => undefined,
    remove: async () => undefined,
    connect: async () => ({
      kind: 'remote-helper',
      transport: 'ssh',
      connection: createFakeHelperConnection(),
      close: async () => undefined,
    }),
    stats: async () => ({ memoryMiB: 0, cpuSeconds: 0, running: true }),
  }
}

interface LoggedEvent {
  readonly type: string
  readonly data: EnvironmentBoundData | EnvironmentChangedData
}

function makeFakeAgent(id: string): { readonly agent: Agent; readonly events: LoggedEvent[] } {
  const events: LoggedEvent[] = []
  const session = fakeOf<Session>({
    id,
    header: { id, cwd: '/work/project-a', isSeeded: false },
    append: (type: string, data: LoggedEvent['data']) => { events.push({ type, data }) },
    snapshotEvents: () => events,
  })
  const agent = { id: id as SessionId, session, status: 'idle' } as Agent
  return { agent, events }
}

function foldEvents(session: Session): EnvironmentBindingState {
  let state = environmentBindingProjection.init()
  for (const event of session.snapshotEvents()) state = environmentBindingProjection.apply(state, event)
  return state
}

async function mountBindingContext(
  ctx: Context,
  agents: Map<string, Agent>,
  commands: Array<{ name: string; handler: (input: { agent: Agent; rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }> }>,
): Promise<EnvironmentBindings> {
  ctx.provide('agentPresets', fakeOf<Context['agentPresets']>({
    composedPreset: () => undefined,
    serviceFor: () => undefined,
    overlay: () => Promise.resolve(),
  }))
  ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({
    registerConnection: () => () => Promise.resolve(),
  }))
  ctx.provide('sessionProjections', fakeOf<Context['sessionProjections']>({
    register: () => () => undefined,
    stateOf: (session: Session) => foldEvents(session),
  }))
  ctx.provide('agents', { get: (id: SessionId) => agents.get(id) } as Context['agents'])
  ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
    getContextOrder: () => 126,
    context: () => () => undefined,
  }))
  ctx.provide('commands', fakeOf<Context['commands']>({
    register: (definition: { name: string; handler: (input: { agent: Agent; rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }> }) => {
      commands.push(definition)
      return () => undefined
    },
  }))
  await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'host' }))
  return ctx.environmentBindings
}

describe('Dynamic socket candidates and runtime availability probing', () => {
  it('enumerates DOCKER_HOST, OrbStack, Colima, Docker Desktop, /var/run/docker.sock on macOS and Windows named pipes', () => {
    expect(normalizeDockerSocketSpecifier('unix:///custom/docker.sock')).toBe('/custom/docker.sock')
    expect(normalizeDockerSocketSpecifier('npipe:////./pipe/docker_engine')).toBe('\\\\.\\pipe\\docker_engine')
    expect(normalizeDockerSocketSpecifier('tcp://127.0.0.1:2375')).toBeUndefined()

    const macCandidates = standardDockerSocketCandidates({
      env: { DOCKER_HOST: 'unix:///tmp/custom.sock' },
      homeDir: '/Users/alice',
      platform: 'darwin',
    })
    expect(macCandidates).toEqual([
      '/tmp/custom.sock',
      '/Users/alice/.orbstack/run/docker.sock',
      '/Users/alice/.colima/default/docker.sock',
      '/Users/alice/.docker/run/docker.sock',
      '/Users/alice/.rd/docker.sock',
      '/var/run/docker.sock',
      '/run/docker.sock',
    ])

    const winCandidates = standardDockerSocketCandidates({
      env: {},
      homeDir: 'C:\\Users\\alice',
      platform: 'win32',
    })
    expect(winCandidates).toContain('\\\\.\\pipe\\docker_engine')
  })

  it('provisions an explicit SSH host without a container runtime or local desktop volumes', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }),
        Config({ providers: ['ssh'], defaultImage: GUI_IMAGE }))
      ctx.environments.registerProvider(createStubSshProvider())
      expect((await ctx.environments.probeRuntimeAvailability()).isolatedAvailable).toBe(false)
      const image = `ssh/gpu-box@sha256:${'0'.repeat(64)}`
      const result = await ctx.environments.createEnv({
        owner: { kind: 'resident', id: 'ssh-owner' }, request: { provider: 'ssh', image }, autoFallbackToHost: true,
      })
      expect(result.record).toMatchObject({ provider: 'ssh', image, volumes: [] })
      expect(result.degradedReason).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('refreshes the offline report on first startup and ignores a pre-start probe that finishes late', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }),
        Config({ providers: ['docker'], defaultImage: GUI_IMAGE }))
      const stub = createStubDockerProvider(false)
      const probe = vi.fn(stub.provider.probe.bind(stub.provider))
      const prepareRuntime = vi.fn(async () => {
        stub.setAvailable(true)
        return await stub.provider.probe()
      })
      ctx.environments.registerProvider({ ...stub.provider, probe, prepareRuntime })
      const read = () => ctx.environments.cachedRuntimeAvailability!()
      expect((await read()).isolatedAvailable).toBe(false)
      const late = Promise.withResolvers<ProbeResult>()
      probe.mockImplementationOnce(() => late.promise)
      const old = ctx.environments.probeRuntimeAvailability()
      await vi.waitFor(() => { expect(probe).toHaveBeenCalledTimes(2) })
      await ctx.environments.resolve({ provider: 'docker' })
      expect(prepareRuntime).toHaveBeenCalledOnce()
      const reports = await Promise.all([read(), read()])
      expect(reports.every(report => report.runtimeStatus === 'ready')).toBe(true)
      late.resolve({ available: false, isolation: 'container' })
      await old
      expect((await read()).isolatedAvailable).toBe(true)
      expect(probe).toHaveBeenCalledTimes(4)
      stub.setAvailable(false)
      await ctx.environments.resolve({ providers: ['docker'] }).catch(() => undefined)
      expect((await read()).isolatedAvailable).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports ready, image-missing, degraded-host, and runtime-unavailable statuses cleanly', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({
        clock: createFakeClock(new Date()),
        runtimeProbeDeps: {
          env: {},
          homeDir: '/nonexistent-home',
          platform: 'linux',
          pathExists: () => false,
        },
      }), Config({ providers: ['docker'] }))

      // No isolated provider registered yet, host provider available -> degraded-host.
      const hostOnly = await ctx.environments.probeRuntimeAvailability()
      expect(hostOnly.runtimeStatus).toBe('degraded-host')
      expect(hostOnly.hostAvailable).toBe(true)
      expect(hostOnly.isolatedAvailable).toBe(false)

      // Register available Docker provider without default image -> image-missing.
      const stub = createStubDockerProvider(true)
      ctx.environments.registerProvider(stub.provider)
      const missingImg = await ctx.environments.probeRuntimeAvailability()
      expect(missingImg.runtimeStatus).toBe('image-missing')
      expect(missingImg.isolatedAvailable).toBe(true)

      // Register default image source -> ready.
      const disposeImg = ctx.environments.registerDefaultImageSource({
        defaultImageRef: profile => (profile === 'core' ? CORE_IMAGE : GUI_IMAGE),
      })
      const ready = await ctx.environments.probeRuntimeAvailability()
      expect(ready.runtimeStatus).toBe('ready')
      expect(ready.preferredIsolatedProvider).toBe('docker')
      expect(ready.defaultImage).toBe(GUI_IMAGE)

      // Docker stops while default image remains -> degraded-host.
      stub.setAvailable(false)
      const degraded = await ctx.environments.probeRuntimeAvailability()
      expect(degraded.runtimeStatus).toBe('degraded-host')
      expect(degraded.isolatedAvailable).toBe(false)
      expect(degraded.diagnostic).toContain('Host')
      disposeImg()

      // When neither isolated nor host providers are available -> runtime-unavailable.
      const unavailable = await probeDynamicRuntimeAvailability({
        isolatedProviders: ['docker'],
        providers: new Map([['docker', stub.provider]]),
        defaultImage: GUI_IMAGE,
        now: 1234,
        hostDeps: { env: {}, homeDir: '/nonexistent-home', platform: 'linux', pathExists: () => false },
      })
      expect(unavailable.runtimeStatus).toBe('runtime-unavailable')
      expect(unavailable.hostAvailable).toBe(false)
      expect(unavailable.isolatedAvailable).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Resident default isolated desktop binding, Host fallback, and seamless upgrade', () => {
  it('binds isolated container when Docker is available and degrades cleanly to Host when unavailable, upgrading once Docker starts', async () => {
    const ctx = new Context()
    const agents = new Map<string, Agent>()
    const commands: Array<{ name: string; handler: (input: { agent: Agent; rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }> }> = []
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({
        clock: createFakeClock(new Date()),
        runtimeProbeDeps: {
          env: {},
          homeDir: '/nonexistent-home',
          platform: 'linux',
          pathExists: () => false,
        },
      }), Config({ providers: ['docker'], defaultImage: GUI_IMAGE }))

      const docker = createStubDockerProvider(false)
      ctx.environments.registerProvider(docker.provider)
      const bindings = await mountBindingContext(ctx, agents, commands)

      const { agent } = makeFakeAgent('session-res-1')
      agents.set(agent.id, agent)
      const residentId = ResidentId('resident-ada')
      const section: EnvironmentBindingSection = {
        mode: 'own',
        profile: 'gui',
        persistentVolumes: true,
        autoFallbackToHost: true,
      }
      const charter = (): Charter => ({ residentId, revision: 1, environment: section } as Charter)
      const resident = (): ResidentView => ({
        id: residentId,
        name: 'Ada',
        state: 'active',
        charterRevision: 1,
        charter: charter(),
        createdAt: 0,
      })
      const disposers: (() => void)[] = []
      const attachment: ResidentCharterAttachment = {
        ctx,
        agent,
        residentId,
        charter,
        resident,
        attached: () => true,
        claim: () => undefined,
        onDispose: (dispose) => { disposers.push(dispose) },
      }

      // 1. Docker is NOT running -> resident degrades gracefully to Host with structured reason.
      await bindResidentEnvironment(bindings, attachment)
      const degradedBinding = bindings.current(agent)
      expect(degradedBinding?.data.mode).toBe('host')
      expect(degradedBinding?.degradedReason).toBe('container-runtime-unavailable')
      expect(degradedBinding?.desiredSection?.mode).toBe('own')
      expect(degradedBinding?.desiredSection?.persistentVolumes).toBe(true)

      // 2. Docker starts later -> upgradeDegraded() seamlessly promotes binding to isolated container!
      docker.setAvailable(true)
      const upgraded = await bindings.upgradeDegraded(agent)
      expect(upgraded).toBe('upgraded')
      const activeBinding = bindings.current(agent)
      expect(activeBinding?.data.mode).toBe('own')
      expect(activeBinding?.degradedReason).toBeUndefined()
      expect(activeBinding?.lease.record.provider).toBe('docker')
      expect(activeBinding?.lease.record.volumes.map(volume => volume.mountPath)).toContain('/workspace')
      expect(activeBinding?.lease.record.volumes.map(volume => volume.mountPath)).toContain('/workspace/.chromium-profile')

      // 3. A second resident starting while Docker IS available binds isolated container immediately.
      const { agent: agent2 } = makeFakeAgent('session-res-2')
      agents.set(agent2.id, agent2)
      const residentId2 = ResidentId('resident-ben')
      const attachment2: ResidentCharterAttachment = {
        ctx,
        agent: agent2,
        residentId: residentId2,
        charter: () => ({ residentId: residentId2, revision: 1, environment: section } as Charter),
        resident: () => ({
          id: residentId2,
          name: 'Ben',
          state: 'active',
          charterRevision: 1,
          charter: { residentId: residentId2, revision: 1, environment: section } as Charter,
          createdAt: 0,
        }),
        attached: () => true,
        claim: () => undefined,
        onDispose: (dispose) => { disposers.push(dispose) },
      }
      await bindResidentEnvironment(bindings, attachment2)
      expect(bindings.current(agent2)?.data.mode).toBe('own')
      expect(bindings.current(agent2)?.lease.record.provider).toBe('docker')
      expect(bindings.current(agent2)?.degradedReason).toBeUndefined()

      for (const dispose of disposers) dispose()
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Extended /environment command actions', () => {
  it('supports bind ssh:<alias>, snapshot, restore, stop, start, stats, and rebind', async () => {
    const ctx = new Context()
    const agents = new Map<string, Agent>()
    const commands: Array<{ name: string; handler: (input: { agent: Agent; rawInput: string }) => Promise<{ kind: 'success' | 'error'; text: string }> }> = []
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({
        clock: createFakeClock(new Date()),
        runtimeProbeDeps: {
          env: {},
          homeDir: '/nonexistent-home',
          platform: 'linux',
          pathExists: () => false,
        },
      }), Config({ providers: ['docker'], defaultImage: GUI_IMAGE }))

      const docker = createStubDockerProvider(true)
      ctx.environments.registerProvider(docker.provider)
      ctx.environments.registerProvider(createStubSshProvider())
      await mountBindingContext(ctx, agents, commands)

      const envCmd = commands.find(cmd => cmd.name === 'environment')
      expect(envCmd).toBeDefined()
      if (envCmd === undefined) return

      const { agent } = makeFakeAgent('session-cmd-1')
      agents.set(agent.id, agent)
      const runEnv = async (args: string): Promise<{ kind: 'success' | 'error'; text: string }> => (
        envCmd.handler({ agent, rawInput: args })
      )

      // Bind isolated container via /environment bind own
      const bound = await runEnv('bind own')
      expect(bound.kind).toBe('success')
      expect(bound.text).toContain('own')

      // Take a snapshot
      const snapReply = await runEnv('snapshot checkpoint-1')
      expect(snapReply.kind).toBe('success')
      expect(snapReply.text).toContain('Snapshot created:')
      const snapMatch = /Snapshot created:\s+(\S+)/u.exec(snapReply.text)
      expect(snapMatch?.[1]).toBeDefined()
      const snapId = snapMatch?.[1] ?? ''

      // Check stats
      const statsReply = await runEnv('stats')
      expect(statsReply.kind).toBe('success')
      expect(statsReply.text).toContain('memory=')
      expect(statsReply.text).toContain('pids=')

      // Stop and start
      const stopReply = await runEnv('stop')
      expect(stopReply.kind).toBe('success')
      expect(stopReply.text).toContain('stopped')
      const startReply = await runEnv('start')
      expect(startReply.kind).toBe('success')
      expect(startReply.text).toContain('running')

      // Restore via maintain (releases lease, runs approved restore, re-acquires lease)
      const restoreReply = await runEnv(`restore ${snapId}`)
      expect(restoreReply.kind).toBe('success')
      expect(restoreReply.text).toContain(`restored to snapshot ${snapId}`)
      expect(docker.restoredRefs).toHaveLength(1)

      // Bind SSH target
      const sshReply = await runEnv('bind ssh:gpu-box')
      expect(sshReply.kind).toBe('success')
      expect(sshReply.text).toContain('ssh:gpu-box')

      // Rebind when non-degraded reports active environment cleanly
      const rebindReply = await runEnv('rebind')
      expect(rebindReply.kind).toBe('success')
      expect(rebindReply.text).toContain('already active')

      const listSpy = vi.spyOn(ctx.environments, 'list')
      const records: readonly EnvironmentRecord[] = ctx.environments.list()
      expect(records.length).toBeGreaterThanOrEqual(2)
      expect(listSpy).toHaveBeenCalledTimes(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
