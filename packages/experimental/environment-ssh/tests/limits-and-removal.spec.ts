/** Limits of requests that sign in, folder browsing in the shared session, and removal of a host with its computer records. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { SSH_SIGN_IN_MS, SshSessionPool, type SshCommandExecutor } from '@moonweaveai/orsus-ssh'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SshProfileStore, SshProfilesService, sshImageRef, type SshProfilesServiceOptions } from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

const listing = { stdout: 'ORSUS_BROWSE_START\n/srv\nORSUS_BROWSE_LIST\nwork\n', stderr: '', exitCode: 0 }

async function service(options: Partial<SshProfilesServiceOptions> = {}, ctx = new Context()) {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-ssh-limits-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  onTestFinished(() => ctx.fiber.dispose())
  return new SshProfilesService(ctx, {
    store: new SshProfileStore({ jsonPath: join(directory, 'profiles.json') }),
    defaultSshConfigPath: join(directory, 'ssh_config'), ...options,
  })
}

const box = { alias: 'box', host: 'box.test', username: 'ann', authMethod: 'agent' as const }

describe('folder browsing', () => {
  it('gives a host without a saved entry the sign-in limit on top of the command limit', async () => {
    const seen: Parameters<SshCommandExecutor>[2][] = []
    const executor: SshCommandExecutor = async (_binary, args, options) => {
      expect(args).toContain('ConnectTimeout=15')
      seen.push(options)
      return listing
    }
    const profiles = await service({ executor })
    await profiles.listRemoteDirectories({ host: 'box.test', username: 'ann' })
    expect(seen.map(options => options.timeoutMs)).toEqual([SSH_SIGN_IN_MS + 10_000])
  })

  it('runs a saved host in its shared session', async () => {
    const sessions = new SshSessionPool()
    onTestFinished(() => { sessions.close() })
    const run = vi.fn<SshCommandExecutor>(async () => listing)
    const executor = vi.spyOn(sessions, 'executor').mockReturnValue(run)
    const profiles = await service({ sessions })
    const saved = await profiles.upsertProfile(box)
    expect(await profiles.listRemoteDirectories({ profileId: saved.id })).toMatchObject({ path: '/srv' })
    expect(executor.mock.calls[0]?.[0]).toContain(saved.id)
    expect(run.mock.calls[0]?.[2].timeoutMs).toBe(10_000)
  })
})

describe('removing a host', () => {
  async function withRecord(holder?: 'session' | 'human') {
    const ctx = new Context()
    const records = [{ id: 'env_1', provider: 'ssh', image: sshImageRef('box'), state: 'running' }]
    const destroy = vi.fn(async (_id: string) => { records[0]!.state = 'destroyed' })
    ctx.provide('environments' as never, {
      list: () => records,
      listLeases: () => holder === undefined ? [] : [{ state: 'active', holder: { kind: holder } }],
      destroy,
    } as never)
    const profiles = await service({}, ctx)
    await profiles.upsertProfile(box)
    return { profiles, destroy }
  }

  it.each([undefined, 'human' as const])('destroys its computer records, held by %s', async (holder) => {
    const { profiles, destroy } = await withRecord(holder)
    expect(profiles.isRemovedHost('box')).toBe(false)
    expect(await profiles.removeHost('box')).toEqual({ removed: true, hidden: false })
    expect(destroy).toHaveBeenCalledWith('env_1', { kind: 'system', id: 'environment-ssh' }, { keepVolumes: false }, undefined)
    expect(profiles.isRemovedHost('box')).toBe(true)
  })

  it('is refused while a conversation uses it, and changes nothing', async () => {
    const { profiles, destroy } = await withRecord('session')
    await expect(profiles.removeHost('box')).rejects.toMatchObject({ code: 'ssh-profiles/in-use' })
    expect(destroy).not.toHaveBeenCalled()
    expect((await profiles.listProfiles()).map(profile => profile.alias)).toEqual(['box'])
  })
})
