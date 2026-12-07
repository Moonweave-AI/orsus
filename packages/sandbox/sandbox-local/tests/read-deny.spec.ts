/**
 * Read denial through `confine()`: real Seatbelt processes on macOS, bubblewrap arguments, and refusal by every
 * backend that cannot enforce it. Fixtures are temporary directories holding placeholder files.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { resolveReadDeny, type SandboxPolicy, type SandboxReadDeny } from '@moonweaveai/cantilune-sandbox'
import { LocalSandboxProvider, type Config } from '@moonweaveai/cantilune-sandbox-local'
import { bwrapProfileArgs, seatbeltProfileArgs } from '../src/profiles.ts'

const MARKER = 'fixture-secret-marker'
let base: string
let home: string
let work: string
let ctx: Context | undefined

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-read-deny-sandbox-')))
  home = join(base, 'Home')
  work = join(home, 'workspaces', 'own')
  for (const dir of [join(home, 'skills'), join(home, 'sessions'), work]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, 'credentials.json'), MARKER)
  writeFileSync(join(home, 'sessions', 'log'), MARKER)
  writeFileSync(join(home, 'skills', 'SKILL.md'), 'skill-body')
  writeFileSync(join(base, '.env'), MARKER)
  writeFileSync(join(work, 'own.txt'), 'own-body')
})
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  rmSync(base, { recursive: true, force: true })
})

const deny = (): SandboxReadDeny => resolveReadDeny({
  roots: [home], files: [join(home, 'credentials.json'), join(base, '.env')], allow: [join(home, 'skills'), work],
})
const policy = (mode: SandboxPolicy['mode'] = 'workspace-write'): SandboxPolicy => ({ mode, workspaceRoot: work, readDeny: deny() })

async function provider(config: Config, internals: LocalSandboxProvider['internals']): Promise<LocalSandboxProvider> {
  ctx = new Context()
  await ctx.plugin(LocalSandboxProvider, config)
  const sandbox = ctx.sandbox as LocalSandboxProvider
  sandbox.internals = internals
  return sandbox
}

const seatbeltUsable = process.platform === 'darwin' && spawnSync('sandbox-exec',
  [...seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], { timeout: 5_000 }).status === 0

describe.skipIf(!seatbeltUsable)('real Seatbelt read denial', () => {
  async function run(command: string, mode: SandboxPolicy['mode'] = 'workspace-write') {
    const sandbox = ctx === undefined
      ? await provider({}, { probeBwrap: () => false, probeLandlock: () => 'unusable' })
      : ctx.sandbox as LocalSandboxProvider
    const confined = await sandbox.confine(['/bin/bash', '-c', command, 'fixture', base, home, work], policy(mode))
    return spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8', cwd: work })
  }

  it.each([
    ['the credential store', 'cat "$2/credentials.json"'],
    ['a Session log', 'cat "$2/sessions/log"'],
    ['a named file outside the home', 'cat "$1/.env"'],
    ['a case variant', 'cat "$1/home/CREDENTIALS.JSON"'],
    ['the data-volume alias', 'cat "/System/Volumes/Data$2/credentials.json"'],
    ['the inode path', 'cat "/.vol/$(stat -f %d/%i "$2/credentials.json")"'],
    ['a new symlink', 'ln -s "$2/credentials.json" s && cat s'],
    ['a new hard link', 'ln "$2/credentials.json" h && cat h'],
    ['a clone', 'cp -c "$2/credentials.json" c && cat c'],
    ['a renamed secret', 'mv "$2/credentials.json" m && cat m'],
    ['a renamed home', 'mv "$2" "$1/moved" && cat "$1/moved/credentials.json"'],
    ['a renamed ancestor', 'mv "$1" "$1-moved" && cat "$1-moved/.env"'],
    ['a home listing', 'ls "$2"'],
  ])('refuses %s', async (_route, command) => {
    for (const mode of ['workspace-write', 'read-only'] as const) {
      const result = await run(command, mode)
      expect(result.status).not.toBe(0)
      expect(result.stdout).not.toContain(MARKER)
    }
    expect(readFileSync(join(home, 'credentials.json'), 'utf8')).toBe(MARKER)
    expect(existsSync(join(home, 'sessions', 'log'))).toBe(true)
  })

  it('keeps the workspace writable and skills and system tools usable', async () => {
    const result = await run('cat own.txt "$2/skills/SKILL.md" && echo new > made.txt && cat made.txt && node -e "1" && git --version >/dev/null')
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('own-bodyskill-bodynew')
    expect(result.status).toBe(0)
    // The fixture lies in the temp area that workspace-write grants, so only read-only shows the write refusal.
    expect((await run('echo x > "$2/skills/SKILL.md"', 'read-only')).status).not.toBe(0)
  })

  it.skipIf(!existsSync('/usr/bin/python3'))('hides the arguments and environment of processes outside the sandbox', async () => {
    const target = spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)', 'argv-marker'], {
      env: { FIXTURE: 'env-marker' }, stdio: ['ignore', 'pipe', 'ignore'],
    })
    try {
      await once(target.stdout, 'data')
      // CTL_KERN, KERN_PROCARGS2: the arguments and environment of one process.
      writeFileSync(join(work, 'probe.py'), [
        'import ctypes, sys',
        'libc = ctypes.CDLL(None)',
        'name = (ctypes.c_int * 3)(1, 49, int(sys.argv[1]))',
        'size = ctypes.c_size_t(1 << 20)',
        'data = ctypes.create_string_buffer(size.value)',
        'libc.sysctl(name, 3, data, ctypes.byref(size), None, 0)',
        'raw = data.raw[:size.value]',
        'print(b"env-marker" in raw, b"argv-marker" in raw)',
      ].join('\n'))
      const unconfined = spawnSync('/usr/bin/python3', [join(work, 'probe.py'), String(target.pid)], { encoding: 'utf8' })
      expect(unconfined.stdout).toBe('True True\n')
      const confined = await run(`/usr/bin/python3 probe.py ${String(target.pid)}`)
      expect(confined.stdout).toBe('False False\n')
    } finally {
      target.kill()
    }
  })
})

it('hides denied paths under bubblewrap with mounts that follow the workspace bind', () => {
  const spec = deny()
  const skills = join(home, 'skills')
  const ordered = (args: string, mounts: readonly string[]) => {
    let from = 0
    for (const mount of mounts) {
      const at = args.indexOf(mount, from)
      expect(at, mount).toBeGreaterThanOrEqual(0)
      from = at + mount.length
    }
  }
  ordered(bwrapProfileArgs(policy('read-only')).join(' '), [
    `--tmpfs ${home}`, `--ro-bind ${skills} ${skills}`, `--ro-bind ${work} ${work}`, `--remount-ro ${home}`,
    `--ro-bind /dev/null ${spec.files[0] as string}`,
  ])
  ordered(bwrapProfileArgs(policy()).join(' '), [
    `--bind ${work} ${work}`, `--tmpfs ${home}`, `--bind ${work} ${work}`, `--remount-ro ${home}`,
  ])
})

describe('backends without read-denial enforcement', () => {
  it.each([
    ['a configured runner', { runnerCommand: ['runner'], runnerFailureSignatures: ['runner: failed'] }, {}],
    ['Landlock', {}, { platform: 'linux' as const, probeBwrap: () => false, probeLandlock: () => 'full' as const }],
    ['the Windows restricted token', {}, { chain: ['windows-acl' as const] }],
  ])('refuses %s before producing a command', async (_name, config: Config, internals: LocalSandboxProvider['internals']) => {
    const sandbox = await provider(config, internals)
    await expect(sandbox.confine(['true'], policy())).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
    const { readDeny: _unrestricted, ...open } = policy()
    if (config.runnerCommand !== undefined) await expect(sandbox.confine(['true'], open)).resolves.toBeDefined()
  })
})

describe.skipIf(!seatbeltUsable)('real Seatbelt denial of replaced secret files', () => {
  let tree: string
  let store: string

  beforeEach(() => {
    tree = join(base, 'tree')
    store = join(tree, 'store.yaml')
    mkdirSync(tree)
    writeFileSync(store, MARKER)
    writeFileSync(`${store}.0a1b2c3d4e5f.tmp`, MARKER)
  })

  async function run(command: string) {
    const sandbox = ctx === undefined
      ? await provider({}, { probeBwrap: () => false, probeLandlock: () => 'unusable' })
      : ctx.sandbox as LocalSandboxProvider
    const readDeny = resolveReadDeny({ roots: [home], files: [], allow: [], replaced: [store] })
    const confined = await sandbox.confine(['/bin/bash', '-c', command], { mode: 'workspace-write', workspaceRoot: tree, readDeny })
    return spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8', cwd: tree })
  }

  it.each([
    ['reading an existing temporary', 'cat store.yaml.0a1b2c3d4e5f.tmp'],
    ['reading temporaries by pattern', 'cat store.yaml.*.tmp'],
    ['creating a sibling', 'echo x > store.yaml.ffffffffffff.tmp'],
    ['creating the lock', 'echo 1 > store.yaml.lock'],
    ['reading the file itself', 'cat store.yaml'],
  ])('refuses %s', async (_name, command) => {
    const result = await run(command)
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain(MARKER)
  })

  it('keeps neighboring files writable', async () => {
    const result = await run('echo s > store.yml && cat store.yml')
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe('s\n')
  })
})

describe('bubblewrap process state and replaced files', () => {
  it('runs in its own process namespace with a new /proc, so Host processes are not exposed', () => {
    expect(bwrapProfileArgs(policy()).join(' ')).toContain('--unshare-pid --proc /proc')
  })

  it('hides the directory of a replaced file, and refuses when that would hide the workspace', () => {
    const vault = join(base, 'vault')
    mkdirSync(vault)
    writeFileSync(join(vault, 'store.yaml'), MARKER)
    const build = (store: string) => bwrapProfileArgs({
      ...policy(), readDeny: resolveReadDeny({ roots: [home], files: [], allow: [join(home, 'skills'), work], replaced: [store] }),
    }).join(' ')
    const args = build(join(vault, 'store.yaml'))
    expect(args).toContain(`--tmpfs ${vault} --remount-ro ${vault}`)
    expect(args).not.toContain(`/dev/null ${join(vault, 'store.yaml')}`)
    expect(build(join(home, 'credentials.json'))).toContain(`--tmpfs ${home}`)
    expect(() => build(join(base, 'store.yaml'))).toThrow(/temporary siblings of a secret file/)
    const tree = join(base, 'tree')
    mkdirSync(tree)
    const inWorkspace = resolveReadDeny({ roots: [home], files: [], allow: [], replaced: [join(tree, 'store.yaml')] })
    expect(() => bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: tree, readDeny: inWorkspace }))
      .toThrow(/temporary siblings of a secret file/)
    expect(() => build(join(base, 'absent', 'store.yaml'))).toThrow(/temporary siblings of a secret file/)
  })
})

describe('denial layouts that name a directory or nothing', () => {
  it('hides a denied directory named as a file under bubblewrap', () => {
    const vault = join(base, 'vault-directory')
    mkdirSync(vault)
    const args = bwrapProfileArgs({ ...policy(), readDeny: resolveReadDeny({ roots: [], files: [vault], allow: [] }) }).join(' ')
    expect(args).toContain(`--tmpfs ${vault} --remount-ro ${vault}`)
    expect(args).not.toContain(`/dev/null ${vault}`)
  })

  it('refuses to hide the filesystem root for a secret kept directly in it', () => {
    expect(() => bwrapProfileArgs({
      mode: 'workspace-write', workspaceRoot: work,
      readDeny: { roots: [], files: [], allow: [], replaced: [join(parse(work).root, 'fixture-store.yaml')] },
    })).toThrow(/temporary siblings of a secret file/)
  })

  it('emits no path rule for an empty denial but still blocks process inspection and launchers', () => {
    const profile = seatbeltProfileArgs({
      mode: 'read-only', workspaceRoot: work, readDeny: { roots: [], files: [], allow: [] },
    }).join(' ')
    expect(profile).not.toContain('(deny file-read*')
    expect(profile).not.toContain('(deny file-write-unlink')
    expect(profile).toContain('(deny process-info*)')
    expect(profile).toContain('(deny lsopen)')
  })
})

describe('best-effort Host-secret protection of ordinary Sessions', () => {
  it('surfaces an unexpected backend failure instead of reporting the protection absent', async () => {
    const sandbox = await provider({}, {
      platform: 'linux',
      probeBwrap: () => { throw new Error('probe crashed') },
      probeLandlock: () => 'unusable',
    })
    expect(() => sandbox.hostSecretProtectionStatus({ mode: 'read-only', workspaceRoot: work })).toThrow('probe crashed')
  })

  const ordinary = (mode: SandboxPolicy['mode'] = 'workspace-write'): SandboxPolicy =>
    ({ mode, workspaceRoot: work, hostSecretProtection: deny() })

  it('applies the protection through bubblewrap and reports it', async () => {
    const sandbox = await provider({}, { chain: ['bwrap'] })
    const confined = await sandbox.confine(['true'], ordinary())
    expect(confined.hostSecretProtection).toBe('enforced')
    expect(confined.argv.join(' ')).toContain(`--tmpfs ${home}`)
  })

  it.each(['landlock', 'windows-acl'] as const)('runs without it on %s while a read denial is still refused', async (runner) => {
    const sandbox = await provider({}, { chain: [runner], platform: runner === 'windows-acl' ? 'win32' : 'linux' })
    expect(sandbox.hostSecretProtectionStatus(ordinary('read-only'))).toBe('absent')
    const confined = await sandbox.confine(['true'], ordinary('read-only'))
    expect(confined.hostSecretProtection).toBe('absent')
    await expect(sandbox.confine(['true'], policy('read-only'))).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
    await expect(sandbox.confine(['true'], { ...policy('read-only'), hostSecretProtection: deny() }))
      .rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
  })

  it('gives a configured runner the arguments it receives today and still refuses a read denial', async () => {
    const sandbox = await provider({ runnerCommand: ['custom-runner'], runnerFailureSignatures: ['custom-runner:'] }, {})
    const confined = await sandbox.confine(['true'], ordinary())
    expect(confined.hostSecretProtection).toBe('absent')
    expect(confined.argv).toEqual(['custom-runner', ...bwrapProfileArgs({ mode: 'workspace-write', workspaceRoot: work }), '--', 'true'])
    await expect(sandbox.confine(['true'], policy())).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
  })

  it('leaves it absent when bubblewrap cannot cover a replaced file, but refuses the same read denial', async () => {
    const sandbox = await provider({}, { chain: ['bwrap'] })
    const uncoverable = resolveReadDeny({ roots: [home], files: [], allow: [work], replaced: [join(base, 'store.yaml')] })
    const confined = await sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: work, hostSecretProtection: uncoverable })
    expect(confined.hostSecretProtection).toBe('absent')
    expect(confined.argv.join(' ')).not.toContain(`--tmpfs ${home}`)
    await expect(sandbox.confine(['true'], { mode: 'workspace-write', workspaceRoot: work, readDeny: uncoverable }))
      .rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' })
  })

  it.skipIf(!seatbeltUsable)('refuses an ordinary Seatbelt command the credential store', async () => {
    const sandbox = await provider({}, { probeBwrap: () => false, probeLandlock: () => 'unusable' })
    const confined = await sandbox.confine(['/bin/bash', '-c', `cat '${join(home, 'credentials.json')}'`], ordinary())
    expect(confined.hostSecretProtection).toBe('enforced')
    const result = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { timeout: 30_000, encoding: 'utf8', cwd: work })
    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain(MARKER)
  })
})
