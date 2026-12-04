/** Per-environment socket directory: private root, shared directory lifetime, and reuse by a later attachment. */

import { chmod, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { EgressError } from '../src/errors.ts'
import { environmentSocketPaths, prepareSocketDirectory, socketFilesIn } from '../src/sockets.ts'
import { bootEgressHarness } from './support/harness.ts'
import { askDnsSocket } from './support/dns-client.ts'
import { buildDnsQueryPacket } from '../src/dns.ts'

describe('environment socket directory', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function tempRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'dsh-sd-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    return root
  }

  it('names the three sockets in one directory and keeps the directory name a fixed length', () => {
    const short = environmentSocketPaths('/r', 'a')
    const long = environmentSocketPaths('/r', 'x'.repeat(300))
    expect(short.directory).toHaveLength(long.directory.length)
    expect(short).toMatchObject({ gateway: `${short.directory}/g.sock`, proxy: `${short.directory}/p.sock`, dns: `${short.directory}/d.sock` })
    expect(socketFilesIn('/run/cantilune-egress')).toEqual({
      gateway: '/run/cantilune-egress/g.sock',
      proxy: '/run/cantilune-egress/p.sock',
      dns: '/run/cantilune-egress/d.sock',
    })
  })

  it('creates the directory traversable by other users and not writable by them, and reuses an existing one', async () => {
    const root = join(await tempRoot(), 'sock')
    const { directory } = environmentSocketPaths(root, 'env')
    await prepareSocketDirectory(root, directory)
    expect((await stat(directory)).mode & 0o777).toBe(0o711)
    await chmod(directory, 0o700)
    await prepareSocketDirectory(root, directory)
    expect((await stat(directory)).mode & 0o777).toBe(0o711)
  })

  it('refuses a socket root that other users can access', async () => {
    const root = join(await tempRoot(), 'open')
    await mkdir(root, { mode: 0o755 })
    await chmod(root, 0o755)
    const rejection = prepareSocketDirectory(root, join(root, 'env'))
    await expect(rejection).rejects.toBeInstanceOf(EgressError)
    await expect(rejection).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
  })

  it('serves a later attachment in the same directory, keeps the directory when the service is disposed, and removes it on release', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: true } })
    cleanups.push(() => harness.dispose())
    const environmentId = EnvironmentId('env-reuse')
    const first = await harness.ctx.egress.attach({ environmentId, networkName: 'n', policy: { posture: 'balanced' } })
    const mounted = first.mounts[0]!.source
    const dns = harness.ctx.egress.getDnsForwarderAddress(environmentId)!.socketPath
    expect((await askDnsSocket(dns, buildDnsQueryPacket(1, 'pypi.org'))).readUInt16BE(0)).toBe(1)

    // Attaching again replaces the sockets in the directory a running container already mounts.
    const second = await harness.ctx.egress.attach({ environmentId, networkName: 'n', policy: { posture: 'balanced' } })
    expect(second.mounts[0]!.source).toBe(mounted)
    expect((await readdir(mounted)).sort()).toEqual(['d.sock', 'g.sock', 'p.sock'])
    // Releasing the replaced attachment leaves the directory to its successor.
    await first.release()
    expect((await readdir(mounted)).sort()).toEqual(['d.sock', 'g.sock', 'p.sock'])
    await second.release()
    await expect(stat(mounted)).rejects.toThrow()
  })

  it('leaves the directory in place, without sockets, when the service is disposed', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: false } })
    const attachment = await harness.ctx.egress.attach({ environmentId: EnvironmentId('env-dispose'), networkName: 'n', policy: { posture: 'balanced' } })
    const mounted = attachment.mounts[0]!.source
    await harness.ctx.fiber.dispose()
    expect(await readdir(mounted)).toEqual([])
    await rm(harness.tempRoot, { recursive: true, force: true })
  })
})
