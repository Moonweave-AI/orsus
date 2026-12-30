/**
 * Managed runtime auto-attach during probe, guard wake-on-use for hydrated containers,
 * and failed-container state healing when the underlying container is running.
 */
import { describe, expect, it, vi } from 'vitest'
import { EnvironmentId, ImageRef, type EnvironmentSpec } from '@moonweaveai/orsus-experimental-environment'
import { ComputerImages } from '../src/computer-image.ts'
import { Config, resolveDockerSpec } from '../src/config.ts'
import { EngineClient } from '../src/engine.ts'
import { EngineError } from '../src/errors.ts'
import { DockerEnvironmentProvider } from '../src/provider.ts'
import type { HostFacts } from '../src/types.ts'

const IMAGE = ImageRef('ghcr.io/moonweave-ai/orsus-env-gui@sha256:' + 'a'.repeat(64))
const WIN_HOST: HostFacts = {
  dockerHost: undefined,
  homeDir: 'C:\\Users\\tester',
  platform: 'win32',
  arch: 'x64',
}

function makeSpec(): EnvironmentSpec {
  return {
    provider: 'docker',
    isolation: 'container',
    image: IMAGE,
    volumes: [],
    network: { posture: 'disabled' },
    resources: { cpus: 2, memoryMiB: 2048, gpus: 0 },
    idleSuspendMinutes: 30,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
  }
}

function makeFakeEngineClient(options: {
  readonly reachableSocket: string
  readonly runningContainers?: ReadonlySet<string>
}): EngineClient {
  const running = options.runningContainers ?? new Set<string>()
  const client = new EngineClient({
    socketPath: '',
    apiVersion: '1.46',
    requestTimeoutMs: 2000,
  })
  vi.spyOn(client, 'version').mockImplementation(async () => {
    if (client.socketPath !== options.reachableSocket) {
      throw new EngineError('version', 'unreachable')
    }
    return {
      Version: '27.1.0',
      ApiVersion: '1.46',
      Components: [{ Name: 'Engine' }],
      Platform: { Name: 'Docker Engine - Community' },
    }
  })
  vi.spyOn(client, 'info').mockImplementation(async () => {
    if (client.socketPath !== options.reachableSocket) {
      throw new EngineError('version', 'unreachable')
    }
    return {
      Name: 'orsus-computer',
      OperatingSystem: 'Ubuntu 24.04',
      Architecture: 'x86_64',
      SecurityOptions: ['name=seccomp,profile=builtin'],
      Runtimes: { runc: {} },
    }
  })
  vi.spyOn(client, 'inspectContainer').mockImplementation(async (name: string) => ({
    id: name,
    running: running.has(name),
    startedAt: running.has(name) ? Date.now() - 1000 : undefined,
    labels: {},
  }))
  vi.spyOn(client, 'containerUsage').mockImplementation(async () => ({
    memoryBytes: 128 * 1024 * 1024,
    cpuNanoseconds: 500_000_000,
  }))
  vi.spyOn(client, 'exec').mockImplementation(async () => ({
    exitCode: 0,
    stdout: 'ok\n',
    stderr: '',
  }))
  vi.spyOn(client, 'stopContainer').mockImplementation(async () => undefined)
  return client
}

function makeProbeEngineFactory(reachableSocket: string): (socketPath: string) => EngineClient {
  return (socketPath: string): EngineClient => {
    const fake = makeFakeEngineClient({ reachableSocket })
    fake.setSocketPath(socketPath)
    return fake
  }
}

describe('managed runtime auto-attach, guard wake, and container state healing', () => {
  it('auto-attaches a ready managed runtime in probeDetailed and notifies listener once', async () => {
    const pipe = '\\\\.\\pipe\\orsus-computer-test'
    const spec = resolveDockerSpec(Config({ socketPath: '', dataStreams: 'admin-only' }), WIN_HOST)
    const engine = makeFakeEngineClient({ reachableSocket: pipe })
    const ensure = vi.fn(async () => pipe)
    const ready = vi.fn(() => true)
    const provider = new DockerEnvironmentProvider({
      spec,
      host: WIN_HOST,
      engine,
      probeEngineFactory: makeProbeEngineFactory(pipe),
      managed: { preferPresent: true, ready, ensure, stop: vi.fn(async () => undefined) },
    })
    const onReady = vi.fn()
    provider.setRuntimeReadyListener(onReady)

    const first = await provider.probe()
    expect(first.available).toBe(true)
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(engine.socketPath).toBe(pipe)

    // Subsequent probes reuse the attached managed socket and do not re-fire onReady.
    const second = await provider.probe()
    expect(second.available).toBe(true)
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(onReady).toHaveBeenCalledTimes(1)
    await provider.dispose()
  })

  it('wakes the managed runtime inside guard() for stats() and exec() on hydrated running containers', async () => {
    const pipe = '\\\\.\\pipe\\orsus-computer-guard'
    const spec = resolveDockerSpec(Config({ socketPath: '', dataStreams: 'admin-only' }), WIN_HOST)
    const envId = EnvironmentId('env-hydrated-1')
    const instanceId = `orsus-${envId}`
    const engine = makeFakeEngineClient({ reachableSocket: pipe, runningContainers: new Set([instanceId]) })
    const ensure = vi.fn(async () => pipe)
    const provider = new DockerEnvironmentProvider({
      spec,
      host: WIN_HOST,
      engine,
      probeEngineFactory: makeProbeEngineFactory(pipe),
      // Even when ready() is false, guard() now passes allowStart = true so requireRuntime calls prepareRuntime().
      managed: { preferPresent: true, ready: () => false, ensure, stop: vi.fn(async () => undefined) },
    })

    provider.hydrate(instanceId, envId, makeSpec(), true)

    const usage = await provider.stats(instanceId)
    expect(usage.running).toBe(true)
    expect(ensure).toHaveBeenCalledTimes(1)

    const execResult = await provider.exec(instanceId, ['echo', 'ok'])
    expect(execResult).toEqual({ exitCode: 0, stdout: 'ok\n', stderr: '' })
    await provider.dispose()
  })

  it('heals a hydrated non-running/failed container back to running during prepareRuntime() when State.Running is true', async () => {
    const pipe = '\\\\.\\pipe\\orsus-computer-heal'
    const spec = resolveDockerSpec(Config({ socketPath: '', dataStreams: 'admin-only' }), WIN_HOST)
    const envId = EnvironmentId('env-failed-1')
    const instanceId = `orsus-${envId}`
    const engine = makeFakeEngineClient({ reachableSocket: pipe, runningContainers: new Set([instanceId]) })
    const provider = new DockerEnvironmentProvider({
      spec,
      host: WIN_HOST,
      engine,
      probeEngineFactory: makeProbeEngineFactory(pipe),
      managed: { preferPresent: true, ready: () => true, ensure: async () => pipe, stop: vi.fn(async () => undefined) },
    })

    // Hydrated with running=false (e.g. previously marked 'failed' in storage).
    provider.hydrate(instanceId, envId, makeSpec(), false)
    const probed = await provider.prepareRuntime()
    expect(probed.available).toBe(true)

    // Because the container was actually running, prepareRuntime healed instance.running to true,
    // so exec() succeeds instead of throwing ENVIRONMENT_INVALID_STATE ('not running').
    const execResult = await provider.exec(instanceId, ['true'])
    expect(execResult.exitCode).toBe(0)
    await provider.dispose()
  })

  it('uses preloaded orsus/env-gui:release when no computer-image.json pin is present', async () => {
    const pipe = '\\\\.\\pipe\\orsus-computer-preloaded'
    const spec = resolveDockerSpec(Config({ socketPath: '', dataStreams: 'admin-only' }), WIN_HOST)
    const envId = EnvironmentId('env-preloaded-1')
    const placeholderRef = ImageRef('orsus/env-gui@sha256:' + '0'.repeat(64))
    const engine = makeFakeEngineClient({ reachableSocket: pipe })
    vi.spyOn(engine, 'hasImage').mockImplementation(async (ref: string) => ref === 'orsus/env-gui:release')
    vi.spyOn(engine, 'listNetworkSubnets').mockResolvedValue([])
    vi.spyOn(engine, 'createInternalNetwork').mockResolvedValue(undefined)
    vi.spyOn(engine, 'createVolume').mockResolvedValue(undefined)
    const createContainer = vi.spyOn(engine, 'createContainer').mockResolvedValue('ctr-1')

    const images = new ComputerImages({
      pinFile: undefined,
      cacheDirectory: 'C:\\Users\\tester\\cache',
      attempts: 1,
    })
    const provider = new DockerEnvironmentProvider({
      spec,
      host: WIN_HOST,
      engine,
      probeEngineFactory: makeProbeEngineFactory(pipe),
      managed: { preferPresent: true, ready: () => true, ensure: async () => pipe, stop: vi.fn(async () => undefined) },
      images,
    })

    expect(await provider.hasImage(placeholderRef)).toBe(true)
    await expect(provider.prepareComputerImage()).resolves.toBeUndefined()
    expect(images.status()).toBeUndefined()

    const created = await provider.create({ ...makeSpec(), image: placeholderRef }, envId)
    expect(created.instanceId).toBe(`orsus-${envId}`)
    expect(createContainer).toHaveBeenCalledTimes(1)
    expect(createContainer.mock.calls[0]?.[1]).toMatchObject({ Image: 'orsus/env-gui:release' })
    expect(images.status()).toBeUndefined()
    await provider.dispose()
  })

  it('does not satisfy an active computer-image digest pin with a local :release tag', async () => {
    const pipe = '\\\\.\\pipe\\orsus-computer-pinned'
    const spec = resolveDockerSpec(Config({ socketPath: '', dataStreams: 'admin-only' }), WIN_HOST)
    const pinnedRef = ImageRef('orsus/env-gui@sha256:' + 'b'.repeat(64))
    const pinnedId = 'sha256:' + 'c'.repeat(64)
    const engine = makeFakeEngineClient({ reachableSocket: pipe })
    vi.spyOn(engine, 'hasImage').mockImplementation(async (ref: string) => ref === 'orsus/env-gui:release')
    const provider = new DockerEnvironmentProvider({
      spec,
      host: WIN_HOST,
      engine,
      probeEngineFactory: makeProbeEngineFactory(pipe),
      managed: { preferPresent: true, ready: () => true, ensure: async () => pipe, stop: vi.fn(async () => undefined) },
      images: {
        serves: ref => ref.startsWith('orsus/env-gui@'),
        ids: async () => [pinnedId],
        entry: async () => ({
          archive: 'orsus-computer.tar.gz',
          url: 'https://example.test/orsus-computer.tar.gz',
          size: 10,
          sha256: 'd'.repeat(64),
          ids: [pinnedId],
        }),
        install: vi.fn(async () => undefined),
      },
    })

    expect(await provider.hasImage(pinnedRef)).toBe(false)
    await provider.dispose()
  })
})
