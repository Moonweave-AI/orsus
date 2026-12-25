/** Unit tests for `@moonweaveai/orsus-experimental-environment-apple-container` over a fake CLI runner. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import {
  createFakeClock,
  MemoryStorageMedia,
  mountMemoryStorageDomain,
  type FakeClock,
} from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentError,
  EnvironmentId,
  ImageRef,
  type EnvironmentActor,
  type EnvironmentLeaseHolder,
  type EnvironmentOwner,
  type EnvironmentSpec,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import { streamEndpointSchema } from '@moonweaveai/orsus-remote-helper'
import {
  AppleContainerEnvironmentProvider,
  apply,
  buildHelperExecArgv,
  buildHelperExecEnv,
  Config,
  containerNameOf,
  createEnvironmentAppleContainerPlugin,
  inject,
  name,
  NodeAppleContainerCliRunner,
  parseDarwinMajor,
  parseHelperDigest,
  parseInspectOutput,
  parseStatsOutput,
  parseVersionOutput,
  readHostInfo,
  resolveAppleContainerConfig,
  scrubHostEnv,
  type AppleContainerHostInfo,
  type VsockDialerFactory,
} from '../src/index.ts'
import {
  createFakeCliRunner,
  createShortTempDir,
  FAKE_HELPER_HASH,
  MACOS26_HOST,
  startFakeHybridVsock,
  TEST_IMAGE,
  type FakeCliController,
} from './support.ts'

const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const ACTOR: EnvironmentActor = { kind: 'human', id: 'alice' }
const HOLDER: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const IDLE_MINUTES = 5

function remoteConnection(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected remote-helper connection, got ${connection.kind}`)
  return connection
}

async function expectCode(promise: PromiseLike<unknown>, code: string): Promise<EnvironmentError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe(code)
    return error as EnvironmentError
  }
  throw new Error(`expected ${code}, but promise resolved`)
}

function makeSpec(overrides: Partial<EnvironmentSpec> = {}): EnvironmentSpec {
  return {
    provider: 'apple-container',
    isolation: 'vm',
    image: TEST_IMAGE,
    volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
    network: { posture: 'disabled' },
    resources: { cpus: 2, memoryMiB: 1024, gpus: 0 },
    idleSuspendMinutes: IDLE_MINUTES,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    ...overrides,
  }
}

describe('configuration validation and explicit resolution', () => {
  it('resolves validated defaults without hardcoded tunables', () => {
    const resolved = resolveAppleContainerConfig(Config({}), MACOS26_HOST)
    expect(resolved.binaryPath).toBe('container')
    expect(resolved.minDarwinMajor).toBe(25)
    expect(resolved.transport).toBe('auto')
    expect(resolved.vsockAdminPort).toBe(5252)
    expect(resolved.helperPath).toBe('/opt/orsus/helper')
    expect(resolved.helperIntegrityPath).toBe('/opt/orsus/helper.sha256')
    expect(resolved.workspace).toBe('/workspace')
    expect(resolved.readOnlyRootfs).toBe(true)
    expect(resolved.volumesDirectory).toBe('/Users/owner/.orsus/environments/apple-container/volumes')
    expect(resolved.socketDirectory).toBe('/tmp/orsus-ac-501')

    const noUid = resolveAppleContainerConfig(Config({}), { ...MACOS26_HOST, uid: undefined })
    expect(noUid.socketDirectory).toBe('/tmp/orsus-ac-u')
    expect(readHostInfo().platform).toBe(process.platform)
  })

  it('supports node-script helperLaunch with paired bootstrapPath and bootstrapHash', () => {
    const noBootstrap = resolveAppleContainerConfig(
      Config({ helperLaunch: { kind: 'node-script', node: '/usr/local/bin/node' } }),
      MACOS26_HOST,
    )
    expect(noBootstrap.helperLaunch).toEqual({ kind: 'node-script', node: '/usr/local/bin/node' })

    const bootstrapHash = 'c'.repeat(64)
    const resolved = resolveAppleContainerConfig(
      Config({
        helperLaunch: {
          kind: 'node-script',
          node: '/usr/local/bin/node',
          bootstrapPath: '/opt/orsus/bootstrap.js',
          bootstrapHash,
        },
      }),
      MACOS26_HOST,
    )
    expect(buildHelperExecArgv(resolved)).toEqual(['/usr/local/bin/node', '--disable-sigusr1', '/opt/orsus/helper'])
    expect(buildHelperExecEnv(resolved)).toEqual({ ORSUS_HELPER_SOCKET_DIR: '/run/orsus-helper' })
  })

  it('fails loudly at load on misconfiguration, unknown keys, home directory mounts, or long socketDirectory', () => {
    const unknown: Config = Object.assign({}, Config({}), { bogusKey: 1 })
    expect(() => resolveAppleContainerConfig(unknown, MACOS26_HOST)).toThrow(/unknown config key "bogusKey"/)

    expect(() => resolveAppleContainerConfig(Config({ binaryPath: 'bad bin' }), MACOS26_HOST)).toThrow(/binaryPath/)
    expect(() => resolveAppleContainerConfig(Config({ helperHash: 'not-hex' }), MACOS26_HOST)).toThrow(/helperHash/)
    expect(() => resolveAppleContainerConfig(Config({ workspace: '///' }), MACOS26_HOST)).toThrow(/workspace/)
    expect(() => resolveAppleContainerConfig(Config({ workspace: '/ok\x00bad' }), MACOS26_HOST)).toThrow(/workspace/)
    expect(() => resolveAppleContainerConfig(Config({ volumesDirectory: 'relative/vol' }), MACOS26_HOST)).toThrow(/absolute host path/)
    expect(() => resolveAppleContainerConfig(Config({ volumesDirectory: '/Users/owner' }), MACOS26_HOST)).toThrow(/Host home directory/)
    expect(() => resolveAppleContainerConfig(Config({ volumesDirectory: '/Users' }), MACOS26_HOST)).toThrow(/enclose the Host home/)
    expect(() => resolveAppleContainerConfig(
      Config({ socketDirectory: `/tmp/${'a'.repeat(70)}` }),
      MACOS26_HOST,
    )).toThrow(/socket path limit/)
    expect(() => resolveAppleContainerConfig(
      Config({
        helperLaunch: { kind: 'node-script', node: '/usr/bin/node', bootstrapPath: '/opt/boot.js' },
      }),
      MACOS26_HOST,
    )).toThrow(/must be set together/)
  })
})

describe('CLI parsers and env scrubbing', () => {
  it('scrubs credentials from host env and parses version, darwin major, inspect, stats, and digests', () => {
    const scrubbed = scrubHostEnv({
      PATH: '/usr/bin',
      ORSUS_API_KEY: 'secret-1',
      MY_SECRET_VALUE: 'secret-2',
      GITHUB_TOKEN: 'secret-3',
      DB_PASSWORD: 'secret-4',
      UNSET: undefined,
    })
    expect(scrubbed).toEqual({ PATH: '/usr/bin' })

    expect(parseDarwinMajor('25.1.0')).toBe(25)
    expect(parseDarwinMajor('invalid')).toBeUndefined()
    expect(parseVersionOutput('\ncontainer CLI version 0.2.0\n')).toBe('apple-container (container CLI version 0.2.0)')
    expect(parseVersionOutput('   \n')).toBeUndefined()
    expect(parseHelperDigest(`${FAKE_HELPER_HASH}  /opt/orsus/helper\n`)).toBe(FAKE_HELPER_HASH)
    expect(() => parseHelperDigest('bad-digest')).toThrow(/SHA-256/)

    const nestedInspect = JSON.stringify({
      configuration: { id: 'c1', vsockSocketPath: '/tmp/v.sock' },
      state: { running: true, status: 'running' },
    })
    expect(parseInspectOutput(nestedInspect, 'fb'))
      .toEqual({ id: 'c1', running: true, status: 'running', vsockSocketPath: '/tmp/v.sock' })
    expect(parseInspectOutput(JSON.stringify([{ state: 'stopped' }]), 'fb'))
      .toEqual({ id: 'fb', running: false, status: 'stopped' })

    expect(parseStatsOutput(JSON.stringify({ memoryMiB: 512, cpuSeconds: 2.5, diskMiB: 64, running: true })))
      .toEqual({ memoryMiB: 512, cpuSeconds: 2.5, diskMiB: 64, running: true })
    expect(parseStatsOutput(JSON.stringify([{ memoryBytes: 128 * 1024 * 1024, cpuUsageNsec: 2_000_000_000, status: 'stopped' }])))
      .toEqual({ memoryMiB: 128, cpuSeconds: 2, running: false })
    expect(parseStatsOutput(JSON.stringify({})))
      .toEqual({ memoryMiB: 0, cpuSeconds: 0, running: true })
    expect(containerNameOf(EnvironmentId('___'))).toMatch(/^orsus-env-[0-9a-f]{12}$/)
  })
})

describe('apple-container provider through ctx.environments', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia
  let fakeCli: FakeCliController
  let tempDir: string
  let cleanupTemp: () => Promise<void>
  const extraCleanups: (() => Promise<void>)[] = []

  async function mountStack(
    configOverrides: Partial<Config> = {},
    host: AppleContainerHostInfo = MACOS26_HOST,
    vsockDialerFactory?: VsockDialerFactory,
  ): Promise<void> {
    await mountMemoryStorageDomain(ctx, { media })
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({
      providers: ['apple-container'],
      defaultImage: TEST_IMAGE,
      defaultEgressPosture: 'disabled',
      idleSuspendMinutes: IDLE_MINUTES,
    }))
    await ctx.plugin(
      createEnvironmentAppleContainerPlugin({
        createCliRunner: () => fakeCli.runner,
        host,
        ...(vsockDialerFactory === undefined ? {} : { vsockDialerFactory }),
      }),
      Config({
        volumesDirectory: join(tempDir, 'vol'),
        socketDirectory: join(tempDir, 'sock'),
        ...configOverrides,
      }),
    )
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    media = new MemoryStorageMedia()
    fakeCli = createFakeCliRunner()
    const temp = await createShortTempDir()
    tempDir = temp.dir
    cleanupTemp = temp.cleanup
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
    for (const cleanup of extraCleanups.splice(0).reverse()) await cleanup()
    await cleanupTemp()
  })

  it('exposes the standard Cordis function-plugin metadata and mounts default apply()', async () => {
    expect(name).toBe('environment-apple-container')
    expect(inject).toEqual(['environments'])
    expect(typeof apply).toBe('function')

    await mountMemoryStorageDomain(ctx, { media })
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({
      providers: ['apple-container'],
      defaultImage: TEST_IMAGE,
      defaultEgressPosture: 'disabled',
    }))
    await ctx.plugin(
      { name, inject, Config, apply },
      Config({
        volumesDirectory: join(tempDir, 'default-vol'),
        socketDirectory: join(tempDir, 'default-sock'),
      }),
    )
    expect(ctx.environments.list({ provider: 'apple-container' })).toEqual([])
  })

  it('probes availability accurately across macOS 26+, wrong OS/arch/version, missing binary, and stopped service', async () => {
    await mountStack()
    const resolved = await ctx.environments.resolve({ provider: 'apple-container' })
    expect(resolved).toMatchObject({ provider: 'apple-container', isolation: 'vm', image: TEST_IMAGE })

    const baseSpec = resolveAppleContainerConfig(
      Config({ volumesDirectory: join(tempDir, 'vol'), socketDirectory: join(tempDir, 'sock') }),
      MACOS26_HOST,
    )

    const wrongOs = new AppleContainerEnvironmentProvider({
      spec: baseSpec, cli: fakeCli.runner, host: { ...MACOS26_HOST, platform: 'linux' },
    })
    expect((await wrongOs.probe()).available).toBe(false)

    const wrongArch = new AppleContainerEnvironmentProvider({
      spec: baseSpec, cli: fakeCli.runner, host: { ...MACOS26_HOST, arch: 'x64' },
    })
    const wrongArchProbe = await wrongArch.probe()
    expect(wrongArchProbe.available).toBe(false)
    expect(wrongArchProbe.reason).toContain('arm64')

    const oldMac = new AppleContainerEnvironmentProvider({
      spec: baseSpec, cli: fakeCli.runner, host: { ...MACOS26_HOST, release: '24.6.0' },
    })
    const oldMacProbe = await oldMac.probe()
    expect(oldMacProbe.available).toBe(false)
    expect(oldMacProbe.reason).toContain('Darwin major >= 25')

    const provider = new AppleContainerEnvironmentProvider({ spec: baseSpec, cli: fakeCli.runner, host: MACOS26_HOST })
    fakeCli.versionResult = { exitCode: null, spawnError: 'spawn container ENOENT' }
    expect((await provider.probe()).reason).toContain('ENOENT')

    fakeCli.versionResult = undefined
    fakeCli.statusResult = { exitCode: 1, stderr: 'apiserver not running' }
    const stopped = await provider.probe()
    expect(stopped.available).toBe(false)
    expect(stopped.reason).toContain('container system start')

    const aborted = new AbortController()
    aborted.abort(new Error('probe cancelled'))
    await expect(provider.probe(aborted.signal)).rejects.toThrow('probe cancelled')
    await provider.dispose()
    await expectCode(provider.probe(), 'ENVIRONMENT_CLOSED')
  })

  it('is passed over by resolve() for balanced and strict postures because it declares only disabled', async () => {
    await mountStack()
    for (const posture of ['balanced', 'strict'] as const) {
      await expectCode(
        ctx.environments.resolve({ provider: 'apple-container', network: { posture } }),
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      )
    }
    expect(fakeCli.calls.some(call => call[0] === 'create')).toBe(false)
    await expect(ctx.environments.resolve({ provider: 'apple-container' })).resolves.toMatchObject({ provider: 'apple-container' })
  })

  it('runs full lifecycle over exec-stdio, shares one link, verifies streams, and honors keepVolumes', async () => {
    await mountStack({ transport: 'auto' })

    const spec = await ctx.environments.resolve({
      provider: 'apple-container',
      volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
    })
    const record = await ctx.environments.provision(spec, OWNER, ACTOR)
    expect(record).toMatchObject({ provider: 'apple-container', isolation: 'vm', state: 'stopped' })

    const first = await ctx.environments.lease(record.id, HOLDER)
    const second = await ctx.environments.lease(record.id, { ...HOLDER, id: 'turn-2' })
    expect(fakeCli.execCalls).toHaveLength(1)

    const conn1 = remoteConnection(first.connection)
    const conn2 = remoteConnection(second.connection)
    expect(conn1.transport).toBe('exec-stdio')
    expect(conn2.transport).toBe('exec-stdio')

    const echoed = await conn1.connection.request('echo', { ok: true }, z.object({ ok: z.boolean() }))
    expect(echoed).toEqual({ ok: true })

    // Verify authenticated TLS-PSK data stream over the bind-mounted /run/orsus-helper directory.
    const endpoint = await conn1.connection.request('stream.open', {}, streamEndpointSchema)
    const socket = await conn1.connection.connectStream(endpoint)
    socket.resume()
    const payload = await new Promise<string>((resolve) => {
      socket.once('data', (chunk: Buffer) => { resolve(chunk.toString('utf8')) })
      socket.write('ping-exec-stdio')
    })
    expect(payload).toBe('ping-exec-stdio')
    socket.destroy()

    // Stats report measured memory/CPU/disk while running.
    const runningStats = await ctx.environments.stats(record.id)
    expect(runningStats).toEqual({ memoryMiB: 256, cpuSeconds: 1.5, diskMiB: 128, running: true })

    // Releasing both leases arms the idle timer; advancing the clock suspends (stops) the VM.
    await first.release()
    await second.release()
    await clock.advance(IDLE_MINUTES * 60_000)
    expect(ctx.environments.get(record.id)?.state).toBe('suspended')
    expect(await ctx.environments.stats(record.id)).toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })

    // Next lease resumes the VM and opens a fresh helper session.
    const resumed = await ctx.environments.lease(record.id, { ...HOLDER, id: 'turn-3' })
    expect(fakeCli.execCalls).toHaveLength(2)
    await resumed.release()

    // Destroy with keepVolumes: true retains the volume directory while removing the socket dir.
    const instanceId = record.providerInstanceId!
    const volRoot = join(tempDir, 'vol', instanceId)
    expect(existsSync(volRoot)).toBe(true)
    await ctx.environments.destroy(record.id, ACTOR, { keepVolumes: true })
    expect(existsSync(volRoot)).toBe(true)

    // Destroy a second environment with keepVolumes: false deletes both volume and socket dirs.
    const secondRecord = await ctx.environments.provision(spec, OWNER, ACTOR)
    const secondVolRoot = join(tempDir, 'vol', secondRecord.providerInstanceId!)
    expect(existsSync(secondVolRoot)).toBe(true)
    await ctx.environments.destroy(secondRecord.id, ACTOR, { keepVolumes: false })
    expect(existsSync(secondVolRoot)).toBe(false)
  })

  it('prefers vsock when available in auto mode, supports TLS-PSK streams over vsock, and falls back when vsock fails', async () => {
    const vsockServer = await startFakeHybridVsock(tempDir, 5252)
    extraCleanups.push(() => vsockServer.close())
    fakeCli.vsockSocketPath = vsockServer.socketPath

    await mountStack({ transport: 'auto', helperHash: FAKE_HELPER_HASH })
    const spec = await ctx.environments.resolve({ provider: 'apple-container' })
    const record = await ctx.environments.provision(spec, OWNER, ACTOR)
    const lease = await ctx.environments.lease(record.id, HOLDER)
    const conn = remoteConnection(lease.connection)

    expect(conn.transport).toBe('vsock')
    expect(fakeCli.execCalls).toHaveLength(0)
    expect(await conn.connection.request('echo', { via: 'vsock' }, z.object({ via: z.string() }))).toEqual({ via: 'vsock' })

    const endpoint = await conn.connection.request('stream.open', {}, streamEndpointSchema)
    const stream = await conn.connection.connectStream(endpoint)
    stream.resume()
    const reply = await new Promise<string>((resolve) => {
      stream.once('data', (chunk: Buffer) => { resolve(chunk.toString('utf8')) })
      stream.write('ping-vsock')
    })
    expect(reply).toBe('ping-vsock')
    stream.destroy()
    await lease.release()
    await ctx.environments.suspend(record.id)

    // If vsock fails (dead socket path), auto mode falls back cleanly to exec-stdio.
    await vsockServer.close()
    fakeCli.vsockSocketPath = join(tempDir, 'missing-vsock.sock')
    const container = fakeCli.containers.get(record.providerInstanceId!)
    if (container !== undefined) container.vsockSocketPath = join(tempDir, 'missing-vsock.sock')

    const fallbackLease = await ctx.environments.lease(record.id, { ...HOLDER, id: 'turn-fallback' })
    expect(remoteConnection(fallbackLease.connection).transport).toBe('exec-stdio')
    await fallbackLease.release()
  })

  it('enforces pinned vsock and exec-stdio transport modes and custom vsockDialerFactory', async () => {
    const baseSpec = resolveAppleContainerConfig(
      Config({
        transport: 'vsock',
        helperHash: FAKE_HELPER_HASH,
        volumesDirectory: join(tempDir, 'vol'),
        socketDirectory: join(tempDir, 'sock'),
      }),
      MACOS26_HOST,
    )
    const vsockOnly = new AppleContainerEnvironmentProvider({ spec: baseSpec, cli: fakeCli.runner, host: MACOS26_HOST })
    extraCleanups.push(() => vsockOnly.dispose())

    const created = await vsockOnly.create(makeSpec(), EnvironmentId('env_vsock_only'))
    await vsockOnly.start(created.instanceId)
    await expectCode(vsockOnly.connect(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

    // Dead vsock endpoint with transport: 'vsock' also fails loud without fallback.
    fakeCli.vsockSocketPath = join(tempDir, 'no-such.sock')
    await expectCode(vsockOnly.connect(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

    // Injected vsockDialerFactory returning a custom dialer connects via vsock.
    const vsockServer = await startFakeHybridVsock(tempDir, 5252)
    extraCleanups.push(() => vsockServer.close())
    const { hybridVsockDialer } = await import('@moonweaveai/orsus-remote-helper')
    const withFactory = new AppleContainerEnvironmentProvider({
      spec: baseSpec,
      cli: fakeCli.runner,
      host: MACOS26_HOST,
      vsockDialerFactory: {
        createDialer: async () => hybridVsockDialer(vsockServer.socketPath, 5_000),
      },
    })
    extraCleanups.push(() => withFactory.dispose())
    const created2 = await withFactory.create(makeSpec(), EnvironmentId('env_vsock_factory'))
    await withFactory.start(created2.instanceId)
    const conn = remoteConnection(await withFactory.connect(created2.instanceId))
    expect(conn.transport).toBe('vsock')
    await conn.close()

    // Pinned exec-stdio skips vsock even when a vsock socket is advertised.
    const execSpec = resolveAppleContainerConfig(
      Config({
        transport: 'exec-stdio',
        helperHash: FAKE_HELPER_HASH,
        volumesDirectory: join(tempDir, 'vol'),
        socketDirectory: join(tempDir, 'sock'),
      }),
      MACOS26_HOST,
    )
    fakeCli.vsockSocketPath = vsockServer.socketPath
    const execOnly = new AppleContainerEnvironmentProvider({ spec: execSpec, cli: fakeCli.runner, host: MACOS26_HOST })
    extraCleanups.push(() => execOnly.dispose())
    const created3 = await execOnly.create(makeSpec(), EnvironmentId('env_exec_only'))
    await execOnly.start(created3.instanceId)
    const execConn = remoteConnection(await execOnly.connect(created3.instanceId))
    expect(execConn.transport).toBe('exec-stdio')
    await execConn.close()
  })

  it('reconfigures stopped containers, hydrates persisted records on restart, and handles stats fallbacks and failures', async () => {
    await mountStack({ transport: 'exec-stdio' })
    const spec = await ctx.environments.resolve({ provider: 'apple-container' })
    const record = await ctx.environments.provision(spec, OWNER, ACTOR)

    // Reconfigure updates resources while stopped.
    const updated = await ctx.environments.updateRecord(record.id, record.revision, {
      resources: { cpus: 4, memoryMiB: 2048, gpus: 0 },
    })
    expect(updated.resources).toEqual({ cpus: 4, memoryMiB: 2048, gpus: 0 })

    // Lease and verify stats fallback when `container stats` emits malformed JSON.
    const lease = await ctx.environments.lease(record.id, HOLDER)
    fakeCli.statsResult = { exitCode: 0, stdout: 'not-json' }
    expect(await ctx.environments.stats(record.id)).toEqual({ memoryMiB: 2048, cpuSeconds: 0, running: true })

    fakeCli.inspectResult = { exitCode: 1, stderr: 'daemon gone' }
    await expectCode(ctx.environments.stats(record.id), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.statsResult = undefined
    fakeCli.inspectResult = undefined

    // Restart simulation: dispose context and mount a fresh context over the same storage media.
    await lease.release()
    await ctx.fiber.dispose()

    ctx = new Context()
    await mountStack({ transport: 'exec-stdio' })
    const hydratedLease = await ctx.environments.lease(record.id, { ...HOLDER, id: 'after-restart' })
    expect(remoteConnection(hydratedLease.connection).transport).toBe('exec-stdio')
    await hydratedLease.release()
  })

  it('handles cancellation, helper digest errors, GPU refusal, create rollback, and disposal errors cleanly', async () => {
    const spec = resolveAppleContainerConfig(
      Config({
        transport: 'exec-stdio',
        volumesDirectory: join(tempDir, 'vol'),
        socketDirectory: join(tempDir, 'sock'),
      }),
      MACOS26_HOST,
    )
    const provider = new AppleContainerEnvironmentProvider({ spec, cli: fakeCli.runner, host: MACOS26_HOST })

    // Rejects GPUs and unpinned image references.
    await expectCode(
      provider.create(makeSpec({ resources: { cpus: 2, memoryMiB: 1024, gpus: 1 } }), EnvironmentId('env_gpu')),
      'ENVIRONMENT_UNSUPPORTED_OPERATION',
    )
    for (const posture of ['balanced', 'strict'] as const) {
      const refused = await expectCode(
        provider.create(makeSpec({ network: { posture } }), EnvironmentId(`env_net_${posture}`)),
        'ENVIRONMENT_UNSUPPORTED_OPERATION',
      )
      expect(refused.message).toContain('offline-only')
      expect(refused.message).toContain(posture)
    }
    expect(fakeCli.calls.some(call => call[0] === 'create')).toBe(false)
    await expectCode(
      provider.create(makeSpec({ image: ImageRef('orsus/env-core:latest') }), EnvironmentId('env_unpinned')),
      'IMAGE_NOT_PINNED',
    )

    // Create failure rolls back host directories.
    fakeCli.createResult = { exitCode: 1, stderr: 'image pull failed' }
    const badId = EnvironmentId('env_create_fail')
    await expectCode(provider.create(makeSpec(), badId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(existsSync(join(tempDir, 'vol', containerNameOf(badId)))).toBe(false)
    fakeCli.createResult = undefined

    // Create succeeded, start failed -> ENVIRONMENT_PROVIDER_UNAVAILABLE.
    const created = await provider.create(makeSpec(), EnvironmentId('env_lifecycle'))
    fakeCli.startResult = { exitCode: 1, timedOut: true }
    await expectCode(provider.start(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.startResult = undefined

    // Connect before start -> ENVIRONMENT_INVALID_STATE.
    await expectCode(provider.connect(created.instanceId), 'ENVIRONMENT_INVALID_STATE')

    // Start, then test integrity file missing / malformed / hash mismatch.
    await provider.start(created.instanceId)
    fakeCli.integrityResult = { exitCode: 1, stderr: 'No such file' }
    await expectCode(provider.connect(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

    fakeCli.integrityResult = { exitCode: 0, stdout: 'not-a-sha256\n' }
    await expectCode(provider.connect(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')

    fakeCli.integrityResult = { exitCode: 0, stdout: `${'f'.repeat(64)}\n` }
    await expectCode(provider.connect(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.integrityResult = undefined

    // Reconfigure while running fails with ENVIRONMENT_INVALID_STATE.
    await expectCode(provider.reconfigure(created.instanceId, makeSpec()), 'ENVIRONMENT_INVALID_STATE')

    // Reconfigure while stopped rejects unpinned image references before deleting the container.
    await provider.stop(created.instanceId)
    await expectCode(
      provider.reconfigure(created.instanceId, makeSpec({ image: ImageRef('orsus/env-core:latest') })),
      'IMAGE_NOT_PINNED',
    )
    await provider.start(created.instanceId)

    // Caller abort only stops that caller; stop() racing an open cancels the shared open.
    const releaseHold = fakeCli.holdOpenExec()
    const callerAbort = new AbortController()
    const p1 = provider.connect(created.instanceId, callerAbort.signal)
    const p2 = provider.connect(created.instanceId)
    callerAbort.abort(new Error('caller tired'))
    await expect(p1).rejects.toThrow('caller tired')
    const stopping = provider.stop(created.instanceId)
    releaseHold()
    await expectCode(p2, 'ENVIRONMENT_INVALID_STATE')
    await stopping

    // Generational fencing: a stale open canceled by stop() rejects and never clobbers a newer reconnect.
    await provider.start(created.instanceId)
    const releaseStale = fakeCli.holdOpenExec()
    const staleConnect = provider.connect(created.instanceId)
    const staleRejected = expectCode(staleConnect, 'ENVIRONMENT_INVALID_STATE')
    const stopForFence = provider.stop(created.instanceId)
    releaseStale()
    await staleRejected
    await stopForFence
    await provider.start(created.instanceId)
    const freshConn = remoteConnection(await provider.connect(created.instanceId))
    expect(freshConn.transport).toBe('exec-stdio')
    await freshConn.close()
    await provider.stop(created.instanceId)

    // Stop failure surfaces ENVIRONMENT_PROVIDER_UNAVAILABLE; already-stopped is idempotent.
    await provider.start(created.instanceId)
    fakeCli.stopResult = { exitCode: 1, stderr: 'unexpected daemon error' }
    await expectCode(provider.stop(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.stopResult = undefined
    await provider.stop(created.instanceId)

    // Malformed inspect output falls through cleanly and reports ENVIRONMENT_PROVIDER_UNAVAILABLE when stats fail.
    await provider.start(created.instanceId)
    fakeCli.statsResult = { exitCode: 1, stderr: 'stats unsupported' }
    fakeCli.inspectResult = { exitCode: 0, stdout: 'not-json' }
    await expectCode(provider.stats(created.instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.statsResult = undefined
    fakeCli.inspectResult = undefined

    // Disposing the gated RemoteHelperConnection closes the handle and rejects further calls.
    const gated = remoteConnection(await provider.connect(created.instanceId))
    await gated.connection.dispose()
    await expectCode(gated.connection.request('echo', {}, z.unknown()), 'ENVIRONMENT_INVALID_STATE')
    await provider.stop(created.instanceId)

    // Reconfigure refuses networked postures before touching the container.
    const callsBeforeRefusal = fakeCli.calls.length
    await expectCode(
      provider.reconfigure(created.instanceId, makeSpec({ network: { posture: 'strict' } })),
      'ENVIRONMENT_UNSUPPORTED_OPERATION',
    )
    expect(fakeCli.calls).toHaveLength(callsBeforeRefusal)

    // Reconfigure delete and recreate failures surface ENVIRONMENT_PROVIDER_UNAVAILABLE.
    fakeCli.deleteResult = { exitCode: 1, stderr: 'delete failed during reconfigure' }
    await expectCode(provider.reconfigure(created.instanceId, makeSpec()), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.deleteResult = undefined

    fakeCli.createResult = { exitCode: 1, stderr: 'recreate failed during reconfigure' }
    await expectCode(provider.reconfigure(created.instanceId, makeSpec()), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.createResult = undefined

    // Remove failure surfaces error; unknown instance remove is idempotent.
    fakeCli.deleteResult = { exitCode: 1, stderr: 'permission denied' }
    await expectCode(provider.remove(created.instanceId, false), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    fakeCli.deleteResult = undefined
    await provider.remove('missing-id', false)
    await expectCode(provider.start('missing-id'), 'ENVIRONMENT_NOT_FOUND')

    // Dispose propagates CLI disposal error after marking provider closed.
    fakeCli.disposeFails = true
    await expect(provider.dispose()).rejects.toThrow('fake cli dispose failure')
    await expectCode(provider.create(makeSpec(), EnvironmentId('env_after_close')), 'ENVIRONMENT_CLOSED')
  })
})

describe('NodeAppleContainerCliRunner over process.execPath', () => {
  it('runs commands with scrubbed env, bounds output, handles timeouts/aborts/ENOENT, openExec, and quiescent dispose', async () => {
    const runner = new NodeAppleContainerCliRunner({
      binaryPath: process.execPath,
      killGraceMs: 100,
      maxOutputBytes: 64,
    })

    // Env scrubbing + bounded stdout capture.
    const envCheck = await runner.run(
      ['-e', 'process.stdout.write(JSON.stringify({ hasSecret: "ORSUS_API_KEY" in process.env, hasPath: "PATH" in process.env }))'],
      { timeoutMs: 10_000 },
    )
    expect(envCheck.exitCode).toBe(0)
    expect(envCheck.timedOut).toBe(false)
    expect(envCheck.aborted).toBe(false)
    expect(JSON.parse(envCheck.stdout)).toEqual({ hasSecret: false, hasPath: true })

    const bounded = await runner.run(
      ['-e', 'process.stdout.write("x".repeat(200)); process.stderr.write("y".repeat(200))'],
      { timeoutMs: 10_000 },
    )
    expect(bounded.stdout.length).toBe(64)
    expect(bounded.stderr.length).toBe(64)

    // Pre-aborted signal does not spawn.
    const preAborted = new AbortController()
    preAborted.abort(new Error('already cancelled'))
    const skipped = await runner.run(['-e', 'process.exit(0)'], { timeoutMs: 10_000, signal: preAborted.signal })
    expect(skipped.aborted).toBe(true)
    expect(skipped.exitCode).toBeNull()

    // In-flight abort terminates child cleanly.
    const midAbort = new AbortController()
    setTimeout(() => { midAbort.abort(new Error('cancel mid-flight')) }, 60)
    const cancelled = await runner.run(['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 10_000, signal: midAbort.signal })
    expect(cancelled.aborted).toBe(true)

    // Timeout terminates a long-running child cleanly.
    const timedOut = await runner.run(
      ['-e', 'setInterval(() => {}, 1000)'],
      { timeoutMs: 80 },
    )
    expect(timedOut.timedOut).toBe(true)
    expect(timedOut.exitCode).toBeNull()

    // SIGTERM -> SIGKILL escalation once the child has definitely installed its SIGTERM handler.
    const readyDir = await createShortTempDir('orsus-ac-sig-')
    try {
      const readyPath = join(readyDir.dir, 'ready')
      const escalateAbort = new AbortController()
      const trapScript = 'const fs = require("node:fs"); process.on("SIGTERM", () => {}); fs.writeFileSync(process.argv[1], "1"); setInterval(() => {}, 1000);'
      const escalatedPromise = runner.run(
        ['-e', trapScript, readyPath],
        { timeoutMs: 10_000, signal: escalateAbort.signal },
      )
      const deadline = Date.now() + 5_000
      while (!existsSync(readyPath) && Date.now() < deadline) {
        await new Promise((resolve) => { setTimeout(resolve, 10) })
      }
      expect(existsSync(readyPath)).toBe(true)
      escalateAbort.abort(new Error('escalate to SIGKILL'))
      const escalated = await escalatedPromise
      expect(escalated.aborted).toBe(true)
      expect(escalated.signal).toBe('SIGKILL')
    } finally {
      await readyDir.cleanup()
    }

    // Missing binary reports spawnError orthogonally.
    const missing = new NodeAppleContainerCliRunner({
      binaryPath: '/nonexistent/orsus-apple-container-bin',
      killGraceMs: 100,
      maxOutputBytes: 1024,
    })
    const enoent = await missing.run(['--version'], { timeoutMs: 5_000 })
    expect(enoent.spawnError).toBeDefined()
    expect(enoent.exitCode).toBeNull()
    await missing.dispose()

    // openExec with invalid binary fails during spawn cleanly.
    const execMissing = new NodeAppleContainerCliRunner({
      binaryPath: '/nonexistent/orsus-apple-container-bin',
      killGraceMs: 100,
      maxOutputBytes: 1024,
    })
    await expect(execMissing.openExec('c1', ['/opt/orsus/helper'], {}, new AbortController().signal)).rejects.toThrow()
    await execMissing.dispose()

    // openExec pipes stdio and terminates cleanly to quiescence.
    const echoRunner = new NodeAppleContainerCliRunner({
      binaryPath: process.execPath,
      killGraceMs: 100,
      maxOutputBytes: 1024,
    })
    // Node exits immediately on unrecognized 'exec' script path, verifying openExec spawn + exited lifecycle.
    const session = await echoRunner.openExec(
      'c1',
      [],
      { ORSUS_HELPER_SOCKET_DIR: '/run/orsus-helper' },
      new AbortController().signal,
    )
    await session.terminate()
    await session.exited
    // Terminating an already-exited session is a no-op.
    await session.terminate()
    await echoRunner.dispose()

    // Dispose kills active children and rejects later runs.
    await runner.dispose()
    await expect(runner.run(['--version'], { timeoutMs: 1_000 })).rejects.toThrow(/disposed/)
    await expect(runner.openExec('c1', [], {}, new AbortController().signal)).rejects.toThrow(/disposed/)
  })
})
