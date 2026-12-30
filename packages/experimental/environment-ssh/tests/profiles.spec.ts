/**
 * Unit and integration tests for `~/.ssh/config` parsing, durable `SshProfileStore`
 * persistence (`storageDomain` + `$ORSUS_HOME` JSON fallback), credential vault
 * isolation, `SshProfilesService` Remote operations, and empty-aliases plugin boot.
 */

import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { MemoryStorageMedia, createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import {
  Config as EnvironmentConfig,
  EnvironmentBindingConfig,
  EnvironmentBindings,
  createEnvironmentPlugin,
} from '@moonweaveai/orsus-experimental-environment'
import { RemoteHelperService } from '@moonweaveai/orsus-remote-helper'
import { RemoteHelperSubprocessRuntime } from '@moonweaveai/orsus-subprocess-remote-helper'
import { SessionId, type Session } from '@moonweaveai/orsus-session'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SshHostProbeTarget } from '@moonweaveai/orsus-ssh'
import { provideBindingServices } from '../../environment/tests/support.ts'
import {
  OverlayPeerDiscovery,
  SSH_ALIAS_PATTERN,
  SshConfigCache,
  SshEnvironmentProvider,
  SshProfileStore,
  SshProfilesService,
  createEnvironmentSshPlugin,
  importLocalSshConfig,
  parseSshCommandString,
  parseSshConfig,
  sshConnectionLinks,
  sshImageRef,
  sshProfileSchema,
  type SshProfile,
} from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

function createFakeCredentials(): {
  readonly service: Context['credentials']
  readonly stored: Map<string, string>
} {
  const stored = new Map<string, string>()
  const service = {
    resolve: vi.fn(async (ref: CredentialRef) => {
      const value = stored.get(ref)
      return value === undefined ? undefined : { ref, value, source: 'vault' as const }
    }),
    set: vi.fn(async (ref: CredentialRef, value: string) => {
      stored.set(ref, value)
    }),
    unset: vi.fn(async (ref: CredentialRef) => stored.delete(ref)),
    describe: vi.fn(async (ref: CredentialRef) => ({
      ref,
      configured: stored.has(ref),
      source: stored.has(ref) ? ('vault' as const) : ('unset' as const),
    })),
  } as never as Context['credentials']
  return { service, stored }
}

function makeFakeAgent(id: string): Agent {
  const session = {
    id: SessionId(id),
    header: { id: SessionId(id), cwd: '/workspace', isSeeded: false },
    append: () => {},
    snapshotEvents: () => [],
  } as never as Session
  return { id: SessionId(id), session, status: 'idle' } as never as Agent
}

describe('~/.ssh/config parser', () => {
  it('parses Host, HostName, User, Port, IdentityFile, ProxyJump, ForwardAgent, ServerAliveInterval, comments, and wildcards', () => {
    const sample = [
      '# Top comment',
      'Host gpu-a gpu-b *.ignored.internal !excluded',
      '  HostName 10.20.30.40 # inline comment',
      '  User mlops',
      '  Port 2222',
      '  IdentityFile "~/.ssh/id_gpu"',
      '  ProxyJump bastion@jump.example.com:2200',
      '  ForwardAgent yes',
      '  ServerAliveInterval 30',
      '  StrictHostKeyChecking accept-new',
      '',
      'Host staging',
      '  HostName staging.example.com',
      '  User deploy',
      '',
      'Match host *.corp',
      '  User ignored-match-user',
      '',
      'Host *',
      '  User fallback-user',
      '  Port 2201',
      '  ServerAliveInterval 60',
      '  IdentityFile ~/.ssh/id_default',
      '  ForwardAgent no',
    ].join('\n')

    const parsed = parseSshConfig(sample, '/Users/tester')
    expect(parsed.map(e => e.alias)).toEqual(['gpu-a', 'gpu-b', 'staging'])

    expect(parsed[0]).toEqual({
      alias: 'gpu-a',
      host: '10.20.30.40',
      port: 2222,
      username: 'mlops',
      identityFile: '/Users/tester/.ssh/id_gpu',
      proxyJump: 'bastion@jump.example.com:2200',
      forwardAgent: true,
      keepaliveSeconds: 30,
      strictHostKeyChecking: 'accept-new',
    })
    expect(parsed[1]).toMatchObject({ alias: 'gpu-b', host: '10.20.30.40', port: 2222, username: 'mlops' })

    // Inherits unset directives from `Host *` without importing `*` as a profile!
    expect(parsed[2]).toEqual({
      alias: 'staging',
      host: 'staging.example.com',
      port: 2201,
      username: 'deploy',
      identityFile: '/Users/tester/.ssh/id_default',
      forwardAgent: false,
      keepaliveSeconds: 60,
    })
  })

  it('imports from disk and returns an empty list when the config file does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-cfg-import-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })

    const missing = await importLocalSshConfig({ configPath: join(dir, 'absent-config'), homeDir: dir })
    expect(missing.entries).toEqual([])

    const cfgPath = join(dir, 'config')
    await writeFile(cfgPath, 'Host prod\n  HostName 192.0.2.10\n  User ops\n  Port 2200\n', 'utf8')
    const found = await importLocalSshConfig({ configPath: cfgPath, homeDir: dir })
    expect(found.sourcePath).toBe(cfgPath)
    expect(found.entries).toEqual([{ alias: 'prod', host: '192.0.2.10', port: 2200, username: 'ops' }])
  })

  it('lists the hosts of the configured OpenSSH file for device menus', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-cfg-hosts-'))
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
    const cfgPath = join(dir, 'config')
    await writeFile(cfgPath, 'Host *\n  User ops\nHost prod\n  HostName 192.0.2.10\nHost build-*\n  User ci\n', 'utf8')
    const service = new SshProfilesService(ctx, {
      store: new SshProfileStore({ jsonPath: join(dir, 'profiles.json') }), defaultSshConfigPath: cfgPath, homeDir: dir, platform: 'linux',
    })
    await expect(service.listConfigHosts()).resolves.toEqual(['prod'])
  })

  it('parses quick-paste SSH CLI commands, ssh:// URIs, and bare user@host:/workdir targets', () => {
    const cli = parseSshCommandString(
      'ssh -p 2222 -i ~/.ssh/id_ed25519 -J jump@bastion.internal:2200 -A mlops@gpu-01.example.com:/srv/workspace',
      '/Users/tester',
    )
    expect(cli).toEqual({
      alias: 'gpu-01.example.com',
      host: 'gpu-01.example.com',
      port: 2222,
      username: 'mlops',
      authMethod: 'key',
      identityFile: '/Users/tester/.ssh/id_ed25519',
      proxyJump: 'jump@bastion.internal:2200',
      remoteWorkdir: '/srv/workspace',
      forwardAgent: true,
    })
    expect(SSH_ALIAS_PATTERN.test(cli?.alias ?? '')).toBe(true)

    const withLoginFlag = parseSshCommandString('ssh -l deploy -p2202 10.0.0.5:/opt/app', '/Users/tester')
    expect(withLoginFlag).toEqual({
      alias: '10.0.0.5',
      host: '10.0.0.5',
      port: 2202,
      username: 'deploy',
      authMethod: 'agent',
      remoteWorkdir: '/opt/app',
    })

    const uri = parseSshCommandString('ssh://alice@dev.internal:2220/home/alice/repo')
    expect(uri).toEqual({
      alias: 'dev.internal',
      host: 'dev.internal',
      port: 2220,
      username: 'alice',
      authMethod: 'agent',
      remoteWorkdir: '/home/alice/repo',
    })

    const bare = parseSshCommandString('ubuntu@192.168.1.42:/var/www')
    expect(bare).toEqual({
      alias: '192.168.1.42',
      host: '192.168.1.42',
      port: 22,
      username: 'ubuntu',
      authMethod: 'agent',
      remoteWorkdir: '/var/www',
    })

    const bareNoPath = parseSshCommandString('root@buildbox')
    expect(bareNoPath).toEqual({
      alias: 'buildbox',
      host: 'buildbox',
      port: 22,
      username: 'root',
      authMethod: 'agent',
    })

    expect(parseSshCommandString('')).toBeUndefined()
    expect(parseSshCommandString('ssh -p 99999 user@host')).toBeUndefined()
    expect(parseSshCommandString('ssh -i "/unclosed user@host')).toBeUndefined()
  })
})

describe('SshProfileStore persistence and secret rejection', () => {
  const sampleProfile: SshProfile = {
    id: 'ssh-001',
    alias: 'devbox',
    host: 'dev.example.internal',
    port: 22,
    username: 'alice',
    authMethod: 'key',
    identityFile: '/home/alice/.ssh/id_ed25519',
    strictHostKeyChecking: 'accept-new',
    autoReconnect: true,
    createdAt: 1000,
    updatedAt: 1000,
  }

  it('persists profiles atomically via JSON fallback under $ORSUS_HOME and rejects plaintext secrets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-store-json-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    const jsonPath = join(dir, 'ssh-profiles.json')

    const storeA = new SshProfileStore({ jsonPath })
    await storeA.open()
    await storeA.put(sampleProfile)
    await storeA.close()

    const raw = await readFile(jsonPath, 'utf8')
    expect(raw).toContain('devbox')
    expect(raw).not.toContain('password')
    await writeFile(jsonPath, `\uFEFF${raw}`, 'utf8')

    const storeB = new SshProfileStore({ jsonPath })
    await storeB.open()
    expect(storeB.get('ssh-001')).toEqual(sampleProfile)
    expect(storeB.getByAlias('devbox')).toEqual(sampleProfile)
    const deleting = storeB.delete('ssh-001')
    const stale = storeB.updateHealth('ssh-001', { ok: true, latencyMs: 1, checkedAt: 1 })
    expect(await deleting).toBe(true)
    expect(await stale).toBeUndefined()
    expect(storeB.list()).toEqual([])
    await storeB.close()

    // Strict schema rejects any plaintext secret keys from ever being stored.
    expect(() => sshProfileSchema.parse({ ...sampleProfile, password: 'leak' })).toThrow()
    expect(() => sshProfileSchema.parse({ ...sampleProfile, passphrase: 'leak' })).toThrow()
    expect(() => sshProfileSchema.parse({ ...sampleProfile, secret: 'leak' })).toThrow()
  })

  it.each([true, false])('migrates JSON once and keeps deletions after restart (late mount %s)', async (late) => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-migration-'))
    const jsonPath = join(dir, 'profiles.json')
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const fallback = new SshProfileStore({ jsonPath })
    await fallback.open()
    await fallback.put(sampleProfile)
    await fallback.close()
    const storageDomain = ctx.storageDomain
    const store = new SshProfileStore({ jsonPath, storageDomain: late ? undefined : storageDomain })
    await store.open()
    if (late) await store.attachStorageDomain(storageDomain)
    expect(store.list()).toEqual([sampleProfile])
    await expect(readFile(jsonPath)).rejects.toMatchObject({ code: 'ENOENT' })
    const before = store.get(sampleProfile.id)
    await store.put({ ...sampleProfile, host: 'changed.example' })
    expect(await store.updateHealth(sampleProfile.id, { ok: true, latencyMs: 1, checkedAt: 1 }, before)).toBeUndefined()
    expect(store.get(sampleProfile.id)?.lastHealth).toBeUndefined()
    await store.delete(sampleProfile.id)
    await store.close()
    const restarted = new SshProfileStore({ jsonPath, storageDomain })
    await restarted.open()
    expect(restarted.list()).toEqual([])
    await restarted.close()
  })

  it('persists profiles via ctx.storageDomain when mounted', async () => {
    const media = new MemoryStorageMedia()
    const ctxA = new Context()
    await mountMemoryStorageDomain(ctxA, { media })
    const storeA = new SshProfileStore({ storageDomain: ctxA.storageDomain })
    await storeA.open()
    await storeA.put(sampleProfile)
    await storeA.close()
    await ctxA.fiber.dispose()

    const ctxB = new Context()
    await mountMemoryStorageDomain(ctxB, { media })
    onTestFinished(async () => { await ctxB.fiber.dispose() })
    const storeB = new SshProfileStore({ storageDomain: ctxB.storageDomain })
    await storeB.open()
    expect(storeB.get('ssh-001')).toEqual(sampleProfile)
    await storeB.close()
  })
})

describe('SshProfilesService Remote controller, credential isolation, and Session binding', () => {
  it('manages profile CRUD, isolates secrets in ctx.credentials, imports ~/.ssh/config, probes, and binds Sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-service-'))
    const jsonPath = join(dir, 'ssh-profiles.json')
    const cfgPath = join(dir, 'config')
    await writeFile(cfgPath, [
      'Host box-1',
      '  HostName 10.0.0.11',
      '  User ubuntu',
      '  Port 2222',
      'Host *',
      '  ServerAliveInterval 20',
    ].join('\n'), 'utf8')

    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const { service: creds, stored: vault } = createFakeCredentials()
    ctx.provide('credentials', creds)
    await ctx.plugin(createEnvironmentPlugin({
      clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')),
      hostWorkspacePath: () => '/work',
    }), EnvironmentConfig({
      defaultImage: sshImageRef('box-1'),
      providers: ['ssh'],
    }))
    const agent = makeFakeAgent('s-ssh-bind')
    ctx.provide('agents', { get: (id: SessionId) => (id === agent.id ? agent : undefined) } as never)
    ctx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 10 } as never)
    provideBindingServices(ctx)
    await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'none' }))

    const openFakeLink = vi.fn(async () => ({
      connection: {
        ready: Promise.resolve({
          protocol: 2 as const,
          hash: 'a'.repeat(64),
          kind: 'executable' as const,
          platform: 'linux' as const,
          nodeVersion: 'v24.19.0',
          executable: '/opt/orsus/helper',
          root: '/tmp/remote',
          workspace: '/workspace',
        }),
        ptcLaunch: { kind: 'embedded' as const, executable: '/opt/orsus/helper' },
        request: vi.fn(),
        connectStream: vi.fn(),
        dispose: vi.fn(async () => {}),
      },
      dispose: vi.fn(async () => {}),
    }))

    const provider = new SshEnvironmentProvider({
      aliases: new Map(),
      links: { open: openFakeLink },
      profileLinks: { openProfile: openFakeLink },
      platform: 'linux',
    })
    ctx.environments.registerProvider(provider)

    const probe = vi.fn(async (_target: SshHostProbeTarget) => ({
      ok: true,
      latencyMs: 12,
      checkedAt: 1_700_000_000_000,
      remoteOs: 'Linux x86_64',
      hasNode: true,
      nodePath: '/usr/bin/node',
      hasHelper: false,
    }))

    const store = new SshProfileStore({ jsonPath })
    const svc = new SshProfilesService(ctx, {
      store,
      provider,
      defaultSshConfigPath: cfgPath,
      homeDir: dir,
      probe,
      platform: 'linux',
    })

    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    // 1. Upsert with transient secret -> secret goes ONLY to vault, NEVER to JSON file or returned view!
    const created = await svc.upsertProfile({
      alias: 'gpu-1',
      host: 'gpu1.example.internal',
      port: 2222,
      username: 'ml',
      authMethod: 'password',
      secret: 'top-secret-password-999',
      proxyJump: 'bastion.example.internal',
      remoteWorkdir: '/srv/ml',
    })
    expect(created.hasCredential).toBe(true)
    expect(created).not.toHaveProperty('credentialRef')
    expect(created.remembered).toBe(true)
    const ref = svc.getProfile(created.id)?.credentialRef ?? ''
    expect(ref).toMatch(/^ORSUS_SSH_BOUND_/u)
    expect(JSON.stringify(created)).not.toContain('top-secret-password-999')
    expect(vault.get(ref)).toBe('top-secret-password-999')
    const diskJson = await readFile(jsonPath, 'utf8')
    expect(diskJson).not.toContain('top-secret-password-999')
    expect(diskJson).toContain(ref)

    // An omitted field keeps its saved value; `null` removes it.
    const identity = { id: created.id, alias: 'gpu-1', host: 'gpu1.example.internal' }
    expect(await svc.upsertProfile({ ...identity, identityFile: '/keys/gpu' }))
      .toMatchObject({ identityFile: '/keys/gpu', proxyJump: 'bastion.example.internal', remoteWorkdir: '/srv/ml' })
    const cleared = await svc.upsertProfile({ ...identity, identityFile: null, proxyJump: null, remoteWorkdir: null })
    expect(cleared).not.toHaveProperty('identityFile')
    expect(cleared).not.toHaveProperty('proxyJump')
    expect(cleared).not.toHaveProperty('remoteWorkdir')
    expect(svc.getProfile(created.id)).not.toHaveProperty('proxyJump')

    await expect(svc.upsertProfile({ ...identity, host: 'elsewhere.example' }))
      .rejects.toSatisfy((err: unknown) => remoteErrorOf(err)?.code === 'ssh-profiles/invalid-input')
    await expect(svc.upsertProfile({ ...identity, host: '-invalid', secret: 'must-not-save' })).rejects.toThrow()
    expect([...vault.values()]).toEqual(['top-secret-password-999'])

    // Duplicate alias rejected cleanly with RemoteError.
    await expect(svc.upsertProfile({ alias: 'gpu-1', host: 'other.example' }))
      .rejects.toSatisfy((err: unknown) => remoteErrorOf(err)?.code === 'ssh-profiles/duplicate-alias')

    // 2. Import from ~/.ssh/config
    expect((await svc.importSshConfig({ alias: 'unrelated' })).imported).toEqual([])
    const imported = await svc.importSshConfig({ alias: 'box-1' })
    expect(imported.imported.map(p => p.alias)).toEqual(['box-1'])
    expect(imported.skipped).toEqual([])
    const importedAgain = await svc.importSshConfig()
    expect(importedAgain.imported).toEqual([])
    expect(importedAgain.skipped).toEqual(['box-1'])
    // Replacing a profile from the file also removes what the file does not name.
    const [box] = imported.imported
    await svc.upsertProfile({ id: box!.id, alias: 'box-1', host: box!.host, proxyJump: 'old-bastion', forwardAgent: true })
    const [replaced] = (await svc.importSshConfig({ overwrite: true })).imported
    expect(replaced).not.toHaveProperty('proxyJump')
    expect(replaced?.forwardAgent).toBe(false)

    // 3. Health probe (supports both structured input and bare profileId string!) and updates lastHealth.
    const health = await svc.testConnection(created.id)
    expect(health).toMatchObject({ ok: true, latencyMs: 12, remoteOs: 'Linux x86_64', hasNode: true })
    const listed = await svc.listProfiles()
    expect(listed.find(p => p.id === created.id)?.lastHealth).toEqual(health)

    // Fields that are not saved carry their own secret or name a stored one, and change no profile.
    const saved = await readFile(jsonPath, 'utf8')
    const secretOf = async (): Promise<string | undefined> => await probe.mock.lastCall?.[0].resolveSecret?.()
    await svc.testConnection({ host: 'gpu2.example.internal', secretOf: created.id, secret: 'typed-now' })
    expect(await secretOf()).toBe('typed-now')
    const own = { host: 'gpu1.example.internal', port: 2222, username: 'ml', authMethod: 'password' as const }
    await svc.testConnection({ ...own, secretOf: created.id })
    expect(await secretOf()).toBe('top-secret-password-999')
    expect(await readFile(jsonPath, 'utf8')).toBe(saved)
    expect([...vault.values()]).not.toContain('typed-now')

    // 4. Bind and unbind Session to SSH profile.
    const bound = await svc.bindSessionToSsh(agent, created.alias)
    expect(bound).toMatchObject({ sessionId: agent.id, profileId: created.id, alias: 'gpu-1', status: 'applied' })
    expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('ssh')

    const unbound = await svc.unbindSessionSsh(agent)
    expect(unbound).toEqual({ sessionId: agent.id, status: 'applied' })
    expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('host')

    // 5. Delete profile cleans up its managed credential in vault.
    const managedRef = svc.getProfile(created.id)?.credentialRef ?? ''
    expect(vault.has(managedRef)).toBe(true)
    expect(await svc.deleteProfile(created.id)).toEqual({ deleted: true })
    expect(vault.has(managedRef)).toBe(false)
    expect(await svc.deleteProfile(created.id)).toEqual({ deleted: false })
  })

  it('boots environment-ssh cleanly with aliases: [] and mounts ctx.sshProfiles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-empty-boot-'))
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({
      clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')),
      hostWorkspacePath: () => '/work',
    }), EnvironmentConfig({
      defaultImage: sshImageRef('dynamic'),
      providers: ['ssh'],
    }))
    createEnvironmentSshPlugin({
      links: { open: vi.fn() },
      profiles: { defaultSshConfigPath: join(dir, 'config') },
    }).apply(ctx, { aliases: [] })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
    expect(await ctx.sshProfiles.listProfiles()).toEqual([])
  })

  it('refuses an unknown profile and leaves the user name to SSH when a profile has none', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-anon-'))
    const ctx = new Context()
    ctx.provide('credentials', createFakeCredentials().service)
    const targets: string[] = []
    const executor = vi.fn(async (_binary: string, args: readonly string[]) => {
      targets.push(...args)
      return { stdout: 'ORSUS_BROWSE_START\n/home/ml\nORSUS_BROWSE_LIST\n', stderr: '', exitCode: 0 }
    })
    const svc = new SshProfilesService(ctx, {
      store: new SshProfileStore({ jsonPath: join(dir, 'ssh-profiles.json') }), executor, platform: 'linux',
    })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    await expect(svc.listRemoteDirectories({ profileId: 'gone' })).rejects.toMatchObject({ code: 'ssh-profiles/not-found' })
    const saved = await svc.upsertProfile({ alias: 'anon', host: 'build.internal', username: '' })
    await svc.listRemoteDirectories({ profileId: saved.id })
    expect(targets).toContain('build.internal')
    expect(targets.some(arg => arg.includes('@'))).toBe(false)
  })

  it('browses remote directories via listRemoteDirectories using stored profiles or ad-hoc targets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-browse-'))
    const jsonPath = join(dir, 'ssh-profiles.json')
    const ctx = new Context()
    const { service: creds } = createFakeCredentials()
    ctx.provide('credentials', creds)
    const capturedEnvs: Array<NodeJS.ProcessEnv | undefined> = []
    const executor = vi.fn(async (
      _binary: string,
      args: readonly string[],
      options: { readonly env?: NodeJS.ProcessEnv | undefined },
    ) => {
      capturedEnvs.push(options.env)
      const cmd = args.at(-1) ?? ''
      if (cmd.includes('/srv/missing')) {
        return { stdout: '', stderr: 'sh: cd: /srv/missing: No such file or directory', exitCode: 1 }
      }
      if (cmd.includes('/srv/work')) {
        return {
          stdout: 'ORSUS_BROWSE_START\n/srv/work\nORSUS_BROWSE_LIST\nzeta\nalpha\n',
          stderr: '',
          exitCode: 0,
        }
      }
      return {
        stdout: 'ORSUS_BROWSE_START\n/home/ml\nORSUS_BROWSE_LIST\nprojects\ndata\n',
        stderr: '',
        exitCode: 0,
      }
    })
    const store = new SshProfileStore({ jsonPath })
    const svc = new SshProfilesService(ctx, { store, executor, platform: 'linux' })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    const saved = await svc.upsertProfile({
      alias: 'browse-box',
      host: '10.0.0.22',
      port: 2222,
      username: 'ml',
      authMethod: 'key',
      identityFile: '/tmp/key',
      secret: 'key-passphrase',
    })

    const homeListing = await svc.listRemoteDirectories({ profileId: saved.id })
    expect(homeListing).toEqual({
      path: '/home/ml',
      parentPath: '/home',
      entries: [
        { name: 'data', path: '/home/ml/data' },
        { name: 'projects', path: '/home/ml/projects' },
      ],
    })
    expect(executor).toHaveBeenCalledTimes(1)
    expect(capturedEnvs[0]?.['SSH_ASKPASS']).toBeTruthy()

    const adHocListing = await svc.listRemoteDirectories({
      host: '10.0.0.33',
      username: 'ops',
      path: '/srv/work',
    })
    expect(adHocListing).toEqual({
      path: '/srv/work',
      parentPath: '/srv',
      entries: [
        { name: 'alpha', path: '/srv/work/alpha' },
        { name: 'zeta', path: '/srv/work/zeta' },
      ],
    })

    await expect(svc.listRemoteDirectories({ host: '10.0.0.33', path: '/srv/missing' }))
      .rejects.toSatisfy((err: unknown) => remoteErrorOf(err)?.code === 'ssh-profiles/browse-failed')
  })

  it('answers listProfiles from memory while overlay CLI hangs and notifies followers when background discovery finishes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-overlay-bg-'))
    const ctx = new Context()
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })
    let resolveTailscale!: (stdout: string | undefined) => void
    const runCommand = vi.fn((command: string) => {
      if (command === 'tailscale') {
        return new Promise<string | undefined>((resolve) => { resolveTailscale = resolve })
      }
      return Promise.resolve(undefined)
    })
    const overlayDiscovery = new OverlayPeerDiscovery({ cacheTtlMs: 30_000, runCommand })
    const store = new SshProfileStore({ jsonPath: join(dir, 'profiles.json') })
    const svc = new SshProfilesService(ctx, { store, overlayDiscovery, platform: 'linux' })
    await svc.upsertProfile({ alias: 'ts-box', host: '100.88.1.5' })

    const abort = new AbortController()
    const stream = svc.follow(abort.signal)[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: { kind: 'ready' } })

    // listProfiles resolves immediately with heuristic overlay metadata while tailscale status is still pending.
    const initial = await svc.listProfiles()
    expect(runCommand).toHaveBeenCalledWith('tailscale', ['status', '--json'], expect.any(Number), expect.any(AbortSignal))
    expect(initial).toHaveLength(1)
    expect(initial[0]?.overlay).toEqual({ provider: 'tailscale', ip: '100.88.1.5' })

    // Complete background probe and verify followers are notified and next listProfiles carries live peer online status.
    const nextChange = stream.next()
    resolveTailscale(JSON.stringify({
      BackendState: 'Running',
      Peer: {
        node1: {
          HostName: 'gpu-mesh',
          DNSName: 'gpu-mesh.tail123.ts.net.',
          TailscaleIPs: ['100.88.1.5'],
          Online: true,
        },
      },
    }))
    expect(await nextChange).toEqual({
      done: false,
      value: { kind: 'changed', change: { kind: 'overlay' } },
    })
    const refreshed = await svc.listProfiles()
    expect(refreshed[0]?.overlay).toMatchObject({
      provider: 'tailscale',
      peerName: 'gpu-mesh',
      ip: '100.88.1.5',
      online: true,
      daemonConnected: true,
    })

    abort.abort()
    await stream.return?.()
  })

  it('caches parsed ~/.ssh/config and Include files by mtime/size', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-cfg-mtime-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    const confDir = join(dir, 'conf.d')
    await mkdir(confDir, { recursive: true })
    const incFile = join(confDir, '10-work.conf')
    const mainFile = join(dir, 'config')
    await writeFile(incFile, 'Host inc-one\n  HostName 10.1.0.1\n', 'utf8')
    await writeFile(mainFile, `Include ${join(confDir, '*.conf')}\nHost main-one\n  HostName 10.0.0.1\n`, 'utf8')

    const cache = new SshConfigCache()
    const first = await cache.read({ configPath: mainFile, homeDir: dir })
    expect(first.entries.map(e => e.alias)).toEqual(['inc-one', 'main-one'])

    // Exact same object reference returned when mtime and size are unchanged (no re-parse).
    const second = await cache.read({ configPath: mainFile, homeDir: dir })
    expect(second).toBe(first)

    // Updating an included file's content/mtime invalidates the cached result.
    await writeFile(incFile, 'Host inc-one\n  HostName 10.1.0.1\nHost inc-two\n  HostName 10.1.0.2\n', 'utf8')
    const future = new Date(Date.now() + 5_000)
    await utimes(incFile, future, future)

    const third = await cache.read({ configPath: mainFile, homeDir: dir })
    expect(third).not.toBe(first)
    expect(third.entries.map(e => e.alias)).toEqual(['inc-one', 'inc-two', 'main-one'])
  })
})

const loopback = process.env.ORSUS_SSH_LOOPBACK_FIXTURE
it.skipIf(!loopback)('binds a saved profile to the Host task runtime on a disposable loopback Linux server', async () => {
  if (!loopback) throw new Error('Missing fixture directory')
  const dir = await mkdtemp(join(tmpdir(), 'ssh-binding-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }),
    EnvironmentConfig({ providers: ['docker'], sessionProviders: ['docker', 'ssh', 'host'] }))
  const agent = makeFakeAgent('loopback')
  ctx.provide('agents', { get: () => agent } as never)
  ctx.provide('systemPrompt', { context: () => () => {}, getContextOrder: () => 10 } as never)
  provideBindingServices(ctx, { remoteHelper: false })
  await ctx.plugin(RemoteHelperService)
  await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'host' }))
  const trust = join(dir, 'known_hosts')
  await writeFile(trust, '')
  await ctx.plugin(createEnvironmentSshPlugin({ links: sshConnectionLinks }), {
    aliases: [], profilesJsonPath: join(dir, 'profiles.json'), sshConfigPath: join(loopback, 'config'),
    knownHostsFile: trust,
  })
  const [profile] = (await ctx.sshProfiles.importSshConfig({ alias: 'real-sshd-imported' })).imported
  if (profile?.host !== '127.0.0.1' || profile.identityFile !== join(loopback, 'key')) throw new Error('Expected isolated fixture')
  const workspace = '/home/fixture/host'
  await ctx.sshProfiles.upsertProfile({ id: profile.id, alias: profile.alias, host: profile.host, remoteWorkdir: workspace })
  expect(await ctx.sshProfiles.testConnection(profile.id)).toMatchObject({ ok: false })
  await writeFile(trust, await readFile(join(loopback, 'known_hosts')))
  const health = await ctx.sshProfiles.testConnection(profile.id)
  expect(health, health.error).toMatchObject({ ok: true, hasNode: true })
  expect((await ctx.sshProfiles.listRemoteDirectories({ profileId: profile.id, path: workspace })).path).toBe(workspace)
  const bound = await ctx.sshProfiles.bindSessionToSsh(agent, profile.id)
  expect(bound.status).toBe('applied')
  expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('ssh')
  await ctx.plugin(RemoteHelperSubprocessRuntime, { connection: `environment:${agent.id}` })
  const child = ctx.subprocess.spawn({
    argv: ['/bin/sh', '-c', 'uname -s && pwd'], cwd: workspace, graceMs: 1000,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
  })
  expect((await child.done).exitCode).toBe(0)
  expect(child.collected.stdout?.readFrom(0).text).toBe(`Linux\n${workspace}\n`)
  expect((await ctx.sshProfiles.unbindSessionSsh(agent)).status).toBe('applied')
  expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('host')
}, 60_000)
