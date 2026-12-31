import { chmod, mkdir, stat, symlink, writeFile } from 'node:fs/promises'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EnvironmentId, ImageRef, type RemoteHelperConnection } from '@moonweaveai/orsus-experimental-environment'
import { ExecStdioTransport, RemoteHelperTransportError, SSH_PROTOCOL_VERSION, type HelperTransport } from '@moonweaveai/orsus-remote-helper'
import {
  DockerEnvironmentProvider,
  prepareSocketDirectory,
  socketDirectoryOf,
  type ConfigInput,
  type EgressMount,
  type EgressRelay,
  type EgressRequest,
  type EgressSeam,
  type HelperClientFactory,
} from '../src/index.ts'
import { bridgeCommandOf, STREAM_BRIDGE_REAP_SCRIPT } from '../src/bridge-script.ts'
import { FakeEngine, frame, HELPER_HASH } from './support/fake-engine.ts'
import { DIGEST, dockerSpec, ENV_ID, expectCode, IMAGE, privateRoot, removeRoot, specFor, HOST } from './support/fixtures.ts'
import { createFakeHelpers, type FakeHelpers } from './support/helpers.ts'

const NAME = 'orsus-env_1'

let engine: FakeEngine
let root: string
let helpers: FakeHelpers
let provider: DockerEnvironmentProvider

interface Built {
  readonly config?: ConfigInput
  readonly egress?: EgressSeam
  readonly factory?: HelperClientFactory | 'default'
}

function build(options: Built = {}): DockerEnvironmentProvider {
  return new DockerEnvironmentProvider({
    spec: dockerSpec(engine.socketPath, root, options.config),
    helpers: options.factory === 'default' ? undefined : options.factory ?? helpers.factory,
    egress: options.egress,
  })
}

interface FakeEgress {
  readonly seam: EgressSeam
  readonly attaches: EgressRequest[]
  readonly releases: { count: number; fails: boolean }
}

interface FakeEgressOverrides {
  env?: Record<string, string>
  mounts?: EgressMount[]
  relays?: EgressRelay[]
  fails?: () => Error | undefined
}

function fakeEgress(overrides: FakeEgressOverrides = {}): FakeEgress {
  const attaches: EgressRequest[] = []
  const releases = { count: 0, fails: false }
  return {
    attaches,
    releases,
    seam: {
      attach: (request) => {
        attaches.push(request)
        const failure = overrides.fails?.()
        if (failure !== undefined) return Promise.reject(failure)
        return Promise.resolve({
          env: overrides.env ?? { HTTPS_PROXY: 'http://127.0.0.1:3128' },
          extraHosts: ['gateway.orsus.internal:127.0.0.1'],
          mounts: overrides.mounts ?? [{ source: '/host/egress/abc', target: '/run/orsus-egress', readOnly: true }],
          connect: () => { throw new Error('unused') },
          relays: overrides.relays ?? [
            { kind: 'tcp', port: 3128, socket: '/run/orsus-egress/p.sock' },
            { kind: 'dns', port: 5353, socket: '/run/orsus-egress/d.sock' },
          ],
          release: () => {
            releases.count++
            return releases.fails ? Promise.reject(new Error('detach failed')) : Promise.resolve()
          },
        })
      },
    },
  }
}

beforeEach(async () => {
  engine = await FakeEngine.start()
  engine.images.add(IMAGE)
  root = await privateRoot()
  helpers = createFakeHelpers()
  provider = build()
})

afterEach(async () => {
  await provider.dispose().then(undefined, () => undefined)
  await engine.close()
  await removeRoot(root)
})

async function created(target: DockerEnvironmentProvider = provider): Promise<string> {
  return (await target.create(specFor(), ENV_ID)).instanceId
}

async function running(target: DockerEnvironmentProvider = provider): Promise<string> {
  const instanceId = await created(target)
  await target.start(instanceId)
  return instanceId
}

function helperConnection(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

describe('probe', () => {
  it('reports an available Engine with its flavor and version', async () => {
    await expect(provider.probe()).resolves.toEqual({ available: true, isolation: 'container', runtime: 'docker-engine 27.1.0' })
    expect(provider.kind).toBe('docker')
    expect(provider.isolation).toBe('container')
  })

  it('recognizes rootless Podman', async () => {
    engine.version = { Version: '5.2.0', ApiVersion: '1.41', Components: [{ Name: 'Podman Engine' }] }
    engine.info = { SecurityOptions: ['name=rootless'] }
    await expect(build({ config: { dataStreams: 'admin-only' } }).probe()).resolves.toMatchObject({ available: true, runtime: 'podman 5.2.0 (rootless)' })
  })

  it('names an unreachable socket without its path', async () => {
    await engine.close()
    const result = await provider.probe()
    expect(result).toMatchObject({ available: false, isolation: 'container' })
    expect(result.reason).toContain('not reachable')
    expect(result.reason).not.toContain('/tmp')
    engine = await FakeEngine.start()
  })

  it('refuses an Engine API older than configured', async () => {
    engine.version = { ...engine.version, ApiVersion: '1.40' }
    expect((await provider.probe()).reason).toContain('older than the required 1.41')
    expect((await build({ config: { apiVersion: '1.44' } }).probe()).reason).toContain('older than the configured 1.44')
  })

  it('refuses Docker Engine 20.10.24 and older because internal networks add a default route', async () => {
    for (const version of ['19.03.15', '20.9.9', '20.10.0', '20.10.24', '20.10.24+dfsg1']) {
      engine.version = { ...engine.version, Version: version, ApiVersion: '1.41' }
      const result = await provider.probe()
      expect(result.available, version).toBe(false)
      expect(result.reason, version).toContain('20.10.24')
      expect(result.reason, version).toContain('--internal')
    }
    engine.info = { OperatingSystem: 'Colima', Runtimes: { runc: {} } }
    engine.version = { ...engine.version, Version: '20.10.24', ApiVersion: '1.41' }
    expect((await build({ config: { dataStreams: 'admin-only' } }).probe()).available).toBe(false)
    for (const version of ['20.10.25', '20.11.0', '23.0.0', '27.1.0', 'dev']) {
      engine.info = { Runtimes: { runc: {} } }
      engine.version = { ...engine.version, Version: version, ApiVersion: '1.41' }
      expect((await provider.probe()).available, version).toBe(true)
    }
    engine.version = { Version: '20.10.24', ApiVersion: '1.41', Components: [] }
    expect((await provider.probe()).available).toBe(true)
  })

  it('refuses a rootful daemon only when rootless is required', async () => {
    const strict = build({ config: { rootlessDaemon: 'require', dataStreams: 'admin-only' } })
    expect((await strict.probe()).reason).toContain('runs as root')
    engine.info = { SecurityOptions: ['name=rootless'] }
    expect((await strict.probe()).available).toBe(true)
  })

  it('requires a configured runtime class to exist on the Engine', async () => {
    const sandboxed = build({ config: { runtimeClass: 'runsc' } })
    expect((await sandboxed.probe()).reason).toContain("no OCI runtime named 'runsc'")
    engine.info = { Runtimes: { runc: {}, runsc: {} } }
    expect((await sandboxed.probe()).available).toBe(true)
  })

  it('refuses data-stream sockets on VM-backed and rootless Engines but accepts admin-only', async () => {
    engine.info = { OperatingSystem: 'Colima', Runtimes: { runc: {} } }
    expect((await provider.probe()).reason).toContain('VM that cannot deliver Unix sockets')
    expect((await build({ config: { dataStreams: 'admin-only' } }).probe()).available).toBe(true)
    engine.info = { SecurityOptions: ['name=rootless'], Runtimes: { runc: {} } }
    expect((await provider.probe()).reason).toContain('user remapping')
    expect((await build({ config: { dataStreams: 'admin-only' } }).probe()).available).toBe(true)
  })

  it('rejects when cancelled before or during the probe', async () => {
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.probe(controller.signal)).rejects.toThrow('before')
    const during = new AbortController()
    engine.rules.push({ match: () => true, status: 0, hang: true })
    const pending = provider.probe(during.signal)
    during.abort(new Error('during'))
    await expect(pending).rejects.toThrow('during')
  })
})

describe('create', () => {
  it('creates an internal network, scoped volumes, a private socket directory, and a stopped container', async () => {
    const result = await provider.create(specFor(), ENV_ID)
    expect(result).toEqual({ instanceId: NAME, workspacePath: '/workspace' })
    expect(engine.networks.get('orsus-net-env_1')?.body).toMatchObject({ Internal: true, Labels: { 'orsus.prefix': 'orsus', 'orsus.environment': 'env_1' } })
    expect([...engine.volumes.keys()]).toEqual(['orsus-vol-env_1-workspace'])
    const container = engine.containers.get(NAME)
    expect(container?.running).toBe(false)
    expect(container?.body.HostConfig).toMatchObject({ Privileged: false, NetworkMode: 'orsus-net-env_1', CapDrop: ['ALL'], ReadonlyRootfs: true })
    expect((await stat(root)).mode & 0o777).toBe(0o700)
    expect((await stat(socketDirectoryOf(root, ENV_ID))).mode & 0o777).toBe(0o700)
    expect(engine.pulls).toEqual([])
  })

  it('pulls a missing image and passes the configured platform', async () => {
    engine.images.clear()
    const arm = build({ config: { platform: 'linux/arm64' } })
    await arm.create(specFor(), ENV_ID)
    expect(engine.pulls).toEqual([IMAGE])
    expect(engine.requestsMatching('POST', /images\/create/u)[0]?.query.get('platform')).toBe('linux/arm64')
    expect(engine.requestsMatching('POST', /containers\/create/u)[0]?.query.get('platform')).toBe('linux/arm64')
  })

  it('refuses an image other than the pinned one and retries one shared import for two desktops', async () => {
    const archive = join(root, 'image.tar')
    await writeFile(archive, '{}')
    const install = vi.fn(async (_platform: string, load: (path: string) => Promise<void>) => { await load(archive) })
    const images = {
      serves: () => true,
      ids: async () => [DIGEST],
      entry: async () => ({ archive: 'image.tar', url: 'https://example.test/image.tar', size: 2, sha256: 'a'.repeat(64), ids: [DIGEST] }),
      install,
    }
    provider = new DockerEnvironmentProvider({ spec: dockerSpec(engine.socketPath, root, { pull: 'never' }), images })
    engine.images.clear()
    await expectCode(created(), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.containers.size).toBe(0)
    engine.loadedImage = DIGEST
    await Promise.all([created(), provider.create(specFor(), EnvironmentId('env_2'))])
    expect(install).toHaveBeenCalledTimes(2)
    expect(engine.requestsMatching('POST', /images\/load/u)).toHaveLength(2)
    expect(engine.containers.get(NAME)?.body.Image).toBe(DIGEST)
    expect(engine.pulls).toEqual([])
  })

  it('uses an imported computer image and an engine the person already runs', async () => {
    const images = {
      serves: () => true,
      ids: async () => [DIGEST],
      entry: async () => ({ archive: 'a.tar', url: 'https://example.test/a.tar', size: 1, sha256: 'a'.repeat(64), ids: [DIGEST] }),
      install: vi.fn(),
    }
    const ensure = vi.fn(async () => '/unused')
    const present = new DockerEnvironmentProvider({
      spec: dockerSpec('auto', root), images, managed: { preferPresent: true, ensure, stop: async () => {} },
      host: HOST, socketCandidates: () => [engine.socketPath],
    })
    engine.images.add(DIGEST)
    expect((await present.prepareRuntime()).available).toBe(true)
    await present.prepareComputerImage()
    expect(images.install).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
  })

  it.each(['x64', 'arm64'])('finds the imported computer image under the release’s own id on %s', async (arch) => {
    const loaded = `sha256:${'e'.repeat(64)}`
    const ids = vi.fn(async () => [loaded])
    const images = { serves: () => true, ids, entry: async () => { throw new Error('unused') }, install: vi.fn() }
    provider = new DockerEnvironmentProvider({
      spec: dockerSpec(engine.socketPath, root), images, host: { ...HOST, arch },
    })
    engine.images.clear()
    expect(await provider.hasImage(IMAGE)).toBe(false)
    engine.images.add(loaded)
    expect(await provider.hasImage(IMAGE)).toBe(true)
    expect(ids).toHaveBeenLastCalledWith(arch === 'arm64' ? 'linux/arm64' : 'linux/amd64')
    expect(images.install).not.toHaveBeenCalled()
  })

  it('switches automatic data streams to admin-only for a rootless Engine and refuses Windows containers', async () => {
    engine.info = { SecurityOptions: ['name=rootless'], Runtimes: { runc: {} } }
    expect((await build({ config: { dataStreams: '' } }).probe()).available).toBe(true)
    engine.info = { OperatingSystem: 'Microsoft Windows Server 2025', Runtimes: {} }
    expect((await provider.probe()).reason).toContain('Linux containers')
  })

  it('uses the pinned local image ID and rejects a different local build', async () => {
    engine.images.clear()
    engine.images.add('orsus/env-core:local')
    expect(await provider.hasImage(IMAGE)).toBe(false)
    engine.images.add(DIGEST)
    expect(await provider.hasImage(IMAGE)).toBe(true)
    await provider.create(specFor(), ENV_ID)
    expect(engine.pulls).toEqual([])
    expect(engine.containers.get(NAME)?.body.Image).toBe(DIGEST)
  })

  it.each([
    [IMAGE, `mirror.example.com/${IMAGE}`],
    [IMAGE.replace('orsus/', ''), `mirror.example.com/library/${IMAGE.replace('orsus/', '')}`],
    [`ghcr.io/team/${IMAGE}`, `mirror.example.com/team/${IMAGE}`],
  ])('pulls %s through a registry mirror and runs the image it pulled', async (image, mirrored) => {
    engine.images.clear()
    provider.useRegistryMirror(' https://mirror.example.com/ ')
    await provider.create(specFor({ image: ImageRef(image) }), ENV_ID)
    expect(engine.pulls).toEqual([mirrored])
    expect(engine.containers.get(NAME)?.body.Image).toBe(mirrored)
    provider.useRegistryMirror('')
  })

  it('runs a mirrored image the engine already holds without pulling it', async () => {
    engine.images.clear()
    engine.images.add(`mirror.example.com/${IMAGE}`)
    provider.useRegistryMirror('mirror.example.com')
    await provider.create(specFor(), ENV_ID)
    expect(engine.pulls).toEqual([])
    expect(engine.containers.get(NAME)?.body.Image).toBe(`mirror.example.com/${IMAGE}`)
    provider.useRegistryMirror('')
  })

  it('refuses a registry mirror that is not a registry address', () => {
    expect(() => { provider.useRegistryMirror('two words') }).toThrow('not a container registry address')
    expect(() => { provider.useRegistryMirror('mirror.example.com?x=1') }).toThrow('not a container registry address')
  })

  it('refuses to pull when `pull` is never and creates nothing', async () => {
    engine.images.clear()
    const offline = build({ config: { pull: 'never' } })
    const error = await expectCode(offline.create(specFor(), ENV_ID), 'ENVIRONMENT_INPUT_INVALID')
    expect(error.message).toContain('`pull` is `never`')
    expect(engine.networks.size + engine.containers.size + engine.volumes.size).toBe(0)
  })

  it('maps a failed pull to a provider failure without the engine detail', async () => {
    engine.images.clear()
    engine.pullLines = ['{"error":"denied: /var/lib/registry/token"}']
    const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).not.toContain('/var/lib')
  })

  it('removes everything it created when the container cannot be created', async () => {
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500 })
    const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('Container engine rejected create container with status 500')
    expect(error.message).not.toContain('/fake/host')
    expect(engine.networks.size + engine.volumes.size + engine.containers.size).toBe(0)
    await expect(stat(socketDirectoryOf(root, ENV_ID))).rejects.toThrow()
  })

  const subnetsOf = (): string[] => [...engine.networks.values()]
    .flatMap(network => (network.body.IPAM as { Config: { Subnet: string }[] } | undefined)?.Config ?? [])
    .map(entry => entry.Subnet)
  const takeSubnet = (name: string, subnet: string): void => {
    engine.networks.set(name, { labels: {}, body: { IPAM: { Config: [{ Subnet: subnet }] } } })
  }
  const creations = (): number => engine.requestsMatching('POST', /^\/networks\/create$/u).length
  const overlap = { status: 403, message: 'Pool overlaps with other one on this address space' }

  it('gives each network the lowest subnet of the range that no network on the engine touches', async () => {
    takeSubnet('other', '10.213.0.0/27')
    takeSubnet('elsewhere', '172.17.0.0/16')
    takeSubnet('dual', 'fd00::/64')
    await provider.create(specFor(), ENV_ID)
    await provider.create(specFor(), EnvironmentId('env_2'))
    expect(subnetsOf().slice(3)).toEqual(['10.213.0.32/28', '10.213.0.48/28'])
  })

  it('gives concurrent creations different subnets', async () => {
    await Promise.all([provider.create(specFor(), ENV_ID), provider.create(specFor(), EnvironmentId('env_2'))])
    expect(subnetsOf().sort()).toEqual(['10.213.0.0/28', '10.213.0.16/28'])
  })

  it.each([
    overlap.message,
    'subnet 10.213.0.0/28 is already used on the host or by another config',
  ])('requests the next free subnet when the engine answers "%s"', async (message) => {
    engine.rules.push({ match: request => request.path === '/networks/create', status: 403, message, once: true })
    await provider.create(specFor(), ENV_ID)
    expect(subnetsOf()).toEqual(['10.213.0.16/28'])
    expect(creations()).toBe(2)
  })

  it('stops after the configured number of overlapping subnets and leaves nothing behind', async () => {
    const limited = build({ config: { networkSubnetAttempts: 3 } })
    engine.rules.push({ match: request => request.path === '/networks/create', ...overlap })
    const error = await expectCode(limited.create(specFor(), ENV_ID), 'ENVIRONMENT_CAPACITY')
    expect(error.message).toContain('refused 3 subnets')
    expect(error.message).toContain('`networkSubnetRange`')
    expect(creations()).toBe(3)
    expect(engine.networks.size + engine.volumes.size + engine.containers.size).toBe(0)
    await expect(stat(socketDirectoryOf(root, ENV_ID))).rejects.toThrow()
    await limited.dispose()
  })

  it('names what to change when the range is full, without asking the engine for a network', async () => {
    takeSubnet('all', '10.0.0.0/8')
    const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_CAPACITY')
    expect(error.message).toContain('no free /28 subnet is left in 10.213.0.0/16')
    expect(error.message).toContain('`networkSubnetPrefix`')
    expect(creations()).toBe(0)
    expect(engine.volumes.size + engine.containers.size).toBe(0)
  })

  it('does not retry a refusal that is not an overlap', async () => {
    engine.rules.push({ match: request => request.path === '/networks/create', status: 500 })
    await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(creations()).toBe(1)
    expect(engine.requestsMatching('DELETE', /^\/networks\//u)).toEqual([])
  })

  it('does not take a used network name for a used subnet', async () => {
    engine.rules.push({ match: request => request.path === '/networks/create', status: 500, message: 'network name orsus-net-env_1 already used' })
    await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(creations()).toBe(1)
  })

  it('removes a network whose creation was cancelled before the engine answered', async () => {
    engine.rules.push({ match: request => request.path === '/networks/create', status: 0, hang: true })
    const controller = new AbortController()
    const refused = expect(provider.create(specFor(), ENV_ID, controller.signal)).rejects.toThrow('cancelled')
    await vi.waitFor(() => { expect(creations()).toBe(1) })
    controller.abort(new Error('cancelled'))
    await refused
    expect(engine.requestsMatching('DELETE', /^\/networks\/orsus-net-env_1$/u)).toHaveLength(1)
  })

  it('removes a network whose creation the engine never answered', async () => {
    engine.rules.push({ match: request => request.path === '/networks/create', status: 0, destroy: true })
    await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.requestsMatching('DELETE', /^\/networks\/orsus-net-env_1$/u)).toHaveLength(1)
    await expect(stat(socketDirectoryOf(root, ENV_ID))).rejects.toThrow()
  })

  it('reports objects it could not remove after a failed creation', async () => {
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500 })
    engine.rules.push({ match: request => request.method === 'DELETE' && request.path.startsWith('/networks/'), status: 500 })
    const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('1 created object(s) could not be removed')
    expect(error.cause).toBeInstanceOf(AggregateError)
    expect(engine.networks.size).toBe(1)
  })

  it('fails when the socket root is shared, a symlink, or owned by another uid, or when the environment directory is a symlink', async () => {
    await chmod(root, 0o755)
    const error = await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('`socketRoot`')
    expect(error.message).not.toContain('/tmp')
    expect(engine.networks.size).toBe(0)

    await chmod(root, 0o700)
    const target = join(root, 'target-dir')
    await mkdir(target, { mode: 0o700 })
    const linkRoot = join(root, 'link-root')
    await symlink(target, linkRoot)
    await expectCode(prepareSocketDirectory(linkRoot, ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

    const victim = join(root, 'victim-dir')
    await mkdir(victim, { mode: 0o700 })
    await symlink(victim, socketDirectoryOf(root, ENV_ID))
    await expectCode(prepareSocketDirectory(root, ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    // Target directory permissions must remain untouched when the per-environment path is a symlink.
    expect((await stat(victim)).mode & 0o777).toBe(0o700)

    const myUid = process.geteuid?.() ?? 1000
    await expectCode(prepareSocketDirectory(root, EnvironmentId('env_uid_root'), myUid + 1), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    const envDir = socketDirectoryOf(root, EnvironmentId('env_uid_child'))
    await mkdir(envDir, { mode: 0o700 })
    await expectCode(prepareSocketDirectory(root, EnvironmentId('env_uid_child'), myUid + 1), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
  })

  it('creates the socket root when it does not exist', async () => {
    const nested = join(root, 'nested', 'sockets')
    const nestedProvider = new DockerEnvironmentProvider({ spec: dockerSpec(engine.socketPath, nested), helpers: helpers.factory })
    await nestedProvider.create(specFor(), ENV_ID)
    expect((await stat(socketDirectoryOf(nested, ENV_ID))).isDirectory()).toBe(true)
  })

  it('attaches the egress seam to the environment network and applies its container settings', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    await gated.create(specFor({ network: { posture: 'strict' } }), ENV_ID)
    expect(egress.attaches).toEqual([
      { environmentId: ENV_ID, networkName: 'orsus-net-env_1', policy: { posture: 'strict' } },
    ])
    const body = engine.containers.get(NAME)?.body
    expect(body).toMatchObject({
      Env: ['HTTPS_PROXY=http://127.0.0.1:3128'],
      Cmd: ['node', '/opt/orsus/egress-relay.mjs', 'tcp:3128=/run/orsus-egress/p.sock', 'dns:5353=/run/orsus-egress/d.sock'],
    })
    expect(body?.HostConfig).toMatchObject({
      Mounts: [{ Type: 'volume' }, { Type: 'bind', Target: '/run/orsus-helper' }, { Type: 'bind', Source: '/host/egress/abc', Target: '/run/orsus-egress', ReadOnly: true }],
    })
    expect(egress.releases.count).toBe(0)
    expect(engine.requests.some(request => request.method === 'GET' && request.path === '/networks/orsus-net-env_1')).toBe(false)
  })

  it('fails before creating any object when the posture needs egress and no gateway is available', async () => {
    const error = await expectCode(provider.create(specFor({ network: { posture: 'balanced' } }), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain("posture 'balanced'")
    expect(engine.requests).toEqual([])
    expect((await stat(root)).isDirectory()).toBe(true)
    await expect(stat(socketDirectoryOf(root, ENV_ID))).rejects.toThrow()
  })

  it('reads a gateway supplied as a function at every attachment', async () => {
    const egress = fakeEgress()
    let current: EgressSeam | undefined = egress.seam
    const gated = new DockerEnvironmentProvider({
      spec: dockerSpec(engine.socketPath, root),
      helpers: helpers.factory,
      egress: () => current,
    })
    await gated.create(specFor({ network: { posture: 'strict' } }), ENV_ID)
    expect(egress.attaches).toHaveLength(1)
    current = undefined
    await expectCode(gated.create(specFor({ network: { posture: 'strict' } }), EnvironmentId('env_2')), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    await gated.create(specFor(), EnvironmentId('env_3'))
    expect(egress.attaches).toHaveLength(1)
  })

  it('releases the egress attachment when the container cannot be created', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500 })
    await expectCode(gated.create(specFor(), ENV_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(egress.releases.count).toBe(1)
  })

  it('rethrows a cancellation and still removes what it created', async () => {
    const controller = new AbortController()
    engine.rules.push({ match: request => request.path === '/containers/create', status: 0, hang: true })
    const pending = provider.create(specFor(), ENV_ID, controller.signal)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    expect(engine.networks.size + engine.volumes.size).toBe(0)
  })

  it('refuses a cancelled signal and a disposed provider', async () => {
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.create(specFor(), ENV_ID, controller.signal)).rejects.toThrow('before')
    await provider.dispose()
    await expectCode(provider.create(specFor(), ENV_ID), 'ENVIRONMENT_CLOSED')
  })
})

describe('admin-only data streams', () => {
  it('mounts a container-local tmpfs instead of a Host directory and never creates or removes one', async () => {
    const adminOnly = build({ config: { dataStreams: 'admin-only', socketRoot: join(root, 'never-created') } })
    await adminOnly.create(specFor(), ENV_ID)
    type HostConfig = { Mounts: { Type: string; Target: string }[]; Tmpfs: Record<string, string> }
    const hostConfig = engine.containers.get(NAME)?.body.HostConfig as HostConfig
    expect(hostConfig.Mounts.filter(mount => mount.Type === 'bind')).toEqual([])
    expect(hostConfig.Tmpfs['/run/orsus-helper']).toContain('mode=1777')
    await expect(stat(join(root, 'never-created'))).rejects.toThrow('ENOENT')
    await adminOnly.remove(NAME, false)
    await expect(stat(join(root, 'never-created'))).rejects.toThrow('ENOENT')
  })

  it('wraps the helper transport so only the sockets mode dials data streams', async () => {
    const adminOnly = build({ config: { dataStreams: 'admin-only' } })
    await adminOnly.create(specFor(), ENV_ID)
    await adminOnly.start(NAME)
    await adminOnly.connect(NAME)
    expect(helpers.clients.at(-1)?.transport).not.toBeInstanceOf(ExecStdioTransport)
    expect(helpers.clients.at(-1)?.transport.kind).toBe('exec-stdio')
    const sockets = build()
    await sockets.create(specFor(), EnvironmentId('env_2'))
    await sockets.start('orsus-env_2')
    await sockets.connect('orsus-env_2')
    expect(helpers.clients.at(-1)?.transport).toBeInstanceOf(ExecStdioTransport)
  })
})

describe('admin-only data streams through Engine execs', () => {
  /** Clients of an image whose helper does not know `mux`: the first one meets its refusal, the next ones connect. */
  function olderImage(): HelperClientFactory {
    engine.session = (socket, exec) => {
      if (exec.cmd.at(-1) === 'mux') {
        socket.end(frame('stderr', Buffer.from('Error: Helper arguments must be empty or "stream-bridge <socket path>"\n')))
        return
      }
      socket.on('data', (chunk: Buffer) => socket.write(frame('stdout', chunk)))
      socket.on('end', () => socket.end())
    }
    let first = true
    return (transport, config) => {
      if (!first) return helpers.factory(transport, config)
      first = false
      helpers.failReady = new Error('exec-stdio connection is closed')
      const client = helpers.factory(transport, config)
      helpers.failReady = undefined
      const ready = transport.open().then(channel => new Promise<never>((_resolve, reject) => {
        channel.input.resume().once('end', () => { client.ready.catch(reject) })
      }))
      ready.catch(() => undefined)
      return { ...client, ready }
    }
  }

  it('carries the helper and its streams over one exec, and gives each its own for a helper that cannot', async () => {
    const adminOnly = build({ config: { dataStreams: 'admin-only' }, factory: olderImage() })
    await adminOnly.create(specFor(), ENV_ID)
    await adminOnly.start(NAME)
    await adminOnly.connect(NAME)
    const helperExecs = (): string[][] => [...engine.execs.values()].map(exec => [...exec.cmd]).filter(cmd => cmd[0] === '/opt/orsus/helper')
    expect(helperExecs()).toEqual([['/opt/orsus/helper', 'mux']])
    expect(helpers.clients).toHaveLength(2)
    helpers.clients.at(-1)!.lose()
    await adminOnly.connect(NAME)
    expect(helpers.clients).toHaveLength(3)
    // The refusal is remembered, so the next session does not ask again.
    expect(helperExecs()).toHaveLength(1)
  })

  it('opens a stream by running the built-in Node bridge over the container exec', async () => {
    const adminOnly = build({ config: { dataStreams: 'admin-only' }, factory: olderImage() })
    await adminOnly.create(specFor(), ENV_ID)
    await adminOnly.start(NAME)
    await adminOnly.connect(NAME)
    const transport = helpers.clients.at(-1)!.transport
    const channel = await transport.open()
    const path = `${channel.socketRoot}/h-1/abc/stdout`
    const socket = await channel.openStream({ path, capability: '0'.repeat(64) })
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => { received.push(chunk) })
    socket.write('ping')
    await vi.waitFor(() => { expect(Buffer.concat(received).toString()).toBe('ping') })
    expect([...engine.execs.values()].map(exec => exec.cmd)).toContainEqual(bridgeCommandOf('node', path, 3000))
    socket.destroy()
    await transport.close()
  })

  async function openBridge(config: Record<string, unknown>): Promise<{ transport: HelperTransport; socket: Socket; execId: string }> {
    const adminOnly = build({ config: { dataStreams: 'admin-only', streamLingerMs: 40, ...config }, factory: olderImage() })
    await adminOnly.create(specFor(), ENV_ID)
    await adminOnly.start(NAME)
    await adminOnly.connect(NAME)
    const transport = helpers.clients.at(-1)!.transport
    const channel = await transport.open()
    const socket = await channel.openStream({ path: `${channel.socketRoot}/h-1/abc/stdout`, capability: '0'.repeat(64) })
    socket.on('error', () => undefined)
    const execId = [...engine.execs].filter(([, exec]) => exec.cmd.includes('stream-bridge') || exec.cmd.includes('-e')).at(-1)![0]
    return { transport, socket, execId }
  }

  it('ends a bridge process that outlives the stream through the container', async () => {
    const { transport, socket, execId } = await openBridge({})
    engine.stuckExecs.add(execId)
    socket.destroy()
    await vi.waitFor(() => {
      expect([...engine.execs.values()].some(exec => exec.cmd[2] === STREAM_BRIDGE_REAP_SCRIPT)).toBe(true)
    })
    engine.stuckExecs.delete(execId)
    await transport.close()
  })

  it('reports at close a helper-mode bridge process that outlives the stream, since only the Node runtime can end it', async () => {
    const { transport, socket, execId } = await openBridge({ bridgeRuntime: '' })
    engine.stuckExecs.add(execId)
    socket.destroy()
    await expect(transport.close()).rejects.toThrow('could not be ended')
    expect([...engine.execs.values()].some(exec => exec.cmd[2] === STREAM_BRIDGE_REAP_SCRIPT)).toBe(false)
  })
})

describe('managed writable volume ownership', () => {
  it('repairs a root-owned profile once, excluding read-only mounts and preserving the agent isolation settings', async () => {
    const spec = specFor({ volumes: [
      { name: 'workspace', mountPath: '/workspace', readOnly: false },
      { name: 'profile', mountPath: '/workspace/.chromium-profile', readOnly: false, scope: 'owner' },
      { name: 'reference', mountPath: '/reference', readOnly: true },
    ] })
    await provider.create(spec, ENV_ID)
    let prepared = false
    engine.execOutcome = () => ({ exitCode: 0, stdout: prepared ? '' : '1000:1000\n1\n' })
    engine.waitExitCode = () => { prepared = true; return 0 }
    await provider.start(NAME)
    await provider.start(NAME)
    const repair = engine.requestsMatching('POST', /\/containers\/create$/u)
      .find(request => request.query.get('name')?.includes('-volume-owner-'))
    expect(repair?.body).toMatchObject({
      User: '0:0', Entrypoint: ['chown'], Cmd: ['-h', '--', '1000:1000', '/mnt/v0'],
      HostConfig: {
        NetworkMode: 'none', ReadonlyRootfs: true, CapDrop: ['ALL'], CapAdd: ['CHOWN'],
        Mounts: [{ Type: 'volume', Source: 'orsus-ovol-profile', Target: '/mnt/v0', VolumeOptions: { NoCopy: true } }],
      },
    })
    expect(engine.containers.get(NAME)?.body).toMatchObject({
      User: '1000:1000', HostConfig: { ReadonlyRootfs: true, CapDrop: ['ALL'] },
    })
    expect(engine.containers.size).toBe(1)
    expect(engine.execs.size).toBe(2)
  })

  it('checks the retained volumes of a hydrated running container before opening its helper', async () => {
    await created()
    await provider.dispose()
    provider = build()
    provider.hydrate(NAME, ENV_ID, specFor(), true)
    let repaired = false
    engine.execOutcome = exec => exec.cmd[0] === 'cat'
      ? { exitCode: 0, stdout: `${HELPER_HASH}\n` }
      : { exitCode: 0, stdout: repaired ? '' : '1000:1000\n0\n' }
    engine.waitExitCode = () => { repaired = true; return 0 }
    await provider.connect(NAME)
    expect(repaired).toBe(true)
    expect(helpers.clients).toHaveLength(1)
    expect(engine.containers.size).toBe(1)
  })

  it('refuses to change a volume without this provider ownership label', async () => {
    await created()
    engine.volumes.set('orsus-vol-env_1-workspace', { labels: {} })
    engine.execOutcome = () => ({ exitCode: 0, stdout: '1000:1000\n0\n' })
    await expectCode(provider.start(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.requestsMatching('POST', /\/containers\/create$/u)).toHaveLength(1)
  })

  it.each(['start', 'chown'] as const)('removes the transient helper after %s fails and permits retry', async (failure) => {
    await created()
    engine.execOutcome = () => ({ exitCode: 0, stdout: '1000:1000\n0\n' })
    if (failure === 'start') {
      engine.rules.push({ match: request => request.path.includes('-volume-owner-') && request.path.endsWith('/start'), status: 500, once: true })
    } else engine.waitExitCode = () => 1
    await expectCode(provider.start(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.containers.size).toBe(1)
    engine.waitExitCode = () => { engine.execOutcome = () => ({ exitCode: 0, stdout: '' }); return 0 }
    await provider.start(NAME)
    expect(engine.containers.size).toBe(1)
  })

  it('aborts and removes an in-flight ownership helper before stop completes', async () => {
    await created()
    engine.execOutcome = () => ({ exitCode: 0, stdout: '1000:1000\n0\n' })
    engine.rules.push({ match: request => request.path.includes('-volume-owner-') && request.path.endsWith('/wait'), status: 500, hang: true })
    const start = provider.start(NAME)
    const rejected = expect(start).rejects.toThrow()
    await vi.waitFor(() => { expect(engine.requestsMatching('POST', /-volume-owner-.*\/wait$/u)).toHaveLength(1) })
    await provider.stop(NAME)
    await rejected
    expect(engine.containers.size).toBe(1)
    expect(engine.containers.get(NAME)?.running).toBe(false)
  })
})

describe('start and stop', () => {
  it('starts the container once and stops it again', async () => {
    const instanceId = await created()
    await provider.start(instanceId)
    await provider.start(instanceId)
    expect(engine.containers.get(NAME)?.running).toBe(true)
    await provider.stop(instanceId)
    expect(engine.containers.get(NAME)?.running).toBe(false)
  })

  it('names unknown instances and cancelled calls', async () => {
    await expectCode(provider.start('missing'), 'ENVIRONMENT_NOT_FOUND')
    await expectCode(provider.stop('missing'), 'ENVIRONMENT_NOT_FOUND')
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.start(NAME, controller.signal)).rejects.toThrow('before')
    await expect(provider.stop(NAME, controller.signal)).rejects.toThrow('before')
  })

  it('builds a container that was removed behind the provider again with the same volumes', async () => {
    const instanceId = await created()
    const volumes = [...engine.volumes.keys()]
    const before = engine.containers.get(NAME)?.body
    engine.containers.delete(NAME)
    engine.networks.clear()
    await provider.start(instanceId)
    expect(engine.containers.get(NAME)).toMatchObject({ running: true, body: before })
    expect([...engine.volumes.keys()]).toEqual(volumes)
    expect(engine.networks.size).toBe(1)
    await provider.connect(instanceId)
  })

  it('builds a removed container once for a start and a command that ask at the same time', async () => {
    const instanceId = await running()
    engine.containers.delete(NAME)
    engine.requests.length = 0
    await Promise.all([provider.exec(instanceId, ['true']), provider.start(instanceId), provider.start(instanceId)])
    expect(engine.requests.filter(request => request.path.endsWith('/containers/create'))).toHaveLength(1)
    expect(engine.requests.filter(request => request.path.endsWith(`/containers/${NAME}/start`))).toHaveLength(1)
    expect(engine.containers.get(NAME)?.running).toBe(true)
  })

  it('still builds it once when a start that waited was cancelled', async () => {
    const instanceId = await running()
    engine.containers.delete(NAME)
    engine.requests.length = 0
    const first = provider.start(instanceId)
    const abort = new AbortController()
    const second = provider.start(instanceId, abort.signal)
    abort.abort(new Error('not needed any more'))
    await expect(second).rejects.toThrow('not needed any more')
    await Promise.all([first, provider.start(instanceId)])
    expect(engine.requests.filter(request => request.path.endsWith('/containers/create'))).toHaveLength(1)
    expect(engine.containers.get(NAME)?.running).toBe(true)
  })

  it('says why such a container cannot be built again', async () => {
    const instanceId = await created()
    engine.containers.delete(NAME)
    engine.rules.push({ match: request => request.path.endsWith('/containers/create'), status: 500, message: 'write /var/lib/docker/x: no space left on device' })
    const error = await expectCode(provider.start(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('The disk of the container engine is full')
    expect(error.message).not.toContain('/var/lib')
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
  })

  it('maps an engine refusal to a provider failure', async () => {
    const instanceId = await created()
    engine.rules.push({ match: request => request.path.endsWith('/start'), status: 500 })
    await expectCode(provider.start(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
  })

  it('reports a stop failure from releasing the helper only after the container stopped', async () => {
    const instanceId = await running()
    await provider.connect(instanceId)
    helpers.clients[0]!.dispose = () => Promise.reject(new Error('helper cleanup failed'))
    await expect(provider.stop(instanceId)).rejects.toThrow('helper cleanup failed')
    expect(engine.containers.get(NAME)?.running).toBe(false)
  })
})

describe('connect', () => {
  it('reuses the open helper session for a later connect', async () => {
    const instanceId = await running()
    await provider.connect(instanceId)
    await provider.connect(instanceId)
    expect(helpers.clients).toHaveLength(1)
  })

  it('keeps an open connection working after its session, the container, or the Engine was lost', async () => {
    const instanceId = await running()
    const { connection } = helperConnection(await provider.connect(instanceId))
    const read = (): Promise<unknown> => connection.request('fs.stat', { path: '/workspace' }, z.unknown())
    helpers.clients[0]!.lose()
    engine.containers.get(NAME)!.running = false
    await Promise.all([read(), read()])
    expect(engine.containers.get(NAME)?.running).toBe(true)
    expect(helpers.clients).toHaveLength(2)
    // A read that was under way runs again on the next session; a change does not.
    const lost = (): Promise<never> => Promise.reject(new RemoteHelperTransportError('exec-stdio connection lost', 'TRANSPORT_DISCONNECTED'))
    const second = helpers.clients[1]!
    second.request = () => {
      second.lose()
      return lost()
    }
    await expect(read()).resolves.toMatchObject({ method: 'fs.stat' })
    const third = helpers.clients[2]!
    third.request = () => {
      third.lose()
      return lost()
    }
    await expect(connection.request('fs.write', { path: '/workspace/a' }, z.unknown())).rejects.toThrow('check first whether this one took effect')
    // Nothing runs again on a connection that was closed while the read was under way.
    const other = await provider.connect(instanceId)
    helpers.clients[3]!.request = async () => {
      await other.close()
      helpers.clients[3]!.lose()
      return await lost()
    }
    await expectCode(helperConnection(other).connection.request('fs.stat', {}, z.unknown()), 'ENVIRONMENT_INVALID_STATE')
    await provider.stop(instanceId)
    await expectCode(read(), 'ENVIRONMENT_INVALID_STATE')
    expect(helpers.clients).toHaveLength(4)
  })

  it('starts a stopped container again before a command, once for all that wait', async () => {
    const instanceId = await running()
    engine.containers.get(NAME)!.running = false
    engine.rules.push({
      match: request => request.path.endsWith(`/containers/${NAME}/exec`) && engine.containers.get(NAME)?.running === false,
      status: 409, message: `Container ${NAME} is not running`,
    })
    engine.requests.length = 0
    await Promise.all([provider.exec(instanceId, ['true']), provider.exec(instanceId, ['true'])])
    expect(engine.requests.filter(request => request.path.endsWith(`/containers/${NAME}/start`))).toHaveLength(1)
  })

  it('opens a new helper session after the open one is lost', async () => {
    const instanceId = await running()
    await provider.connect(instanceId)
    helpers.clients[0]!.lose()
    await provider.connect(instanceId)
    expect(helpers.clients).toHaveLength(2)
    expect(helpers.clients[0]!.disposals).toBe(1)
  })

  it('carries a port of the environment over one exec, and says when nothing answers there', async () => {
    const instanceId = await running()
    const stream = await provider.openPort(instanceId, 5900, new AbortController().signal)
    const echoed = new Promise<string>((resolve) => { stream.once('data', (chunk: Buffer) => { resolve(chunk.toString()) }) })
    stream.write('ping')
    expect(await echoed).toBe('ping')
    expect([...engine.execs.values()].some(exec => exec.cmd.at(-1) === '5900')).toBe(true)
    stream.destroy()

    engine.session = (socket) => { socket.end() }
    const silent = await provider.openPort(instanceId, 5900, new AbortController().signal)
    const failure = new Promise<string>((resolve) => { silent.once('error', (error) => { resolve(error.message) }) })
    silent.resume()
    expect(await failure).toContain('Nothing answered on port 5900')
  })

  it('opens one verified helper session per environment and forwards requests until closed', async () => {
    const instanceId = await running()
    const [first, second] = await Promise.all([provider.connect(instanceId), provider.connect(instanceId)])
    expect(helpers.clients).toHaveLength(1)
    const client = helpers.clients[0]!
    expect(client.transport.kind).toBe('exec-stdio')
    expect(client.config).toEqual({
      launch: { kind: 'executable' },
      helperHash: HELPER_HASH,
      workspace: '/workspace',
      requestTimeoutMs: 2000,
      maxFrameBytes: 4 * 1024 * 1024,
      maxPending: 32,
      leaseMs: 60_000,
    })
    const connection = helperConnection(first)
    expect(connection.transport).toBe('exec-stdio')
    await expect(connection.connection.ready).resolves.toMatchObject({ protocol: SSH_PROTOCOL_VERSION, hash: HELPER_HASH })
    await expect(connection.connection.request('hello', {}, z.unknown())).resolves.toEqual({ method: 'hello', params: {} })
    expect(connection.connection.ptcLaunch).toEqual({ kind: 'embedded', executable: '/opt/orsus/helper' })
    await connection.close()
    await connection.close()
    await expectCode(Promise.resolve().then(() => connection.connection.request('hello', {}, z.unknown())), 'ENVIRONMENT_INVALID_STATE')
    await expect(helperConnection(second).connection.request('hello', {}, z.unknown())).resolves.toBeDefined()
    await helperConnection(second).connection.dispose()
    expect(client.disposals).toBe(0)
  })

  it('reads the helper digest as the container user without a shell', async () => {
    const instanceId = await running()
    await provider.connect(instanceId)
    const read = [...engine.execs.values()].find(exec => exec.cmd[0] === 'cat')
    expect(read).toMatchObject({ cmd: ['cat', '/opt/orsus/helper.sha256'] })
    expect(read?.body).not.toHaveProperty('User')
  })

  it('runs the helper through an exec of the in-image path with the transport it was given', async () => {
    const viaTransport: HelperClientFactory = (transport) => {
      const opened = transport.open()
      return {
        ready: opened.then(() => ({
          protocol: SSH_PROTOCOL_VERSION, hash: HELPER_HASH, kind: 'executable' as const, platform: 'linux', nodeVersion: 'v22.0.0',
          executable: '/opt/orsus/helper', root: '/run/orsus-helper', workspace: '/workspace',
        })),
        ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
        request: () => Promise.reject(new Error('unused')),
        connectStream: () => Promise.reject(new Error('unused')),
        dispose: () => transport.close(),
      }
    }
    const wired = build({ factory: viaTransport })
    const instanceId = await running(wired)
    const connection = await wired.connect(instanceId)
    const helper = [...engine.execs.values()].find(exec => exec.cmd[0] === '/opt/orsus/helper')
    expect(helper?.body).toMatchObject({ AttachStdin: true, Env: ['NODE_OPTIONS=--disable-sigusr1'] })
    await wired.stop(instanceId)
    await expectCode(Promise.resolve().then(() => helperConnection(connection).connection.request('x', {}, z.unknown())), 'ENVIRONMENT_INVALID_STATE')
  })

  it('refuses a connection while the instance is not running', async () => {
    const instanceId = await created()
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
    await expectCode(provider.connect('missing'), 'ENVIRONMENT_NOT_FOUND')
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.connect(instanceId, controller.signal)).rejects.toThrow('before')
  })

  it.each([
    ['a missing integrity file', { exitCode: 1, stdout: '' }],
    ['a malformed integrity file', { exitCode: 0, stdout: 'not a digest\n' }],
  ])('fails the connection for %s', async (_label, outcome) => {
    const instanceId = await running()
    engine.execOutcome = () => outcome
    const error = await expectCode(provider.connect(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('helper integrity file')
    expect(helpers.clients).toHaveLength(0)
  })

  it('disposes a client whose helper does not verify and reports why', async () => {
    const instanceId = await running()
    helpers.failReady = new Error('helper digest differs')
    helpers.disposeFails = true
    const error = await expectCode(provider.connect(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('helper digest differs')
    expect(helpers.clients[0]!.disposals).toBe(1)
    helpers.failReady = 'plain failure'
    helpers.disposeFails = false
    expect((await expectCode(provider.connect(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')).message).toContain('plain failure')
  })

  it('starts a container the engine stopped behind a hydrated running record', async () => {
    const spec = specFor()
    await created()
    const restarted = build()
    restarted.hydrate(NAME, ENV_ID, spec, true)
    restarted.hydrate(NAME, ENV_ID, spec, false)
    expect(engine.containers.get(NAME)?.running).toBe(false)
    await restarted.connect(NAME)
    expect(engine.containers.get(NAME)?.running).toBe(true)
    await restarted.dispose()
  })

  it('lets one caller stop waiting without cancelling the open other callers share', async () => {
    const instanceId = await running()
    const release = helpers.hold()
    const controller = new AbortController()
    const impatient = provider.connect(instanceId, controller.signal)
    const patient = provider.connect(instanceId)
    await vi.waitFor(() => { expect(helpers.clients).toHaveLength(1) })
    controller.abort(new Error('impatient'))
    await expect(impatient).rejects.toThrow('impatient')
    release()
    await expect(patient).resolves.toMatchObject({ kind: 'remote-helper' })
    expect(helpers.clients).toHaveLength(1)
  })

  it('cancels an open that races a stop and releases the half-open client', async () => {
    const instanceId = await running()
    helpers.hold()
    const connecting = expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
    await vi.waitFor(() => { expect(helpers.clients).toHaveLength(1) })
    await provider.stop(instanceId)
    await connecting
    expect(helpers.clients[0]!.disposals).toBe(1)
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
  })

  it('reports a helper that never speaks through the default client as unavailable', async () => {
    const real = build({ factory: 'default' })
    const instanceId = await running(real)
    engine.session = (socket) => { socket.end() }
    const error = await expectCode(real.connect(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('did not verify its helper')
    await real.dispose()
  })
})

describe('stats', () => {
  it('samples working-set memory and CPU time of a running container', async () => {
    const instanceId = await running()
    await expect(provider.stats(instanceId)).resolves.toEqual({ memoryMiB: 200, cpuSeconds: 2.5, running: true })
  })

  it('reports zero usage while stopped or missing', async () => {
    const instanceId = await created()
    await expect(provider.stats(instanceId)).resolves.toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })
    engine.containers.delete(NAME)
    await expect(provider.stats(instanceId)).resolves.toMatchObject({ running: false })
  })

  it('names unknown instances and cancelled calls', async () => {
    await expectCode(provider.stats('missing'), 'ENVIRONMENT_NOT_FOUND')
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.stats(NAME, controller.signal)).rejects.toThrow('before')
  })
})

describe('GPU environments', () => {
  const GPU_SPEC = specFor({ resources: { cpus: 2, memoryMiB: 1024, gpus: 2 } })

  async function gpuInstance(target: DockerEnvironmentProvider = provider): Promise<string> {
    return (await target.create(GPU_SPEC, ENV_ID)).instanceId
  }

  it('sends the GPU device request to the Engine when the container is created', async () => {
    await gpuInstance(build({ config: { gpuCapabilities: ['compute', 'utility'] } }))
    expect(engine.requestsMatching('POST', /^\/containers\/create$/u).at(-1)?.body).toMatchObject({
      HostConfig: { DeviceRequests: [{ Driver: 'nvidia', Count: 2, Capabilities: [['gpu', 'compute', 'utility']] }] },
    })
  })

  it('explains an Engine without GPU support and never repeats the Engine text', async () => {
    const instanceId = await gpuInstance()
    engine.rules.push({
      match: request => request.method === 'POST' && request.path.endsWith('/start'),
      status: 500,
      message: 'could not select device driver "nvidia" with capabilities: [[gpu]] under /srv/engine/secret',
    })
    const error = await expectCode(provider.start(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain("cannot provide 2 GPU(s) through device driver 'nvidia'")
    expect(error.message).toContain('NVIDIA Container Toolkit')
    expect(error.message).not.toContain('/srv/engine')
  })

  it('keeps the generic failure for GPU environments whose refusal names no GPU', async () => {
    const gpu = await gpuInstance()
    engine.rules.push({ match: request => request.path.endsWith('/start'), status: 500, message: 'port is already allocated' })
    expect((await expectCode(provider.start(gpu), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')).message).toContain('rejected start container with status 500')
  })

  it('keeps the generic failure when the Engine does not answer the start of a GPU environment', async () => {
    const gpu = await gpuInstance()
    engine.rules.push({ match: request => request.path.endsWith('/start'), status: 500, destroy: true })
    expect((await expectCode(provider.start(gpu), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')).message).toContain('not reachable')
  })

  it('keeps the generic failure for environments without GPUs', async () => {
    const plain = await created()
    engine.rules.push({ match: request => request.path.endsWith('/start'), status: 500, message: 'could not select device driver "nvidia"' })
    expect((await expectCode(provider.start(plain), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')).message).not.toContain('GPU')
  })

  it('reports GPU seconds as the GPU count times the time since the latest start', async () => {
    let now = Date.parse('2026-12-03T10:00:00Z')
    engine.startClock = () => new Date(now)
    const metered = new DockerEnvironmentProvider({
      spec: dockerSpec(engine.socketPath, root),
      helpers: helpers.factory,
      now: () => now,
    })
    try {
      const instanceId = await gpuInstance(metered)
      await expect(metered.stats(instanceId)).resolves.toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })
      await metered.start(instanceId)
      now += 30_000
      await expect(metered.stats(instanceId)).resolves.toEqual({ memoryMiB: 200, cpuSeconds: 2.5, gpuSeconds: 60, running: true })
      now -= 60_000
      await expect(metered.stats(instanceId)).resolves.toMatchObject({ gpuSeconds: 0 })
    } finally {
      await metered.dispose()
    }
  })

  it('reports no GPU seconds for environments without GPUs or without a known start time', async () => {
    const plain = await running()
    expect(await provider.stats(plain)).not.toHaveProperty('gpuSeconds')
    await provider.stop(plain)
    await provider.remove(plain, false)
    const instanceId = await gpuInstance()
    await provider.start(instanceId)
    engine.containers.get(NAME)!.startedAt = '0001-01-01T00:00:00Z'
    expect(await provider.stats(instanceId)).not.toHaveProperty('gpuSeconds')
  })
})

describe('default workspace volume', () => {
  const DEFAULT = 'orsus-vol-env_1-workspace-default'
  const bare = () => specFor({ volumes: [] })

  it('creates a labelled volume when the specification names none, keeps it on suspend, and removes it with the environment', async () => {
    const instanceId = (await provider.create(bare(), ENV_ID)).instanceId
    expect(engine.volumes.get(DEFAULT)?.labels).toEqual({ 'orsus.prefix': 'orsus', 'orsus.environment': 'env_1' })
    expect(engine.containers.get(NAME)?.body.HostConfig).toMatchObject({ Mounts: [{ Type: 'volume', Source: DEFAULT, Target: '/workspace' }, { Type: 'bind' }] })
    await provider.start(instanceId)
    await provider.stop(instanceId)
    expect([...engine.volumes.keys()]).toEqual([DEFAULT])
    await provider.remove(instanceId, false)
    expect(engine.volumes.size).toBe(0)
  })

  it('leaves the root read-only without a volume when disabled, and yields to a specification volume for the path', async () => {
    const disabled = build({ config: { workspaceVolume: false } })
    await disabled.create(bare(), ENV_ID)
    expect(engine.volumes.size).toBe(0)
    await disabled.remove(NAME, false)
    await provider.create(specFor(), ENV_ID)
    expect([...engine.volumes.keys()]).toEqual(['orsus-vol-env_1-workspace'])
  })

  it('creates the volume for an environment reconfigured without volumes', async () => {
    const instanceId = await created()
    await provider.reconfigure(instanceId, bare())
    expect([...engine.volumes.keys()].sort()).toEqual(['orsus-vol-env_1-workspace', DEFAULT])
    expect(engine.containers.get(NAME)?.body.HostConfig).toMatchObject({ Mounts: [{ Source: DEFAULT, Target: '/workspace' }, { Type: 'bind' }] })
  })
})

describe('owner volumes', () => {
  const ownerSpec = () => specFor({ volumes: [
    { name: 'workspace', mountPath: '/workspace', readOnly: false },
    { name: 'cache.o-resident-0123456789abcdef', mountPath: '/cache', readOnly: false, scope: 'owner' },
  ] })
  const OTHER_ID = EnvironmentId('env_2')

  it('shares one Engine volume between environments of an owner and keeps it when one is removed', async () => {
    const first = (await provider.create(ownerSpec(), ENV_ID)).instanceId
    const second = (await provider.create(ownerSpec(), OTHER_ID)).instanceId
    expect([...engine.volumes.keys()].sort()).toEqual([
      'orsus-ovol-cache.o-resident-0123456789abcdef',
      'orsus-vol-env_1-workspace',
      'orsus-vol-env_2-workspace',
    ])
    await provider.remove(first, false)
    expect([...engine.volumes.keys()].sort()).toEqual(['orsus-ovol-cache.o-resident-0123456789abcdef', 'orsus-vol-env_2-workspace'])
    await provider.remove(second, false)
    expect([...engine.volumes.keys()]).toEqual(['orsus-ovol-cache.o-resident-0123456789abcdef'])
  })

  it('does not remove a shared volume when a creation fails', async () => {
    await provider.create(ownerSpec(), ENV_ID)
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500 })
    await expectCode(provider.create(ownerSpec(), OTHER_ID), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect([...engine.volumes.keys()].sort()).toEqual(['orsus-ovol-cache.o-resident-0123456789abcdef', 'orsus-vol-env_1-workspace'])
  })

  it('creates a shared volume added by reconfigure under its owner name', async () => {
    const instanceId = await created()
    await provider.reconfigure(instanceId, ownerSpec())
    expect(engine.volumes.get('orsus-ovol-cache.o-resident-0123456789abcdef')?.labels).toEqual({ 'orsus.prefix': 'orsus' })
  })
})

describe('reconfigure', () => {
  it('recreates the stopped container with the new image, volumes, and resources', async () => {
    const instanceId = await created()
    const next = specFor({
      resources: { cpus: 4, memoryMiB: 2048, gpus: 0 },
      volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }, { name: 'cache', mountPath: '/cache', readOnly: false }],
    })
    await provider.reconfigure(instanceId, next)
    expect(engine.containers.get(NAME)?.body.HostConfig).toMatchObject({ Memory: 2048 * 1024 * 1024, NanoCpus: 4_000_000_000 })
    expect([...engine.volumes.keys()].sort()).toEqual(['orsus-vol-env_1-cache', 'orsus-vol-env_1-workspace'])
    await provider.start(instanceId)
  })

  it('pulls a replaced image and reattaches egress', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    const instanceId = await created(gated)
    const other = `orsus/env-gui@sha256:${'c'.repeat(64)}`
    await gated.reconfigure(instanceId, specFor({ image: ImageRef(other) }))
    expect(engine.pulls).toEqual([other])
    expect(egress.releases.count).toBe(1)
    expect(egress.attaches).toHaveLength(2)
  })

  it('refuses a posture that needs egress without a gateway before removing the old container', async () => {
    const instanceId = await created()
    await expectCode(provider.reconfigure(instanceId, specFor({ network: { posture: 'strict' } })), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.containers.has(NAME)).toBe(true)
  })

  it('refuses a running instance and an unknown one', async () => {
    const instanceId = await running()
    await expectCode(provider.reconfigure(instanceId, specFor()), 'ENVIRONMENT_INVALID_STATE')
    await expectCode(provider.reconfigure('missing', specFor()), 'ENVIRONMENT_NOT_FOUND')
  })

  it('preserves the original container intact when staged recreation fails, so start still succeeds', async () => {
    const instanceId = await created()
    const originalBody = engine.containers.get(NAME)?.body
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500, once: true })
    await expectCode(
      provider.reconfigure(instanceId, specFor({ resources: { cpus: 8, memoryMiB: 4096, gpus: 0 } })),
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    )
    expect(engine.containers.has(NAME)).toBe(true)
    expect(engine.containers.get(NAME)?.body).toEqual(originalBody)
    expect(engine.containers.size).toBe(1)
    await provider.start(instanceId)
    expect(engine.containers.get(NAME)?.running).toBe(true)
  })

  it('removes the internal network when its creation goes unanswered during reconfigure', async () => {
    const fallback = build({ config: { fallbackBridgeNetwork: 'bridge' } })
    const instanceId = (await fallback.create(specFor({ network: { posture: 'balanced' } }), ENV_ID)).instanceId
    engine.rules.push({ match: request => request.path === '/networks/create', status: 0, destroy: true })
    await expectCode(fallback.reconfigure(instanceId, specFor()), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.requestsMatching('DELETE', /^\/networks\/orsus-net-env_1$/u)).toHaveLength(1)
    expect(engine.containers.has(NAME)).toBe(true)
    await fallback.dispose()
  })

  it('rolls back the renamed backup container and releases staged egress when the rename swap fails', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    const instanceId = await created(gated)
    const originalBody = engine.containers.get(NAME)?.body
    let renameCalls = 0
    engine.rules.push({
      match: (request) => {
        if (request.method !== 'POST' || !request.path.endsWith('/rename')) return false
        renameCalls += 1
        return renameCalls === 2
      },
      status: 500,
      once: true,
    })
    await expectCode(
      gated.reconfigure(instanceId, specFor({ resources: { cpus: 4, memoryMiB: 2048, gpus: 0 } })),
      'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    )
    expect(engine.containers.has(NAME)).toBe(true)
    expect(engine.containers.get(NAME)?.body).toEqual(originalBody)
    expect(engine.containers.size).toBe(1)
    expect(egress.attaches).toHaveLength(2)
    expect(egress.releases.count).toBe(1)
    await gated.start(instanceId)
    expect(engine.containers.get(NAME)?.running).toBe(true)
  })

  it('recreates cleanly when the original container was externally removed before reconfigure', async () => {
    const instanceId = await created()
    engine.containers.delete(NAME)
    await provider.reconfigure(instanceId, specFor({ resources: { cpus: 4, memoryMiB: 2048, gpus: 0 } }))
    expect(engine.containers.has(NAME)).toBe(true)
    expect(engine.containers.get(NAME)?.body.HostConfig).toMatchObject({ Memory: 2048 * 1024 * 1024, NanoCpus: 4_000_000_000 })
  })

  it('rolls back a newly created internal network when staged reconfigure fails off fallback mode', async () => {
    const egress = fakeEgress()
    const egressSlot: { current: EgressSeam | undefined } = { current: undefined }
    const p = new DockerEnvironmentProvider({
      spec: dockerSpec(engine.socketPath, root, { fallbackBridgeNetwork: 'bridge' }),
      helpers: helpers.factory,
      egress: () => egressSlot.current,
    })
    const { instanceId } = await p.create(specFor({ network: { posture: 'balanced' } }), ENV_ID)
    expect(engine.networks.size).toBe(0)
    egressSlot.current = egress.seam
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500, once: true })
    await expectCode(p.reconfigure(instanceId, specFor({ network: { posture: 'strict' } })), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.containers.has(NAME)).toBe(true)
    expect(egress.attaches).toHaveLength(1)
    expect(egress.releases.count).toBe(1)
    expect(engine.networks.size).toBe(0)
  })
})

describe('fencing and dual-agent isolation', () => {
  it('disposes a late-resolving canceled helper open without clobbering a newer reconnect', async () => {
    const firstReady = Promise.withResolvers<{
      protocol: typeof SSH_PROTOCOL_VERSION
      hash: string
      kind: 'executable'
      platform: 'linux'
      nodeVersion: string
      executable: string
      root: string
      workspace: string
    }>()
    const disposals: number[] = []
    let calls = 0
    const fencedFactory: HelperClientFactory = (_transport, config) => {
      const idx = calls++
      disposals.push(0)
      const ready: typeof firstReady.promise = idx === 0
        ? firstReady.promise
        : Promise.resolve({
          protocol: SSH_PROTOCOL_VERSION,
          hash: config.helperHash,
          kind: 'executable' as const,
          platform: 'linux',
          nodeVersion: 'v22.0.0',
          executable: '/opt/orsus/helper',
          root: '/run/orsus-helper',
          workspace: config.workspace,
        })
      return {
        ready,
        ptcLaunch: { kind: 'embedded', executable: '/opt/orsus/helper' },
        request: (method, params, result) => Promise.resolve(result.parse({ method, params })),
        connectStream: () => Promise.reject(new Error('unused')),
        dispose: () => { disposals[idx] = (disposals[idx] ?? 0) + 1; return Promise.resolve() },
      }
    }
    const fencedProvider = build({ factory: fencedFactory })
    const instanceId = await created(fencedProvider)
    await fencedProvider.start(instanceId)
    const staleOpen = fencedProvider.connect(instanceId)
    const staleRejected = expectCode(staleOpen, 'ENVIRONMENT_INVALID_STATE')
    await vi.waitFor(() => { expect(calls).toBe(1) })
    await fencedProvider.stop(instanceId)
    await staleRejected
    await fencedProvider.start(instanceId)
    const freshConn = await fencedProvider.connect(instanceId)
    expect(calls).toBe(2)
    // Even when the first handshake settles after reconnect, it must not overwrite the live helper.
    firstReady.resolve({
      protocol: SSH_PROTOCOL_VERSION,
      hash: HELPER_HASH,
      kind: 'executable',
      platform: 'linux',
      nodeVersion: 'v22.0.0',
      executable: '/opt/orsus/helper',
      root: '/run/orsus-helper',
      workspace: '/workspace',
    })
    await Promise.resolve()
    expect(disposals[0]).toBe(1)
    expect(disposals[1]).toBe(0)
    await expect(helperConnection(freshConn).connection.request('ping', {}, z.unknown())).resolves.toEqual({ method: 'ping', params: {} })
    await freshConn.close()
    await fencedProvider.dispose()
  })

  it('gives two agents strictly isolated internal networks, non-owner volumes, and socket directories', async () => {
    const envA = EnvironmentId('env_agent_a')
    const envB = EnvironmentId('env_agent_b')
    const nameA = await provider.create(specFor(), envA)
    const nameB = await provider.create(specFor(), envB)
    expect(nameA.instanceId).not.toBe(nameB.instanceId)
    const networkNames = [...engine.networks.keys()]
    expect(networkNames).toHaveLength(2)
    for (const network of engine.networks.values()) {
      expect(network.body).toMatchObject({ Internal: true, Attachable: false })
    }
    const hostConfigA = engine.containers.get(nameA.instanceId)?.body.HostConfig as { NetworkMode?: string; Binds?: string[] }
    const hostConfigB = engine.containers.get(nameB.instanceId)?.body.HostConfig as { NetworkMode?: string; Binds?: string[] }
    expect(hostConfigA.NetworkMode).not.toBe(hostConfigB.NetworkMode)
    const bindsA = new Set(hostConfigA.Binds ?? [])
    for (const bindB of hostConfigB.Binds ?? []) {
      expect(bindsA.has(bindB)).toBe(false)
    }
    expect(socketDirectoryOf(root, envA)).not.toBe(socketDirectoryOf(root, envB))
    const envListA = (engine.containers.get(nameA.instanceId)?.body.Env ?? []) as string[]
    const envListB = (engine.containers.get(nameB.instanceId)?.body.Env ?? []) as string[]
    expect(envListA.every(entry => !entry.includes(envB))).toBe(true)
    expect(envListB.every(entry => !entry.includes(envA))).toBe(true)
  })
})

describe('remove', () => {
  it('removes the container, network, volumes, and socket directory', async () => {
    const instanceId = await created()
    await provider.remove(instanceId, false)
    expect(engine.containers.size + engine.networks.size + engine.volumes.size).toBe(0)
    await expect(stat(socketDirectoryOf(root, ENV_ID))).rejects.toThrow()
    await expectCode(provider.start(instanceId), 'ENVIRONMENT_NOT_FOUND')
  })

  it('retains named volumes when asked to', async () => {
    const instanceId = await created()
    await provider.remove(instanceId, true)
    expect(engine.containers.size + engine.networks.size).toBe(0)
    expect([...engine.volumes.keys()]).toEqual(['orsus-vol-env_1-workspace'])
  })

  it('closes handles, releases the helper, and stops a running container before removing it', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    const instanceId = await running(gated)
    const connection = helperConnection(await gated.connect(instanceId))
    await gated.remove(instanceId, false)
    expect(helpers.clients[0]!.disposals).toBe(1)
    expect(egress.releases.count).toBe(1)
    await expectCode(Promise.resolve().then(() => connection.connection.request('x', {}, z.unknown())), 'ENVIRONMENT_INVALID_STATE')
  })

  it('cleans up an instance it does not track and ignores names made under another prefix', async () => {
    // Retry remove() on an untracked container after a transient container-delete failure.
    await created()
    const stranger = build()
    engine.rules.push({ match: request => request.method === 'DELETE' && request.path.startsWith('/containers/'), status: 500, once: true })
    await expectCode(stranger.remove(NAME, false), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    await stranger.remove(NAME, false)
    expect(engine.containers.size + engine.networks.size + engine.volumes.size).toBe(0)
    const before = engine.requests.length
    await stranger.remove('other-env_1', false)
    expect(engine.requests.length).toBe(before)
  })

  it('stops at a failed container removal and succeeds on retry', async () => {
    const instanceId = await created()
    engine.rules.push({ match: request => request.method === 'DELETE' && request.path.startsWith('/containers/'), status: 500, once: true })
    await expectCode(provider.remove(instanceId, false), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.networks.size).toBe(1)
    await provider.remove(instanceId, false)
    expect(engine.containers.size + engine.networks.size + engine.volumes.size).toBe(0)
  })

  it('attempts every independent cleanup step and reports the failures together', async () => {
    const egress = fakeEgress()
    egress.releases.fails = true
    const gated = build({ egress: egress.seam })
    const instanceId = await running(gated)
    await gated.connect(instanceId)
    helpers.clients[0]!.dispose = () => Promise.reject(new Error('helper cleanup failed'))
    engine.rules.push({ match: request => request.method === 'DELETE' && request.path.startsWith('/networks/'), status: 500 })
    const error = await expectCode(gated.remove(instanceId, false), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('removed only in part')
    expect((error.cause as AggregateError).errors).toHaveLength(3)
    expect(engine.containers.size).toBe(0)
    expect(engine.volumes.size).toBe(0)
  })

  it('refuses cancelled calls and a disposed provider', async () => {
    const controller = new AbortController()
    controller.abort(new Error('before'))
    await expect(provider.remove(NAME, false, controller.signal)).rejects.toThrow('before')
    await provider.dispose()
    await expectCode(provider.remove(NAME, false), 'ENVIRONMENT_CLOSED')
  })
})

describe('inventory and teardown', () => {
  it('lists the objects of its name prefix', async () => {
    await created()
    await expect(provider.listOwned()).resolves.toEqual({
      containers: [NAME],
      networks: ['orsus-net-env_1'],
      volumes: ['orsus-vol-env_1-workspace'],
    })
    engine.rules.push({ match: request => request.path === '/networks', status: 500 })
    await expectCode(provider.listOwned(), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
  })

  it('stops containers, releases helpers and egress, and refuses later work on dispose', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    const instanceId = await running(gated)
    const connection = helperConnection(await gated.connect(instanceId))
    await gated.dispose()
    expect(engine.containers.get(NAME)?.running).toBe(false)
    expect(helpers.clients[0]!.disposals).toBe(1)
    expect(egress.releases.count).toBe(1)
    expect(engine.containers.size).toBe(1)
    await expectCode(Promise.resolve().then(() => connection.connection.request('x', {}, z.unknown())), 'ENVIRONMENT_INVALID_STATE')
    await expectCode(gated.start(instanceId), 'ENVIRONMENT_CLOSED')
    await expect(gated.dispose()).resolves.toBeUndefined()
  })

  it('releases egress and reports the first failure after attempting every instance', async () => {
    const egress = fakeEgress()
    const gated = build({ egress: egress.seam })
    await running(gated)
    await gated.create(specFor(), EnvironmentId('env_2'))
    engine.rules.push({ match: request => request.path.endsWith('/stop'), status: 500 })
    await expectCode(gated.dispose(), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(egress.releases.count).toBe(2)
  })

  it('tracks a hydrated instance with network posture disabled without any engine call', async () => {
    const before = engine.requests.length
    provider.hydrate(NAME, ENV_ID, specFor(), false)
    expect(engine.requests.length).toBe(before)
    await provider.start(NAME)
    expect(engine.containers.get(NAME)?.running).toBe(true)
  })

  describe('egress after a restart', () => {
    const strict = (): ReturnType<typeof specFor> => specFor({ network: { posture: 'strict' } })

    async function persisted(egress: FakeEgress): Promise<DockerEnvironmentProvider> {
      const previous = build({ egress: egress.seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)
      return build({ egress: egress.seam })
    }

    it('discovers the runtime before restoring egress and a GUI lease on a running desktop', async () => {
      const egress = fakeEgress()
      await persisted(egress)
      const restarted = new DockerEnvironmentProvider({
        spec: dockerSpec('auto', root), helpers: helpers.factory, egress: egress.seam,
        socketCandidates: () => [engine.socketPath],
      })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await vi.waitFor(() => { expect(egress.attaches).toHaveLength(2) })
      await restarted.connect(NAME)
      expect(engine.containers.get(NAME)?.running).toBe(true)
      await restarted.dispose()
    })

    it('retries an offline runtime without stopping the saved desktop or using the host', async () => {
      const egress = fakeEgress()
      await persisted(egress)
      let online = false
      const warn = vi.fn()
      const restarted = new DockerEnvironmentProvider({
        spec: dockerSpec('auto', root), helpers: helpers.factory, egress: egress.seam, warn,
        socketCandidates: () => online ? [engine.socketPath] : [], host: { homeDir: root, platform: 'linux', dockerHost: undefined },
      })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await vi.waitFor(() => { expect(warn).toHaveBeenCalledOnce() })
      expect(engine.containers.get(NAME)?.running).toBe(true)
      await expectCode(restarted.connect(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      online = true
      await restarted.connect(NAME)
      expect(egress.attaches).toHaveLength(2)
      await restarted.dispose()
    })

    it('re-attaches egress for a hydrated environment before its container starts and again after the provider is released', async () => {
      const egress = fakeEgress()
      const restarted = await persisted(egress)
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await vi.waitFor(() => { expect(egress.attaches).toHaveLength(2) })
      expect(egress.attaches[1]).toEqual({ environmentId: ENV_ID, networkName: 'orsus-net-env_1', policy: { posture: 'strict' } })
      await restarted.connect(NAME)
      expect(engine.containers.get(NAME)?.running).toBe(true)
      expect(egress.attaches).toHaveLength(2)
      await restarted.dispose()
      expect(egress.releases.count).toBe(1)
    })

    it('waits for a re-attachment in flight and releases it when the provider is released first', async () => {
      const egress = fakeEgress()
      const restarted = await persisted(egress)
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await restarted.dispose()
      expect(egress.attaches).toHaveLength(2)
      expect(egress.releases.count).toBe(1)
    })

    it('releases an attachment that completes after the provider was released', async () => {
      let finish!: () => void
      const gate = new Promise<void>((resolve) => { finish = resolve })
      const egress = fakeEgress()
      const slow: EgressSeam = { attach: async (request, signal) => { await gate; return egress.seam.attach(request, signal) } }
      const restarted = build({ egress: slow })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      const released = restarted.dispose()
      finish()
      await released
      expect(egress.releases.count).toBe(1)
    })

    it('stops the container, reports why on connect, and retries the attachment on start when the re-attachment fails', async () => {
      let fail = true
      const egress = fakeEgress({ fails: () => (fail ? new Error('egress down') : undefined) })
      const previous = build({ egress: fakeEgress().seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)
      const restarted = build({ egress: egress.seam })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await vi.waitFor(() => { expect(engine.containers.get(NAME)?.running).toBe(false) })
      const error = await expectCode(restarted.connect(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(error.message).toContain('egress could not be re-attached')
      expect((error.cause as Error).message).toBe('egress down')
      fail = false
      await restarted.start(NAME)
      expect(engine.containers.get(NAME)?.running).toBe(true)
      await restarted.connect(NAME)
      await restarted.dispose()
    })

    it('does not stop running containers when egress has not mounted yet, attaches once available or lazily, and fails loud if absent on use', async () => {
      const previous = build({ egress: fakeEgress().seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)

      // Egress is not mounted yet at hydrate time: container stays running and is not stopped.
      const egressSlot: { current: EgressSeam | undefined } = { current: undefined }
      const restarted = new DockerEnvironmentProvider({
        spec: dockerSpec(engine.socketPath, root),
        helpers: helpers.factory,
        egress: () => egressSlot.current,
      })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      expect(engine.containers.get(NAME)?.running).toBe(true)
      // Calling reattachPendingEgress before egress mounts is a no-op.
      restarted.reattachPendingEgress()

      // Calling connect() or start() while egress is truly absent fails loud with ENVIRONMENT_PROVIDER_UNAVAILABLE.
      await expectCode(restarted.connect(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      await expectCode(restarted.start(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

      // Once egress mounts, reattachPendingEgress() attaches and connect() succeeds.
      const later = fakeEgress()
      egressSlot.current = later.seam
      restarted.reattachPendingEgress()
      await vi.waitFor(() => { expect(later.attaches).toHaveLength(1) })
      // Calling reattachPendingEgress again skips already-attached instances.
      restarted.reattachPendingEgress()
      expect(later.attaches).toHaveLength(1)
      await restarted.connect(NAME)
      expect(engine.containers.get(NAME)?.running).toBe(true)
      await restarted.dispose()
      restarted.reattachPendingEgress()
      expect(later.releases.count).toBe(1)
    })

    it('awaits and releases a pending re-attachment in remove(), reconfigure(), and stop() without leaking listeners', async () => {
      // 1. remove() racing an in-flight reattach that resolves late releases the attachment instead of leaking it.
      const previous = build({ egress: fakeEgress().seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)

      let finishRemoveGate!: () => void
      const removeGate = new Promise<void>((resolve) => { finishRemoveGate = resolve })
      const removeEgress = fakeEgress()
      const slowRemove: EgressSeam = { attach: async (request) => { await removeGate; return removeEgress.seam.attach(request) } }
      const p1 = build({ egress: slowRemove })
      p1.hydrate(NAME, ENV_ID, strict(), true)
      const removing = p1.remove(NAME, false)
      finishRemoveGate()
      await removing
      expect(removeEgress.attaches).toHaveLength(1)
      expect(removeEgress.releases.count).toBe(1)

      // 2. stop() racing an in-flight reattach aborts and releases the late attachment.
      const p2Seed = build({ egress: fakeEgress().seam })
      await p2Seed.create(strict(), ENV_ID)
      await p2Seed.start(NAME)
      let finishStopGate!: () => void
      const stopGate = new Promise<void>((resolve) => { finishStopGate = resolve })
      const stopEgress = fakeEgress()
      const slowStop: EgressSeam = { attach: async (request) => { await stopGate; return stopEgress.seam.attach(request) } }
      const p2 = build({ egress: slowStop })
      p2.hydrate(NAME, ENV_ID, strict(), true)
      const stopping = p2.stop(NAME)
      finishStopGate()
      await stopping
      expect(stopEgress.releases.count).toBe(1)

      // 3. reconfigure() racing an in-flight reattach cancels and releases the old attachment before recreating.
      let finishReconfigGate!: () => void
      const reconfigGate = new Promise<void>((resolve) => { finishReconfigGate = resolve })
      const reconfigEgress = fakeEgress()
      let gatedOnce = true
      const slowReconfig: EgressSeam = {
        attach: async (request) => {
          if (gatedOnce) {
            gatedOnce = false
            await reconfigGate
          }
          return reconfigEgress.seam.attach(request)
        },
      }
      const p3 = build({ egress: slowReconfig })
      p3.hydrate(NAME, ENV_ID, strict(), false)
      const reconfiguring = p3.reconfigure(NAME, strict())
      finishReconfigGate()
      await reconfiguring
      // The aborted reattach attachment was released, and only the fresh reconfigure attachment remains active.
      expect(reconfigEgress.attaches).toHaveLength(2)
      expect(reconfigEgress.releases.count).toBe(1)
      await p3.dispose()
      expect(reconfigEgress.releases.count).toBe(2)

      // 4. start() without a signal racing remove() releases the late attachment without leaking.
      let finishStartGate!: () => void
      const startGate = new Promise<void>((resolve) => { finishStartGate = resolve })
      const startEgress = fakeEgress()
      const startSlot: { current: EgressSeam | undefined } = { current: undefined }
      const p4 = new DockerEnvironmentProvider({
        spec: dockerSpec(engine.socketPath, root),
        helpers: helpers.factory,
        egress: () => startSlot.current,
      })
      p4.hydrate(NAME, ENV_ID, strict(), false)
      startSlot.current = { attach: async (request) => { await startGate; return startEgress.seam.attach(request) } }
      const starting = p4.start(NAME)
      const removingLate = p4.remove(NAME, false)
      finishStartGate()
      await expect(starting).rejects.toThrow()
      await removingLate
      expect(startEgress.releases.count).toBe(1)
    })

    it('restores instance.running when connect() recovers after a failed re-attachment so later connects succeed', async () => {
      const previous = build({ egress: fakeEgress().seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)

      let failFirst = true
      let releaseFirst!: () => void
      const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
      const egress = fakeEgress()
      const flaky: EgressSeam = {
        attach: async (request) => {
          if (failFirst) {
            failFirst = false
            await firstGate
            throw new Error('transient egress failure')
          }
          return egress.seam.attach(request)
        },
      }
      const restarted = build({ egress: flaky })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      // Enter connect() while reattach is still pending so ensureContainerRunning awaits reattach and recovers.
      const firstConnect = restarted.connect(NAME)
      releaseFirst()
      const conn1 = await firstConnect
      await conn1.close()
      // Second connect() must succeed because ensureContainerRunning restored instance.running = true.
      const conn2 = await restarted.connect(NAME)
      await conn2.close()
      await restarted.dispose()
    })

    it('still reports the failure when the container cannot be stopped after a failed re-attachment', async () => {
      const previous = build({ egress: fakeEgress().seam })
      await previous.create(strict(), ENV_ID)
      await previous.start(NAME)
      engine.rules.push({ match: request => request.path.endsWith('/stop'), status: 500 })
      const failing = fakeEgress({ fails: () => new Error('egress down') })
      const restarted = build({ egress: failing.seam })
      restarted.hydrate(NAME, ENV_ID, strict(), true)
      await vi.waitFor(() => { expect(engine.requests.some(request => request.path.endsWith('/stop'))).toBe(true) })
      await expectCode(restarted.connect(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    })
  })
})
