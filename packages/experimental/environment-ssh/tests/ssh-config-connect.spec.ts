/** Hosts of the person's OpenSSH config: how they are found, addressed, and how a failed connection is reported. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SshProfileStore, SshProfilesService, importLocalSshConfig, sshTargetOf, type SshProfile } from '../src/index.ts'

async function home(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-ssh-config-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, '.ssh', 'conf.d'), { recursive: true })
  return directory
}

const PROFILE: SshProfile = {
  id: 'p1', alias: 'sys01', host: '100.64.0.7', port: 22, username: 'me', authMethod: 'key', identityFile: 'C:\\Users\\me\\.ssh\\id',
  proxyJump: 'bastion', strictHostKeyChecking: 'yes', autoReconnect: false, source: 'ssh-config', createdAt: 0, updatedAt: 0,
}

describe('SSH config discovery', () => {
  it('lists hosts of included files in a Windows file with a byte order mark', async () => {
    const homeDir = await home()
    await writeFile(join(homeDir, '.ssh', 'config'),
      '\uFEFFInclude conf.d/*.conf missing\r\nHost last\r\n  Include "~/.ssh/extra"\r\n  Port 2200\r\n')
    await writeFile(join(homeDir, '.ssh', 'conf.d', 'b.conf'), 'Host second\r\n  HostName b.example\r\n')
    await writeFile(join(homeDir, '.ssh', 'conf.d', 'a.conf'), 'Host sys01\r\n  User me\r\n')
    await writeFile(join(homeDir, '.ssh', 'extra'), 'User included\r\n')
    const { entries } = await importLocalSshConfig({ homeDir })
    expect(entries.map(entry => [entry.alias, entry.host, entry.username, entry.port])).toEqual([
      ['sys01', 'sys01', 'me', 22], ['second', 'b.example', '', 22], ['last', 'last', 'included', 2200],
    ])
  })

  it('addresses a config host by its alias, so that the client applies the whole entry', () => {
    // The chosen sign-in method goes along, which decides what a saved secret may answer.
    expect(sshTargetOf(PROFILE, {})).toEqual({ host: 'sys01', authentication: 'key' })
    expect(sshTargetOf(PROFILE, { sshConfigFile: '/cfg' }))
      .toEqual({ host: 'sys01', authentication: 'key', sshConfigFile: '/cfg' })
    expect(sshTargetOf({ ...PROFILE, authMethod: 'ssh-config' }, {})).toEqual({ host: 'sys01' })
    // A deployment known_hosts file reads no configuration, so the fields are given.
    expect(sshTargetOf(PROFILE, { knownHostsFile: '/known', sshConfigFile: '/cfg' })).toMatchObject({
      host: '100.64.0.7', port: 22, username: 'me', knownHostsFile: '/known',
    })
    expect(sshTargetOf({ ...PROFILE, source: 'manual', authMethod: 'ssh-config', port: 22 }, {})).not.toHaveProperty('port')
  })
})

describe('SSH profile connections', () => {
  async function service() {
    const directory = await home()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const store = new SshProfileStore({ jsonPath: join(directory, 'profiles.json') })
    return { ctx, store, profiles: new SshProfilesService(ctx, { store }) }
  }

  it('stops following the config once a person changes where the profile connects', async () => {
    const { profiles } = await service()
    const saved = await profiles.upsertProfile({ alias: 'sys01', host: 'a.example', source: 'ssh-config' })
    expect((await profiles.upsertProfile({ id: saved.id, alias: 'sys01', host: 'a.example' })).source).toBe('ssh-config')
    expect((await profiles.upsertProfile({ id: saved.id, alias: 'sys01', host: 'a.example', port: 2200 })).source).toBe('manual')
  })

  it('reports a failed connection with the words of the SSH client', async () => {
    const { ctx, profiles } = await service()
    await profiles.upsertProfile({ alias: 'sys01', host: 'sys01' })
    const cause = new Error('SSH host "sys01" is unreachable: me@sys01: Permission denied (publickey).')
    ctx.provide('environmentBindings', {
      current: () => undefined,
      bind: () => Promise.reject(new EnvironmentError('did not verify its helper', 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { cause })),
    } as never)
    const failure = await profiles.bindSessionToSsh({ id: 's1', status: 'idle' } as never as Agent, 'sys01').then(() => undefined, remoteErrorOf)
    expect(failure).toMatchObject({
      code: 'ssh-profiles/connect-failed',
      details: { alias: 'sys01', problem: 'auth', reason: 'me@sys01: Permission denied (publickey).' },
    })
  })

  it('opens the profile store again after it failed to open once', async () => {
    const { store, profiles } = await service()
    vi.spyOn(store, 'open').mockRejectedValueOnce(new Error('locked'))
    await expect(profiles.listProfiles()).rejects.toThrow('locked')
    await expect(profiles.listProfiles()).resolves.toEqual([])
  })
})
