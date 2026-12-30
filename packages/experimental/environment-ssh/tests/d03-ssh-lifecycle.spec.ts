/**
 * D03 SSH lifecycle tests: reject/warn on execution directives in ~/.ssh/config,
 * validate parsed host/user/identity/proxyJump fields, default strictHostKeyChecking='yes',
 * dispose active links on profile delete, and clean temporary JSON files on write failure.
 */

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { RemoteHelperPtcLaunch } from '@moonweaveai/orsus-remote-helper'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  SshEnvironmentProvider,
  SshProfileStore,
  SshProfilesService,
  importLocalSshConfig,
  parseSshCommandString,
  parseSshConfigWithWarnings,
  sshImageRef,
  type SshHelperLink,
  type SshProfileLinkFactory,
} from '../src/index.ts'

function fakeLink(): SshHelperLink & { readonly disposed: ReturnType<typeof vi.fn> } {
  const disposed = vi.fn(async () => {})
  return {
    disposed,
    connection: {
      ready: Promise.resolve({
        protocol: 2 as const,
        hash: 'a'.repeat(64),
        kind: 'node-script' as const,
        platform: 'linux' as const,
        nodeVersion: 'v24.19.0',
        executable: '/usr/bin/node',
        root: '/tmp/remote-helper',
        workspace: '/workspace',
      }),
      get ptcLaunch(): RemoteHelperPtcLaunch { throw new Error('unused') },
      request: async () => { throw new Error('unexpected request') },
      connectStream: async () => { throw new Error('unexpected stream') },
      dispose: async () => {},
    },
    dispose: disposed,
  }
}

describe('D03 SSH config and profile lifecycle hardening', () => {
  it('omits execution directives and invalid fields with structured warnings without executing anything', () => {
    const config = [
      'Host prod',
      '  HostName prod.example.internal',
      '  User deploy',
      '  LocalCommand touch /tmp/should-never-run',
      '  ProxyCommand nc %h %p',
      '  KnownHostsCommand /bin/echo bad',
      '  PermitLocalCommand yes',
      'Host bad',
      '  HostName -oProxyCommand=evil',
      '  User -root',
      '  IdentityFile -i/etc/passwd',
      '  ProxyJump -Jevil',
      'Match host prod exec "touch /tmp/match-never-runs"',
      '  User match-user',
    ].join('\n')

    const { entries, warnings } = parseSshConfigWithWarnings(config, '/home/test')
    // ProxyCommand stays as inert metadata, still warned about, for overlay detection; it is never run.
    expect(entries).toEqual([
      { alias: 'prod', host: 'prod.example.internal', port: 22, username: 'deploy', proxyCommand: 'nc %h %p' },
      { alias: 'bad', host: 'bad', port: 22, username: '' },
    ])
    const directives = warnings.map(warning => warning.directive)
    expect(directives).toEqual(expect.arrayContaining([
      'localcommand',
      'proxycommand',
      'knownhostscommand',
      'permitlocalcommand',
      'hostname',
      'user',
      'identityfile',
      'proxyjump',
      'match',
    ]))

    expect(parseSshCommandString('ssh -i -bad user@host')).toBeUndefined()
    expect(parseSshCommandString('ssh -J -Jevil user@host')).toBeUndefined()
    expect(parseSshCommandString('ssh -l -root user@host')).toBeUndefined()
  })

  it('defaults upsertProfile and importSshConfig to strictHostKeyChecking=yes and propagates warnings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'd03-ssh-profiles-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    const configPath = join(dir, 'config')
    await writeFile(
      configPath,
      'Host imported-box\n  HostName 192.0.2.50\n  User ops\n  LocalCommand echo nope\n  StrictHostKeyChecking no\n',
      'utf8',
    )

    const ctx = new Context()
    const store = new SshProfileStore({ jsonPath: join(dir, 'profiles.json') })
    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: { open: async () => fakeLink() },
      platform: 'darwin',
    })
    const service = new SshProfilesService(ctx, { store, provider, defaultSshConfigPath: configPath, homeDir: dir })
    onTestFinished(async () => { await ctx.fiber.dispose() })

    const manual = await service.upsertProfile({ alias: 'manual-box', host: 'manual.example.internal' })
    expect(manual.strictHostKeyChecking).toBe('yes')

    const read = await importLocalSshConfig({ configPath, homeDir: dir })
    expect(read.warnings?.some(warning => warning.directive === 'localcommand')).toBe(true)

    const imported = await service.importSshConfig({ configPath })
    expect(imported.imported[0]?.strictHostKeyChecking).toBe('yes')
    expect(imported.warnings?.some(warning => warning.directive === 'localcommand')).toBe(true)
  })

  it('disposes active helper links immediately when deleteProfile removes a dynamic profile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'd03-ssh-delete-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    const liveLink = fakeLink()
    const profileLinks: SshProfileLinkFactory = {
      openProfile: async () => liveLink,
    }
    const ctx = new Context()
    const store = new SshProfileStore({ jsonPath: join(dir, 'profiles.json') })
    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: { open: async () => fakeLink() },
      profileLinks,
      platform: 'darwin',
    })
    const service = new SshProfilesService(ctx, { store, provider, homeDir: dir })
    onTestFinished(async () => {
      await provider.dispose()
      await ctx.fiber.dispose()
    })

    const saved = await service.upsertProfile({ alias: 'temp-box', host: 'temp.example.internal' })
    const { instanceId } = await provider.create({
      provider: 'ssh',
      isolation: 'remote',
      image: sshImageRef('temp-box'),
      volumes: [],
      network: { posture: 'balanced' },
      resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
      idleSuspendMinutes: 5,
      guiIdleStopMinutes: 10,
      destroyAfterDays: 30,
    }, EnvironmentId('env-ssh-d03-delete'))
    await provider.start(instanceId)
    expect(provider.connectionStateOf('temp-box')).toBe('connected')

    const deleted = await service.deleteProfile(saved.id)
    expect(deleted).toEqual({ deleted: true })
    expect(liveLink.disposed).toHaveBeenCalledTimes(1)
    expect(provider.connectionStateOf('temp-box')).toBe('disconnected')
  })

  it('cleans up temporary files when atomic JSON persistence fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'd03-ssh-store-err-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    // Passing an existing directory path as jsonPath forces rename() to fail with EISDIR/EPERM.
    const targetDir = join(dir, 'profiles-dir')
    const store = new SshProfileStore({ jsonPath: targetDir })
    await store.open().catch(() => {})
    const storeWithBadTarget = new SshProfileStore({ jsonPath: dir })
    await expect(storeWithBadTarget.put({
      id: 'ssh-fail',
      alias: 'failbox',
      host: 'fail.example.internal',
      port: 22,
      username: 'alice',
      authMethod: 'agent',
      strictHostKeyChecking: 'yes',
      autoReconnect: true,
      createdAt: 1,
      updatedAt: 1,
    })).rejects.toThrow()
    expect(storeWithBadTarget.list()).toEqual([])
    const leftovers = await readdir(dir)
    expect(leftovers.filter(name => name.endsWith('.tmp'))).toEqual([])
    await store.close()
    await storeWithBadTarget.close()
  })
})
