/**
 * A stored SSH secret is given only to the profile, server, login and sign-in it was typed for, and a caller
 * cannot name a vault entry.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import type { SshHostProbeTarget } from '@moonweaveai/orsus-ssh'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SshProfileStore, SshProfilesService, type SshProfile } from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()

const saved = (fields: Partial<SshProfile>): SshProfile => ({
  id: 'ssh-old', alias: 'old', host: 'old.example', port: 22, username: 'ann', authMethod: 'password',
  strictHostKeyChecking: 'yes', autoReconnect: true, createdAt: 1, updatedAt: 1, ...fields,
})

async function world(profiles: readonly SshProfile[] = [], entries: readonly (readonly [string, string])[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'ssh-binding-'))
  const jsonPath = join(dir, 'profiles.json')
  await writeFile(jsonPath, JSON.stringify({ version: 1, profiles }))
  const vault = new Map<string, string>(entries)
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: (ref: CredentialRef) => Promise.resolve(vault.has(ref) ? { ref, value: vault.get(ref), source: 'vault' } : undefined),
    set: (ref: CredentialRef, value: string) => { vault.set(ref, value); return Promise.resolve() },
    unset: (ref: CredentialRef) => Promise.resolve(vault.delete(ref)),
    describe: (ref: CredentialRef) => Promise.resolve({ ref, configured: vault.has(ref) }),
  } as never)
  const probe = vi.fn(async (_target: SshHostProbeTarget) =>
    ({ ok: true, latencyMs: 1, checkedAt: 1, hasNode: true, hasHelper: false }))
  const service = new SshProfilesService(ctx, {
    store: new SshProfileStore({ jsonPath }), probe, homeDir: dir, defaultSshConfigPath: join(dir, 'config'),
  })
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  /** The secret the connection of the last test would hand to `ssh`. */
  const sent = async (input: Parameters<SshProfilesService['testConnection']>[0]): Promise<string | undefined> => {
    await service.testConnection(input)
    return probe.mock.lastCall?.[0].resolveSecret?.()
  }
  return { service, vault, sent }
}

const host = { alias: 'gpu', host: 'gpu.example', port: 2200, username: 'ann', authMethod: 'password' as const }
const refused = (error: unknown): boolean => remoteErrorOf(error)?.code === 'ssh-profiles/secret-reference-refused'

describe('a caller cannot choose which stored secret a server is sent', () => {
  it('refuses a vault reference in every request that opens a connection or saves one', async () => {
    const { service, vault } = await world([], [['ORSUS_API_KEY', 'sk-not-an-ssh-password']])
    const named = { ...host, credentialRef: 'ORSUS_API_KEY' }
    await expect(service.testConnection(named as never)).rejects.toSatisfy(refused)
    await expect(service.listRemoteDirectories(named as never)).rejects.toSatisfy(refused)
    await expect(service.upsertProfile(named as never)).rejects.toSatisfy(refused)
    expect(await service.listProfiles()).toEqual([])
    expect([...vault]).toEqual([['ORSUS_API_KEY', 'sk-not-an-ssh-password']])
  })

  it('never tells a caller the entry, and gives a request without its own secret only that of the same server', async () => {
    const { service, sent } = await world()
    const created = await service.upsertProfile({ ...host, secret: 'pass-1' })
    expect(created).not.toHaveProperty('credentialRef')
    const own = { host: host.host, port: host.port, username: 'ann', authMethod: 'password' as const, secretOf: created.id }
    expect(await sent(own)).toBe('pass-1')
    for (const other of [{ host: 'evil.example' }, { port: 22 }, { username: 'root' }, { authMethod: 'key' as const }]) {
      expect(await sent({ ...own, ...other })).toBeUndefined()
    }
  })

  it.each([
    ['address', { host: 'other.example' }],
    ['port', { port: 22 }],
    ['login', { username: 'bob' }],
  ])('asks for the password again after the %s changed', async (_name, change) => {
    const { service, vault } = await world()
    const created = await service.upsertProfile({ ...host, secret: 'pass-1' })
    await expect(service.upsertProfile({ ...host, ...change, id: created.id }))
      .rejects.toSatisfy((error: unknown) => remoteErrorOf(error)?.code === 'ssh-profiles/invalid-input')
    const moved = await service.upsertProfile({ ...host, ...change, id: created.id, secret: 'pass-2' })
    expect(moved.hasCredential).toBe(true)
    expect([...vault.values()]).toEqual(['pass-2'])
  })

  it('binds a passphrase to its key file', async () => {
    const { service, vault, sent } = await world()
    const key = { ...host, authMethod: 'key' as const, identityFile: '/keys/a', secret: 'phrase' }
    const created = await service.upsertProfile(key)
    expect(await sent(created.id)).toBe('phrase')
    const changed = await service.upsertProfile({ id: created.id, alias: 'gpu', host: host.host, identityFile: '/keys/b' })
    expect(changed.hasCredential).toBe(false)
    expect(await sent(created.id)).toBeUndefined()
    expect([...vault]).toEqual([])
  })

  it('gives a connection built for the old server nothing after the profile moved', async () => {
    const { service } = await world()
    const created = await service.upsertProfile({ ...host, secret: 'pass-1' })
    const before = service.getProfile(created.id)!
    await service.upsertProfile({ ...host, id: created.id, host: 'other.example', secret: 'pass-2', remember: false })
    // The resolver a link for `before` holds is built from the profile it was opened with.
    const resolver = (service as never as { profileSecret(profile: SshProfile): () => Promise<string | undefined> })
    expect(await resolver.profileSecret(before)()).toBeUndefined()
  })
})

describe('secrets saved before they were bound to a server', () => {
  it('binds an entry Orsus wrote once and keeps the profile working', async () => {
    const { service, vault, sent } = await world(
      [saved({ credentialRef: 'ORSUS_SSH_SECRET_AB' })], [['ORSUS_SSH_SECRET_AB', 'kept']])
    const [view] = await service.listProfiles()
    expect(view).toMatchObject({ hasCredential: true, remembered: true })
    expect([...vault.keys()]).toEqual([expect.stringMatching(/^ORSUS_SSH_BOUND_/u)])
    expect(await sent('ssh-old')).toBe('kept')
  })

  it('asks once where the entry is not Orsus\'s own or two profiles name it, and leaves foreign entries alone', async () => {
    const entries = [['ORSUS_API_KEY', 'sk-key'], ['ORSUS_SSH_SECRET_AB', 'shared']] as const
    const { service, vault, sent } = await world([
      saved({ id: 'a', alias: 'a', credentialRef: 'ORSUS_API_KEY' }),
      saved({ id: 'b', alias: 'b', credentialRef: 'ORSUS_SSH_SECRET_AB' }),
      saved({ id: 'c', alias: 'c', host: 'elsewhere.example', credentialRef: 'ORSUS_SSH_SECRET_AB' }),
    ], entries)
    const views = await service.listProfiles()
    expect(views.map(view => view.hasCredential)).toEqual([false, false, false])
    for (const id of ['a', 'b', 'c']) expect(await sent(id)).toBeUndefined()
    expect([...vault]).toEqual([['ORSUS_API_KEY', 'sk-key']])
  })
})
