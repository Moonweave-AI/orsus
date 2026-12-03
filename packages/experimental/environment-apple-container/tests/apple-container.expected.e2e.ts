/**
 * Owner-local expected acceptance test for `@moonweaveai/dsh-experimental-environment-apple-container`.
 *
 * Requires macOS 26+ on Apple silicon, Apple `container` CLI installed and started
 * (`container system start`, decision D3), and a digest-pinned image in `DSH_APPLE_CONTAINER_IMAGE`
 * carrying `/opt/cantilune/helper` and `/opt/cantilune/helper.sha256`. Self-skips with an
 * explicit diagnostic message whenever any prerequisite is absent.
 */

import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { arch, homedir, platform, release } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createFakeClock,
  MemoryStorageMedia,
  mountMemoryStorageDomain,
} from '@moonweaveai/dsh-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentId,
  type EnvironmentLease,
  type RemoteHelperConnection,
} from '@moonweaveai/dsh-experimental-environment'
import {
  Config,
  createEnvironmentAppleContainerPlugin,
  createHelperIsolationProbeClient,
  parseDarwinMajor,
  runIsolationProbes,
} from '../src/index.ts'

const binaryPath = process.env.DSH_APPLE_CONTAINER_BIN ?? 'container'
const testImage = process.env.DSH_APPLE_CONTAINER_IMAGE

function checkPrerequisites(): string | undefined {
  if (platform() !== 'darwin') return `requires macOS 26+ on Apple silicon (found platform '${platform()}')`
  if (arch() !== 'arm64') return `requires Apple silicon (found arch '${arch()}')`
  const major = parseDarwinMajor(release())
  if (major === undefined || major < 25) return `requires macOS 26+ (Darwin >= 25, found '${release()}')`
  const versionCheck = spawnSync(binaryPath, ['--version'], { stdio: 'ignore', timeout: 10_000 })
  if (versionCheck.status !== 0) {
    return `Apple container CLI ('${binaryPath}') is not installed (D3 pending)`
  }
  const statusCheck = spawnSync(binaryPath, ['system', 'status'], { stdio: 'ignore', timeout: 10_000 })
  if (statusCheck.status !== 0) {
    return `Apple container system service is not running; run '${binaryPath} system start'`
  }
  if (testImage === undefined || testImage.trim().length === 0) {
    return 'DSH_APPLE_CONTAINER_IMAGE is not set to a digest-pinned image carrying /opt/cantilune/helper'
  }
  return undefined
}

const skipReason = checkPrerequisites()
if (skipReason !== undefined) {
  console.warn(`apple-container owner-local expected test skipped: ${skipReason}`)
}

function remoteHelperOf(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected remote-helper connection, got ${connection.kind}`)
  return connection
}

describe.skipIf(skipReason !== undefined)('Apple container owner-local expected acceptance', () => {
  it('provisions two isolated VMs, verifies helper RPC, passes all isolation probes, and cleans up', async () => {
    const tempRoot = await mkdtemp('/tmp/dsh-ac-e2e-')
    const volumesDir = join(tempRoot, 'vol')
    const socketsDir = join(tempRoot, 'sock')
    const clock = createFakeClock(new Date())
    const ctx = new Context()
    let firstLease: EnvironmentLease | undefined
    let secondLease: EnvironmentLease | undefined
    let firstId: EnvironmentId | undefined
    let secondId: EnvironmentId | undefined

    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['apple-container'] }))
      await ctx.plugin(
        createEnvironmentAppleContainerPlugin(),
        Config({
          binaryPath,
          volumesDirectory: volumesDir,
          socketDirectory: socketsDir,
        }),
      )

      const spec = await ctx.environments.resolve({
        provider: 'apple-container',
        image: testImage,
        volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
      })
      const ownerA = { kind: 'resident' as const, id: 'e2e-res-a' }
      const ownerB = { kind: 'resident' as const, id: 'e2e-res-b' }
      const actor = { kind: 'system' as const, id: 'owner-local-e2e' }

      const firstRecord = await ctx.environments.provision(spec, ownerA, actor)
      const secondRecord = await ctx.environments.provision(spec, ownerB, actor)
      firstId = firstRecord.id
      secondId = secondRecord.id

      // Plant a sentinel inside environment B's host volume directory; environment A must never see it.
      const envBSentinelHost = join(volumesDir, secondRecord.providerInstanceId!, 'workspace', 'env-b-sentinel.txt')
      await writeFile(envBSentinelHost, 'env-b-only\n', 'utf8')

      firstLease = await ctx.environments.lease(firstRecord.id, { id: 'e2e-a', kind: 'session', priority: 'work' })
      secondLease = await ctx.environments.lease(secondRecord.id, { id: 'e2e-b', kind: 'session', priority: 'work' })

      const boundA = remoteHelperOf(firstLease.connection)
      expect(['vsock', 'exec-stdio']).toContain(boundA.transport)
      expect(await boundA.connection.request('heartbeat', {}, z.null())).toBeNull()

      const report = await runIsolationProbes(createHelperIsolationProbeClient(boundA.connection), {
        hostPid: process.pid,
        hostCmdlineMarker: process.execPath,
        hostHome: homedir(),
        otherEnvironmentVolumePath: envBSentinelHost,
      })
      expect(report.passed, JSON.stringify(report.checks)).toBe(true)

      const stats = await ctx.environments.stats(firstRecord.id)
      expect(stats.running).toBe(true)
    } finally {
      if (firstLease?.active === true) await firstLease.release()
      if (secondLease?.active === true) await secondLease.release()
      if (firstId !== undefined) {
        await ctx.environments.destroy(firstId, { kind: 'system', id: 'cleanup' }, { keepVolumes: false }).catch(() => undefined)
      }
      if (secondId !== undefined) {
        await ctx.environments.destroy(secondId, { kind: 'system', id: 'cleanup' }, { keepVolumes: false }).catch(() => undefined)
      }
      await ctx.fiber.dispose()
      await rm(tempRoot, { recursive: true, force: true })
    }
  }, 180_000)
})
