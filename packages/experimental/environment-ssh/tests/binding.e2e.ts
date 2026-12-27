/** Opt-in acceptance: existing SSH helper behavior through the environment binding, on a disposable POSIX SSH workspace. */
import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentLease,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import { SshConnection, type Config as SshConfig } from '@moonweaveai/orsus-ssh'
import { RemoteHelperService, RemoteOperationError } from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Config, createEnvironmentSshPlugin, sshConnectionLinks, sshImageRef } from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

const configPath = process.env.ORSUS_SSH_TEST_CONFIG
const enabled = configPath !== undefined && process.platform !== 'win32'

function sshConnection(connection: RemoteHelperConnection) {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

async function remoteErrorCode(operation: Promise<unknown>): Promise<string | undefined> {
  try {
    await operation
  } catch (error: unknown) {
    if (error instanceof RemoteOperationError) return error.code
    throw error
  }
  return undefined
}

describe.skipIf(!enabled)('POSIX SSH runtime through the environment binding', () => {
  it('answers helper requests exactly as a direct SSH connection does and cleans up on destroy', async () => {
    const { host, knownHostsFile, ...aliasConfig } = JSON.parse(readFileSync(configPath as string, 'utf8')) as SshConfig
    const clock = createFakeClock(new Date())
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['ssh'] }))
    const config = Config({ aliases: { [host]: aliasConfig }, knownHostsFile })
    await ctx.plugin(createEnvironmentSshPlugin({ links: sshConnectionLinks }), config)
    const direct = new Context()
    const baseline = direct.plugin(SshConnection, { host, ...aliasConfig, ...(knownHostsFile === undefined ? {} : { knownHostsFile }) })
    let lease: EnvironmentLease | undefined
    try {
      await baseline
      const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef(host) })
      const record = await ctx.environments.provision(spec, { kind: 'human', id: 'e2e' }, { kind: 'system', id: 'e2e' })
      lease = await ctx.environments.lease(record.id, { id: 'e2e-turn', kind: 'session', priority: 'work' })
      const bound = sshConnection(lease.connection)
      expect(bound.transport).toBe('ssh')
      // The lease's helper connection is the connection type the remote-helper providers consume.
      await ctx.plugin(RemoteHelperService)
      ctx.remoteHelper.registerConnection('environment', bound.connection)
      expect(ctx.remoteHelper.requireConnection('environment')).toBe(bound.connection)
      // Each connection starts its own helper process, whose `root` is a fresh temporary directory under `/tmp`.
      const { root: boundRoot, ...boundHello } = await bound.connection.ready
      const { root: directRoot, ...directHello } = await direct.ssh.ready
      expect(boundHello).toEqual(directHello)
      const rootPrefix = '/tmp/orsus-ssh-'
      expect(boundRoot.startsWith(rootPrefix)).toBe(true)
      expect(directRoot.startsWith(rootPrefix)).toBe(true)
      expect(boundRoot).not.toBe(directRoot)
      expect(bound.connection.ptcLaunch).toEqual(direct.ssh.ptcLaunch)

      const request = async (method: string, params: unknown) => ({
        bound: await bound.connection.request(method, params, z.unknown()),
        direct: await direct.ssh.request(method, params, z.unknown()),
      })
      const resolved = await request('fs.resolve', { path: aliasConfig.workspace })
      expect(resolved.bound).toEqual(resolved.direct)
      const target = resolved.bound as { targetKey: string }
      expect(target.targetKey).toBe(aliasConfig.workspace)

      const stat = await request('fs.stat', { target })
      expect(stat.bound).toEqual(stat.direct)
      expect(stat.bound).toMatchObject({ type: 'directory' })
      const listing = await request('fs.list', { target })
      expect(listing.bound).toEqual(listing.direct)

      const missing = await request('fs.resolve', { path: `${aliasConfig.workspace}/environment-ssh-missing`, cwd: undefined })
      const missingTarget = missing.bound
      const codes = await Promise.all([
        remoteErrorCode(bound.connection.request('fs.readText', { target: missingTarget }, z.unknown())),
        remoteErrorCode(direct.ssh.request('fs.readText', { target: missingTarget }, z.unknown())),
      ])
      expect(codes[0]).toBe('FS_NOT_FOUND')
      expect(codes[0]).toBe(codes[1])

      await ctx.environments.destroy(record.id, { kind: 'system', id: 'e2e' }, { keepVolumes: false })
      expect(lease.active).toBe(false)
      await expect(bound.connection.request('fs.stat', { target }, z.unknown())).rejects.toThrow()
    } finally {
      if (lease?.active === true) await lease.release()
      await direct.fiber.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)
})
