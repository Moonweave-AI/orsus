/** Session workspace capture and restore against real temporary Git repositories. */
import { execFileSync } from 'node:child_process'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SubprocessLocal from '@moonweaveai/orsus-subprocess-local'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { handleWorkbenchSnapshotMatch } from '../src/snapshots.ts'
import { createSessionSnapshots, type SessionSnapshotId, type SessionSnapshots } from '../src/index.ts'

const WINDOWS = process.platform === 'win32'
/** Windows applies no POSIX permission bits, so a file or directory cannot be locked with them. */
const posixIt = it.skipIf(WINDOWS)
// Each case starts dozens of Git processes, which Windows starts far more slowly.
if (WINDOWS) vi.setConfig({ testTimeout: 60_000 })

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-snap-test-')))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  },
})

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

function repo(files: Record<string, string> = { 'a.txt': 'a1\n' }): string {
  const root = makeTempDir()
  git(root, 'init', '-q', '-b', 'main')
  // Git for Windows turns this on by default; the cases compare exact bytes.
  git(root, 'config', 'core.autocrlf', 'false')
  for (const [path, content] of Object.entries(files)) write(root, path, content)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
  return root
}

async function service(cwd: string): Promise<SessionSnapshots> {
  const ctx = new Context()
  await ctx.plugin(SubprocessLocal)
  ctx.provide('sessions', { get: (id: string) => id === 's' ? { header: { cwd } } : undefined } as never)
  return createSessionSnapshots(ctx)
}

async function capture(snapshots: SessionSnapshots): Promise<SessionSnapshotId> {
  const result = await snapshots.capture('s')
  if (!result.ok) throw new Error(`capture failed: ${result.code} ${result.detail}`)
  return result.id
}

async function restore(snapshots: SessionSnapshots, id: SessionSnapshotId) {
  const result = await snapshots.restore('s', id)
  if (!result.ok) throw new Error(`restore failed: ${result.code} ${result.detail}`)
  return result
}

const gitState = (root: string): string[] => [
  git(root, 'rev-parse', 'HEAD'), git(root, 'branch', '--list'), git(root, 'stash', 'list'),
  git(root, 'ls-files', '--stage'), git(root, 'config', '--list', '--local'),
]


describe('session snapshots', () => {
  it('restores modified, added, deleted, untracked and executable files and can be undone', async () => {
    const root = repo({ 'a.txt': 'a1\n', 'gone.txt': 'keep me\n', 'run.sh': '#!/bin/sh\n' })
    chmodSync(join(root, 'run.sh'), 0o755)
    write(root, 'untracked.txt', 'u1\n')
    const snapshots = await service(root)
    const first = await capture(snapshots)

    write(root, 'a.txt', 'a2\n')
    write(root, 'untracked.txt', 'u2\n')
    write(root, 'new/deep/added.txt', 'n\n')
    rmSync(join(root, 'gone.txt'))
    chmodSync(join(root, 'run.sh'), 0o644)

    const restored = await restore(snapshots, first)
    expect(read(root, 'a.txt')).toBe('a1\n')
    expect(read(root, 'untracked.txt')).toBe('u1\n')
    expect(read(root, 'gone.txt')).toBe('keep me\n')
    if (!WINDOWS) expect(lstatSync(join(root, 'run.sh')).mode & 0o111).not.toBe(0)
    expect(existsSync(join(root, 'new'))).toBe(false)

    await restore(snapshots, restored.backup)
    expect(read(root, 'a.txt')).toBe('a2\n')
    expect(read(root, 'untracked.txt')).toBe('u2\n')
    expect(read(root, 'new/deep/added.txt')).toBe('n\n')
    expect(existsSync(join(root, 'gone.txt'))).toBe(false)
    if (!WINDOWS) expect(lstatSync(join(root, 'run.sh')).mode & 0o111).toBe(0)
  })

  it('handles names with spaces, quotes, newlines, glob characters and Chinese', async () => {
    const portable = ['with space.txt', 'quo\'te.txt', '中文 文件.md', '[a]b.txt', '-dash']
    // Windows refuses these characters in a file name.
    const names = WINDOWS ? portable : [...portable, 'q"uo\'te.txt', 'line\nbreak.txt', '*.txt', ':(top)x']
    const later = WINDOWS ? '另 一个.txt' : '另 一个\n.txt'
    const root = repo()
    for (const name of names) write(root, name, 'one\n')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    for (const name of names) write(root, name, 'two\n')
    write(root, later, 'x')
    await restore(snapshots, first)
    for (const name of names) expect(read(root, name)).toBe('one\n')
    expect(existsSync(join(root, later))).toBe(false)
  })

  it('leaves ignored files, the index, HEAD, branches, stash and config alone, and runs no hook', async () => {
    const root = repo({ 'a.txt': 'a1\n', '.gitignore': 'ignored/\n*.log\n' })
    write(root, 'ignored/secret', 's1')
    write(root, 'stash-me.txt', 'z')
    git(root, 'stash', '-u', '-q')
    write(root, 'a.txt', 'staged\n')
    git(root, 'add', 'a.txt')
    write(root, 'a.txt', 'worktree\n')
    for (const hook of ['post-index-change', 'reference-transaction']) {
      write(root, `.git/hooks/${hook}`, `#!/bin/sh\necho ran >> "${root}/.git/hook-ran"\n`)
      chmodSync(join(root, `.git/hooks/${hook}`), 0o755)
    }
    const before = gitState(root)
    rmSync(join(root, '.git/hook-ran'), { force: true })
    const temp = makeTempDir()
    const systemTemp = process.env['TMPDIR']
    onTestFinished(() => {
      if (systemTemp === undefined) delete process.env['TMPDIR']
      else process.env['TMPDIR'] = systemTemp
    })
    process.env['TMPDIR'] = temp
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, 'a.txt', 'later\n')
    write(root, 'ignored/secret', 's2')
    write(root, 'ignored/more', 'm')
    write(root, 'x.log', 'log')
    await restore(snapshots, first)
    expect(read(root, 'a.txt')).toBe('worktree\n')
    expect(read(root, 'ignored/secret')).toBe('s2')
    expect(read(root, 'ignored/more')).toBe('m')
    expect(read(root, 'x.log')).toBe('log')
    expect(existsSync(join(root, '.git/hook-ran'))).toBe(false)
    expect(gitState(root)).toEqual(before)
    expect(git(root, 'for-each-ref', 'refs/orsus/checkpoints').trim().split('\n')).toHaveLength(2)
    // Starting Git leaves the launcher's own files there on Linux; snapshots leave none.
    expect(readdirSync(temp).filter(name => !/^(?:orsus-subprocess-|tsx-)/u.test(name))).toEqual([])
  })

  it('saves and restores files that are tracked although an ignore rule matches them', async () => {
    const root = repo({ 'a.txt': 'a1\n', '.gitignore': 'dist/\n*.gen\n' })
    write(root, 'dist/bundle.js', 'v1\n')
    write(root, 'dist/local.js', 'untracked\n')
    write(root, 'schema.gen', 's1\n')
    write(root, 'moved/x.gen', 'x1\n')
    write(root, 'dropped.gen', 'gone\n')
    git(root, 'add', '-f', 'dist/bundle.js', 'schema.gen', 'moved/x.gen', 'dropped.gen')
    git(root, 'commit', '-q', '-m', 'tracked')
    rmSync(join(root, 'dropped.gen'))
    rmSync(join(root, 'moved'), { recursive: true })
    symlinkSync('dist', join(root, 'moved'))
    const before = gitState(root)
    const snapshots = await service(root)
    const id = await capture(snapshots)
    expect(await snapshots.matches('s', id)).toEqual({ ok: true, matches: true })

    write(root, 'dist/bundle.js', 'v2\n')
    expect(await snapshots.matches('s', id)).toEqual({ ok: true, matches: false })
    write(root, 'dist/local.js', 'untracked 2\n')
    rmSync(join(root, 'schema.gen'))
    const undo = await restore(snapshots, id)
    expect(read(root, 'dist/bundle.js')).toBe('v1\n')
    expect(read(root, 'schema.gen')).toBe('s1\n')
    expect(read(root, 'dist/local.js')).toBe('untracked 2\n')
    expect(existsSync(join(root, 'dropped.gen'))).toBe(false)
    expect(gitState(root)).toEqual(before)

    await restore(snapshots, undo.backup)
    expect(read(root, 'dist/bundle.js')).toBe('v2\n')
    expect(existsSync(join(root, 'schema.gen'))).toBe(false)
  })

  it('keeps a file that was ignored at capture time after the ignore rule is removed', async () => {
    const root = repo({ '.gitignore': '.env\nvendor/\n' })
    write(root, '.env', 'TOKEN=1')
    write(root, 'vendor/lib', 'v')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, '.gitignore', '')
    write(root, 'vendor/new', 'n')
    await restore(snapshots, first)
    expect(read(root, '.env')).toBe('TOKEN=1')
    expect(read(root, 'vendor/lib')).toBe('v')
    expect(read(root, '.gitignore')).toBe('.env\nvendor/\n')
  })

  it('refuses to overwrite a file that became ignored, and changes nothing', async () => {
    const root = repo()
    write(root, 'notes.txt', 'old')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, '.gitignore', 'notes.txt\n')
    write(root, 'notes.txt', 'only copy')
    write(root, 'a.txt', 'a2\n')
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'would-overwrite', detail: 'notes.txt' })
    expect(read(root, 'notes.txt')).toBe('only copy')
    expect(read(root, 'a.txt')).toBe('a2\n')
    expect(read(root, '.gitignore')).toBe('notes.txt\n')
    write(root, 'notes.txt', 'old')
    await restore(snapshots, first)
    expect(read(root, 'a.txt')).toBe('a1\n')
  })

  it('refuses to replace a directory holding ignored files, or an ignored file standing where a directory was', async () => {
    const root = repo({ '.gitignore': '*.log\n' })
    write(root, 'thing', 'file')
    write(root, 'folder/f', 'f')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    rmSync(join(root, 'thing'))
    write(root, 'thing/keep.log', 'log')
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'would-overwrite', detail: 'thing' })
    expect(read(root, 'thing/keep.log')).toBe('log')

    rmSync(join(root, 'thing'), { recursive: true })
    write(root, 'thing', 'file')
    rmSync(join(root, 'folder'), { recursive: true })
    write(root, '.gitignore', '*.log\nfolder\n')
    write(root, 'folder', 'ignored file')
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'would-overwrite' })
    expect(read(root, 'folder')).toBe('ignored file')
  })

  it('swaps a directory and a file both ways', async () => {
    const root = repo()
    write(root, 'thing', 'file')
    write(root, 'folder/deep/f', 'f')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    rmSync(join(root, 'thing'))
    write(root, 'thing/inner', 'i')
    rmSync(join(root, 'folder'), { recursive: true })
    write(root, 'folder', 'now a file')
    await restore(snapshots, first)
    expect(read(root, 'thing')).toBe('file')
    expect(read(root, 'folder/deep/f')).toBe('f')
  })

  it('restores a rename that only changes letter case', async () => {
    const root = repo()
    write(root, 'Name.txt', 'n')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    renameSync(join(root, 'Name.txt'), join(root, 'name.txt'))
    write(root, 'name.txt', 'changed')
    await restore(snapshots, first)
    expect(read(root, 'Name.txt')).toBe('n')
  })

  it('keeps the file when Git lists two letter cases of one name', async () => {
    const root = repo({ 'Name.txt': 'n\n' })
    git(root, 'config', 'core.ignorecase', 'false')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    renameSync(join(root, 'Name.txt'), join(root, 'name.txt'))
    await restore(snapshots, first)
    expect(read(root, 'Name.txt')).toBe('n\n')
  })

  it('restores only the workspace when it is a subdirectory, and refuses another workspace', async () => {
    const root = repo({ 'outer.txt': 'o1\n', 'sub/inner.txt': 'i1\n' })
    const snapshots = await service(join(root, 'sub'))
    const first = await capture(snapshots)
    write(root, 'outer.txt', 'o2\n')
    write(root, 'sibling.txt', 's')
    write(root, 'sub/inner.txt', 'i2\n')
    await restore(snapshots, first)
    expect(read(root, 'sub/inner.txt')).toBe('i1\n')
    expect(read(root, 'outer.txt')).toBe('o2\n')
    expect(read(root, 'sibling.txt')).toBe('s')

    const whole = await service(root)
    expect(await whole.restore('s', first)).toMatchObject({ ok: false, code: 'workspace-changed' })
    expect(read(root, 'outer.txt')).toBe('o2\n')
  })

  it('refuses a workspace that the repository ignores', async () => {
    const root = repo({ '.gitignore': 'scratch/\n' })
    write(root, 'scratch/f', 'f')
    expect(await (await service(join(root, 'scratch'))).capture('s')).toMatchObject({ ok: false, code: 'ignored-workspace' })
  })

  it('works in a repository without commits', async () => {
    const root = makeTempDir()
    git(root, 'init', '-q')
    write(root, 'f', 'one')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, 'f', 'two')
    write(root, 'g', 'g')
    await restore(snapshots, first)
    expect(read(root, 'f')).toBe('one')
    expect(existsSync(join(root, 'g'))).toBe(false)
    expect(git(root, 'ls-files')).toBe('')
  })

  it('reports a directory that is not a repository, an unknown Session and an unknown snapshot', async () => {
    const plain = makeTempDir()
    const snapshots = await service(plain)
    expect(await snapshots.capture('s')).toMatchObject({ ok: false, code: 'not-a-git-repository' })
    expect(await snapshots.capture('other')).toMatchObject({ ok: false, code: 'no-workspace' })
    const inRepo = await service(repo())
    expect(await inRepo.restore('s', '../../HEAD' as SessionSnapshotId)).toMatchObject({ ok: false, code: 'snapshot-not-found' })
    expect(await inRepo.restore('s', '00000000-0000-0000-0000-000000000000' as SessionSnapshotId))
      .toMatchObject({ ok: false, code: 'snapshot-not-found' })
  })

  it('never falls back to the sandbox root, and refuses a Session whose files are in an isolated environment', async () => {
    const root = repo()
    const ctx = new Context()
    await ctx.plugin(SubprocessLocal)
    ctx.provide('sandboxPolicy', { workspaceRoot: root } as never)
    ctx.provide('residentBindings', { boundResidentId: (id: string) => id === 'isolated' ? 'r' : undefined } as never)
    ctx.provide('residents', { get: () => ({ charter: { environment: { mode: 'container' } } }) } as never)
    const snapshots = createSessionSnapshots(ctx)
    expect(await snapshots.capture('unknown')).toMatchObject({ ok: false, code: 'no-workspace' })
    expect(await snapshots.capture('isolated')).toMatchObject({ ok: false, code: 'environment' })
    expect(git(root, 'for-each-ref')).not.toContain('refs/orsus')
  })

  posixIt('carries the message of a failed git command', async () => {
    const root = repo()
    write(root, 'locked', 'x')
    chmodSync(join(root, 'locked'), 0o000)
    const result = await (await service(root)).capture('s')
    chmodSync(join(root, 'locked'), 0o644)
    expect(result).toMatchObject({ ok: false, code: 'git-failed', detail: expect.stringContaining('locked') as string })
  })

  posixIt('never writes or deletes through a symlink that leaves the workspace', async () => {
    const outside = makeTempDir()
    write(outside, 'f', 'outside')
    const root = repo()
    write(root, 'dir/f', 'inside')
    symlinkSync(join(outside, 'f'), join(root, 'link'))
    const snapshots = await service(root)
    const first = await capture(snapshots)
    rmSync(join(root, 'dir'), { recursive: true })
    symlinkSync(outside, join(root, 'dir'))
    rmSync(join(root, 'link'))
    write(root, 'link', 'plain')
    await restore(snapshots, first)
    expect(read(outside, 'f')).toBe('outside')
    expect(read(root, 'dir/f')).toBe('inside')
    expect(lstatSync(join(root, 'dir')).isDirectory()).toBe(true)
    expect(readlinkSync(join(root, 'link'))).toBe(join(outside, 'f'))

    rmSync(join(root, 'dir'), { recursive: true })
    write(root, '.gitignore', 'dir\n')
    symlinkSync(outside, join(root, 'dir'))
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'would-overwrite' })
    expect(readdirSync(outside)).toEqual(['f'])
    expect(read(outside, 'f')).toBe('outside')
  })

  it('leaves nested repositories alone', async () => {
    const root = repo()
    const nested = join(root, 'nested')
    mkdirSync(nested)
    git(nested, 'init', '-q')
    write(nested, 'n', 'n1')
    git(nested, 'add', '-A')
    git(nested, 'commit', '-q', '-m', 'n')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(nested, 'n', 'n2')
    write(root, 'a.txt', 'a2\n')
    await restore(snapshots, first)
    expect(read(nested, 'n')).toBe('n2')
    expect(read(root, 'a.txt')).toBe('a1\n')

    rmSync(join(nested, '.git'), { recursive: true })
    await restore(snapshots, first)
    expect(read(nested, 'n')).toBe('n2')
  })

  posixIt('puts the files back when a restore fails part way', async () => {
    const root = repo()
    write(root, 'first.txt', 'f1')
    write(root, 'locked/f', 'l1')
    const snapshots = await service(root)
    const target = await capture(snapshots)
    write(root, 'first.txt', 'f2')
    write(root, 'locked/f', 'l2')
    write(root, 'added.txt', 'added')
    chmodSync(join(root, 'locked'), 0o500)
    const result = await snapshots.restore('s', target)
    chmodSync(join(root, 'locked'), 0o755)
    expect(result).toMatchObject({ ok: false, code: 'git-failed' })
    expect(read(root, 'first.txt')).toBe('f2')
    expect(read(root, 'locked/f')).toBe('l2')
    expect(read(root, 'added.txt')).toBe('added')
  })

  it('says the files are mixed and names the earlier state when they cannot all be put back', async () => {
    const root = repo({ '.gitattributes': '*.bin filter=broken\n' })
    write(root, 'data.bin', 'one')
    const snapshots = await service(root)
    const target = await capture(snapshots)
    write(root, 'data.bin', 'two')
    git(root, 'config', 'filter.broken.clean', 'cat')
    git(root, 'config', 'filter.broken.smudge', 'false')
    git(root, 'config', 'filter.broken.required', 'true')
    const result = await snapshots.restore('s', target)
    expect(result).toMatchObject({ ok: false, code: 'restore-incomplete' })
    git(root, 'config', 'filter.broken.smudge', 'cat')
    const backup = result.ok ? undefined : result.backup
    await restore(snapshots, backup!)
    expect(read(root, 'data.bin')).toBe('two')
  })

  it('captures and restores an empty workspace directory', async () => {
    const root = repo()
    mkdirSync(join(root, 'empty'))
    const snapshots = await service(join(root, 'empty'))
    const first = await capture(snapshots)
    write(root, 'empty/f', 'f')
    await restore(snapshots, first)
    expect(readdirSync(join(root, 'empty'))).toEqual([])
    expect(read(root, 'a.txt')).toBe('a1\n')
  })

  it('takes two captures at the same time', async () => {
    const root = repo()
    const snapshots = await service(root)
    const [one, two] = await Promise.all([capture(snapshots), capture(snapshots)])
    expect(one).not.toBe(two)
    const [left, right] = await Promise.all([snapshots.restore('s', one), snapshots.restore('s', two)])
    expect([left.ok, right.ok]).toEqual([true, true])
  })

  it('reports whether files drifted from an expected snapshot', async () => {
    const root = repo()
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, 'a.txt', 'a2\n')
    const second = await capture(snapshots)
    expect(await snapshots.restore('s', first, { expected: second })).toMatchObject({ ok: true, drifted: false })
    write(root, 'a.txt', 'a3\n')
    expect(await snapshots.restore('s', second, { expected: first })).toMatchObject({ ok: true, drifted: true })
  })

  it('compares the current files with a snapshot without storing anything', async () => {
    const root = repo({ 'a.txt': 'a1\n', '.gitignore': 'cache/\n' })
    const snapshots = await service(root)
    const first = await capture(snapshots)
    const refs = git(root, 'for-each-ref')
    write(root, 'cache/ignored.txt', 'x\n')
    expect(await snapshots.matches('s', first)).toEqual({ ok: true, matches: true })
    write(root, 'a.txt', 'a2\n')
    expect(await snapshots.matches('s', first)).toEqual({ ok: true, matches: false })
    expect(git(root, 'for-each-ref')).toBe(refs)
    expect(await snapshots.matches('s', 'missing' as SessionSnapshotId)).toMatchObject({ ok: false, code: 'snapshot-not-found' })
  })

  it('finds the Sessions whose files a restore can write to', async () => {
    const root = repo({ 'app/a.txt': 'a1\n', 'docs/b.txt': 'b1\n', '.gitignore': 'cache/\n' })
    mkdirSync(join(root, 'cache'))
    const broken = repo()
    writeFileSync(join(broken, '.git', 'config'), '[broken')
    const folders = new Map([
      ['s', join(root, 'app')], ['same', join(root, 'app')], ['above', root], ['beside', join(root, 'docs')],
      ['ignored', join(root, 'cache')], ['elsewhere', repo()], ['plain', makeTempDir()], ['broken', broken],
    ])
    const ctx = new Context()
    await ctx.plugin(SubprocessLocal)
    ctx.provide('sessions', { get: (id: string) => folders.has(id) ? { header: { cwd: folders.get(id) } } : undefined } as never)
    const snapshots = createSessionSnapshots(ctx)
    const others = [...folders.keys(), 'unknown'].filter(id => id !== 's')
    expect(await snapshots.sharing('s', others)).toEqual(['same', 'above', 'broken'])
    expect(await snapshots.sharing('unknown', ['s'])).toEqual([])
  })

  it('captures around an unborn nested repo, never writes into a nested repo, and captures committed case-only renames', async () => {
    const root = repo({ 'Readme.md': 'v1\n', 'sub/a.txt': 'before\n' })
    const snapshots = await service(root)
    const first = await capture(snapshots)

    // Case-only rename of a committed file should be detected as changed and restored cleanly.
    renameSync(join(root, 'Readme.md'), join(root, 'tmp-readme.md'))
    renameSync(join(root, 'tmp-readme.md'), join(root, 'readme.md'))
    expect(await snapshots.matches('s', first)).toEqual({ ok: true, matches: false })
    await restore(snapshots, first)
    expect(readdirSync(root)).toContain('Readme.md')

    // Replace sub/ with a committed nested git repository; restoring `first` must not write sub/a.txt inside it.
    rmSync(join(root, 'sub'), { recursive: true, force: true })
    mkdirSync(join(root, 'sub'))
    git(join(root, 'sub'), 'init', '-q', '-b', 'main')
    write(join(root, 'sub'), 'nested.txt', 'keep\n')
    git(join(root, 'sub'), 'add', '-A')
    git(join(root, 'sub'), 'commit', '-q', '-m', 'nested')
    await restore(snapshots, first)
    expect(read(join(root, 'sub'), 'nested.txt')).toBe('keep\n')
    expect(existsSync(join(root, 'sub', 'a.txt'))).toBe(false)

    // An unborn nested repository must not break capture, matches, or restore.
    mkdirSync(join(root, 'unborn'))
    git(join(root, 'unborn'), 'init', '-q')
    write(join(root, 'unborn'), 'draft.txt', 'stay\n')
    write(root, 'Readme.md', 'v2\n')
    const second = await capture(snapshots)
    expect(await snapshots.matches('s', second)).toEqual({ ok: true, matches: true })
    write(root, 'Readme.md', 'v3\n')
    await restore(snapshots, second)
    expect(read(root, 'Readme.md')).toBe('v2\n')
    expect(read(join(root, 'unborn'), 'draft.txt')).toBe('stay\n')
  })
})

/**
 * A snapshot service whose Git commands pass through `intercept`, which may change the workspace before Git runs or
 * run a shell script in place of one command.
 */
async function intercepted(cwd: string, intercept: (args: readonly string[]) => string | undefined): Promise<SessionSnapshots> {
  const host = new Context()
  await host.plugin(SubprocessLocal)
  const real = host.subprocess
  const ctx = new Context()
  ctx.provide('sessions', { get: (id: string) => id === 's' ? { header: { cwd } } : undefined } as never)
  ctx.provide('subprocess', {
    resolveExecutable: (name: string) => real.resolveExecutable(name),
    spawn: (request: Parameters<typeof real.spawn>[0]) => {
      const script = intercept(request.argv)
      return real.spawn(script === undefined ? request : { ...request, argv: [process.execPath, '-e', script] })
    },
  } as never)
  return createSessionSnapshots(ctx)
}

const ID = '11111111-2222-3333-4444-555555555555' as SessionSnapshotId

/** Point the checkpoint ref `ID` at a commit of `tree` with `message`, as something other than this module could. */
function checkpoint(root: string, tree: string, message: string): void {
  const commit = git(root, 'commit-tree', tree, '-m', 'orsus checkpoint', '-m', message).trim()
  git(root, 'update-ref', `refs/orsus/checkpoints/${ID}`, commit)
}

/** A tree of `HEAD` plus one file under `name`, a name the file system may not be able to hold. */
function treeWith(root: string, name: Buffer): string {
  const blob = git(root, 'rev-parse', 'HEAD:a.txt').trim()
  const listed = execFileSync('git', ['ls-tree', '-z', 'HEAD'], { cwd: root })
  const input = Buffer.concat([listed, Buffer.from(`100644 blob ${blob}\t`), name, Buffer.from([0])])
  return execFileSync('git', ['mktree', '-z'], { cwd: root, input, encoding: 'utf8' }).trim()
}

const META = JSON.stringify({ prefix: '', ignored: [] })

describe('session snapshots that cannot be trusted or completed', () => {
  it.each([
    ['no JSON body', 'by hand'],
    ['JSON without the fields', '{"prefix":""}'],
    ['JSON that is not an object', '7'],
    ['fields of another type', '{"prefix":"","ignored":[1]}'],
  ])('does not take a checkpoint ref with %s for a snapshot', async (_case, message) => {
    const root = repo()
    checkpoint(root, git(root, 'rev-parse', 'HEAD^{tree}').trim(), message)
    write(root, 'a.txt', 'changed\n')
    expect(await (await service(root)).restore('s', ID)).toMatchObject({ ok: false, code: 'snapshot-not-found' })
    expect(read(root, 'a.txt')).toBe('changed\n')
  })

  it('writes nothing from a snapshot that names a path which is not UTF-8', async () => {
    const root = repo()
    checkpoint(root, treeWith(root, Buffer.from([0x62, 0xff])), META)
    write(root, 'a.txt', 'changed\n')
    expect(await (await service(root)).restore('s', ID))
      .toMatchObject({ ok: false, code: 'git-failed', detail: expect.stringContaining('unsupported path') as string })
    expect(read(root, 'a.txt')).toBe('changed\n')
  })

  it('carries the message of a file that the file system cannot look up', async () => {
    const root = repo()
    checkpoint(root, treeWith(root, Buffer.from('x'.repeat(300))), META)
    write(root, 'a.txt', 'changed\n')
    expect(await (await service(root)).restore('s', ID))
      .toMatchObject({ ok: false, code: 'git-failed', detail: expect.stringMatching(/ENAMETOOLONG|Filename too long/u) as string })
    expect(read(root, 'a.txt')).toBe('changed\n')
  })

  it('refuses to compare with a snapshot taken at another place in the repository', async () => {
    const root = repo({ 'sub/a.txt': 'a\n' })
    const first = await capture(await service(join(root, 'sub')))
    expect(await (await service(root)).matches('s', first)).toMatchObject({ ok: false, code: 'workspace-changed' })
  })

  it('reports a Git that cannot be started, even when the reason is not an Error', async () => {
    const root = repo()
    const ctx = new Context()
    ctx.provide('sessions', { get: () => ({ header: { cwd: root } }) } as never)
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- A rejection may carry any value.
    ctx.provide('subprocess', { resolveExecutable: () => Promise.reject('git is not installed') } as never)
    expect(await createSessionSnapshots(ctx).capture('s')).toEqual({ ok: false, code: 'git-failed', detail: 'git is not installed' })
  })

  it.each([
    ['says nothing about why it failed', 'add', 'process.exit(3)', 'git add exited 3'],
    ['keeps naming the same repository without commits', 'add',
      'process.stderr.write("error: \'nested/\' does not have a commit checked out\\n"); process.exit(128)', "error: 'nested/' does not have a commit checked out"],
    ['names no repository in that message', 'add',
      'process.stderr.write("error: \'/\' does not have a commit checked out\\n"); process.exit(128)', "error: '/' does not have a commit checked out"],
    ['prints more than can be collected', 'ls-files', 'process.stdout.write(Buffer.alloc(68_000_000))', 'git output is too large'],
    ['cannot tell whether the workspace is ignored', 'check-ignore', 'process.stderr.write("fatal: bad config\\n"); process.exit(128)', 'fatal: bad config'],
  ])('fails the capture when Git %s', async (_case, command, script, detail) => {
    const root = repo({ 'sub/a.txt': 'a\n' })
    const snapshots = await intercepted(join(root, 'sub'), args => args.includes(command) ? script : undefined)
    expect(await snapshots.capture('s')).toEqual({ ok: false, code: 'git-failed', detail })
    expect(git(root, 'for-each-ref', 'refs/orsus')).toBe('')
  })

  posixIt('puts the files back when a new file cannot be removed', async () => {
    const root = repo({ 'a.txt': 'a1\n', 'locked/kept': 'k\n' })
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, 'a.txt', 'a2\n')
    write(root, 'locked/added', 'new\n')
    chmodSync(join(root, 'locked'), 0o500)
    const result = await snapshots.restore('s', first)
    chmodSync(join(root, 'locked'), 0o755)
    expect(result).toMatchObject({ ok: false, code: 'git-failed', detail: expect.stringContaining('locked/added') as string })
    expect(read(root, 'a.txt')).toBe('a2\n')
    expect(read(root, 'locked/added')).toBe('new\n')
  })

  it('leaves the files as they were when writing them fails without an Error', async () => {
    const root = repo()
    let broken = false
    const host = new Context()
    await host.plugin(SubprocessLocal)
    const real = host.subprocess
    const ctx = new Context()
    ctx.provide('sessions', { get: () => ({ header: { cwd: root } }) } as never)
    ctx.provide('subprocess', {
      resolveExecutable: (name: string) => real.resolveExecutable(name),
      spawn: (request: Parameters<typeof real.spawn>[0]) => {
        if (broken && request.argv.includes('checkout-index')) throw 'launcher stopped'
        return real.spawn(request)
      },
    } as never)
    const snapshots = createSessionSnapshots(ctx)
    const first = await capture(snapshots)
    write(root, 'a.txt', 'a2\n')
    broken = true
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'git-failed', detail: 'launcher stopped' })
    expect(read(root, 'a.txt')).toBe('a2\n')
  })

  it('keeps a directory that holds other files and removes a nested one that only held new files', async () => {
    const root = repo({ 'a.txt': 'a1\n', 'dir/kept': 'k\n' })
    write(root, 'thing', 'file')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, 'dir/added', 'n\n')
    rmSync(join(root, 'thing'))
    write(root, 'thing/sub/deeper', 'd\n')
    await restore(snapshots, first)
    expect(readdirSync(join(root, 'dir'))).toEqual(['kept'])
    expect(read(root, 'thing')).toBe('file')
  })

  it('removes nothing that another program already removed during the restore', async () => {
    const root = repo()
    const first = await capture(await service(root))
    write(root, 'added.txt', 'n\n')
    const snapshots = await intercepted(root, (args) => {
      if (args.includes('diff-tree')) rmSync(join(root, 'added.txt'), { force: true })
      return undefined
    })
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: true })
    expect(existsSync(join(root, 'added.txt'))).toBe(false)
  })

  it('refuses to delete below a directory that another program replaced with a link during the restore', async () => {
    const outside = makeTempDir()
    write(outside, 'added', 'outside')
    const root = repo()
    const first = await capture(await service(root))
    write(root, 'dir/added', 'n\n')
    const snapshots = await intercepted(root, (args) => {
      if (args.includes('diff-tree') && lstatSync(join(root, 'dir')).isDirectory()) {
        rmSync(join(root, 'dir'), { recursive: true })
        symlinkSync(outside, join(root, 'dir'))
      }
      return undefined
    })
    expect(await snapshots.restore('s', first)).toMatchObject({ ok: false, code: 'would-overwrite', detail: 'dir' })
    expect(read(outside, 'added')).toBe('outside')
  })

  it('answers the match route from the service, with empty names when the query has none', async () => {
    const matches = vi.fn(async () => ({ ok: true, matches: true }))
    const ctx = new Context()
    ctx.provide('sessionSnapshots', { matches } as never)
    const ask = async (query: string): Promise<unknown> =>
      (await handleWorkbenchSnapshotMatch(new Request(`http://host/api/workbench.snapshot.match${query}`), ctx)).json()
    expect(await ask('?sessionId=s&snapshot=abc')).toEqual({ ok: true, matches: true })
    await ask('')
    expect(matches.mock.calls).toEqual([['s', 'abc'], ['', '']])
  })
})

describe('session snapshots and files that other rules explain', () => {
  it('does not count a file as changed that was ignored when the snapshot was taken', async () => {
    const root = repo({ 'a.txt': 'a\n', '.gitignore': '-secret\n' })
    write(root, '-secret', 's')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    write(root, '.gitignore', '')
    // The rule file differs; the file it used to ignore does not count.
    expect(await snapshots.matches('s', first)).toEqual({ ok: true, matches: false })
    await restore(snapshots, first)
    expect(read(root, '-secret')).toBe('s')
  })

  it('keeps a file whose other letter case is tracked although ignored', async () => {
    const root = repo({ 'Name.txt': 'same\n' })
    git(root, 'config', 'core.ignorecase', 'false')
    const snapshots = await service(root)
    const first = await capture(snapshots)
    // A case-insensitive file system answers for `name.txt` with the one file, so both spellings are captured.
    const blob = git(root, 'rev-parse', 'HEAD:Name.txt').trim()
    git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},name.txt`)
    write(root, '.gitignore', 'name.txt\n')
    await restore(snapshots, first)
    expect(read(root, 'Name.txt')).toBe('same\n')
  })
})

describe('snapshot limits, release and linked worktrees', () => {
  it('refuses a workspace over its limits or past its time, and deletes a released snapshot', async () => {
    const root = repo({ 'a.txt': 'a1\n', 'b.txt': 'b1\n' })
    const snapshots = await service(root)
    await expect(snapshots.capture('s', { maxFiles: 1 })).resolves.toMatchObject({ ok: false, code: 'too-large' })
    await expect(snapshots.capture('s', { maxBytes: 4 })).resolves.toMatchObject({ ok: false, code: 'too-large' })
    await expect(snapshots.capture('s', { signal: AbortSignal.abort() })).resolves.toMatchObject({ ok: false, code: 'timed-out' })
    const taken = await snapshots.capture('s', { maxFiles: 2, maxBytes: 6 })
    if (!taken.ok) throw new Error(taken.code)
    await expect(snapshots.release('s', taken.id)).resolves.toEqual({ ok: true })
    await expect(snapshots.release('s', taken.id)).resolves.toEqual({ ok: true })
    expect(git(root, 'for-each-ref', 'refs/orsus')).toBe('')
    await expect(snapshots.release('s', 'nonsense' as SessionSnapshotId)).resolves.toMatchObject({ code: 'snapshot-not-found' })
  })

  it('takes a snapshot under a file limit alone, and counts no bytes for a tracked file that is gone', async () => {
    const root = repo({ 'a.txt': 'a1\n', 'b.txt': 'b1\n' })
    const snapshots = await service(root)
    await expect(snapshots.capture('s', { maxFiles: 2 })).resolves.toMatchObject({ ok: true })
    rmSync(join(root, 'b.txt'))
    await expect(snapshots.capture('s', { maxBytes: 3 })).resolves.toMatchObject({ ok: true })
  })

  it('does not restore a snapshot into another checkout of the repository', async () => {
    const root = repo()
    const linked = join(makeTempDir(), 'linked')
    git(root, 'worktree', 'add', '-q', '-b', 'other', linked)
    const main = await service(root)
    const id = await capture(main)
    await expect((await service(linked)).restore('s', id)).resolves.toMatchObject({ ok: false, code: 'workspace-changed' })
    await expect(main.matches('s', id)).resolves.toEqual({ ok: true, matches: true })
  })
})
