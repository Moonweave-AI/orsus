/**
 * Unit and integration tests for `~/.ssh/config` parsing, durable `SshProfileStore`
 * persistence (`storageDomain` + `$ORSUS_HOME` JSON fallback), credential vault
 * isolation, `SshProfilesService` Remote operations, and empty-aliases plugin boot.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { SessionId, type Session } from '@moonweaveai/orsus-session'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { provideBindingServices } from '../../environment/tests/support.ts'
import {
  SshEnvironmentProvider,
  SshProfileStore,
  SshProfilesService,
  createEnvironmentSshPlugin,
  importLocalSshConfig,
  parseSshConfig,
  sshImageRef,
  sshProfileSchema,
  type SshProfile,
} from '../src/index.ts'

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
    storeA.close()

    const raw = await readFile(jsonPath, 'utf8')
    expect(raw).toContain('devbox')
    expect(raw).not.toContain('password')

    const storeB = new SshProfileStore({ jsonPath })
    await storeB.open()
    expect(storeB.get('ssh-001')).toEqual(sampleProfile)
    expect(storeB.getByAlias('devbox')).toEqual(sampleProfile)
    expect(await storeB.delete('ssh-001')).toBe(true)
    expect(storeB.list()).toEqual([])
    storeB.close()

    // Strict schema rejects any plaintext secret keys from ever being stored.
    expect(() => sshProfileSchema.parse({ ...sampleProfile, password: 'leak' })).toThrow()
    expect(() => sshProfileSchema.parse({ ...sampleProfile, passphrase: 'leak' })).toThrow()
    expect(() => sshProfileSchema.parse({ ...sampleProfile, secret: 'leak' })).toThrow()
  })

  it('persists profiles via ctx.storageDomain when mounted', async () => {
    const media = new MemoryStorageMedia()
    const ctxA = new Context()
    await mountMemoryStorageDomain(ctxA, { media })
    const storeA = new SshProfileStore({ storageDomain: ctxA.storageDomain })
    await storeA.open()
    await storeA.put(sampleProfile)
    storeA.close()
    await ctxA.fiber.dispose()

    const ctxB = new Context()
    await mountMemoryStorageDomain(ctxB, { media })
    onTestFinished(async () => { await ctxB.fiber.dispose() })
    const storeB = new SshProfileStore({ storageDomain: ctxB.storageDomain })
    await storeB.open()
    expect(storeB.get('ssh-001')).toEqual(sampleProfile)
    storeB.close()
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

    const probe = vi.fn(async () => ({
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
    expect(created.credentialRef).toMatch(/^ORSUS_SSH_SECRET_/u)
    expect(JSON.stringify(created)).not.toContain('top-secret-password-999')
    expect(vault.get(created.credentialRef ?? '')).toBe('top-secret-password-999')
    const diskJson = await readFile(jsonPath, 'utf8')
    expect(diskJson).not.toContain('top-secret-password-999')
    expect(diskJson).toContain(created.credentialRef ?? '')

    // Duplicate alias rejected cleanly with RemoteError.
    await expect(svc.upsertProfile({ alias: 'gpu-1', host: 'other.example' }))
      .rejects.toSatisfy((err: unknown) => remoteErrorOf(err)?.code === 'ssh-profiles/duplicate-alias')

    // 2. Import from ~/.ssh/config
    const imported = await svc.importSshConfig()
    expect(imported.imported.map(p => p.alias)).toEqual(['box-1'])
    expect(imported.skipped).toEqual([])
    const importedAgain = await svc.importSshConfig()
    expect(importedAgain.imported).toEqual([])
    expect(importedAgain.skipped).toEqual(['box-1'])

    // 3. Health probe (supports both structured input and bare profileId string!) and updates lastHealth.
    const health = await svc.testConnection(created.id)
    expect(health).toMatchObject({ ok: true, latencyMs: 12, remoteOs: 'Linux x86_64', hasNode: true })
    const listed = await svc.listProfiles()
    expect(listed.find(p => p.id === created.id)?.lastHealth).toEqual(health)

    // 4. Bind and unbind Session to SSH profile.
    const bound = await svc.bindSessionToSsh(agent, created.alias)
    expect(bound).toMatchObject({ sessionId: agent.id, profileId: created.id, alias: 'gpu-1', status: 'applied' })
    expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('ssh')

    const unbound = await svc.unbindSessionSsh(agent)
    expect(unbound).toEqual({ sessionId: agent.id, status: 'applied' })
    expect(ctx.environmentBindings.current(agent)?.data.provider).toBe('host')

    // 5. Delete profile cleans up its managed credential in vault.
    const managedRef = created.credentialRef ?? ''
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
})
