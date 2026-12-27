/** Per-environment socket directory: private root, shared directory lifetime, and reuse by a later attachment. */

import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { EgressError } from '../src/errors.ts'
import { chmodUnixSocket, environmentSocketPaths, prepareSocketDirectory, socketFilesIn } from '../src/sockets.ts'
import { bootEgressHarness } from './support/harness.ts'
import { askDnsSocket } from './support/dns-client.ts'
import { buildDnsQueryPacket } from '../src/dns.ts'

/** Windows listens on named pipes, so the mounted directory stays empty there. */
const SOCKET_FILES = process.platform === 'win32' ? [] : ['d.sock', 'g.sock', 'p.sock']
/** Windows applies no POSIX owner or permission bits. */
const posixIt = it.skipIf(process.platform === 'win32')

describe('environment socket directory', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.()
  })

  async function tempRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'orsus-sd-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    return root
  }

  posixIt('names the three sockets in one directory and keeps the directory name a fixed length', () => {
    const short = environmentSocketPaths('/r', 'a')
    const long = environmentSocketPaths('/r', 'x'.repeat(300))
    expect(short.directory).toHaveLength(long.directory.length)
    expect(short).toMatchObject({ gateway: `${short.directory}/g.sock`, proxy: `${short.directory}/p.sock`, dns: `${short.directory}/d.sock` })
    expect(socketFilesIn('/run/orsus-egress')).toEqual({
      gateway: '/run/orsus-egress/g.sock',
      proxy: '/run/orsus-egress/p.sock',
      dns: '/run/orsus-egress/d.sock',
    })
  })

  posixIt('creates the directory traversable by other users and not writable by them, and reuses an existing one', async () => {
    const root = join(await tempRoot(), 'sock')
    const { directory } = environmentSocketPaths(root, 'env')
    await prepareSocketDirectory(root, directory)
    expect((await stat(directory)).mode & 0o777).toBe(0o711)
    await chmod(directory, 0o700)
    await prepareSocketDirectory(root, directory)
    expect((await stat(directory)).mode & 0o777).toBe(0o711)
  })

  posixIt('refuses a socket root that other users can access, symlinks, or directories owned by another uid', async () => {
    const base = await tempRoot()
    const open = join(base, 'open')
    await mkdir(open, { mode: 0o755 })
    await chmod(open, 0o755)
    await expect(prepareSocketDirectory(open, join(open, 'env'))).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })

    const realTarget = join(base, 'real-target')
    await mkdir(realTarget, { mode: 0o700 })
    const linkRoot = join(base, 'link-root')
    await symlink(realTarget, linkRoot)
    await expect(prepareSocketDirectory(linkRoot, join(linkRoot, 'env'))).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })

    const privateRoot = join(base, 'private-root')
    await mkdir(privateRoot, { mode: 0o700 })
    const victimDir = join(base, 'victim-dir')
    await mkdir(victimDir, { mode: 0o700 })
    const linkEnv = join(privateRoot, 'env-link')
    await symlink(victimDir, linkEnv)
    await expect(prepareSocketDirectory(privateRoot, linkEnv)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    expect((await stat(victimDir)).mode & 0o777).toBe(0o700)

    // Simulate another user owning socketRoot or the per-environment directory.
    const myUid = process.geteuid?.() ?? 1000
    await expect(prepareSocketDirectory(privateRoot, join(privateRoot, 'env-uid'), myUid + 1)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    const ownedEnv = join(privateRoot, 'env-owned')
    await mkdir(ownedEnv, { mode: 0o700 })
    await expect(prepareSocketDirectory(privateRoot, ownedEnv, myUid + 1)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
  })

  posixIt('refuses to chmod a symlink or regular file in place of a Unix socket', async () => {
    const base = await tempRoot()
    const victim = join(base, 'authorized_keys')
    await writeFile(victim, 'ssh-ed25519 AAAA', { mode: 0o600 })
    const link = join(base, 'g.sock')
    await symlink(victim, link)
    await expect(chmodUnixSocket(link)).rejects.toBeInstanceOf(EgressError)
    await expect(chmodUnixSocket(link)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
    expect((await stat(victim)).mode & 0o777).toBe(0o600)
    await expect(chmodUnixSocket(victim)).rejects.toMatchObject({ code: 'EGRESS_UPSTREAM_ERROR' })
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
    expect((await readdir(mounted)).sort()).toEqual(SOCKET_FILES)
    // Releasing the replaced attachment leaves the directory to its successor.
    await first.release()
    expect((await readdir(mounted)).sort()).toEqual(SOCKET_FILES)
    await second.release()
    await expect(stat(mounted)).rejects.toThrow()
  })

  it('leaves the directory in place, without sockets, when the service is disposed and even after late release()', async () => {
    const harness = await bootEgressHarness({ config: { dnsForwarderEnabled: false } })
    const attachment = await harness.ctx.egress.attach({ environmentId: EnvironmentId('env-dispose'), networkName: 'n', policy: { posture: 'balanced' } })
    expect(attachment.mounts[0]?.readOnly).toBe(true)
    const mounted = attachment.mounts[0]!.source
    await harness.ctx.fiber.dispose()
    expect(await readdir(mounted)).toEqual([])
    // A provider calling release() after the egress service disposed must not delete the mounted directory inode.
    await attachment.release()
    expect(await readdir(mounted)).toEqual([])
    await rm(harness.tempRoot, { recursive: true, force: true })
  })
})
