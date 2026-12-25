import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentProvider,
} from '@moonweaveai/orsus-experimental-environment'
import {
  buildContainerRuntimeOnboarding,
  buildSizePresetsMetadata,
  categorizeRegisteredProvider,
  Config,
  ContainerRuntimeServiceImpl,
  createContainerRuntimeRemote,
  createEnvironmentDockerPlugin,
  detectContainerRuntime,
  DockerEnvironmentProvider,
  EngineClient,
  isWindowsNamedPipe,
  normalizeOnboardingPlatform,
  resolveDockerSpec,
  resolveRuntimeSocketCandidates,
  socketPathsForRuntimeKind,
  type ConfigInput,
  type ContainerRuntimeKind,
  type HostFacts,
  type RuntimeSocketCandidate,
} from '../src/index.ts'
import { FakeEngine } from './support/fake-engine.ts'
import { ENV_ID, expectCode, IMAGE, specFor } from './support/fixtures.ts'

const LINUX_HOST: HostFacts = {
  dockerHost: undefined,
  homeDir: '/home/alice',
  platform: 'linux',
  xdgRuntimeDir: '/run/user/1000',
  uid: 1000,
  arch: 'x64',
}

const DARWIN_HOST: HostFacts = {
  dockerHost: undefined,
  homeDir: '/Users/alice',
  platform: 'darwin',
  arch: 'arm64',
}

const WIN32_HOST: HostFacts = {
  dockerHost: undefined,
  homeDir: 'C:\\Users\\alice',
  platform: 'win32',
  arch: 'x64',
}

function specWith(overrides: ConfigInput = {}, host: HostFacts = LINUX_HOST) {
  return resolveDockerSpec(Config({
    socketPath: '',
    dataStreams: 'admin-only',
    probeTimeoutMs: 120,
    ...overrides,
  }), host)
}

function stubProvider(kind: string, isolation: EnvironmentProvider['isolation']): EnvironmentProvider {
  const unsupported = (): Promise<never> => Promise.reject(new Error('unused'))
  return {
    kind,
    isolation,
    probe: () => Promise.resolve({ available: true, isolation }),
    create: unsupported,
    start: unsupported,
    stop: unsupported,
    remove: unsupported,
    connect: unsupported,
    stats: unsupported,
  }
}

describe('container runtime socket candidate resolution', () => {
  it('expands platform-specific sockets for every runtime kind in configured probe order', () => {
    expect(socketPathsForRuntimeKind('docker-desktop', DARWIN_HOST)).toEqual([
      '/Users/alice/.docker/run/docker.sock',
    ])
    expect(socketPathsForRuntimeKind('colima', DARWIN_HOST)).toEqual([
      '/Users/alice/.colima/default/docker.sock',
      '/Users/alice/.config/colima/default/docker.sock',
    ])
    expect(socketPathsForRuntimeKind('orbstack', DARWIN_HOST)).toEqual([
      '/Users/alice/.orbstack/run/docker.sock',
    ])
    expect(socketPathsForRuntimeKind('podman-machine', DARWIN_HOST)).toContain(
      '/Users/alice/.local/share/containers/podman/machine/podman.sock',
    )
    expect(socketPathsForRuntimeKind('podman-rootless', DARWIN_HOST)).toEqual([])
    expect(socketPathsForRuntimeKind('docker-engine', DARWIN_HOST)).toEqual(['/var/run/docker.sock'])
    expect(socketPathsForRuntimeKind('docker-desktop-wsl2', DARWIN_HOST)).toEqual([])

    expect(socketPathsForRuntimeKind('docker-desktop', LINUX_HOST)).toEqual([
      '/home/alice/.docker/desktop/docker.sock',
    ])
    expect(socketPathsForRuntimeKind('podman-rootless', LINUX_HOST)).toEqual([
      '/run/user/1000/podman/podman.sock',
    ])
    expect(socketPathsForRuntimeKind('podman-rootless', { ...LINUX_HOST, xdgRuntimeDir: undefined })).toEqual([
      '/run/user/1000/podman/podman.sock',
    ])
    expect(socketPathsForRuntimeKind('docker-engine', LINUX_HOST)).toEqual([
      '/run/user/1000/docker.sock',
      '/var/run/docker.sock',
      '/run/docker.sock',
    ])
    expect(socketPathsForRuntimeKind('orbstack', LINUX_HOST)).toEqual([])
    expect(socketPathsForRuntimeKind('podman-machine', LINUX_HOST)).toEqual([])

    expect(socketPathsForRuntimeKind('docker-desktop', WIN32_HOST)).toEqual(['\\\\.\\pipe\\docker_engine'])
    expect(socketPathsForRuntimeKind('podman-machine', WIN32_HOST)).toEqual(['\\\\.\\pipe\\podman-machine-default'])
    expect(socketPathsForRuntimeKind('docker-desktop-wsl2', WIN32_HOST)).toEqual(['\\\\.\\pipe\\dockerDesktopLinuxEngine'])
    expect(socketPathsForRuntimeKind('colima', WIN32_HOST)).toEqual([])
    expect(socketPathsForRuntimeKind('docker-engine', WIN32_HOST)).toEqual([])

    const otherHost: HostFacts = { dockerHost: undefined, homeDir: '/home/bsd', platform: 'freebsd' }
    expect(socketPathsForRuntimeKind('docker-desktop', otherHost)).toEqual([])
    expect(socketPathsForRuntimeKind('custom', otherHost, ['/var/run/custom.sock'])).toEqual(['/var/run/custom.sock'])

    expect(isWindowsNamedPipe('\\\\.\\pipe\\docker_engine')).toBe(true)
    expect(isWindowsNamedPipe('\\\\?\\pipe\\dockerDesktopLinuxEngine')).toBe(true)
    expect(isWindowsNamedPipe('//./pipe/docker_engine')).toBe(true)
    expect(isWindowsNamedPipe('/var/run/docker.sock')).toBe(false)
  })

  it('places explicit socketPath first as sole candidate and honors DOCKER_HOST first in auto mode', () => {
    const explicit = specWith({ socketPath: '/srv/my-docker.sock' }, DARWIN_HOST)
    expect(resolveRuntimeSocketCandidates(explicit, DARWIN_HOST)).toEqual([
      { kind: 'custom', socketPath: '/srv/my-docker.sock', source: 'explicit-config' },
    ])

    const fromEnv = specWith({ socketPath: '' }, { ...DARWIN_HOST, dockerHost: 'unix:///Users/alice/.colima/default/docker.sock' })
    expect(resolveRuntimeSocketCandidates(fromEnv, { ...DARWIN_HOST, dockerHost: 'unix:///Users/alice/.colima/default/docker.sock' })).toEqual([
      { kind: 'colima', socketPath: '/Users/alice/.colima/default/docker.sock', source: 'docker-host-env' },
    ])

    const autoWithEnv = specWith({ socketPath: 'auto', probeOrder: ['orbstack', 'colima'] }, {
      ...DARWIN_HOST,
      dockerHost: 'unix:///srv/env.sock',
    })
    const candidates = resolveRuntimeSocketCandidates(autoWithEnv, {
      ...DARWIN_HOST,
      dockerHost: 'unix:///srv/env.sock',
    })
    expect(candidates[0]).toEqual({ kind: 'custom', socketPath: '/srv/env.sock', source: 'docker-host-env' })
    expect(candidates.slice(1).map(candidate => candidate.kind)).toEqual(['orbstack', 'colima', 'colima'])

    // Unsupported ambient DOCKER_HOST under `socketPath: auto` is ignored cleanly rather than throwing.
    const autoWithTcpEnv = specWith({ socketPath: 'auto', probeOrder: ['orbstack'] }, {
      ...DARWIN_HOST,
      dockerHost: 'tcp://127.0.0.1:2375',
    })
    expect(resolveRuntimeSocketCandidates(autoWithTcpEnv, {
      ...DARWIN_HOST,
      dockerHost: 'tcp://127.0.0.1:2375',
    })).toEqual([
      { kind: 'orbstack', socketPath: '/Users/alice/.orbstack/run/docker.sock', source: 'probe-order' },
    ])
  })

  it('orders candidates strictly by configured probeOrder including customSockets', () => {
    const spec = specWith({
      socketPath: 'auto',
      probeOrder: ['orbstack', 'custom', 'colima'],
      customSockets: ['/srv/engine-a.sock'],
    }, DARWIN_HOST)
    const candidates = resolveRuntimeSocketCandidates(spec, DARWIN_HOST)
    expect(candidates).toEqual([
      { kind: 'orbstack', socketPath: '/Users/alice/.orbstack/run/docker.sock', source: 'probe-order' },
      { kind: 'custom', socketPath: '/srv/engine-a.sock', source: 'custom-config' },
      { kind: 'colima', socketPath: '/Users/alice/.colima/default/docker.sock', source: 'probe-order' },
      { kind: 'colima', socketPath: '/Users/alice/.config/colima/default/docker.sock', source: 'probe-order' },
    ])
  })
})

describe('ordered Docker Engine API socket probing', () => {
  let tempDir: string
  const engines: FakeEngine[] = []
  const rawServers: { readonly server: Server; readonly sockets: Set<Socket> }[] = []

  beforeEach(async () => {
    tempDir = await mkdtemp('/tmp/orsus-dk4-')
  })

  afterEach(async () => {
    while (engines.length > 0) await engines.pop()?.close()
    while (rawServers.length > 0) {
      const entry = rawServers.pop()
      if (entry !== undefined) {
        for (const socket of entry.sockets) socket.destroy()
        await new Promise<void>((resolve) => { entry.server.close(() => { resolve() }) })
      }
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  async function startFakeEngine(filename: string): Promise<FakeEngine> {
    const engine = await FakeEngine.start(join(tempDir, filename))
    engines.push(engine)
    return engine
  }

  async function startRawSocket(filename: string, onConnection: (socket: Socket) => void): Promise<string> {
    const socketPath = join(tempDir, filename)
    const sockets = new Set<Socket>()
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.once('close', () => { sockets.delete(socket) })
      onConnection(socket)
    })
    rawServers.push({ server, sockets })
    await new Promise<void>((resolve) => { server.listen(socketPath, resolve) })
    return socketPath
  }

  it('skips missing, refused, and timed-out sockets and selects the first healthy Engine with full trace', async () => {
    const missingSocket = join(tempDir, 'missing.sock')
    const staleSocket = join(tempDir, 'stale.sock')
    await writeFile(staleSocket, '')
    const resetSocket = await startRawSocket('reset.sock', (socket) => { socket.destroy() })
    const hangingEngine = await startFakeEngine('hanging.sock')
    hangingEngine.rules.push({ match: () => true, status: 0, hang: true })
    const healthyEngine = await startFakeEngine('orbstack.sock')
    healthyEngine.version = {
      Version: '27.4.0',
      ApiVersion: '1.47',
      Arch: 'arm64',
      Components: [{ Name: 'Engine' }],
      Platform: { Name: 'Docker Engine - Community' },
    }
    healthyEngine.info = {
      Name: 'orbstack',
      OperatingSystem: 'OrbStack',
      Architecture: 'aarch64',
      NCPU: 6,
      MemTotal: 12 * 1024 * 1024 * 1024,
      SecurityOptions: ['name=seccomp,profile=builtin'],
      Runtimes: { runc: {} },
    }

    const candidates: readonly RuntimeSocketCandidate[] = [
      { kind: 'docker-desktop', socketPath: missingSocket, source: 'probe-order' },
      { kind: 'colima', socketPath: staleSocket, source: 'probe-order' },
      { kind: 'podman-machine', socketPath: resetSocket, source: 'probe-order' },
      { kind: 'docker-engine', socketPath: hangingEngine.socketPath, source: 'probe-order' },
      { kind: 'orbstack', socketPath: healthyEngine.socketPath, source: 'probe-order' },
    ]

    const result = await detectContainerRuntime({
      spec: specWith({ probeTimeoutMs: 80 }, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => candidates,
    })

    expect(result.status).toBe('available')
    if (result.status !== 'available') throw new Error('expected available')
    expect(result.runtime).toEqual({
      kind: 'orbstack',
      displayName: 'OrbStack',
      socketPath: healthyEngine.socketPath,
      engineVersion: '27.4.0',
      apiVersion: '1.47',
      arch: 'arm64',
      rootless: false,
      securityOptions: ['name=seccomp,profile=builtin'],
      runtimes: ['runc'],
      operatingSystem: 'OrbStack',
      cpus: 6,
      memoryBytes: 12 * 1024 * 1024 * 1024,
    })
    expect(result.checked.map(entry => ({
      kind: entry.kind,
      status: entry.status,
      reasonCode: entry.reasonCode,
      socketPath: entry.socketPath,
    }))).toEqual([
      { kind: 'docker-desktop', status: 'missing', reasonCode: 'socket_missing', socketPath: missingSocket },
      { kind: 'colima', status: 'unreachable', reasonCode: 'socket_unreachable', socketPath: staleSocket },
      { kind: 'podman-machine', status: 'unreachable', reasonCode: 'socket_unreachable', socketPath: resetSocket },
      { kind: 'docker-engine', status: 'timeout', reasonCode: 'probe_timeout', socketPath: hangingEngine.socketPath },
      { kind: 'orbstack', status: 'available', reasonCode: undefined, socketPath: healthyEngine.socketPath },
    ])
    // Capacity fit: 6 vCPU / 12 GiB fits Small (2/4) and Medium (4/8) but not Large (8/16).
    expect(result.sizePresets.map(preset => [preset.id, preset.fitsDetectedRuntime])).toEqual([
      ['small', true],
      ['medium', true],
      ['large', false],
    ])
    expect(result.defaultSizePreset).toBe('medium')
  })

  it('respects configured probeOrder when multiple healthy engines exist', async () => {
    const desktop = await startFakeEngine('desktop.sock')
    desktop.info = { OperatingSystem: 'Docker Desktop', NCPU: 4, MemTotal: 8 * 1024 * 1024 * 1024 }
    const colima = await startFakeEngine('colima.sock')
    colima.info = { Name: 'colima', OperatingSystem: 'Alpine Linux', NCPU: 8, MemTotal: 16 * 1024 * 1024 * 1024 }

    const colimaFirst = await detectContainerRuntime({
      spec: specWith({ probeOrder: ['colima', 'docker-desktop'] }, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [
        { kind: 'colima', socketPath: colima.socketPath, source: 'probe-order' },
        { kind: 'docker-desktop', socketPath: desktop.socketPath, source: 'probe-order' },
      ],
    })
    expect(colimaFirst.status).toBe('available')
    if (colimaFirst.status !== 'available') throw new Error('expected available')
    expect(colimaFirst.runtime.kind).toBe('colima')
    expect(colimaFirst.checked).toHaveLength(1)

    const desktopFirst = await detectContainerRuntime({
      spec: specWith({ probeOrder: ['docker-desktop', 'colima'] }, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [
        { kind: 'docker-desktop', socketPath: desktop.socketPath, source: 'probe-order' },
        { kind: 'colima', socketPath: colima.socketPath, source: 'probe-order' },
      ],
    })
    expect(desktopFirst.status).toBe('available')
    if (desktopFirst.status !== 'available') throw new Error('expected available')
    expect(desktopFirst.runtime.kind).toBe('docker-desktop')
    expect(desktopFirst.checked).toHaveLength(1)
  })

  it('honors explicit socketPath override ahead of all other sockets and does not fall back when down', async () => {
    const overrideEngine = await startFakeEngine('override.sock')
    overrideEngine.info = { OperatingSystem: 'Colima', NCPU: 4, MemTotal: 8 * 1024 * 1024 * 1024 }
    const otherEngine = await startFakeEngine('other.sock')
    otherEngine.info = { OperatingSystem: 'OrbStack' }

    const detected = await detectContainerRuntime({
      spec: specWith({ socketPath: overrideEngine.socketPath }, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [
        { kind: 'orbstack', socketPath: otherEngine.socketPath, source: 'probe-order' },
      ],
    })
    expect(detected.status).toBe('available')
    if (detected.status !== 'available') throw new Error('expected available')
    expect(detected.runtime.socketPath).toBe(overrideEngine.socketPath)
    expect(detected.runtime.kind).toBe('colima')
    expect(detected.checked).toHaveLength(1)
    expect(detected.checked[0]?.source).toBe('explicit-config')

    await overrideEngine.close()
    const failed = await detectContainerRuntime({
      spec: specWith({ socketPath: overrideEngine.socketPath }, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [
        { kind: 'orbstack', socketPath: otherEngine.socketPath, source: 'probe-order' },
      ],
    })
    expect(failed.status).toBe('unavailable')
    if (failed.status !== 'unavailable') throw new Error('expected unavailable')
    expect(failed.errorCode).toBe('ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(failed.checked).toHaveLength(1)
    expect(failed.checked[0]).toMatchObject({
      source: 'explicit-config',
      status: 'missing',
      reasonCode: 'socket_missing',
    })
  })

  it('detects every runtime kind accurately via Docker Engine API /version and /info', async () => {
    const matrix: readonly {
      readonly expectedKind: ContainerRuntimeKind
      readonly expectedName: string
      readonly platform: NodeJS.Platform
      readonly candidateKind: ContainerRuntimeKind
      readonly socketName: string
      readonly version: Record<string, unknown>
      readonly info: Record<string, unknown>
      readonly expectedRootless: boolean
    }[] = [
      {
        expectedKind: 'docker-desktop',
        expectedName: 'Docker Desktop',
        platform: 'darwin',
        candidateKind: 'docker-desktop',
        socketName: 'dd.sock',
        version: { Version: '27.2.0', ApiVersion: '1.46', Arch: 'arm64', Components: [{ Name: 'Engine' }] },
        info: { OperatingSystem: 'Docker Desktop', NCPU: 8, MemTotal: 16 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
      {
        expectedKind: 'colima',
        expectedName: 'Colima',
        platform: 'darwin',
        candidateKind: 'colima',
        socketName: 'colima.sock',
        version: { Version: '27.1.1', ApiVersion: '1.46', Arch: 'arm64', Components: [{ Name: 'Engine' }] },
        info: { Name: 'colima', OperatingSystem: 'Ubuntu 24.04', NCPU: 4, MemTotal: 8 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
      {
        expectedKind: 'orbstack',
        expectedName: 'OrbStack',
        platform: 'darwin',
        candidateKind: 'orbstack',
        socketName: 'orb.sock',
        version: { Version: '27.3.0', ApiVersion: '1.47', Arch: 'arm64', Components: [{ Name: 'Engine' }] },
        info: { OperatingSystem: 'OrbStack', Name: 'orbstack', NCPU: 10, MemTotal: 16 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
      {
        expectedKind: 'podman-machine',
        expectedName: 'Podman Machine',
        platform: 'darwin',
        candidateKind: 'podman-machine',
        socketName: 'podman-machine.sock',
        version: { Version: '5.2.0', ApiVersion: '1.41', Arch: 'arm64', Components: [{ Name: 'Podman Engine' }] },
        info: { OperatingSystem: 'Fedora Linux 40', Host: { Security: { Rootless: true } }, NCPU: 4, MemTotal: 8 * 1024 * 1024 * 1024 },
        expectedRootless: true,
      },
      {
        expectedKind: 'podman-rootless',
        expectedName: 'Podman (rootless)',
        platform: 'linux',
        candidateKind: 'podman-rootless',
        socketName: 'podman-rootless.sock',
        version: { Version: '5.3.1', ApiVersion: '1.41', Arch: 'amd64', Components: [{ Name: 'Podman Engine' }] },
        info: { SecurityOptions: ['name=rootless', 'name=seccomp,profile=builtin'], NCPU: 8, MemTotal: 32 * 1024 * 1024 * 1024 },
        expectedRootless: true,
      },
      {
        expectedKind: 'docker-engine',
        expectedName: 'Docker Engine',
        platform: 'linux',
        candidateKind: 'docker-engine',
        socketName: 'docker-linux.sock',
        version: { Version: '27.5.0', ApiVersion: '1.47', Arch: 'amd64', Components: [{ Name: 'Engine' }], Platform: { Name: 'Docker Engine - Community' } },
        info: { OperatingSystem: 'Debian GNU/Linux 12', NCPU: 16, MemTotal: 64 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
      {
        expectedKind: 'docker-desktop-wsl2',
        expectedName: 'Docker Desktop (WSL2)',
        platform: 'win32',
        candidateKind: 'docker-desktop-wsl2',
        socketName: 'wsl2.sock',
        version: { Version: '27.3.1', ApiVersion: '1.47', Arch: 'amd64', Components: [{ Name: 'Engine' }] },
        info: { OperatingSystem: 'Docker Desktop', KernelVersion: '5.15.153.1-microsoft-standard-WSL2', NCPU: 8, MemTotal: 16 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
      {
        expectedKind: 'custom',
        expectedName: 'Custom Container Engine',
        platform: 'linux',
        candidateKind: 'custom',
        socketName: 'custom.sock',
        version: { Version: '1.2.3', ApiVersion: '1.45', Components: [] },
        info: { Architecture: 'x86_64', NCPU: 2, MemTotal: 4 * 1024 * 1024 * 1024 },
        expectedRootless: false,
      },
    ]

    for (const item of matrix) {
      const engine = await startFakeEngine(item.socketName)
      engine.version = item.version
      engine.info = item.info
      const host: HostFacts = { dockerHost: undefined, homeDir: tempDir, platform: item.platform, arch: 'x64' }
      const result = await detectContainerRuntime({
        spec: specWith({}, host),
        host,
        runtimeCandidates: () => [{ kind: item.candidateKind, socketPath: engine.socketPath, source: 'probe-order' }],
      })
      expect(result.status, item.expectedKind).toBe('available')
      if (result.status !== 'available') throw new Error(`expected ${item.expectedKind} available`)
      expect(result.runtime.kind, item.expectedKind).toBe(item.expectedKind)
      expect(result.runtime.displayName, item.expectedKind).toBe(item.expectedName)
      expect(result.runtime.rootless, item.expectedKind).toBe(item.expectedRootless)
      expect(result.runtime.socketPath, item.expectedKind).toBe(engine.socketPath)
      expect(result.runtime.cpus).toBeGreaterThan(0)
      expect(result.runtime.memoryBytes).toBeGreaterThan(0)
    }
  })

  it('skips incompatible or API-failing engines and records structured reason codes', async () => {
    const oldApi = await startFakeEngine('old-api.sock')
    oldApi.version = { Version: '27.0.0', ApiVersion: '1.40', Components: [{ Name: 'Engine' }] }

    const oldDocker = await startFakeEngine('old-docker.sock')
    oldDocker.version = { Version: '20.10.24', ApiVersion: '1.41', Components: [{ Name: 'Engine' }], Platform: { Name: 'Docker Engine - Community' } }

    const rootful = await startFakeEngine('rootful.sock')
    rootful.info = { SecurityOptions: [], Runtimes: { runc: {} } }

    const badProtocol = await startFakeEngine('bad-proto.sock')
    badProtocol.rules.push({ match: request => request.path === '/version', status: 200, body: 'not-json' })

    const apiFail = await startFakeEngine('api-fail.sock')
    apiFail.rules.push({ match: request => request.path === '/version', status: 500, message: 'daemon broken' })

    const rootlessOk = await startFakeEngine('rootless-ok.sock')
    rootlessOk.version = { Version: '5.2.0', ApiVersion: '1.41', Components: [{ Name: 'Podman Engine' }] }
    rootlessOk.info = { SecurityOptions: ['name=rootless'], Runtimes: { runc: {}, runsc: {} } }

    const result = await detectContainerRuntime({
      spec: specWith({ rootlessDaemon: 'require', runtimeClass: 'runsc' }, LINUX_HOST),
      host: LINUX_HOST,
      runtimeCandidates: () => [
        { kind: 'docker-engine', socketPath: oldApi.socketPath, source: 'probe-order' },
        { kind: 'docker-engine', socketPath: oldDocker.socketPath, source: 'probe-order' },
        { kind: 'docker-engine', socketPath: rootful.socketPath, source: 'probe-order' },
        { kind: 'docker-engine', socketPath: badProtocol.socketPath, source: 'probe-order' },
        { kind: 'docker-engine', socketPath: apiFail.socketPath, source: 'probe-order' },
        { kind: 'podman-rootless', socketPath: rootlessOk.socketPath, source: 'probe-order' },
      ],
    })
    expect(result.status).toBe('available')
    if (result.status !== 'available') throw new Error('expected available')
    expect(result.runtime.kind).toBe('podman-rootless')
    expect(result.checked.map(entry => [entry.status, entry.reasonCode])).toEqual([
      ['incompatible', 'engine_api_too_old'],
      ['incompatible', 'docker_engine_too_old'],
      ['incompatible', 'rootless_required'],
      ['error', 'protocol_error'],
      ['error', 'api_error'],
      ['available', undefined],
    ])
  })

  it('returns structured ENVIRONMENT_PROVIDER_UNAVAILABLE and per-OS onboarding for darwin, win32, linux, and other', async () => {
    const missingSocket = join(tempDir, 'none.sock')

    for (const [platform, expectedIds] of [
      ['darwin', ['darwin-docker-desktop', 'darwin-colima']],
      ['win32', ['win32-docker-desktop-wsl2']],
      ['linux', ['linux-docker-engine', 'linux-podman-rootless']],
      ['freebsd', ['other-custom-engine']],
    ] as const) {
      const host: HostFacts = { dockerHost: undefined, homeDir: tempDir, platform }
      const result = await detectContainerRuntime({
        spec: specWith({}, host),
        host,
        runtimeCandidates: () => [{ kind: 'docker-desktop', socketPath: missingSocket, source: 'probe-order' }],
      })
      expect(result.status, platform).toBe('unavailable')
      if (result.status !== 'unavailable') throw new Error(`expected unavailable on ${platform}`)
      expect(result.errorCode).toBe('ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(result.onboarding.platform).toBe(normalizeOnboardingPlatform(platform))
      expect(result.onboarding.options.map(option => option.id)).toEqual([...expectedIds])
      expect(result.onboarding.disabledReasonKey).toBe('containerRuntime.unavailable.dockDisabledReason')
      expect(result.onboarding.retryActionKey).toBe('containerRuntime.onboarding.action.recheck')
      expect(result.onboarding.sizePresets.map(preset => ({
        id: preset.id,
        cpus: preset.cpus,
        memoryMiB: preset.memoryMiB,
        diskGiB: preset.diskGiB,
        isDefault: preset.isDefault,
      }))).toEqual([
        { id: 'small', cpus: 2, memoryMiB: 4096, diskGiB: 20, isDefault: false },
        { id: 'medium', cpus: 4, memoryMiB: 8192, diskGiB: 40, isDefault: true },
        { id: 'large', cpus: 8, memoryMiB: 16384, diskGiB: 80, isDefault: false },
      ])
      expect(result.onboarding.defaultSizePreset).toBe('medium')
      for (const option of result.onboarding.options) {
        expect(option.installUrl).toMatch(/^https:\/\//u)
        expect(option.stepKeys.length).toBeGreaterThan(0)
      }
    }

    // Tailored remediation keys surface compatibility and stopped-daemon guidance when observed.
    const onboarding = buildContainerRuntimeOnboarding('darwin', specWith({}, DARWIN_HOST), [
      {
        kind: 'docker-desktop',
        displayName: 'Docker Desktop',
        source: 'probe-order',
        socketPath: '/Users/a/.docker/run/docker.sock',
        status: 'incompatible',
        durationMs: 2,
        reasonCode: 'rootless_required',
        reason: 'rootless required',
      },
      {
        kind: 'colima',
        displayName: 'Colima',
        source: 'probe-order',
        socketPath: '/Users/a/.colima/default/docker.sock',
        status: 'timeout',
        durationMs: 100,
        reasonCode: 'probe_timeout',
        reason: 'timed out',
      },
    ])
    expect(onboarding.remediationKeys).toEqual([
      'containerRuntime.remediation.checkCompatibility',
      'containerRuntime.remediation.startExistingRuntime',
      'containerRuntime.remediation.installRuntime',
      'containerRuntime.remediation.configureCustomSocket',
    ])

    // Without capacity info, fitsDetectedRuntime is omitted.
    const presetsWithoutCapacity = buildSizePresetsMetadata(specWith({}, DARWIN_HOST))
    expect(presetsWithoutCapacity.every(preset => preset.fitsDetectedRuntime === undefined)).toBe(true)
  })

  it('never falls back to host on provision when no container runtime answers', async () => {
    const missingSocket = join(tempDir, 'absent.sock')
    const provider = new DockerEnvironmentProvider({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [{ kind: 'docker-desktop', socketPath: missingSocket, source: 'probe-order' }],
    })
    try {
      const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(error.message).toContain('refusing to fall back to the Host')
      expect(error.message).not.toContain(tempDir)
    } finally {
      await provider.dispose()
    }

    // Also verify end-to-end through ctx.environments with host + docker registered: resolve never silently picks host.
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-15T00:00:00Z')) }), EnvironmentConfig({
        providers: ['docker'],
        defaultImage: IMAGE,
      }))
      await ctx.plugin(createEnvironmentDockerPlugin({
        host: DARWIN_HOST,
        runtimeCandidates: () => [{ kind: 'docker-desktop', socketPath: missingSocket, source: 'probe-order' }],
      }), Config({ socketPath: '', dataStreams: 'admin-only', probeTimeoutMs: 100 }))

      const err = await expectCode(ctx.environments.resolve({}), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(err.probeResults?.[0]).toMatchObject({ kind: 'docker', available: false })
      expect(JSON.stringify(err.probeResults)).not.toContain(tempDir)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('exposes ctx.containerRuntime and read-only remote for live query, re-probe, multi-source separation, and clean disposal', async () => {
    const socketPath = join(tempDir, 'late-colima.sock')
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-15T00:00:00Z')) }), EnvironmentConfig({
      providers: ['docker'],
      defaultImage: IMAGE,
    }))
    ctx.environments.registerProvider(stubProvider('ssh', 'remote'))
    ctx.environments.registerProvider(stubProvider('apple-container', 'vm'))
    ctx.environments.registerProvider(stubProvider('cloud-sandbox', 'remote'))
    ctx.environments.registerProvider(stubProvider('custom-lab', 'container'))

    const dockerFiber = await ctx.plugin(createEnvironmentDockerPlugin({
      host: DARWIN_HOST,
      runtimeCandidates: () => [{ kind: 'colima', socketPath, source: 'probe-order' }],
    }), Config({
      socketPath: '',
      dataStreams: 'admin-only',
      probeTimeoutMs: 120,
      probeOrder: ['colima', 'docker-desktop'],
    }))

    try {
      expect(ctx.containerRuntime.peekLastDetection()).toBeUndefined()
      expect(() => { ctx.containerRuntime.useRegistryMirror('two words') }).toThrow('not a container registry address')
      const remote = createContainerRuntimeRemote(ctx.containerRuntime)

      // Cold concurrent getStatus() calls share one probe and report unavailable with multi-source separation.
      const [statusA, statusB] = await Promise.all([remote.status(), ctx.containerRuntime.getStatus()])
      expect(statusA.canProvisionLocalContainer).toBe(false)
      expect(statusB.canProvisionLocalContainer).toBe(false)
      expect(statusA.localContainer.status).toBe('unavailable')
      if (statusA.localContainer.status !== 'unavailable') throw new Error('expected unavailable')
      expect(statusA.localContainer.errorCode).toBe('ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(statusA.localContainer.onboarding.platform).toBe('darwin')
      expect(statusA.hasExplicitSocketOverride).toBe(false)
      expect(statusA.probeOrder).toEqual(['colima', 'docker-desktop'])
      expect(statusA.probeTimeoutMs).toBe(120)
      expect(statusA.hasAlternativeIsolatedProvider).toBe(true)
      expect(statusA.otherProviders).toEqual([
        { kind: 'host', category: 'host', isHost: true },
        { kind: 'ssh', category: 'remote-ssh', isHost: false },
        { kind: 'apple-container', category: 'local-vm', isHost: false },
        { kind: 'cloud-sandbox', category: 'cloud', isHost: false },
        { kind: 'custom-lab', category: 'other', isHost: false },
      ])
      expect(ctx.containerRuntime.peekLastDetection()?.status).toBe('unavailable')
      expect(remote.onboarding('win32').options[0]?.id).toBe('win32-docker-desktop-wsl2')
      expect(ctx.containerRuntime.getSizePresets().map(preset => preset.id)).toEqual(['small', 'medium', 'large'])

      // Start Colima after boot and trigger live re-probe through the read-only remote.
      const colima = await startFakeEngine('late-colima.sock')
      colima.info = {
        Name: 'colima',
        OperatingSystem: 'Alpine Linux',
        Architecture: 'aarch64',
        NCPU: 4,
        MemTotal: 8 * 1024 * 1024 * 1024,
      }
      const refreshed = await remote.reprobe()
      expect(refreshed.canProvisionLocalContainer).toBe(true)
      expect(refreshed.localContainer.status).toBe('available')
      if (refreshed.localContainer.status !== 'available') throw new Error('expected available')
      expect(refreshed.localContainer.runtime).toMatchObject({
        kind: 'colima',
        displayName: 'Colima',
        socketPath,
        arch: 'arm64',
        cpus: 4,
        memoryBytes: 8 * 1024 * 1024 * 1024,
      })
      expect(ctx.containerRuntime.getSizePresets().map(preset => [preset.id, preset.fitsDetectedRuntime])).toEqual([
        ['small', true],
        ['medium', true],
        ['large', false],
      ])

      // Verify clean teardown while an in-flight probe is hanging: dispose aborts and reaches quiescence.
      const hanging = await startFakeEngine('hang-dispose.sock')
      hanging.rules.push({ match: () => true, status: 0, hang: true })
      const runtimeService = ctx.containerRuntime
      const hangingCtx = new Context()
      await mountMemoryStorageDomain(hangingCtx, { media: new MemoryStorageMedia() })
      await hangingCtx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-15T00:00:00Z')) }), EnvironmentConfig({
        providers: ['docker'],
      }))
      const hangingFiber = await hangingCtx.plugin(createEnvironmentDockerPlugin({
        host: DARWIN_HOST,
        runtimeCandidates: () => [{ kind: 'colima', socketPath: hanging.socketPath, source: 'probe-order' }],
      }), Config({ socketPath: '', dataStreams: 'admin-only', probeTimeoutMs: 5000 }))
      const hangingService = hangingCtx.containerRuntime
      const pendingProbe = hangingService.reprobe()
      await hangingFiber.dispose()
      await expectCode(pendingProbe, 'ENVIRONMENT_CLOSED')
      await expectCode(hangingService.getStatus(), 'ENVIRONMENT_CLOSED')
      await expectCode(hangingService.detect(), 'ENVIRONMENT_CLOSED')
      await expectCode(hangingService.reprobe(), 'ENVIRONMENT_CLOSED')
      expect(hangingCtx.get('containerRuntime')).toBeUndefined()
      await hangingCtx.fiber.dispose()

      // Dispose the main docker fiber and confirm ctx.containerRuntime is withdrawn and rejects further calls.
      await dockerFiber.dispose()
      expect(ctx.get('containerRuntime')).toBeUndefined()
      await expectCode(runtimeService.getStatus(), 'ENVIRONMENT_CLOSED')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('categorizes cloud and other provider kinds cleanly and works with EngineClient.ping', async () => {
    expect(categorizeRegisteredProvider('cloud')).toEqual({ kind: 'cloud', category: 'cloud', isHost: false })
    expect(categorizeRegisteredProvider('host')).toEqual({ kind: 'host', category: 'host', isHost: true })

    const engine = await startFakeEngine('ping.sock')
    const client = new EngineClient({ socketPath: engine.socketPath, apiVersion: '', requestTimeoutMs: 500 })
    await expect(client.ping(undefined, 200)).resolves.toBe(true)
  })

  it('handles caller aborts, failed cold probes, partial capacity metadata, and idempotent dispose', async () => {
    const cpuOnly = buildSizePresetsMetadata(specWith({}, DARWIN_HOST), { cpus: 4 })
    expect(cpuOnly.map(preset => [preset.id, preset.fitsDetectedRuntime])).toEqual([
      ['small', true],
      ['medium', true],
      ['large', false],
    ])
    const memOnly = buildSizePresetsMetadata(specWith({}, DARWIN_HOST), { memoryBytes: 8 * 1024 * 1024 * 1024 })
    expect(memOnly.map(preset => [preset.id, preset.fitsDetectedRuntime])).toEqual([
      ['small', true],
      ['medium', true],
      ['large', false],
    ])

    let failNext = true
    const service = new ContainerRuntimeServiceImpl({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      detect: async (signal) => {
        if (signal?.aborted) throw signal.reason
        if (failNext) {
          failNext = false
          throw new Error('transient probe failure')
        }
        return {
          status: 'unavailable',
          errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          checked: [],
          onboarding: buildContainerRuntimeOnboarding('darwin', specWith({}, DARWIN_HOST)),
          probedAt: 1,
        }
      },
      listProviders: () => ['host'],
      useRegistryMirror: () => undefined,
    })

    const alreadyAborted = new AbortController()
    alreadyAborted.abort(new Error('cancelled-before'))
    await expect(service.detect(alreadyAborted.signal)).rejects.toThrow('cancelled-before')
    await expect(service.getStatus(alreadyAborted.signal)).rejects.toThrow('cancelled-before')
    await expect(service.getStatus()).rejects.toThrow('transient probe failure')
    // A subsequent cold getStatus succeeds after the failed cold probe cleared itself, and caches subsequent calls.
    const recovered = await service.getStatus()
    expect(recovered.canProvisionLocalContainer).toBe(false)
    const cached = await service.getStatus()
    expect(cached.canProvisionLocalContainer).toBe(false)
    expect(service.getOnboarding().platform).toBe('darwin')

    // Non-aborted caller signal works with detect(), and getOnboarding() clears unavailable trace once available.
    const liveController = new AbortController()
    await expect(service.detect(liveController.signal)).resolves.toMatchObject({ status: 'unavailable' })

    // Verify dispose racing a non-signal-aware detect resolves with ENVIRONMENT_CLOSED and never caches stale state.
    const gate = Promise.withResolvers<undefined>()
    const racingService = new ContainerRuntimeServiceImpl({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      detect: async () => {
        await gate.promise
        return {
          status: 'unavailable',
          errorCode: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
          checked: [],
          onboarding: buildContainerRuntimeOnboarding('darwin', specWith({}, DARWIN_HOST)),
          probedAt: 2,
        }
      },
      listProviders: () => ['host'],
      useRegistryMirror: () => undefined,
    })
    const pendingCold = racingService.getStatus()
    const disposing = racingService.dispose()
    gate.resolve(undefined)
    await disposing
    await expectCode(pendingCold, 'ENVIRONMENT_CLOSED')
    expect(racingService.peekLastDetection()).toBeUndefined()

    // Verify default onboarding when cached runtime is available.
    const availService = new ContainerRuntimeServiceImpl({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      detect: async () => ({
        status: 'available',
        runtime: {
          kind: 'colima',
          displayName: 'Colima',
          socketPath: '/Users/alice/.colima/default/docker.sock',
          engineVersion: '27.1.0',
          apiVersion: '1.46',
          arch: 'arm64',
          rootless: false,
          securityOptions: [],
          runtimes: ['runc'],
        },
        checked: [],
        sizePresets: buildSizePresetsMetadata(specWith({}, DARWIN_HOST)),
        defaultSizePreset: 'medium',
        probedAt: 3,
      }),
      listProviders: () => ['host', 'docker'],
      useRegistryMirror: () => undefined,
    })
    await availService.getStatus()
    expect(availService.getOnboarding().platform).toBe('darwin')
    await availService.dispose()

    // Verify abort between candidate probes and unexpected non-EngineError propagation in detectContainerRuntime.
    const abortBetween = new AbortController()
    await expect(detectContainerRuntime({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [
        { kind: 'docker-desktop', socketPath: join(tempDir, 's1.sock'), source: 'probe-order' },
        { kind: 'colima', socketPath: join(tempDir, 's2.sock'), source: 'probe-order' },
      ],
      pathExists: () => {
        abortBetween.abort(new Error('mid-loop-abort'))
        return false
      },
    }, abortBetween.signal)).rejects.toThrow('mid-loop-abort')

    await expect(detectContainerRuntime({
      spec: specWith({}, DARWIN_HOST),
      host: DARWIN_HOST,
      runtimeCandidates: () => [{ kind: 'colima', socketPath: join(tempDir, 'boom.sock'), source: 'probe-order' }],
      pathExists: () => true,
      engineFactory: () => ({
        version: () => Promise.reject(new TypeError('unexpected-boom')),
      }) as EngineClient,
    })).rejects.toThrow('unexpected-boom')

    await service.dispose()
    // Second dispose is idempotent.
    await service.dispose()
  })
})
