/** The list of SSH hosts: removing, renaming, showing again, refusing duplicates, and keeping connections. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SshProfileStore, SshProfilesService, createProfileSshLinkFactory, isCodeHost, sshConnectionLinks } from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

const CONFIG = 'Host prod\n  HostName 192.0.2.10\n  User ops\nHost github.com\n  User git\nHost again\n  HostName 192.0.2.10\n  User ops\n'

async function service(reach?: ConstructorParameters<typeof SshProfilesService>[1]['reach']) {
  const directory = await mkdtemp(join(tmpdir(), 'ssh-hosts-'))
  const configPath = join(directory, 'config')
  await writeFile(configPath, CONFIG)
  const ctx = new Context()
  const secrets = new Map<string, string>()
  ctx.provide('credentials', {
    resolve: async (ref: string) => secrets.has(ref) ? { ref, value: secrets.get(ref), source: 'vault' } : undefined,
    set: async (ref: string, value: string) => { secrets.set(ref, value) },
    unset: async (ref: string) => secrets.delete(ref),
    describe: async (ref: string) => ({ ref, configured: secrets.has(ref), source: secrets.has(ref) ? 'vault' : 'unset' }),
  } as never)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  const store = new SshProfileStore({ jsonPath: join(directory, 'profiles.json') })
  return {
    configPath, store, secrets,
    profiles: new SshProfilesService(ctx, { store, defaultSshConfigPath: configPath, homeDir: directory, platform: 'linux', ...(reach === undefined ? {} : { reach }) }),
  }
}

describe('the list of SSH hosts', () => {
  it('offers no code host', async () => {
    const { profiles } = await service()
    expect(await profiles.listConfigHosts()).toEqual(['prod', 'again'])
    expect(isCodeHost('GitHub.com')).toBe(true)
    await expect(profiles.upsertProfile({ alias: 'gh', host: 'github.com', username: 'git' }))
      .rejects.toMatchObject({ code: 'ssh-profiles/code-host' })
    expect(profiles.isShelllessHost('github.com')).toBe(true)
    expect(profiles.isShelllessHost('prod')).toBe(false)
  })

  it('keeps one entry for a server', async () => {
    const { profiles } = await service()
    await profiles.upsertProfile({ alias: 'one', host: '192.0.2.20', username: 'me' })
    await expect(profiles.upsertProfile({ alias: 'two', host: '192.0.2.20', username: 'me' }))
      .rejects.toMatchObject({ code: 'ssh-profiles/duplicate-host', details: { name: 'one' } })
    await profiles.importSshConfig({ alias: 'prod' })
    expect(await profiles.listConfigHosts()).toEqual([])
  })

  it('deletes a saved host', async () => {
    const { profiles, secrets } = await service()
    await profiles.upsertProfile({ alias: 'one', host: '192.0.2.20', username: 'me', authMethod: 'password', secret: 'pw' })
    expect(secrets.size).toBe(1)
    await expect(profiles.removeHost('one')).resolves.toEqual({ removed: true, hidden: false })
    expect(await profiles.listProfiles()).toEqual([])
    expect(secrets.size).toBe(0)
    await expect(profiles.removeHost('one')).resolves.toEqual({ removed: false, hidden: false })
  })

  it('hides a host of the config file without changing the file, and shows it again', async () => {
    const { profiles, configPath } = await service()
    await expect(profiles.removeHost('prod')).resolves.toEqual({ removed: true, hidden: true })
    expect(await profiles.listConfigHosts()).toEqual(['again'])
    expect(await profiles.listProfiles()).toMatchObject([{ alias: 'prod', hidden: true }])
    expect(await readFile(configPath, 'utf8')).toBe(CONFIG)
    await expect(profiles.restoreHost('prod')).resolves.toEqual({ restored: true })
    expect((await profiles.listProfiles())[0]?.hidden).toBeUndefined()
  })

  it('names a host as the person likes and takes the name away again', async () => {
    const { profiles } = await service()
    await expect(profiles.renameHost('prod', '  生产服务器  ')).resolves.toEqual({ renamed: true })
    expect((await profiles.listProfiles())[0]).toMatchObject({ alias: 'prod', label: '生产服务器' })
    await profiles.renameHost('prod', '')
    expect((await profiles.listProfiles())[0]?.label).toBeUndefined()
  })

  it('dials a few hosts at a time without signing in', async () => {
    let open = 0
    let most = 0
    const reach = vi.fn(async () => {
      most = Math.max(most, ++open)
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      open--
      return { ok: false, problem: 'vpn-down' } as const
    })
    const { profiles } = await service(reach)
    for (let index = 1; index <= 9; index++) await profiles.upsertProfile({ alias: `box-${index}`, host: `100.64.0.${index}` })
    await expect(Promise.all([profiles.checkHosts(), profiles.checkHosts()])).resolves.toEqual([{ checked: 9 }, { checked: 9 }])
    expect(reach).toHaveBeenCalledTimes(9)
    expect(most).toBe(4)
    expect((await profiles.listProfiles())[0]?.lastHealth).toMatchObject({ ok: false, problem: 'vpn-down' })
  })
})

describe('a released connection', () => {
  const profile = {
    id: 'p1', alias: 'box', host: 'box', port: 22, username: '', authMethod: 'agent', strictHostKeyChecking: 'yes',
    autoReconnect: false, createdAt: 0, updatedAt: 0, source: 'manual',
  } as const

  function factory(idleMs: number) {
    const open = vi.spyOn(sshConnectionLinks, 'open').mockImplementation(async () => ({
      connection: {} as never, dispose: async () => {},
    }))
    onTestFinished(() => { open.mockRestore() })
    const executor = vi.fn(async (_binary: string, args: readonly string[]) => ({
      stdout: args.at(-1) === '/bin/sh -s' ? 'orsus-ok\nLinux x86_64\norsus-node v24.19.0 /usr/bin/node\norsus-pwd /home/me\n' : '/home/me/helper.mjs\n',
      stderr: '', exitCode: 0,
    }))
    return { open, links: createProfileSshLinkFactory({ idleMs, executor, platform: 'linux', ptcBootstrap: async () => 'export {}' }) }
  }

  it('serves the next use of the host without a new sign-in, until the host is changed', async () => {
    const { links, open } = factory(60_000)
    onTestFinished(() => links.close?.())
    await (await links.openProfile(profile)).dispose()
    const again = await links.openProfile(profile)
    expect(open).toHaveBeenCalledTimes(1)
    await links.forget?.(profile.id)
    await again.dispose()
    await (await links.openProfile(profile)).dispose()
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('is closed at once without an idle time', async () => {
    const { links, open } = factory(0)
    await (await links.openProfile(profile)).dispose()
    await (await links.openProfile(profile)).dispose()
    expect(open).toHaveBeenCalledTimes(2)
  })
})
