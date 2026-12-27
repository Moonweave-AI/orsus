/** Saved sign-in of a profile: unsaved passwords, key file faults, and accepting a new server's key. */

import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import type { SshCommandExecutor, SshHostProbeResult, SshHostProbeTarget } from '@moonweaveai/orsus-ssh'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SshProfileStore, SshProfilesService, keyFaultOf, keyPathOf } from '../src/index.ts'
import { isolateSshHome } from './support.ts'

isolateSshHome()
const execFile = promisify(execFileCallback)

async function temporary(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-profile-sign-in-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const probed: SshHostProbeResult = { ok: true, latencyMs: 1, checkedAt: 1, hasNode: true, hasHelper: false }

async function service(options: { probe?: SshHostProbeResult; executor?: SshCommandExecutor; directory?: string } = {}) {
  const directory = options.directory ?? await temporary()
  const vault = new Map<string, string>()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('credentials', {
    set: async (ref: CredentialRef, value: string) => { vault.set(ref, value) },
    resolve: async (ref: CredentialRef) => vault.has(ref) ? { ref, value: vault.get(ref), source: 'vault' } : undefined,
    unset: async (ref: CredentialRef) => vault.delete(ref),
    describe: async (ref: CredentialRef) => ({ ref, configured: vault.has(ref), source: 'vault' }),
  } as never)
  const targets: SshHostProbeTarget[] = []
  const probe = vi.fn(async (target: SshHostProbeTarget) => {
    targets.push(target)
    return options.probe ?? probed
  })
  const jsonPath = join(directory, 'profiles.json')
  const profiles = new SshProfilesService(ctx, {
    store: new SshProfileStore({ jsonPath }), probe, ...(options.executor === undefined ? {} : { executor: options.executor }),
  })
  return { profiles, vault, targets, jsonPath, directory }
}

const login = { alias: 'box', host: 'box.test', username: 'ann', authMethod: 'password' as const }

describe('a password that is not to be stored', () => {
  it('stays in memory until the Host ends and reaches neither the vault nor the profile file', async () => {
    const first = await service()
    const saved = await first.profiles.upsertProfile({ ...login, secret: 'made-up-secret', remember: false })
    expect(saved).toMatchObject({ hasCredential: true })
    await first.profiles.testConnection(saved.id)
    expect(first.targets[0]).toMatchObject({ authentication: 'password' })
    expect(await first.targets[0]?.resolveSecret?.()).toBe('made-up-secret')
    expect(first.vault.size).toBe(0)
    expect(await readFile(first.jsonPath, 'utf8')).not.toContain('made-up-secret')
    // An edit of something else keeps the typed password.
    expect(await first.profiles.upsertProfile({ ...login, id: saved.id, remoteWorkdir: '/srv' })).toMatchObject({ hasCredential: true })

    const restarted = await service({ directory: first.directory })
    expect(await restarted.profiles.listProfiles()).toMatchObject([{ hasCredential: false }])
    await restarted.profiles.testConnection(saved.id)
    expect(await restarted.targets[0]?.resolveSecret?.()).toBeUndefined()
  })

  it('replaces a stored one, and is forgotten when the login changes', async () => {
    const { profiles, vault } = await service()
    const stored = await profiles.upsertProfile({ ...login, secret: 'old', remember: true })
    expect(vault.size).toBe(1)
    await profiles.upsertProfile({ ...login, id: stored.id, secret: 'new', remember: false })
    expect(vault.size).toBe(0)
    await expect(profiles.upsertProfile({ ...login, id: stored.id, username: 'bob' })).rejects.toThrow(/Enter the password/u)
  })
})

describe('"Remember" changed without typing the secret again', () => {
  it('takes it out of the vault when unticked, and stores it when ticked', async () => {
    const { profiles, vault, targets, jsonPath } = await service()
    const saved = await profiles.upsertProfile({ ...login, secret: 'made-up-secret', remember: true })
    expect(vault.size).toBe(1)

    const forgotten = await profiles.upsertProfile({ ...login, id: saved.id, remember: false })
    expect(vault.size).toBe(0)
    expect(forgotten.remembered).toBe(false)
    expect(forgotten).toMatchObject({ hasCredential: true })
    expect(await readFile(jsonPath, 'utf8')).not.toContain('made-up-secret')

    await profiles.upsertProfile({ ...login, id: saved.id, remember: true })
    expect([...vault.values()]).toEqual(['made-up-secret'])
    await profiles.testConnection(saved.id)
    expect(await targets[0]?.resolveSecret?.()).toBe('made-up-secret')
  })
})

describe('a passphrase of an imported host', () => {
  it('is never offered as its password', async () => {
    const { profiles, targets } = await service()
    const saved = await profiles.upsertProfile({
      alias: 'box', host: 'box.test', username: 'ann', authMethod: 'key', identityFile: '/k/id', source: 'ssh-config',
      secret: 'made-up-passphrase', remember: false,
    })
    await profiles.testConnection(saved.id)
    // Addressed by its alias, so that the config entry applies, and still with the chosen sign-in.
    expect(targets[0]).toMatchObject({ host: 'box', authentication: 'key' })
  })
})

describe('key files', () => {
  it('accepts a quoted path as Windows copies it, and either separator after the home sign', () => {
    expect(keyPathOf(' "C:\\Users\\a b\\.ssh\\id_ed25519" ')).toBe('C:\\Users\\a b\\.ssh\\id_ed25519')
    expect(keyPathOf("'/k/my key'")).toBe('/k/my key')
    expect(keyPathOf('~/.ssh/id', '/home/a')).toBe(join('/home/a', '.ssh/id'))
    expect(keyPathOf('~\\.ssh\\id', '/home/a')).toBe(join('/home/a', '.ssh\\id'))
    expect(keyPathOf('~other/id', '/home/a')).toBe('~other/id')
  })

  it.each([
    ['ppk', 'PuTTY-User-Key-File-3: ssh-ed25519\n'],
    ['public', 'ssh-ed25519 AAAA me@box\n'],
    ['not-a-key', 'hello\n'],
  ])('explains a failed sign-in with a %s file', async (fault, content) => {
    const { profiles, directory } = await service({ probe: { ...probed, ok: false, problem: 'auth', error: 'Permission denied' } })
    const path = join(directory, 'a key')
    await writeFile(path, content)
    expect(await keyFaultOf(path)).toBe(fault)
    const result = await profiles.testConnection({ host: 'box', authMethod: 'key', identityFile: `"${path}"` })
    expect(result.error).toBe(`\u001eorsus-ssh:key-${fault} ${path}\nPermission denied`)
  })

  it('names a missing file', async () => {
    expect(await keyFaultOf(join(await temporary(), 'none'))).toBe('missing')
  })
})

describe.skipIf(process.platform === 'win32')('browsing with an older client', () => {
  it('leaves out keyboard-interactive', async () => {
    const directory = await temporary()
    await writeFile(join(directory, 'ssh'), `#!${process.execPath}
if (process.argv.includes('-V')) process.stderr.write('OpenSSH_8.2p1, OpenSSL 1.1.1f\\n')
`, { mode: 0o755 })
    vi.stubEnv('PATH', `${directory}:${process.env.PATH ?? ''}`)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const runs: string[][] = []
    const { profiles } = await service({ executor: async (_binary, args) => {
      runs.push(args.slice(0, 2))
      return { stdout: 'ORSUS_BROWSE_START\n/srv\nORSUS_BROWSE_LIST\n', stderr: '', exitCode: 0 }
    } })
    await profiles.listRemoteDirectories({ host: 'box.test', username: 'ann', authMethod: 'password', secret: 'made-up-secret' })
    expect(runs).toEqual([['-o', 'KbdInteractiveAuthentication=no']])
  }, 90_000)
})

describe('first contact', () => {
  const question = "The authenticity of host 'box.test (10.0.0.2)' can't be established.\n"
    + 'ED25519 key fingerprint is SHA256:ab//cd+ef.\nThis key is not known by any other names.\n'
    + 'Are you sure you want to continue connecting (yes/no/[fingerprint])? '

  it('returns the key to accept, and types the accepted fingerprint back', async () => {
    const answers: string[] = []
    // Stands in for ssh asking about an unknown key.
    const executor: SshCommandExecutor = async (_binary, args, options) => {
      expect(args.slice(0, 2)).toEqual(['-o', 'StrictHostKeyChecking=ask'])
      const env = options.env ?? {}
      answers.push((await execFile(env.SSH_ASKPASS ?? '', [question], { env })).stdout.trim())
      return { stdout: '', stderr: '', exitCode: 255 }
    }
    const { profiles } = await service({ executor, probe: { ...probed, ok: false, problem: 'unknown-host-key' } })
    const result = await profiles.testConnection({ host: 'box.test' })
    expect(result.hostKey).toEqual({ host: 'box.test (10.0.0.2)', keyType: 'ED25519', fingerprint: 'SHA256:ab//cd+ef' })
    expect(answers).toEqual(['no'])
    await profiles.testConnection({ host: 'box.test', trustFingerprint: 'SHA256:ab//cd+ef' })
    expect(answers[1]).toBe('SHA256:ab//cd+ef')
  }, 90_000)
})
