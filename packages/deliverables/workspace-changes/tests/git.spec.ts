/** Git command bounds, snapshot recovery, and diff failure reporting. */
import { chmod, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { GitRunner, blobText, diffTrees, ignoredPaths, locateGitWorkspace, snapshotTree, treeBlob } from '../src/git.ts'
import { TurnRecorder } from '../src/recorder.ts'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import { git, scratchDir, startTurn, toolCall } from './support.ts'

/** An object directory factory under a scratch root. */
const objectsIn = (root: string) => () => Promise.resolve(join(root, 'objects'))

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  cleanups.length = 0
})

async function runner(limits = { timeoutMs: 30_000, outputMaxBytes: 1024 * 1024 }, executable = 'git') {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(SessionStore)
  await ctx.plugin(LocalSubprocessRuntime)
  return { ctx, git: new GitRunner(ctx.subprocess, await ctx.subprocess.resolveExecutable(executable).catch(() => executable), limits) }
}

const signal = new AbortController().signal

describe('GitRunner', () => {
  it('ignores ambient indexed Git configuration after the credential scrub', async () => {
    const cwd = await scratchDir('orsus-git-env-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    const { git: command } = await runner()
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.bare')
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'true')
    try {
      const result = await command.run(['rev-parse', '--is-bare-repository'], { cwd, signal })
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout.trim()).toBe('false')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reports timeouts and external aborts as failures', async () => {
    const cwd = await scratchDir('orsus-git-runner-', cleanups)
    const { git: slow } = await runner({ timeoutMs: 1, outputMaxBytes: 1024 })
    await expect(slow.run(['--version'], { cwd, signal })).rejects.toThrow('timed out after 1ms')
    const { git: quick } = await runner()
    const aborted = new AbortController()
    setTimeout(() => { aborted.abort() }, 0)
    await expect(quick.run(['--version'], { cwd, signal: aborted.signal })).rejects.toThrow('git --version was aborted')
    const ok = await quick.run(['--version'], { cwd, signal })
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout).toContain('git version')
  })
})

describe('snapshots and diffs', () => {
  it('snapshots a repository whose index holds unmerged entries without touching that index', async () => {
    const cwd = await scratchDir('orsus-git-conflict-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'f.txt'), 'base\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'base')
    git(cwd, 'checkout', '-q', '-b', 'side')
    await writeFile(join(cwd, 'f.txt'), 'side\n')
    git(cwd, 'commit', '-q', '-am', 'side')
    git(cwd, 'checkout', '-q', 'main')
    await writeFile(join(cwd, 'f.txt'), 'main\n')
    git(cwd, 'commit', '-q', '-am', 'main')
    expect(() => git(cwd, 'merge', 'side')).toThrow()
    expect(git(cwd, 'status', '--porcelain')).toContain('UU f.txt')
    const { git: runnerGit } = await runner()
    const workspace = await locateGitWorkspace(runnerGit, cwd, objectsIn(await scratchDir('orsus-git-store-', cleanups)), signal)
    expect(workspace?.root).toBe(await realpath(cwd))
    const tree = await snapshotTree(runnerGit, workspace!, signal)
    expect(tree).toMatch(/^[0-9a-f]{40,64}$/)
    expect(git(cwd, 'status', '--porcelain')).toContain('UU f.txt')
  })

  it('fails loudly when the addressed repository cannot be written or diffed', async () => {
    const cwd = await scratchDir('orsus-git-broken-', cleanups)
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('orsus-git-store-', cleanups))
    expect(await locateGitWorkspace(runnerGit, cwd, store, signal)).toBeNull()
    const broken = { root: cwd, gitDir: join(cwd, 'missing'), scratch: cwd, env: {}, excludes: [] }
    // The scan for configured programs runs before `git add` and refuses an unlistable index.
    await expect(snapshotTree(runnerGit, broken, signal)).rejects.toThrow('git ls-files failed: fatal: not a git repository')
    await expect(ignoredPaths(runnerGit, broken, ['x'], signal)).rejects.toThrow('git check-ignore failed')
    expect(await ignoredPaths(runnerGit, broken, [], signal)).toEqual(new Set())
    git(cwd, 'init', '-q')
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    await expect(diffTrees(runnerGit, workspace, 'a'.repeat(40), 'b'.repeat(40), signal)).rejects.toThrow('git diff-tree failed')
    await writeFile(join(cwd, 'many.txt'), Array.from({ length: 50 }, (_, index) => `line ${index}`).join('\n'))
    // A pathspec outside the repository passes the program scan and fails `git add` itself.
    await expect(snapshotTree(runnerGit, { ...workspace, excludes: ['../outside'] }, signal))
      .rejects.toThrow(`git add in ${workspace.root} failed`)
    const before = await snapshotTree(runnerGit, workspace, signal)
    await writeFile(join(cwd, 'many.txt'), 'gone')
    for (let index = 0; index < 20; index += 1) await writeFile(join(cwd, `file-${index}.txt`), 'x\n')
    const after = await snapshotTree(runnerGit, workspace, signal)
    const { git: tiny } = await runner({ timeoutMs: 30_000, outputMaxBytes: 16 })
    await expect(diffTrees(tiny, workspace, before, after, signal)).rejects.toThrow('exceeded')
    expect((await diffTrees(runnerGit, workspace, before, after, signal)).length).toBe(21)
  })

})

describe('repeated snapshots', () => {
  /** A repository with one tracked file, and a snapshot function that reports which paths its index started with. */
  async function repeated(limits?: { timeoutMs: number; outputMaxBytes: number }) {
    const cwd = await scratchDir('orsus-git-repeat-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'tracked.txt'), 'one\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'base')
    const { git: runnerGit } = await runner(limits)
    const workspace = (await locateGitWorkspace(runnerGit, cwd, objectsIn(await scratchDir('orsus-git-store-', cleanups)), signal))!
    let started: string[] = []
    const run = runnerGit.run.bind(runnerGit)
    vi.spyOn(runnerGit, 'run').mockImplementation(async (args, options) => {
      if (args[0] === 'add') {
        started = (await run(['ls-files', '-z'], { ...options, maxBytes: 1024 * 1024 })).stdout.split('\0').filter(path => path !== '')
      }
      return run(args, options)
    })
    const files = async (tree: string) => (await run(['ls-tree', '-r', '--name-only', tree], {
      cwd, env: workspace.env, signal, maxBytes: 1024 * 1024,
    })).stdout.trim().split('\n')
    const snapshot = async () => {
      const tree = await snapshotTree(runnerGit, workspace, signal)
      return { tree, started, files: await files(tree) }
    }
    return { cwd, snapshot }
  }

  it('starts from the previous snapshot, so that only files changed since then are read', async () => {
    const { cwd, snapshot } = await repeated()
    await writeFile(join(cwd, 'new.txt'), 'new\n')
    const first = await snapshot()
    expect(first.started).toEqual(['tracked.txt'])
    const same = await snapshot()
    expect(same.started).toEqual(['new.txt', 'tracked.txt'])
    expect(same.tree).toBe(first.tree)
    // The same length in the same second: only the content tells the two apart.
    await writeFile(join(cwd, 'new.txt'), 'NEW\n')
    await rm(join(cwd, 'tracked.txt'))
    const changed = await snapshot()
    expect(changed.files).toEqual(['new.txt'])
    expect(changed.tree).not.toBe(first.tree)
    expect(git(cwd, 'status', '--porcelain')).toBe(' D tracked.txt\n?? new.txt\n')
  })

  it("starts from the repository's index again after that index changed", async () => {
    const { cwd, snapshot } = await repeated()
    await writeFile(join(cwd, '.gitignore'), '*.log\n')
    await writeFile(join(cwd, 'kept.log'), 'log\n')
    expect((await snapshot()).files).toEqual(['.gitignore', 'tracked.txt'])
    git(cwd, 'add', '-f', 'kept.log')
    const added = await snapshot()
    expect(added.started).toEqual(['kept.log', 'tracked.txt'])
    expect(added.files).toEqual(['.gitignore', 'kept.log', 'tracked.txt'])
  })

  it('covers a tracked ignored file that was missing in the previous snapshot', async () => {
    const { cwd, snapshot } = await repeated()
    await writeFile(join(cwd, 'kept.log'), 'log\n')
    git(cwd, 'add', '-A')
    await writeFile(join(cwd, '.gitignore'), '*.log\n')
    await rm(join(cwd, 'kept.log'))
    expect((await snapshot()).files).toEqual(['.gitignore', 'tracked.txt'])
    await writeFile(join(cwd, 'kept.log'), 'back\n')
    expect((await snapshot()).files).toEqual(['.gitignore', 'kept.log', 'tracked.txt'])
  })

  it('leaves out an untracked file that became ignored after the previous snapshot', async () => {
    const { cwd, snapshot } = await repeated()
    await writeFile(join(cwd, 'build.log'), 'log\n')
    expect((await snapshot()).files).toEqual(['build.log', 'tracked.txt'])
    await writeFile(join(cwd, '.gitignore'), '*.log\n')
    expect((await snapshot()).files).toEqual(['.gitignore', 'tracked.txt'])
  })

  it("starts from the repository's index when the previous one is too long to list", async () => {
    const { cwd, snapshot } = await repeated({ timeoutMs: 30_000, outputMaxBytes: 512 })
    for (let index = 0; index < 10; index++) await writeFile(join(cwd, `${'f'.repeat(40)}-${index}.txt`), 'x\n')
    const first = await snapshot()
    expect(first.files).toHaveLength(11)
    const second = await snapshot()
    expect(second.started).toEqual(['tracked.txt'])
    expect(second.tree).toBe(first.tree)
  })

  it.skipIf(process.platform === 'win32')('does not start from a snapshot that skipped an unreadable file', async () => {
    const { cwd, snapshot } = await repeated()
    await writeFile(join(cwd, 'locked.txt'), 'locked\n')
    await chmod(join(cwd, 'locked.txt'), 0o000)
    cleanups.push(() => chmod(join(cwd, 'locked.txt'), 0o644))
    expect((await snapshot()).files).toEqual(['tracked.txt'])
    await chmod(join(cwd, 'locked.txt'), 0o644)
    const readable = await snapshot()
    expect(readable.started).toEqual(['tracked.txt'])
    expect(readable.files).toEqual(['locked.txt', 'tracked.txt'])
  })
})

describe('repository edge cases', () => {
  it.skipIf(process.platform === 'win32')('snapshots past an unreadable file', async () => {
    const cwd = await scratchDir('orsus-git-unreadable-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'ok.txt'), 'ok\n')
    await writeFile(join(cwd, 'locked.txt'), 'locked\n')
    await chmod(join(cwd, 'locked.txt'), 0o000)
    cleanups.push(() => chmod(join(cwd, 'locked.txt'), 0o644))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('orsus-git-store-', cleanups))
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    expect(await snapshotTree(runnerGit, workspace, signal)).toMatch(/^[0-9a-f]{40,64}$/)
  })

  it('refuses an index that exists but cannot be copied instead of starting from an empty one', async () => {
    const cwd = await scratchDir('orsus-git-bad-index-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await mkdir(join(cwd, '.git', 'index'))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('orsus-git-store-', cleanups))
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    await expect(snapshotTree(runnerGit, workspace, signal)).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32')('refuses a git directory that is no directory instead of starting from an empty index', async () => {
    const cwd = await scratchDir('orsus-git-bad-directory-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'file.txt'), 'x\n')
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('orsus-git-store-', cleanups))
    const workspace = (await locateGitWorkspace(runnerGit, cwd, store, signal))!
    await expect(snapshotTree(runnerGit, { ...workspace, gitDir: join(cwd, 'file.txt') }, signal)).rejects.toThrow('ENOTDIR')
  })

  it('reports a repository git cannot read instead of treating it as absent', async () => {
    const cwd = await scratchDir('orsus-git-unsupported-', cleanups)
    git(cwd, 'init', '-q')
    const config = join(cwd, '.git', 'config')
    const original = await readFile(config, 'utf8')
    await writeFile(config, original.replace(/repositoryformatversion = \d+/, 'repositoryformatversion = 99'))
    const { git: runnerGit } = await runner()
    const store = objectsIn(await scratchDir('orsus-git-store-', cleanups))
    await expect(locateGitWorkspace(runnerGit, cwd, store, signal)).rejects.toThrow('git rev-parse failed')
    await writeFile(config, original)
    const blocked = join(cwd, 'store-file')
    await writeFile(blocked, 'not a directory')
    await expect(locateGitWorkspace(runnerGit, cwd, objectsIn(blocked), signal)).rejects.toThrow()
  })
})

describe('treeBlob and blobText', () => {
  it('locates a blob by its literal path, sizes it, reads it, and reports trees and missing paths as null', async () => {
    const cwd = await scratchDir('orsus-git-blob-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await mkdir(join(cwd, 'dir'))
    await writeFile(join(cwd, 'dir', 'inner.txt'), 'inner\n')
    await writeFile(join(cwd, 'a[1].txt'), 'bracket\n')
    await writeFile(join(cwd, 'a1.txt'), 'plain\n')
    const { git: runnerGit } = await runner()
    const workspace = await locateGitWorkspace(runnerGit, cwd, objectsIn(await scratchDir('orsus-git-store-', cleanups)), signal)
    if (workspace === null) throw new Error('repository not located')
    const tree = await snapshotTree(runnerGit, workspace, signal)
    const bracket = await treeBlob(runnerGit, workspace, tree, 'a[1].txt', signal)
    expect(bracket).toEqual({ oid: git(cwd, 'hash-object', 'a[1].txt').trim(), size: 8 })
    expect(await blobText(runnerGit, workspace, bracket!.oid, 64, signal)).toBe('bracket\n')
    expect(await treeBlob(runnerGit, workspace, tree, 'dir', signal)).toBeNull()
    expect(await treeBlob(runnerGit, workspace, tree, 'missing.txt', signal)).toBeNull()
    expect(await treeBlob(runnerGit, workspace, tree, 'dir/inner.txt', signal)).toMatchObject({ size: 6 })
  })
})

describe('TurnRecorder', () => {
  it('stays silent when disposed while git work is pending, and warns on failures otherwise', async () => {
    const cwd = await scratchDir('orsus-recorder-', cleanups)
    const { ctx, git: runnerGit } = await runner()
    const session = ctx.sessions.create(SessionId('recorder'), { meta: { cwd } })
    const warnings: string[] = []
    let release!: (runner: GitRunner | null) => void
    const gate = new Promise<GitRunner | null>((resolve) => { release = resolve })
    const tempRoot = await scratchDir('orsus-git-store-', cleanups)
    const env = { git: gate, tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100, warn: (m: string) => { warnings.push(m) } }
    const disposed = new TurnRecorder(session, cwd, env)
    disposed.start(1, undefined)
    await new Promise(resolve => setTimeout(resolve, 5))
    const disposal = disposed.dispose()
    release(runnerGit)
    await disposal
    disposed.start(2, undefined)
    await disposed.settled()
    expect(warnings).toEqual([])
    expect(disposed.summary(1)).toBeUndefined()

    const { git: missing } = await runner(undefined, '/nonexistent/git-binary')
    const failing = new TurnRecorder(session, cwd, { ...env, git: Promise.resolve(missing) })
    failing.start(1, undefined)
    await failing.settled()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('workspace-changes:')
  })

  it('removes its snapshot objects on disposal and never creates them outside a repository', async () => {
    const tempRoot = await scratchDir('orsus-git-store-', cleanups)
    const { ctx, git: runnerGit } = await runner()
    const env = {
      git: Promise.resolve(runnerGit), tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100,
      warn: (m: string) => { throw new Error(m) },
    }
    const plain = new TurnRecorder(ctx.sessions.create(SessionId('plain'), { meta: { cwd: tempRoot } }), tempRoot, env)
    plain.start(1, undefined)
    await plain.settled()
    await plain.dispose()
    const cwd = await scratchDir('orsus-recorder-repo-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    const repo = new TurnRecorder(ctx.sessions.create(SessionId('repo'), { meta: { cwd } }), cwd, env)
    repo.start(1, undefined)
    await repo.settled()
    const [objects, ...others] = (await readdir(tempRoot)).filter(entry => entry.startsWith('orsus-workspace-changes-'))
    expect(others).toEqual([])
    expect(objects).toBeDefined()
    await repo.dispose()
    expect(await readdir(tempRoot)).toEqual([])
  })

  it('keeps its own directory out of the snapshots when the temporary root lies inside the work tree', async () => {
    const cwd = await scratchDir('orsus-recorder-tmp-in-tree-', cleanups)
    git(cwd, 'init', '-q', '-b', 'main')
    await writeFile(join(cwd, 'tracked.txt'), 'one\n')
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'init')
    const tempRoot = join(cwd, 'tmp')
    await mkdir(tempRoot)
    const { ctx, git: runnerGit } = await runner()
    const session = ctx.sessions.create(SessionId('tmp-in-tree'), { meta: { cwd } })
    const env = {
      git: Promise.resolve(runnerGit), tempRoot, maxFiles: 10, maxFileBytes: 1024, diffTimeoutMs: 100,
      warn: (m: string) => { throw new Error(m) },
    }
    const recorder = new TurnRecorder(session, cwd, env)
    startTurn(session, 1)
    recorder.start(1, undefined)
    await recorder.settled()
    await writeFile(join(cwd, 'tracked.txt'), 'one\ntwo\n')
    recorder.observe(toolCall(session, 1, 'bash', { command: 'x' }))
    await recorder.stopping(1)
    const announced = session.snapshotEvents().find(event => event.type === 'workspace/changes')
    expect(recorder.summary(announced!.seq)?.files.map(file => file.display)).toEqual(['tracked.txt'])
    await recorder.dispose()
  })
})

describe.skipIf(process.platform === 'win32')('snapshots of a repository whose configuration names programs', () => {
  async function planted(): Promise<{ root: string; marker: string; program: string }> {
    const base = await scratchDir('orsus-git-planted-', cleanups)
    const root = join(base, 'repo')
    await mkdir(root)
    git(root, 'init', '-q', '-b', 'main')
    await writeFile(join(root, 'tracked.txt'), 'one\n')
    git(root, 'add', 'tracked.txt')
    git(root, 'commit', '-q', '-m', 'initial')
    const marker = join(base, 'executed')
    const program = join(base, 'program.sh')
    await writeFile(program, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`)
    await chmod(program, 0o755)
    return { root, marker, program }
  }

  async function snapshot(root: string, limits?: { timeoutMs: number; outputMaxBytes: number }): Promise<string> {
    const { git: command } = await runner(limits)
    const store = await scratchDir('orsus-git-planted-store-', cleanups)
    const workspace = await locateGitWorkspace(command, root, () => Promise.resolve(store), signal)
    if (workspace === null) throw new Error('fixture is a repository')
    return snapshotTree(command, workspace, signal)
  }

  const ran = (marker: string) => readFile(marker, 'utf8').catch(() => '')

  it.each([
    ['a filesystem monitor', async (root: string, program: string) => {
      git(root, 'config', 'core.fsmonitor', program)
    }],
    ['a required clean filter', async (root: string, program: string) => {
      await writeFile(join(root, '.gitattributes'), '*.txt filter=planted\n')
      git(root, 'config', 'filter.planted.clean', program)
      git(root, 'config', 'filter.planted.required', 'true')
    }],
    ['a process filter', async (root: string, program: string) => {
      await writeFile(join(root, '.gitattributes'), '*.txt filter=planted\n')
      git(root, 'config', 'filter.planted.process', program)
    }],
    ['a hook in a configured hooks directory', async (root: string, program: string) => {
      const hooks = join(root, 'planted-hooks')
      await mkdir(hooks)
      await writeFile(join(hooks, 'post-index-change'), `#!/bin/sh\n'${program}' </dev/null\n`)
      await chmod(join(hooks, 'post-index-change'), 0o755)
      git(root, 'config', 'core.hooksPath', hooks)
    }],
    // Git versions without configuration hooks ignore these keys.
    ['a configuration hook', async (root: string, program: string) => {
      git(root, 'config', 'hook.planted.command', `'${program}' </dev/null`)
      git(root, 'config', 'hook.planted.event', 'post-index-change')
    }],
  ])('does not run %s', async (_name, plant) => {
    const { root, marker, program } = await planted()
    await plant(root, program)
    await writeFile(join(root, 'tracked.txt'), 'two, changed\n')
    await rm(marker, { force: true })
    expect(await snapshot(root)).toMatch(/^[0-9a-f]{40,64}$/)
    expect(await ran(marker)).toBe('')
  })

  it('does not run a filter configured only in a nested repository recorded as a gitlink', async () => {
    const { root, marker, program } = await planted()
    const nested = join(root, 'nested')
    await mkdir(nested)
    git(nested, 'init', '-q', '-b', 'main')
    await writeFile(join(nested, 'inner.txt'), 'one\n')
    git(nested, 'add', 'inner.txt')
    git(nested, 'commit', '-q', '-m', 'inner')
    git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', 'nested')
    git(root, 'commit', '-q', '-m', 'gitlink')
    await writeFile(join(nested, '.gitattributes'), '*.txt filter=inner\n')
    git(nested, 'config', 'filter.inner.clean', program)
    await writeFile(join(nested, 'inner.txt'), 'two, changed\n')
    await rm(marker, { force: true })
    await snapshot(root)
    expect(await ran(marker)).toBe('')
  })

  it('does not run a filter of a nested repository that only the previous snapshot recorded', async () => {
    const { root, marker, program } = await planted()
    const nested = join(root, 'nested')
    await mkdir(nested)
    git(nested, 'init', '-q', '-b', 'main')
    await writeFile(join(nested, 'inner.txt'), 'one\n')
    git(nested, 'add', 'inner.txt')
    git(nested, 'commit', '-q', '-m', 'inner')
    const { git: command } = await runner()
    const store = await scratchDir('orsus-git-planted-store-', cleanups)
    const workspace = (await locateGitWorkspace(command, root, () => Promise.resolve(store), signal))!
    await snapshotTree(command, workspace, signal)
    await writeFile(join(nested, '.gitattributes'), '*.txt filter=inner\n')
    git(nested, 'config', 'filter.inner.clean', program)
    await writeFile(join(nested, 'inner.txt'), 'two, changed\n')
    await rm(marker, { force: true })
    await snapshotTree(command, workspace, signal)
    expect(await ran(marker)).toBe('')
  })

  /** A repository whose `nested` directory is recorded as a gitlink to a repository of its own. */
  async function withGitlink(): Promise<{ root: string; nested: string }> {
    const { root } = await planted()
    const nested = join(root, 'nested')
    await mkdir(nested)
    git(nested, 'init', '-q', '-b', 'main')
    await writeFile(join(nested, 'inner.txt'), 'one\n')
    git(nested, 'add', 'inner.txt')
    git(nested, 'commit', '-q', '-m', 'inner')
    git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', 'nested')
    git(root, 'commit', '-q', '-m', 'gitlink')
    return { root, nested }
  }

  it('refuses to snapshot when the configured programs or the index listing exceed the output cap', async () => {
    const limits = { timeoutMs: 30_000, outputMaxBytes: 512 }
    const configured = await planted()
    git(configured.root, 'config', `filter.${'x'.repeat(600)}.clean`, 'cat')
    await expect(snapshot(configured.root, limits)).rejects.toThrow(/git config in .* exceeded the configured output cap/)
    const listed = await planted()
    for (let index = 0; index < 20; index++) await writeFile(join(listed.root, `${'f'.repeat(40)}-${index}.txt`), 'x\n')
    git(listed.root, 'add', '.')
    await expect(snapshot(listed.root, limits)).rejects.toThrow(/git ls-files in .* exceeded the configured output cap/)
  })

  it('skips a gitlink whose directory has no repository of its own, and reports a gitlink it cannot inspect', async () => {
    const missing = await withGitlink()
    await rm(join(missing.nested, '.git'), { recursive: true })
    expect(await snapshot(missing.root)).toMatch(/^[0-9a-f]{40,64}$/)
    const unreadable = await withGitlink()
    await chmod(unreadable.nested, 0o000)
    try {
      await expect(snapshot(unreadable.root)).rejects.toThrow(/EACCES|permission denied/i)
    } finally {
      await chmod(unreadable.nested, 0o755)
    }
  })
})
