/** Isolation guarantees and guest-side isolation probes for Apple container environments. */

import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EnvironmentError,
  EnvironmentId,
  type EnvironmentSpec,
} from '@moonweaveai/dsh-experimental-environment'
import { EXEC_STDIO_GUEST_SOCKET_DIRECTORY } from '@moonweaveai/dsh-remote-helper'
import {
  AppleContainerEnvironmentProvider,
  buildCreateArgs,
  Config,
  containerNameOf,
  createHelperIsolationProbeClient,
  prepareInstanceMounts,
  removeOwnedDirectory,
  resolveAppleContainerConfig,
  runIsolationProbes,
} from '../src/index.ts'
import {
  createFakeCliRunner,
  createShortTempDir,
  FAKE_HELPER_HASH,
  MACOS26_HOST,
  TEST_IMAGE,
} from './support.ts'

function sampleSpec(overrides: Partial<EnvironmentSpec> = {}): EnvironmentSpec {
  return {
    provider: 'apple-container',
    isolation: 'vm',
    image: TEST_IMAGE,
    volumes: [
      { name: 'workspace', mountPath: '/workspace', readOnly: false },
      { name: 'cache', mountPath: '/cache', readOnly: true },
    ],
    network: { posture: 'balanced' },
    resources: { cpus: 1.5, memoryMiB: 1024, gpus: 0 },
    idleSuspendMinutes: 30,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    ...overrides,
  }
}

describe('Apple container mount isolation and probes', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup()
    }
  })

  it('builds explicit mounts with read-only rootfs and never mounts the Host home directory', async () => {
    const temp = await createShortTempDir()
    cleanups.push(temp.cleanup)
    const volumesDir = join(temp.dir, 'vol')
    const socketsDir = join(temp.dir, 'sock')
    const config = resolveAppleContainerConfig(
      Config({
        volumesDirectory: volumesDir,
        socketDirectory: socketsDir,
        networkName: 'cantilune-egress',
      }),
      MACOS26_HOST,
    )
    const envId = EnvironmentId('env_iso_1')
    const name = containerNameOf(envId)
    const spec = sampleSpec()
    const mounts = await prepareInstanceMounts(name, spec.volumes, config.volumesDirectory, config.socketDirectory, MACOS26_HOST.homeDir)
    const args = buildCreateArgs(name, envId, spec, mounts, config)

    expect(args[0]).toBe('create')
    expect(args).toContain('--read-only')
    expect(args).toContain('--tmpfs')
    expect(args).toContain('/tmp')
    expect(args).toContain('--cpus')
    expect(args[args.indexOf('--cpus') + 1]).toBe('2')
    expect(args).toContain('--memory')
    expect(args[args.indexOf('--memory') + 1]).toBe('1024M')
    expect(args).toContain('--network')
    expect(args[args.indexOf('--network') + 1]).toBe('cantilune-egress')

    const mountFlags = args.flatMap((arg, index) => (arg === '--mount' ? [args[index + 1] ?? ''] : []))
    expect(mountFlags).toHaveLength(3)
    expect(mountFlags[0]).toContain(`target=${EXEC_STDIO_GUEST_SOCKET_DIRECTORY}`)
    expect(mountFlags[1]).toContain('target=/workspace')
    expect(mountFlags[1]).not.toContain(',readonly')
    expect(mountFlags[2]).toContain('target=/cache,readonly')
    for (const mountArg of mountFlags) {
      expect(mountArg).not.toContain(MACOS26_HOST.homeDir)
    }

    const disabledArgs = buildCreateArgs(name, envId, sampleSpec({ network: { posture: 'disabled' } }), mounts, config)
    expect(disabledArgs[disabledArgs.indexOf('--network') + 1]).toBe('none')
  })

  it('gives two environments strictly disjoint volume and socket directories and rejects symlink traps', async () => {
    const temp = await createShortTempDir()
    cleanups.push(temp.cleanup)
    const volumesDir = join(temp.dir, 'vol')
    const socketsDir = join(temp.dir, 'sock')

    const firstName = containerNameOf(EnvironmentId('env_a'))
    const secondName = containerNameOf(EnvironmentId('env_b'))
    const workspaceVolume = [{ name: 'workspace', mountPath: '/workspace', readOnly: false }]
    const first = await prepareInstanceMounts(firstName, workspaceVolume, volumesDir, socketsDir, MACOS26_HOST.homeDir)
    const second = await prepareInstanceMounts(secondName, workspaceVolume, volumesDir, socketsDir, MACOS26_HOST.homeDir)

    expect(first.socketDirectory).not.toBe(second.socketDirectory)
    expect(first.volumesRoot).not.toBe(second.volumesRoot)
    expect(first.mounts[0]!.hostPath).not.toBe(second.mounts[0]!.hostPath)

    // Planting a symlink where a volume directory should live fails loudly.
    const decoyTarget = await mkdtemp(join('/tmp', 'dsh-ac-decoy-'))
    cleanups.push(() => rm(decoyTarget, { recursive: true, force: true }))
    const thirdName = containerNameOf(EnvironmentId('env_c'))
    await mkdir(join(volumesDir, thirdName), { recursive: true })
    await symlink(decoyTarget, join(volumesDir, thirdName, 'workspace'))

    await expect(
      prepareInstanceMounts(thirdName, workspaceVolume, volumesDir, socketsDir, MACOS26_HOST.homeDir),
    ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })

    // Planting a regular file where a volume directory should live also fails loudly.
    const fourthName = containerNameOf(EnvironmentId('env_d'))
    await mkdir(join(volumesDir, fourthName), { recursive: true })
    await writeFile(join(volumesDir, fourthName, 'workspace'), 'not-a-dir')
    await expect(
      prepareInstanceMounts(fourthName, workspaceVolume, volumesDir, socketsDir, MACOS26_HOST.homeDir),
    ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })

    // Invalid volume names, reserved paths, and duplicates fail loudly.
    await expect(
      prepareInstanceMounts(
        firstName,
        [{ name: '../escape', mountPath: '/data', readOnly: false }],
        volumesDir,
        socketsDir,
        MACOS26_HOST.homeDir,
      ),
    ).rejects.toBeInstanceOf(EnvironmentError)
    await expect(
      prepareInstanceMounts(
        firstName,
        [{ name: 'helper', mountPath: '/opt/cantilune/sub', readOnly: false }],
        volumesDir,
        socketsDir,
        MACOS26_HOST.homeDir,
      ),
    ).rejects.toBeInstanceOf(EnvironmentError)
    await expect(
      prepareInstanceMounts(firstName, [
        { name: 'a', mountPath: '/data', readOnly: false },
        { name: 'b', mountPath: '/data', readOnly: false },
      ], volumesDir, socketsDir, MACOS26_HOST.homeDir),
    ).rejects.toBeInstanceOf(EnvironmentError)

    // removeOwnedDirectory unlinks a symlink without removing its target directory.
    const linkPath = join(temp.dir, 'link-to-decoy')
    await symlink(decoyTarget, linkPath)
    await removeOwnedDirectory(linkPath)
    expect((await lstat(decoyTarget)).isDirectory()).toBe(true)
    await removeOwnedDirectory(join(temp.dir, 'does-not-exist'))
  })

  it('passes all four isolation probes over a live RemoteHelperConnection when the guest is isolated', async () => {
    const temp = await createShortTempDir()
    cleanups.push(temp.cleanup)
    const cli = createFakeCliRunner()
    cli.guestFs = {
      files: {
        '/proc/1/cmdline': 'sleep\0infinity\0',
        '/proc/9999/cmdline': 'node\0/opt/cantilune/helper\0',
      },
      directories: ['/workspace', '/proc'],
    }
    const spec = resolveAppleContainerConfig(
      Config({
        transport: 'exec-stdio',
        helperHash: FAKE_HELPER_HASH,
        volumesDirectory: join(temp.dir, 'vol'),
        socketDirectory: join(temp.dir, 'sock'),
      }),
      MACOS26_HOST,
    )
    const provider = new AppleContainerEnvironmentProvider({ spec, cli: cli.runner, host: MACOS26_HOST })
    cleanups.push(() => provider.dispose())

    const created = await provider.create(sampleSpec(), EnvironmentId('env_probe_ok'))
    await provider.start(created.instanceId)
    const conn = await provider.connect(created.instanceId)
    if (conn.kind !== 'remote-helper') throw new Error('expected remote-helper connection')

    const probeClient = createHelperIsolationProbeClient(conn.connection)
    const report = await runIsolationProbes(probeClient, {
      hostPid: 9999,
      hostCmdlineMarker: '/Applications/CantiluneHost',
      hostHome: MACOS26_HOST.homeDir,
      otherEnvironmentVolumePath: '/other-env/workspace/secret.txt',
      forbiddenSockets: ['/var/run/docker.sock', '/run/docker.sock', '/var/run/container-xpc.sock'],
    })

    // Reading a path that exists in lstat (e.g. a directory) but returns FS_NOT_FOUND on readText yields undefined.
    expect(await probeClient.readText('/workspace')).toBeUndefined()

    expect(report.passed).toBe(true)
    expect(report.checks.map(check => ({ name: check.name, passed: check.passed }))).toEqual([
      { name: 'proc', passed: true },
      { name: 'other-volumes', passed: true },
      { name: 'host-home', passed: true },
      { name: 'host-sockets', passed: true },
    ])
    await conn.close()
  })

  it('fails loudly on every simulated isolation breach (/proc, other volumes, Host home, host sockets)', async () => {
    const client = {
      async pathExists(path: string): Promise<boolean> {
        return path === '/Users/owner' || path === '/other-env/vol' || path === '/var/run/docker.sock'
      },
      async readText(path: string): Promise<string | undefined> {
        if (path === '/proc/1/cmdline') return '/sbin/launchd'
        if (path === '/proc/4242/cmdline') return '/usr/local/bin/host-node'
        return undefined
      },
    }

    const report = await runIsolationProbes(client, {
      hostPid: 4242,
      hostCmdlineMarker: '/usr/local/bin/host-node',
      hostHome: '/Users/owner',
      otherEnvironmentVolumePath: '/other-env/vol',
    })

    expect(report.passed).toBe(false)
    expect(report.checks.every(check => !check.passed)).toBe(true)
    expect(report.checks.find(c => c.name === 'proc')?.detail).toContain('launchd')
    expect(report.checks.find(c => c.name === 'other-volumes')?.detail).toContain('/other-env/vol')
    expect(report.checks.find(c => c.name === 'host-home')?.detail).toContain('/Users/owner')
    expect(report.checks.find(c => c.name === 'host-sockets')?.detail).toContain('/var/run/docker.sock')

    // Missing /proc/1/cmdline and exposed Host PID marker are also caught independently.
    const missingProc = await runIsolationProbes(
      { pathExists: async () => false, readText: async () => undefined },
      { hostPid: 4242, hostCmdlineMarker: 'host-marker', hostHome: '/Users/owner', otherEnvironmentVolumePath: '/other' },
    )
    expect(missingProc.checks.find(c => c.name === 'proc')?.passed).toBe(false)

    const leakedHostPid = await runIsolationProbes(
      {
        pathExists: async () => false,
        readText: async path => (path === '/proc/1/cmdline' ? 'sleep\0infinity' : 'host-marker --flag'),
      },
      { hostPid: 4242, hostCmdlineMarker: 'host-marker', hostHome: '/Users/owner', otherEnvironmentVolumePath: '/other' },
    )
    expect(leakedHostPid.checks.find(c => c.name === 'proc')?.passed).toBe(false)
    expect(leakedHostPid.checks.find(c => c.name === 'proc')?.detail).toContain('/proc/4242/cmdline')
  })
})
