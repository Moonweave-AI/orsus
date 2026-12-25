/** Session worktrees over real temporary Git repositories. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parsePorcelainWorktreeList, sessionFolderName, type SessionWorktreeRemoval } from '../src/index.ts'
import { git, harness, repository } from './harness.ts'

const cleanup: (() => Promise<unknown>)[] = []

afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run()
})

async function temporary(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'orsus-session-wt-')))
  cleanup.push(() => rm(path, { recursive: true, force: true }))
  return path
}

async function world(root?: string) {
  const project = root ?? await repository()
  if (root === undefined) cleanup.push(() => rm(project, { recursive: true, force: true }))
  const ctx = await harness(project)
  cleanup.push(async () => { await ctx.fiber.dispose() })
  const pool = join(project, '.agents/worktrees')
  return { ctx, project, pool, worktrees: ctx.worktrees }
}

const removal = (overrides: Partial<SessionWorktreeRemoval> = {}): SessionWorktreeRemoval =>
  ({ confirm: false, usedByAnother: () => false, sessionExists: async () => false, ...overrides })

describe('session worktrees', () => {
  it('reads the paths Git prints on Windows in the notation that Node uses there', () => {
    const output = 'worktree C:/proj\nHEAD a\nbranch refs/heads/main\n\nworktree C:/proj/.agents/worktrees/x-1\nHEAD b\nbranch refs/heads/x\n'
    expect(parsePorcelainWorktreeList(output, path => win32.normalize(path)).map(entry => entry.path))
      .toEqual(['C:\\proj', win32.join('C:\\proj', '.agents', 'worktrees', 'x-1')])
    expect(parsePorcelainWorktreeList('worktree /proj/a b\n')).toEqual([{ path: '/proj/a b', detached: false, bare: false }])
  })

  it('opens a new branch below the project and leaves the index, HEAD and branch of the project alone', async () => {
    const w = await world()
    await writeFile(join(w.project, 'tracked.txt'), 'edited\n')
    const before = await git(w.project, 'status', '--porcelain')
    const opened = await w.worktrees.openForSession(w.project, 's1', { branch: 'feature/x', create: true })
    expect(opened.path).toBe(join(w.pool, sessionFolderName('feature/x')))
    expect(opened.directory).toBe(opened.path)
    expect(await git(opened.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/x')
    expect(await git(w.project, 'status', '--porcelain')).toBe(before)
    expect(await git(w.project, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(await w.worktrees.sessionDirectory(w.project, 's1')).toBe(opened.path)
    expect(await w.worktrees.sessionDirectory(w.project, 's2')).toBeUndefined()
    const state = await w.worktrees.sessionState(w.project, 's1')
    expect(state.current).toEqual({ path: opened.path, branch: 'feature/x' })
    expect(state.branches).toEqual([{ name: 'feature/x' }, { name: 'main', checkedOutElsewhere: true }])
  })

  it('refuses names Git rejects, existing and missing branches, and a branch checked out elsewhere', async () => {
    const w = await world()
    const open = (branch: string, create: boolean) => w.worktrees.openForSession(w.project, 's1', { branch, create })
    for (const bad of ['-x', 'a..b', 'a b', 'x.lock', '@{-1}', '']) {
      await expect(open(bad, true)).rejects.toMatchObject({ code: 'invalid-name' })
    }
    await expect(open('main', true)).rejects.toMatchObject({ code: 'branch-exists' })
    await expect(open('nothing', false)).rejects.toMatchObject({ code: 'branch-missing' })
    await expect(open('main', false)).rejects.toMatchObject({ code: 'branch-checked-out', detail: w.project })
  })

  it('opens an existing branch, lets a second Session join it, and serializes simultaneous requests', async () => {
    const w = await world()
    await git(w.project, 'branch', 'work')
    const [a, b] = await Promise.all([
      w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: false }),
      w.worktrees.openForSession(w.project, 's2', { branch: 'work', create: false }),
    ])
    expect(a.path).toBe(b.path)
    expect(await w.worktrees.removeForSession(w.project, 's1', removal({ sessionExists: async () => true })))
      .toMatchObject({ ok: false, code: 'in-use' })
    expect(await w.worktrees.removeForSession(w.project, 's1', removal({ usedByAnother: () => true })))
      .toMatchObject({ ok: false, code: 'in-use' })
    await w.worktrees.leaveSession(w.project, 's2')
    expect(await w.worktrees.sessionDirectory(w.project, 's2')).toBeUndefined()
    expect(await w.worktrees.removeForSession(w.project, 's1', removal())).toEqual({ ok: true })
    expect(existsSync(a.path)).toBe(false)
    expect(await git(w.project, 'branch', '--list', 'work')).toContain('work')
    await expect(w.worktrees.removeForSession(w.project, 's1', removal())).rejects.toMatchObject({ code: 'not-open' })
  })

  it('never removes uncommitted work and asks before losing ignored files or leaving unpushed commits', async () => {
    const w = await world()
    await writeFile(join(w.project, '.gitignore'), '*.env\n')
    await git(w.project, 'add', '.gitignore')
    await git(w.project, 'commit', '-m', 'ignore')
    const opened = await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })
    await writeFile(join(opened.path, 'new.txt'), 'x')
    expect(await w.worktrees.removeForSession(w.project, 's1', removal({ confirm: true })))
      .toMatchObject({ ok: false, code: 'uncommitted', detail: 'new.txt' })
    await git(opened.path, 'add', '-A')
    await git(opened.path, 'commit', '-m', 'local')
    await writeFile(join(opened.path, 'secret.env'), 'x')
    expect(await w.worktrees.removeForSession(w.project, 's1', removal()))
      .toMatchObject({ ok: false, code: 'needs-confirmation', unpushed: 1, ignored: ['secret.env'] })
    expect(existsSync(opened.path)).toBe(true)
    expect(await w.worktrees.removeForSession(w.project, 's1', removal({ confirm: true }))).toEqual({ ok: true })
    expect(await git(w.project, 'log', '-1', '--format=%s', 'work')).toBe('local')
  })

  it('refuses to remove a detached checkout that alone holds commits', async () => {
    const w = await world()
    const opened = await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })
    await git(opened.path, 'checkout', '--detach')
    await git(opened.path, 'commit', '--allow-empty', '-m', 'only here')
    expect(await w.worktrees.removeForSession(w.project, 's1', removal({ confirm: true })))
      .toMatchObject({ ok: false, code: 'detached-commits', detail: '1' })
  })

  it('works from a detached HEAD and from a project that is a subdirectory', async () => {
    const root = await repository()
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const project = join(root, 'app')
    await mkdir(project)
    await writeFile(join(project, 'a'), '1')
    await git(root, 'add', '-A')
    await git(root, 'commit', '-m', 'app')
    await git(root, 'checkout', '--detach')
    const w = await world(project)
    const opened = await w.worktrees.openForSession(project, 's1', { branch: 'work', create: true })
    expect(opened.directory).toBe(join(opened.path, 'app'))
    expect(await w.worktrees.sessionDirectory(project, 's1')).toBe(opened.directory)
  })

  it('opens again after the folder was deleted, and removes a deleted one', async () => {
    const w = await world()
    const opened = await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })
    await rm(opened.path, { recursive: true })
    expect(await w.worktrees.sessionDirectory(w.project, 's1')).toBeUndefined()
    await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: false })
    expect(existsSync(opened.path)).toBe(true)
    await rm(opened.path, { recursive: true })
    expect(await w.worktrees.removeForSession(w.project, 's1', removal())).toEqual({ ok: true })
    expect(await git(w.project, 'worktree', 'list')).not.toContain(opened.path)
  })

  it('refuses a bare repository, a plain folder, and a pool that leaves the project', async () => {
    const bare = await temporary()
    await git(bare, 'init', '--bare')
    for (const project of [bare, await temporary()]) {
      const w = await world(project)
      await expect(w.worktrees.openForSession(project, 's1', { branch: 'x', create: true }))
        .rejects.toMatchObject({ code: 'not-a-work-tree' })
    }
    const w = await world()
    await symlink(await temporary(), join(w.project, '.agents'))
    await expect(w.worktrees.openForSession(w.project, 's1', { branch: 'x', create: true }))
      .rejects.toMatchObject({ code: 'outside-project' })
  })

  it('ignores a damaged bindings file, names a branch without Latin letters, and refuses a folder that is taken', async () => {
    const w = await world()
    await mkdir(join(w.pool, sessionFolderName('work')), { recursive: true })
    await writeFile(join(w.pool, sessionFolderName('work'), 'file'), 'x')
    await expect(w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true }))
      .rejects.toMatchObject({ code: 'folder-exists' })
    expect(sessionFolderName('\u5206\u652f')).toMatch(/^branch-[0-9a-f]{8}$/)
    for (const content of ['null', '{"s1":{"folder":"../x","prefix":""},"s2":1}']) {
      await writeFile(join(w.pool, '.sessions.json'), content)
      expect(await w.worktrees.sessionDirectory(w.project, 's1')).toBeUndefined()
    }
    await w.worktrees.leaveSession(w.project, 's1')
  })
})


describe('session worktree edge states', () => {
  it('lists branches before any checkout exists and names an unborn checkout by its folder', async () => {
    const w = await world()
    await expect(w.worktrees.sessionState(w.project, 's1')).resolves.toEqual({ branches: [{ name: 'main', checkedOutElsewhere: true }] })
    const opened = await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })
    await git(opened.path, 'checkout', '--orphan', 'empty')
    const state = await w.worktrees.sessionState(w.project, 's1')
    expect(state.current).toEqual({ path: opened.path, branch: sessionFolderName('work') })
  })

  it('falls back to the checkout itself when the branch lacks the project directory', async () => {
    const root = await repository()
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    await git(root, 'branch', 'without-app')
    const project = join(root, 'app')
    await mkdir(project)
    await writeFile(join(project, 'a'), '1')
    await git(root, 'add', '-A')
    await git(root, 'commit', '-m', 'app')
    const w = await world(project)
    const opened = await w.worktrees.openForSession(project, 's1', { branch: 'without-app', create: false })
    expect(opened.directory).toBe(opened.path)
  })

  it('forgets a checkout Git no longer registers and keeps the other Sessions bound', async () => {
    const w = await world()
    const kept = await w.worktrees.openForSession(w.project, 's2', { branch: 'other', create: true })
    const present = await w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })
    await rm(join(present.path, '.git'))
    await git(w.project, 'worktree', 'prune')
    expect(await w.worktrees.removeForSession(w.project, 's1', removal())).toEqual({ ok: true })
    expect(existsSync(join(present.path, 'tracked.txt'))).toBe(true)
    expect(await w.worktrees.sessionDirectory(w.project, 's2')).toBe(kept.path)

    const gone = await w.worktrees.openForSession(w.project, 's3', { branch: 'gone', create: true })
    await rm(gone.path, { recursive: true })
    await git(w.project, 'worktree', 'prune')
    expect(await w.worktrees.removeForSession(w.project, 's3', removal())).toEqual({ ok: true })
  })

  it('removes the half-made checkout when its files cannot be written', async () => {
    const w = await world()
    const blob = await git(w.project, 'rev-parse', 'HEAD:tracked.txt')
    await rm(join(w.project, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true })
    await expect(w.worktrees.openForSession(w.project, 's1', { branch: 'work', create: true })).rejects.toThrow()
    expect(existsSync(join(w.pool, sessionFolderName('work')))).toBe(false)
    expect(await w.worktrees.sessionDirectory(w.project, 's1')).toBeUndefined()
  })
})
